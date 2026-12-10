import logging
from pathlib import Path
from sqlalchemy import inspect, text

from app.database import engine

logger = logging.getLogger("netrax.migrations")

MIGRATION_ID_001 = "001_add_retinal_scans_quality_conformal_llm"
MIGRATION_SQL_PATH = (
    Path(__file__).resolve().parent.parent.parent
    / "migrations"
    / f"{MIGRATION_ID_001}.sql"
)


def apply_retinal_scans_migration(target_engine=None) -> str:
    """
    Idempotently applies the `retinal_scans` schema migration for:
      - quality_status (PASS | RETAKE_BLUR | RETAKE_DARK | RETAKE_GLARE)
      - quality_score (Float 0.0 - 1.0)
      - predicted_grade (Integer 0 - 4, nullable)
      - prediction_set (JSONB on PostgreSQL / JSON on SQLite)
      - uncertainty_score (Float)
      - needs_doctor_review (Boolean default False)
      - llm_clinical_summary (Text nullable)
    Works safely on both PostgreSQL (executes SQL migration) and SQLite (tests).
    """
    db_engine = target_engine or engine
    inspector = inspect(db_engine)
    tables = set(inspector.get_table_names())
    if "retinal_scans" not in tables:
        logger.info("Table 'retinal_scans' not yet created; skipping column migration.")
        return "skipped_no_table"

    dialect = db_engine.dialect.name

    if dialect == "postgresql":
        if MIGRATION_SQL_PATH.exists():
            sql_script = MIGRATION_SQL_PATH.read_text(encoding="utf-8")
            raw_conn = db_engine.raw_connection()
            try:
                cur = raw_conn.cursor()
                cur.execute(sql_script)
                raw_conn.commit()
                cur.close()
            finally:
                raw_conn.close()
            logger.info("Applied PostgreSQL SQL migration: %s", MIGRATION_ID_001)
            return f"applied_postgresql:{MIGRATION_ID_001}"

        # Fallback inline statements if SQL file was not bundled
        with db_engine.begin() as conn:
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS quality_status VARCHAR(32) NOT NULL DEFAULT 'PASS'"))
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS quality_score DOUBLE PRECISION NOT NULL DEFAULT 1.0"))
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS predicted_grade INTEGER"))
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS prediction_set JSONB DEFAULT '[]'::jsonb"))
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS uncertainty_score DOUBLE PRECISION NOT NULL DEFAULT 0.0"))
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS needs_doctor_review BOOLEAN NOT NULL DEFAULT FALSE"))
            conn.execute(text("ALTER TABLE retinal_scans ADD COLUMN IF NOT EXISTS llm_clinical_summary TEXT"))
        return f"applied_postgresql_inline:{MIGRATION_ID_001}"

    # SQLite-safe idempotent migration (used in local unit/integration tests)
    existing_cols = {col["name"] for col in inspector.get_columns("retinal_scans")}
    sqlite_additions = {
        "quality_status": "VARCHAR(32) NOT NULL DEFAULT 'PASS'",
        "quality_score": "FLOAT NOT NULL DEFAULT 1.0",
        "predicted_grade": "INTEGER",
        "prediction_set": "JSON DEFAULT '[]'",
        "uncertainty_score": "FLOAT NOT NULL DEFAULT 0.0",
        "needs_doctor_review": "BOOLEAN NOT NULL DEFAULT 0",
        "llm_clinical_summary": "TEXT",
    }
    with db_engine.begin() as conn:
        for col_name, col_def in sqlite_additions.items():
            if col_name not in existing_cols:
                conn.execute(text(f"ALTER TABLE retinal_scans ADD COLUMN {col_name} {col_def}"))

        conn.execute(text("""
            UPDATE retinal_scans
            SET
                predicted_grade = COALESCE(predicted_grade, CASE WHEN image_quality_ok = 1 THEN ai_icdr_grade ELSE NULL END),
                prediction_set = CASE
                    WHEN (prediction_set IS NULL OR TRIM(CAST(prediction_set AS TEXT)) = '[]') AND image_quality_ok = 1 AND ai_icdr_grade IS NOT NULL
                        THEN json_array(ai_icdr_grade)
                    WHEN prediction_set IS NULL THEN '[]'
                    ELSE prediction_set
                END,
                needs_doctor_review = CASE WHEN needs_doctor_review = 0 AND (is_uncertain = 1 OR image_quality_ok = 0) THEN 1 ELSE needs_doctor_review END
        """))

        conn.execute(text("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version VARCHAR(120) PRIMARY KEY,
                applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """))
        conn.execute(
            text("INSERT OR IGNORE INTO schema_migrations (version) VALUES (:v)"),
            {"v": MIGRATION_ID_001},
        )
    logger.info("Applied SQLite migration: %s", MIGRATION_ID_001)
    return f"applied_sqlite:{MIGRATION_ID_001}"


def apply_visits_reminder_migration(target_engine=None) -> str:
    """Idempotently adds `reminder_called` and `reminded_at` to `visits` on PostgreSQL & SQLite."""
    db_engine = target_engine or engine
    inspector = inspect(db_engine)
    tables = set(inspector.get_table_names())
    if "visits" not in tables:
        return "skipped_no_visits_table"

    dialect = db_engine.dialect.name
    if dialect == "postgresql":
        with db_engine.begin() as conn:
            conn.execute(text("ALTER TABLE visits ADD COLUMN IF NOT EXISTS reminder_called BOOLEAN NOT NULL DEFAULT FALSE"))
            conn.execute(text("ALTER TABLE visits ADD COLUMN IF NOT EXISTS reminded_at TIMESTAMPTZ"))
        return "applied_postgresql:visits_reminder"

    existing_cols = {col["name"] for col in inspector.get_columns("visits")}
    with db_engine.begin() as conn:
        if "reminder_called" not in existing_cols:
            conn.execute(text("ALTER TABLE visits ADD COLUMN reminder_called BOOLEAN NOT NULL DEFAULT 0"))
        if "reminded_at" not in existing_cols:
            conn.execute(text("ALTER TABLE visits ADD COLUMN reminded_at TIMESTAMP"))
    return "applied_sqlite:visits_reminder"


def run_all_migrations(target_engine=None) -> str:
    res1 = apply_retinal_scans_migration(target_engine=target_engine)
    res2 = apply_visits_reminder_migration(target_engine=target_engine)
    return f"{res1}; {res2}"


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    result = run_all_migrations()
    print(f"Migration result: {result}")

