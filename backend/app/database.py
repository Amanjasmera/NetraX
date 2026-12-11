import logging
import os
import time
from pathlib import Path
from dotenv import load_dotenv
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker

logger = logging.getLogger("netrax.database")


def _running_in_docker() -> bool:
    """Detects Docker container execution via /.dockerenv or REQUIRE_POSTGRES env flag."""
    require_pg = os.environ.get("REQUIRE_POSTGRES", "").strip().lower() in ("1", "true", "yes")
    return require_pg or Path("/.dockerenv").exists()


def _load_environment() -> None:
    """Load environment variables from .env files without overriding explicit env vars."""
    backend_dir = Path(__file__).resolve().parent.parent
    root_dir = backend_dir.parent
    for env_file in (root_dir / ".env", backend_dir / ".env"):
        if env_file.exists():
            load_dotenv(dotenv_path=env_file, override=False)
    load_dotenv(override=False)


def _normalize_postgres_driver(database_url: str) -> str:
    """Ensure postgresql:// uses psycopg2 when psycopg2 is installed and psycopg v3 is not."""
    if database_url.startswith("postgres://"):
        database_url = database_url.replace("postgres://", "postgresql://", 1)
    if database_url.startswith("postgresql://"):
        try:
            import psycopg  # noqa: F401
        except ImportError:
            try:
                import psycopg2  # noqa: F401
                return database_url.replace("postgresql://", "postgresql+psycopg2://", 1)
            except ImportError:
                pass
    return database_url


def resolve_database_url() -> str:
    """
    Resolve DATABASE_URL from environment/.env.
    Strictly enforces PostgreSQL when running in Docker (no SQLite fallback).
    Allows SQLite fallback only for non-Docker local dev/unit test runs when DATABASE_URL is unset.
    """
    if not _running_in_docker():
        _load_environment()
    raw_db_url = (os.environ.get("DATABASE_URL") or "").strip().strip("'\"")

    if raw_db_url:
        if raw_db_url.startswith("postgres://"):
            raw_db_url = raw_db_url.replace("postgres://", "postgresql://", 1)
        if _running_in_docker() and raw_db_url.startswith("sqlite"):
            raise RuntimeError(
                "SQLite fallback is disabled inside Docker. Configure a valid PostgreSQL DATABASE_URL."
            )
        return raw_db_url

    if _running_in_docker():
        raise RuntimeError(
            "DATABASE_URL is not set. PostgreSQL is required when running NETRA X in Docker."
        )

    data_dir = Path(__file__).resolve().parent.parent / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{data_dir / 'retinal_screening.db'}"


def create_configured_engine(database_url: str):
    """Create a SQLAlchemy engine with SQLite thread-safety or PostgreSQL connection pooling."""
    if database_url.startswith("sqlite"):
        return create_engine(
            database_url,
            connect_args={"check_same_thread": False},
        )

    effective_url = _normalize_postgres_driver(database_url)
    return create_engine(
        effective_url,
        pool_pre_ping=True,
        pool_size=int(os.environ.get("DB_POOL_SIZE", "10")),
        max_overflow=int(os.environ.get("DB_MAX_OVERFLOW", "20")),
        pool_recycle=int(os.environ.get("DB_POOL_RECYCLE", "1800")),
        pool_timeout=int(os.environ.get("DB_POOL_TIMEOUT", "30")),
    )


DATABASE_URL = resolve_database_url()
IS_SQLITE = DATABASE_URL.startswith("sqlite")
engine = create_configured_engine(DATABASE_URL)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def verify_db_connection(retries: int = 10, delay_seconds: float = 1.5) -> bool:
    """
    Verifies database connectivity on startup with retries so backend services
    starting alongside PostgreSQL connect cleanly.
    """
    last_error = None
    attempts = 1 if IS_SQLITE else max(1, retries)
    for attempt in range(1, attempts + 1):
        try:
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return True
        except Exception as exc:
            last_error = exc
            if attempt < attempts:
                logger.warning(
                    "Database connection attempt %s/%s failed (%s); retrying in %.1fs...",
                    attempt,
                    attempts,
                    exc,
                    delay_seconds,
                )
                time.sleep(delay_seconds)
    logger.error("Unable to connect to database (%s): %s", engine.dialect.name, last_error)
    raise last_error


