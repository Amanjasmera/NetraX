import logging
import os
import time
from pathlib import Path
from dotenv import load_dotenv
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import declarative_base, sessionmaker

logger = logging.getLogger("netrax.database")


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
    Resolve DATABASE_URL from environment/.env with a safe local SQLite fallback
    only when DATABASE_URL is unset/empty. Normalizes legacy 'postgres://' scheme
    to 'postgresql://' for SQLAlchemy 2.0+.
    """
    _load_environment()
    raw_db_url = (os.environ.get("DATABASE_URL") or "").strip().strip("'\"")

    if raw_db_url:
        if raw_db_url.startswith("postgres://"):
            return raw_db_url.replace("postgres://", "postgresql://", 1)
        return raw_db_url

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


def verify_db_connection(retries: int = 5, delay_seconds: float = 1.5) -> bool:
    """
    Verifies database connectivity on startup with brief retries so services
    starting alongside PostgreSQL on boot connect cleanly without manual intervention.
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


def _ensure_postgres_columns_and_views() -> None:
    """Idempotently ensures backward-compatible columns and views on PostgreSQL."""
    inspector = inspect(engine)
    tables = set(inspector.get_table_names())

    with engine.begin() as conn:
        if "screenings" in tables:
            screenings_cols = {col["name"] for col in inspector.get_columns("screenings")}
            pg_screenings_additions = {
                "record_id": "VARCHAR(64)",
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

        if "patients" in tables:
            patient_cols = {col["name"] for col in inspector.get_columns("patients")}
            if "symptoms" not in patient_cols:
                conn.execute(text("ALTER TABLE patients ADD COLUMN IF NOT EXISTS symptoms TEXT"))
            if "name" not in patient_cols and "full_name" in patient_cols:
                conn.execute(text("ALTER TABLE patients ADD COLUMN IF NOT EXISTS name VARCHAR(120)"))

        if "users" in tables:
            user_cols = {col["name"] for col in inspector.get_columns("users")}
            if "license_id" not in user_cols:
                conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS license_id VARCHAR(60)"))

        conn.execute(text("""
            CREATE OR REPLACE VIEW screening_records AS
            SELECT
                s.record_id AS id,
                COALESCE(p.name, p.full_name) AS patient_name,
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
                hashed_password AS password_hash,
                role,
                is_verified
            FROM users;
        """))


def init_db():
    """
    Verifies DB connectivity, auto-creates all database tables (users, patients,
    screenings, lesions, doctor_reviews, active_learning_logs, predictions,
    audit_logs, clinic_devices) on startup if missing, applies dialect-safe
    compatibility checks, and seeds default user/doctor accounts.
    """
    import app.models  # Ensures all ORM models are registered on Base.metadata

    verify_db_connection()

    # On SQLite local development, ensure users.id is an INTEGER AUTOINCREMENT PK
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
            print(f"Notice on SQLite user table upgrade: {e}")

    Base.metadata.create_all(bind=engine)

    # SQLite/PostgreSQL safe column checks and compatibility views
    try:
        if engine.dialect.name == "sqlite":
            with engine.connect() as conn:
                res = conn.execute(text("PRAGMA table_info(screenings)"))
                screenings_cols = {row[1] for row in res.fetchall()}
                if "record_id" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN record_id VARCHAR(64)"))
                if "approval_status" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN approval_status VARCHAR(50) DEFAULT 'AUTO_APPROVED'"))
                if "clinician_notes" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN clinician_notes TEXT"))
                if "raw_image_url" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN raw_image_url VARCHAR(500)"))
                if "heatmap_image_url" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN heatmap_image_url VARCHAR(500)"))
                if "uploaded_by_id" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN uploaded_by_id INTEGER"))
                if "reviewed_by_doctor_id" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN reviewed_by_doctor_id INTEGER"))
                if "device_id" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN device_id INTEGER"))
                if "patient_phone" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN patient_phone VARCHAR(30)"))
                if "patient_email" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN patient_email VARCHAR(120)"))
                if "review_requested" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN review_requested BOOLEAN DEFAULT 0"))
                if "review_status" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN review_status VARCHAR(50) DEFAULT 'NOT_REQUESTED'"))
                if "doctor_suggestion" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN doctor_suggestion TEXT"))
                if "doctor_contact_info" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN doctor_contact_info VARCHAR(120)"))
                if "reviewed_at" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN reviewed_at TIMESTAMP"))
                if "doctor_final_grade" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN doctor_final_grade INTEGER"))
                if "ai_overridden" not in screenings_cols:
                    conn.execute(text("ALTER TABLE screenings ADD COLUMN ai_overridden BOOLEAN DEFAULT 0"))
                
                res_pat = conn.execute(text("PRAGMA table_info(patients)"))
                patient_cols = {row[1] for row in res_pat.fetchall()}
                if "symptoms" not in patient_cols:
                    conn.execute(text("ALTER TABLE patients ADD COLUMN symptoms TEXT"))
                if "name" not in patient_cols and "full_name" in patient_cols:
                    conn.execute(text("ALTER TABLE patients ADD COLUMN name VARCHAR(120)"))

                res_users = conn.execute(text("PRAGMA table_info(users)"))
                user_cols = {row[1] for row in res_users.fetchall()}
                if "license_id" not in user_cols and user_cols:
                    conn.execute(text("ALTER TABLE users ADD COLUMN license_id VARCHAR(60)"))

                # Create compatibility views for legacy test assertions
                conn.execute(text("""
                    CREATE VIEW IF NOT EXISTS screening_records AS
                    SELECT 
                        s.record_id AS id, 
                        COALESCE(p.name, p.full_name) AS patient_name, 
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
                    CREATE VIEW IF NOT EXISTS users_view AS
                    SELECT 
                        id, 
                        full_name AS name, 
                        email, 
                        hashed_password AS password_hash, 
                        role, 
                        is_verified 
                    FROM users;
                """))
                conn.commit()
        elif engine.dialect.name == "postgresql":
            _ensure_postgres_columns_and_views()
    except Exception as e:
        print(f"Notice: database initialization / view setup: {e}")

    # Seed default user and doctor accounts automatically on fresh DB startup
    try:
        from app.core.auth import seed_default_users
        db = SessionLocal()
        try:
            seed_default_users(db)
        finally:
            db.close()
    except Exception as e:
        print(f"Notice: default user seeding skipped: {e}")
