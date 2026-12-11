import json
import os
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import httpx

ICDR_CLINICAL_NAMES: Dict[int, str] = {
    0: "No Apparent Diabetic Retinopathy",
    1: "Mild Non-Proliferative Diabetic Retinopathy (NPDR)",
    2: "Moderate Non-Proliferative Diabetic Retinopathy (NPDR)",
    3: "Severe Non-Proliferative Diabetic Retinopathy (NPDR)",
    4: "Proliferative Diabetic Retinopathy (PDR)",
}

SYSTEM_PROMPT = """You are a clinical ophthalmology reporting assistant for NETRA X.
STRICT SEPARATION OF CONCERNS & GROUNDING RULES:
1. Do NOT re-grade, override, or diagnose Diabetic Retinopathy beyond the exact structured vision outputs provided (`predicted_grade` and `prediction_set`).
2. Do NOT invent, extrapolate, or mention any unseen lesions, hemorrhages, exudates, or clinical findings not explicitly present in `lesion_summary`.
3. Keep explanations concise, objective, and non-alarmist.
4. Output ONLY a valid JSON object with exactly three non-empty string keys:
   - "clinical_impression": plain-English summary for the doctor referencing eye side, ICDR grade, certainty (either high single-grade certainty when prediction_set has length 1, or borderline across prediction_set when length > 1), and reported lesions (if any). Avoid mathematical entropy jargon.
   - "patient_explanation": simple, reassuring, non-alarmist explanation for the patient.
   - "recommended_next_step": routine annual/repeat screening ONLY for confident Grade 0 or Grade 1 when needs_doctor_review is false; ophthalmologist referral / clinical review whenever predicted_grade >= 2 or needs_doctor_review is true."""

REQUIRED_SUMMARY_KEYS = ("clinical_impression", "patient_explanation", "recommended_next_step")


