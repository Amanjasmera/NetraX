"""Machine learning pre-inference quality gates and safety modules for NETRA X."""

from app.ml.clinical_llm import (
    SYSTEM_PROMPT as CLINICAL_LLM_SYSTEM_PROMPT,
    build_template_clinical_summary,
    generate_clinical_summary,
    get_local_llm_config,
    parse_stored_clinical_summary,
)
from app.ml.conformal import (
    DEFAULT_ALPHA,
    DEFAULT_Q_HAT,
    DEFAULT_UNCERTAINTY_THRESHOLD,
    ConformalPredictionResult,
    SplitConformalPredictor,
    compute_normalized_shannon_entropy,
    compute_split_conformal_quantile,
    get_conformal_config_path,
    predict_conformal,
)
from app.ml.quality_gate import (
    QualityGateResult,
    assess_retinal_quality,
    evaluate_quality_gate,
    evaluate_quality_gate_detailed,
    extract_fundus_mask,
    get_quality_gate_config,
)

__all__ = [
    "CLINICAL_LLM_SYSTEM_PROMPT",
    "build_template_clinical_summary",
    "generate_clinical_summary",
    "get_local_llm_config",
    "parse_stored_clinical_summary",
    "DEFAULT_ALPHA",
    "DEFAULT_Q_HAT",
    "DEFAULT_UNCERTAINTY_THRESHOLD",
    "ConformalPredictionResult",
    "SplitConformalPredictor",
    "compute_normalized_shannon_entropy",
    "compute_split_conformal_quantile",
    "get_conformal_config_path",
    "predict_conformal",
    "QualityGateResult",
    "assess_retinal_quality",
    "evaluate_quality_gate",
    "evaluate_quality_gate_detailed",
    "extract_fundus_mask",
    "get_quality_gate_config",
]