def _ensure_postgres_columns_and_views() -> None:
    """Idempotently ensures upgraded relational columns and views on PostgreSQL."""
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())

    with engine.begin() as conn:
        if "users" in tables:
            user_cols = {col["name"] for col in inspector.get_columns("users")}
            if "password_hash" not in user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255)"))
                if "hashed_password" in user_cols:
                    conn.execute(text("UPDATE users SET password_hash = hashed_password WHERE password_hash IS NULL"))
            if "license_id" not in user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS license_id VARCHAR(60)"))
            if "signature_data" not in user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS signature_data TEXT"))

        if "patients" in tables:
            patient_cols = {col["name"] for col in inspector.get_columns("patients")}
            pg_patient_additions = {
                "patient_code": "VARCHAR(32)",
                "full_name": "VARCHAR(120)",
                "phone": "VARCHAR(30)",
                "address_or_village": "VARCHAR(255)",
                "diabetes_years": "DOUBLE PRECISION",
                "blood_sugar": "VARCHAR(50)",
                "blood_pressure": "VARCHAR(50)",
                "has_hypertension": "BOOLEAN DEFAULT FALSE",
                "eye_symptoms": "TEXT",
                "prior_eye_treatment": "TEXT",
                "diabetes_history": "VARCHAR(255) DEFAULT 'Type 2 Diabetes'",
            }
            for col_name, col_type in pg_patient_additions.items():
                if col_name not in patient_cols:
                    conn.execute(text(f"ALTER TABLE patients ADD COLUMN IF NOT EXISTS {col_name} {col_type}"))

        if "screenings" in tables:
            screenings_cols = {col["name"] for col in inspector.get_columns("screenings")}
            pg_screenings_additions = {
                "record_id": "VARCHAR(64)",
                "visit_id": "INTEGER",
                "retinal_scan_id": "INTEGER",
                "approval_status": "VARCHAR(50) DEFAULT 'AUTO_APPROVED'",
                "clinician_notes": "TEXT",
                "raw_image_url": "VARCHAR(500)",
                "heatmap_image_url": "VARCHAR(500)",
                "uploaded_by_id": "INTEGER",
                "reviewed_by_doctor_id": "INTEGER",
                "device_id": "INTEGER",
                "patient_phone": "VARCHAR(30)",
                "patient_email": "VARCHAR(120)",
                "review_requested": "BOOLEAN DEFAULT FALSE",
                "review_status": "VARCHAR(50) DEFAULT 'NOT_REQUESTED'",
                "doctor_suggestion": "TEXT",
                "doctor_contact_info": "VARCHAR(120)",
                "reviewed_at": "TIMESTAMPTZ",
                "doctor_final_grade": "INTEGER",
                "ai_overridden": "BOOLEAN DEFAULT FALSE",
            }
            for col_name, col_type in pg_screenings_additions.items():
                if col_name not in screenings_cols:
                    conn.execute(text(f"ALTER TABLE screenings ADD COLUMN IF NOT EXISTS {col_name} {col_type}"))

        conn.execute(text("""
            CREATE OR REPLACE VIEW screening_records AS
            SELECT
                s.record_id AS id,
                p.full_name AS patient_name,
                p.age,
                p.gender,
                COALESCE(s.icdr_grade, s.predicted_grade) AS dr_grade,
                COALESCE(s.model_confidence, s.confidence) AS confidence,
                s.status,
                COALESCE(s.clinician_notes, s.doctor_notes) AS doctor_notes
            FROM screenings s
            LEFT JOIN patients p ON s.patient_id = p.id;
        """))

        conn.execute(text("""
            CREATE OR REPLACE VIEW users_view AS
            SELECT
                id,
                full_name AS name,
                email,
                password_hash,
                role,
                is_verified
            FROM users;
        """))