def _env_bool(name: str, default: bool = False) -> bool:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _env_float(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or not raw.strip():
        return default
    try:
        val = float(raw.strip())
        return val if val > 0.0 else default
    except ValueError:
        return default


def get_local_llm_config() -> Dict[str, Any]:
    """Reads local LLM endpoint configuration dynamically from environment variables."""
    return {
        "url": os.environ.get("LOCAL_LLM_URL", "http://host.docker.internal:11434/api/generate").strip()
        or "http://host.docker.internal:11434/api/generate",
        "model": os.environ.get("LOCAL_LLM_MODEL", "medgemma2:e4b").strip() or "medgemma2:e4b",
        "enabled": _env_bool("LOCAL_LLM_ENABLED", default=False),
        "timeout_sec": _env_float("LOCAL_LLM_TIMEOUT_SEC", 5.0),
    }


def _normalize_eye(eye_side: str) -> Tuple[str, str, str]:
    raw = (eye_side or "OD").strip().upper()
    if raw in ("LEFT", "OS", "L") or "LEFT" in raw or "(OS)" in raw:
        return "OS", "Left Eye (OS)", "left eye"
    return "OD", "Right Eye (OD)", "right eye"


def _format_lesion_phrase(lesion_summary: Optional[Dict[str, Any]]) -> str:
    if not lesion_summary or not isinstance(lesion_summary, dict):
        return ""
    ma = int(lesion_summary.get("microaneurysms", lesion_summary.get("microaneurysm_count", 0)) or 0)
    he = int(lesion_summary.get("hemorrhages", lesion_summary.get("hemorrhage_count", 0)) or 0)
    hx = int(lesion_summary.get("hard_exudates", lesion_summary.get("hard_exudate_count", 0)) or 0)
    sx = int(lesion_summary.get("soft_exudates", lesion_summary.get("soft_exudate_count", 0)) or 0)
    parts: List[str] = []
    if ma > 0:
        parts.append("microaneurysms")
    if he > 0:
        parts.append("retinal hemorrhages")
    if hx > 0:
        parts.append("hard exudates")
    if sx > 0:
        parts.append("soft exudates / cotton-wool spots")
    if not parts:
        return "No focal microaneurysms, retinal hemorrhages, or exudates detected on automated scan."
    if len(parts) == 1:
        joined = parts[0]
    elif len(parts) == 2:
        joined = f"{parts[0]} and {parts[1]}"
    else:
        joined = ", ".join(parts[:-1]) + f", and {parts[-1]}"
    return f"Detected {joined} requiring clinical evaluation."


def build_template_clinical_summary(
    predicted_grade: int,
    prediction_set: Sequence[int],
    uncertainty_score: float,
    needs_doctor_review: bool,
    eye_side: str,
    lesion_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, str]:
    """
    Deterministic, clinically grounded fallback summary generator matching the exact
    3-field JSON structure plus `source="template_fallback"`.
    """
    grade = max(0, min(4, int(predicted_grade)))
    pred_set = sorted({int(g) for g in (prediction_set or [grade])})
    if not pred_set:
        pred_set = [grade]
    u_score = max(0.0, min(1.0, float(uncertainty_score)))
    eye_code, eye_full, eye_plain = _normalize_eye(eye_side)
    grade_desc = ICDR_CLINICAL_NAMES[grade]
    lesion_phrase = _format_lesion_phrase(lesion_summary)

    # 1. Clinical Impression (Doctor-facing, single consistent plain-English certainty statement)
    if len(pred_set) > 1:
        set_labels = ", ".join(f"Grade {g}" for g in pred_set)
        set_brackets = f"[{', '.join(str(g) for g in pred_set)}]"
        impression_parts = [
            f"{eye_full}: Borderline features between {set_labels} {set_brackets} "
            f"(AI suggested ICDR Grade {grade} — {grade_desc}); clinician verification recommended.",
        ]
    else:
        impression_parts = [
            f"{eye_full}: AI screens as ICDR Grade {grade} ({grade_desc}) with high single-grade certainty.",
        ]
        if needs_doctor_review:
            impression_parts.append("Flagged for specialist clinical verification.")

    if lesion_phrase:
        impression_parts.append(lesion_phrase)
    clinical_impression = " ".join(impression_parts)

    # 2. Patient Explanation (Simple, non-alarmist language)
    if needs_doctor_review and grade < 2:
        patient_explanation = (
            f"Your {eye_plain} retinal photo showed mild or borderline features that our AI system prefers "
            "an eye specialist to confirm personally. This is a standard safety check to keep your screening accurate."
        )
    elif grade == 0:
        patient_explanation = (
            f"Your {eye_plain} retinal scan looks clear with no significant signs of diabetic eye disease detected."
        )
    elif grade == 1:
        patient_explanation = (
            f"Your {eye_plain} scan shows very early, mild retinal changes. Your vision is not immediately "
            "at risk, and routine blood sugar and eye monitoring help keep your retina healthy."
        )
    elif grade == 2:
        patient_explanation = (
            f"Your {eye_plain} retinal scan shows moderate blood vessel changes related to diabetes. "
            "Having an eye specialist examine your retina soon is the best way to protect your vision."
        )
    elif grade == 3:
        patient_explanation = (
            f"Your {eye_plain} scan shows more pronounced diabetic retinal changes that need prompt care "
            "from an eye specialist so appropriate treatment can protect your sight."
        )
    else:
        patient_explanation = (
            f"Your {eye_plain} retinal scan shows advanced diabetic blood vessel changes. Seeing an "
            "ophthalmologist promptly allows timely treatment to help preserve your vision."
        )

    # 3. Recommended Next Step
    if grade == 0 and not needs_doctor_review:
        recommended_next_step = (
            "Continue routine blood glucose, blood pressure, and lipid control, and return for annual retinal screening in 12 months."
        )
    elif grade == 1 and not needs_doctor_review:
        recommended_next_step = (
            "Maintain steady glycemic and blood pressure management and schedule a repeat routine retinal screening in 6 to 9 months."
        )
    elif grade < 2 and needs_doctor_review:
        recommended_next_step = (
            "Refer to a reviewing ophthalmologist for clinical confirmation due to borderline features across Grades "
            f"[{', '.join(str(g) for g in pred_set)}]."
        )
    elif grade == 2:
        recommended_next_step = (
            "Schedule an ophthalmologist referral within 4 to 6 weeks for dilated fundus examination and macular OCT evaluation."
        )
    elif grade == 3:
        recommended_next_step = (
            "Arrange an urgent ophthalmologist / retina specialist referral within 1 to 2 weeks for dilated clinical assessment."
        )
    else:
        recommended_next_step = (
            "Urgent vitreoretinal evaluation / OCT / Anti-VEGF or Laser within 48 to 72 hours."
        )

    return {
        "clinical_impression": clinical_impression,
        "patient_explanation": patient_explanation,
        "recommended_next_step": recommended_next_step,
        "source": "template_fallback",
    }


def _extract_valid_summary_json(raw_text: str) -> Optional[Dict[str, str]]:
    """Extracts and validates the required 3-key JSON object from LLM text output."""
    if not raw_text or not isinstance(raw_text, str):
        return None
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)

    parsed: Any = None
    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
        if not match:
            return None
        try:
            parsed = json.loads(match.group(0))
        except json.JSONDecodeError:
            return None

    if not isinstance(parsed, dict):
        return None

    out: Dict[str, str] = {}
    for key in REQUIRED_SUMMARY_KEYS:
        val = parsed.get(key)
        if not isinstance(val, str) or not val.strip():
            return None
        out[key] = val.strip()
    out["source"] = "local_llm"
    return out


