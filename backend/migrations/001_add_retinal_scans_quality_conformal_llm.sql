-- ============================================================================
-- Migration 001: Upgrade retinal_scans for Quality Checks, Conformal
-- Prediction Sets, Uncertainty Scoring & AI Clinical Summaries (PostgreSQL)
-- Safe, idempotent script suitable for live production upgrades without data loss.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(120) PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. Add new columns idempotently
ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS quality_status VARCHAR(32) NOT NULL DEFAULT 'PASS';

ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS quality_score DOUBLE PRECISION NOT NULL DEFAULT 1.0;

ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS predicted_grade INTEGER;

ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS prediction_set JSONB DEFAULT '[]'::jsonb;

ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS uncertainty_score DOUBLE PRECISION NOT NULL DEFAULT 0.0;

ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS needs_doctor_review BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE retinal_scans
    ADD COLUMN IF NOT EXISTS llm_clinical_summary TEXT;

-- 2. Safely backfill existing rows for full backward compatibility
UPDATE retinal_scans
SET
    quality_status = CASE
        WHEN image_quality_ok = TRUE THEN COALESCE(NULLIF(quality_status, ''), 'PASS')
        ELSE CASE WHEN quality_status = 'PASS' THEN 'RETAKE_BLUR' ELSE quality_status END
    END,
    quality_score = CASE
        WHEN quality_score IS NULL THEN CASE WHEN image_quality_ok = TRUE THEN 1.0 ELSE 0.0 END
        ELSE quality_score
    END,
    predicted_grade = CASE
        WHEN predicted_grade IS NULL AND image_quality_ok = TRUE THEN ai_icdr_grade
        ELSE predicted_grade
    END,
    prediction_set = CASE
        WHEN (prediction_set IS NULL OR prediction_set = '[]'::jsonb) AND image_quality_ok = TRUE AND ai_icdr_grade IS NOT NULL THEN jsonb_build_array(ai_icdr_grade)
        WHEN prediction_set IS NULL THEN '[]'::jsonb
        ELSE prediction_set
    END,
    needs_doctor_review = CASE
        WHEN needs_doctor_review IS FALSE AND (is_uncertain = TRUE OR image_quality_ok = FALSE) THEN TRUE
        ELSE needs_doctor_review
    END;

-- 3. Add safe validation check constraints if missing
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_retinal_scans_quality_status'
    ) THEN
        ALTER TABLE retinal_scans
            ADD CONSTRAINT chk_retinal_scans_quality_status
            CHECK (quality_status IN ('PASS', 'RETAKE_BLUR', 'RETAKE_DARK', 'RETAKE_GLARE'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_retinal_scans_quality_score'
    ) THEN
        ALTER TABLE retinal_scans
            ADD CONSTRAINT chk_retinal_scans_quality_score
            CHECK (quality_score >= 0.0 AND quality_score <= 1.0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_retinal_scans_predicted_grade'
    ) THEN
        ALTER TABLE retinal_scans
            ADD CONSTRAINT chk_retinal_scans_predicted_grade
            CHECK (predicted_grade IS NULL OR (predicted_grade >= 0 AND predicted_grade <= 4));
    END IF;
END $$;

-- 4. Indexes for clinical review queue & IQA filtering
CREATE INDEX IF NOT EXISTS ix_retinal_scans_quality_status ON retinal_scans (quality_status);
CREATE INDEX IF NOT EXISTS ix_retinal_scans_predicted_grade ON retinal_scans (predicted_grade);
CREATE INDEX IF NOT EXISTS ix_retinal_scans_needs_doctor_review ON retinal_scans (needs_doctor_review);

INSERT INTO schema_migrations (version)
VALUES ('001_add_retinal_scans_quality_conformal_llm')
ON CONFLICT (version) DO NOTHING;

COMMIT;