def _ensure_sqlite_columns_and_views() -> None:
    """Applies additive column & view checks when running local SQLite unit tests."""
    with engine.connect() as conn:
        user_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(users)")).fetchall()}
        if "password_hash" not in user_cols:
            conn.execute(text("ALTER TABLE users ADD COLUMN password_hash VARCHAR(255)"))
            if "hashed_password" in user_cols:
                conn.execute(text("UPDATE users SET password_hash = hashed_password WHERE password_hash IS NULL"))
        if "license_id" not in user_cols and user_cols:
            conn.execute(text("ALTER TABLE users ADD COLUMN license_id VARCHAR(60)"))
        if "signature_data" not in user_cols and user_cols:
            conn.execute(text("ALTER TABLE users ADD COLUMN signature_data TEXT"))

        patient_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(patients)")).fetchall()}
        sqlite_patient_additions = {
            "patient_code": "VARCHAR(32)",
            "full_name": "VARCHAR(120)",
            "phone": "VARCHAR(30)",
            "address_or_village": "VARCHAR(255)",
            "diabetes_years": "FLOAT",
            "blood_sugar": "VARCHAR(50)",
            "blood_pressure": "VARCHAR(50)",
            "has_hypertension": "BOOLEAN DEFAULT 0",
            "eye_symptoms": "TEXT",
            "prior_eye_treatment": "TEXT",
            "diabetes_history": "VARCHAR(255) DEFAULT 'Type 2 Diabetes'",
        }
        for col_name, col_type in sqlite_patient_additions.items():
            if col_name not in patient_cols:
                conn.execute(text(f"ALTER TABLE patients ADD COLUMN {col_name} {col_type}"))

        screenings_cols = {row[1] for row in conn.execute(text("PRAGMA table_info(screenings)")).fetchall()}
        sqlite_screening_additions = {
            "record_id": "VARCHAR(64)",
            "visit_id": "INTEGER",
            "retinal_scan_id": "INTEGER",
            "approval_status": "VARCHAR(50) DEFAULT 'AUTO_APPROVED'",
            "clinician_notes": "TEXT",
            "raw_image_url": "VARCHAR(500)",
            "heatmap_image_url": "VARCHAR(500)",
            "uploaded_by_id": "INTEGER",
            "reviewed_by_doctor_id": "INTEGER",
            "device_id": "INTEGER",
            "patient_phone": "VARCHAR(30)",
            "patient_email": "VARCHAR(120)",
            "review_requested": "BOOLEAN DEFAULT 0",
            "review_status": "VARCHAR(50) DEFAULT 'NOT_REQUESTED'",
            "doctor_suggestion": "TEXT",
            "doctor_contact_info": "VARCHAR(120)",
            "reviewed_at": "TIMESTAMP",
            "doctor_final_grade": "INTEGER",
            "ai_overridden": "BOOLEAN DEFAULT 0",
        }
        for col_name, col_type in sqlite_screening_additions.items():
            if col_name not in screenings_cols:
                conn.execute(text(f"ALTER TABLE screenings ADD COLUMN {col_name} {col_type}"))

        conn.execute(text("DROP VIEW IF EXISTS screening_records"))
        conn.execute(text("""
            CREATE VIEW screening_records AS
            SELECT
                s.record_id AS id,
                p.full_name AS patient_name,
                p.age,
                p.gender,
                COALESCE(s.icdr_grade, s.predicted_grade) AS dr_grade,
                COALESCE(s.model_confidence, s.confidence) AS confidence,
                s.status,
                COALESCE(s.clinician_notes, s.doctor_notes) AS doctor_notes
            FROM screenings s
            LEFT JOIN patients p ON s.patient_id = p.id;
        """))

        conn.execute(text("DROP VIEW IF EXISTS users_view"))
        conn.execute(text("""
            CREATE VIEW users_view AS
            SELECT
                id,
                full_name AS name,
                email,
                password_hash,
                role,
                is_verified
            FROM users;
        """))
        conn.commit()


def get_db():
    """
    FastAPI dependency that yields a SQLAlchemy database session per request
    and ensures it is cleanly closed after request completion.
    """
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db():
    """
    Verifies DB connectivity, auto-creates all relational tables (`users`, `patients`,
    `visits`, `retinal_scans`, plus clinical/audit tables) on startup, ensures schema
    compatibility, and seeds default clinic accounts (`doctor`, `technician`, `admin`, `user`).
    """
    import app.models  # Ensures all ORM models are registered on Base.metadata

    verify_db_connection()

    if engine.dialect.name == "sqlite":
        try:
            with engine.connect() as conn:
                res = conn.execute(text("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")).fetchone()
                if res:
                    info = conn.execute(text("PRAGMA table_info(users)")).fetchall()
                    id_col = next((r for r in info if r[1] == "id"), None)
                    if id_col and "INT" not in str(id_col[2]).upper():
                        conn.execute(text("DROP VIEW IF EXISTS users_view"))
                        conn.execute(text("DROP TABLE IF EXISTS users"))
                        conn.commit()
        except Exception as e:
            logger.warning("SQLite user table check notice: %s", e)

    Base.metadata.create_all(bind=engine)

    try:
        from app.core.migrations import run_all_migrations
        run_all_migrations(target_engine=engine)
    except Exception as e:
        logger.warning("RetinalScan migration check notice: %s", e)

    try:
        if engine.dialect.name == "sqlite":
            _ensure_sqlite_columns_and_views()
        elif engine.dialect.name == "postgresql":
            _ensure_postgres_columns_and_views()
    except Exception as e:
        logger.warning("Database compatibility check notice: %s", e)

    try:
        from app.core.auth import seed_default_users
        db = SessionLocal()
        try:
            seed_default_users(db)
        finally:
            db.close()
    except Exception as e:
        logger.warning("Default user seeding notice: %s", e)