def _build_structured_user_prompt(
    predicted_grade: int,
    prediction_set: Sequence[int],
    uncertainty_score: float,
    needs_doctor_review: bool,
    eye_side: str,
    lesion_summary: Optional[Dict[str, Any]],
) -> str:
    eye_code, eye_full, _ = _normalize_eye(eye_side)
    vision_payload: Dict[str, Any] = {
        "eye_side": eye_code,
        "eye_label": eye_full,
        "predicted_grade": int(predicted_grade),
        "grade_label": ICDR_CLINICAL_NAMES.get(int(predicted_grade), "Unknown"),
        "prediction_set": [int(g) for g in prediction_set],
        "uncertainty_score": round(float(uncertainty_score), 4),
        "needs_doctor_review": bool(needs_doctor_review),
    }
    if lesion_summary is not None:
        vision_payload["lesion_summary"] = {
            "microaneurysms_detected": bool(int(lesion_summary.get("microaneurysms", lesion_summary.get("microaneurysm_count", 0)) or 0) > 0),
            "hemorrhages_detected": bool(int(lesion_summary.get("hemorrhages", lesion_summary.get("hemorrhage_count", 0)) or 0) > 0),
            "hard_exudates_detected": bool(int(lesion_summary.get("hard_exudates", lesion_summary.get("hard_exudate_count", 0)) or 0) > 0),
            "soft_exudates_detected": bool(int(lesion_summary.get("soft_exudates", lesion_summary.get("soft_exudate_count", 0)) or 0) > 0),
        }

    return (
        "Generate the grounded 3-key JSON clinical summary strictly from these vision outputs "
        "(refer to lesion findings qualitatively without repeating raw pixel/candidate counts):\n"
        + json.dumps(vision_payload, indent=2)
    )


def generate_clinical_summary(
    predicted_grade: int,
    prediction_set: Sequence[int],
    uncertainty_score: float,
    needs_doctor_review: bool,
    eye_side: str,
    lesion_summary: Optional[Dict[str, Any]] = None,
) -> Dict[str, str]:
    """
    Generates a grounded 3-field clinical report summary strictly from structured vision outputs.
    Calls local open-weights LLM (MedGemma 2 E4B via Ollama or OpenAI-compatible local API)
    when LOCAL_LLM_ENABLED=true, with instant deterministic template fallback on timeout/error.
    """
    cfg = get_local_llm_config()
    if not cfg["enabled"]:
        return build_template_clinical_summary(
            predicted_grade=predicted_grade,
            prediction_set=prediction_set,
            uncertainty_score=uncertainty_score,
            needs_doctor_review=needs_doctor_review,
            eye_side=eye_side,
            lesion_summary=lesion_summary,
        )

    user_prompt = _build_structured_user_prompt(
        predicted_grade=predicted_grade,
        prediction_set=prediction_set,
        uncertainty_score=uncertainty_score,
        needs_doctor_review=needs_doctor_review,
        eye_side=eye_side,
        lesion_summary=lesion_summary,
    )

    url = cfg["url"]
    is_openai_compat = url.rstrip("/").endswith("/chat/completions")
    is_ollama_chat = url.rstrip("/").endswith("/api/chat")

    if is_openai_compat:
        request_body: Dict[str, Any] = {
            "model": cfg["model"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.1,
            "response_format": {"type": "json_object"},
        }
    elif is_ollama_chat:
        request_body = {
            "model": cfg["model"],
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": user_prompt},
            ],
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.1},
        }
    else:
        request_body = {
            "model": cfg["model"],
            "system": SYSTEM_PROMPT,
            "prompt": user_prompt,
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.1},
        }

    try:
        with httpx.Client(timeout=float(cfg["timeout_sec"])) as client:
            resp = client.post(url, json=request_body)
            resp.raise_for_status()
            payload = resp.json()

        raw_content: Any = None
        if isinstance(payload, dict):
            if "response" in payload:
                raw_content = payload.get("response")
            elif isinstance(payload.get("message"), dict):
                raw_content = payload["message"].get("content")
            elif isinstance(payload.get("choices"), list) and payload["choices"]:
                msg = payload["choices"][0].get("message") or {}
                raw_content = msg.get("content") or payload["choices"][0].get("text")

        extracted = (
            _extract_valid_summary_json(raw_content)
            if isinstance(raw_content, str)
            else _extract_valid_summary_json(json.dumps(raw_content)) if isinstance(raw_content, dict) else None
        )
        if extracted is not None:
            return extracted
    except Exception:
        pass

    return build_template_clinical_summary(
        predicted_grade=predicted_grade,
        prediction_set=prediction_set,
        uncertainty_score=uncertainty_score,
        needs_doctor_review=needs_doctor_review,
        eye_side=eye_side,
        lesion_summary=lesion_summary,
    )


def parse_stored_clinical_summary(raw_summary: Optional[str]) -> Optional[Dict[str, str]]:
    """Parses JSON clinical summary persisted in retinal_scans.llm_clinical_summary if valid."""
    if not raw_summary or not isinstance(raw_summary, str):
        return None
    try:
        data = json.loads(raw_summary)
        if isinstance(data, dict) and all(k in data for k in REQUIRED_SUMMARY_KEYS):
            return {
                "clinical_impression": str(data["clinical_impression"]),
                "patient_explanation": str(data["patient_explanation"]),
                "recommended_next_step": str(data["recommended_next_step"]),
                "source": str(data.get("source") or "template_fallback"),
            }
    except Exception:
        pass
    return None
