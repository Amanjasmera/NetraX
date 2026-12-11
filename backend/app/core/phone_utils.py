"""
Clinical E.164 phone normalization, WhatsApp digit formatting,
and HMAC-signed public clinic report token helpers for NETRA X.
"""

import hashlib
import hmac
import re
from typing import Optional

from app.core.auth import SECRET_KEY


def normalize_e164_phone(
    raw_phone: Optional[str],
    default_country_code: str = "+91",
) -> Optional[str]:
    """
    Normalizes phone inputs into strict E.164 format (e.g. '+919876543210').
    - Strips spaces, hyphens, parentheses, and dots.
    - Converts 10-digit Indian numbers ('9876543210' or '09876543210') to '+919876543210'.
    - Normalizes '+91 98765-43210' and '919876543210' to '+919876543210'.
    - Preserves non-Indian international numbers with leading '+'.
    """
    if raw_phone is None:
        return None
    text = str(raw_phone).strip()
    if not text:
        return None

    has_plus = text.startswith("+")
    digits = re.sub(r"\D+", "", text)
    if not digits:
        return None

    cc_digits = re.sub(r"\D+", "", default_country_code or "+91") or "91"

    if has_plus:
        # Clean accidental leading trunk 0 after country code 91 (e.g. +9109876543210)
        if digits.startswith("910") and len(digits) == 13 and digits[3] in "6789":
            digits = "91" + digits[3:]
        return f"+{digits}"

    if len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]
    elif digits.startswith("00") and len(digits) > 4:
        return f"+{digits[2:]}"

    if len(digits) == 10:
        return f"+{cc_digits}{digits}"

    if len(digits) == 12 and digits.startswith("91") and digits[2] in "6789":
        return f"+{digits}"

    return f"+{digits}"


def to_whatsapp_digits(
    raw_phone: Optional[str],
    default_country_code: str = "+91",
) -> str:
    """
    Formats a phone number for `https://wa.me/<digits>` links:
    normalizes into E.164 first, then strips leading '+' -> '919876543210'.
    """
    e164 = normalize_e164_phone(raw_phone, default_country_code=default_country_code)
    if not e164:
        return ""
    return re.sub(r"\D+", "", e164)


def format_display_phone(
    raw_phone: Optional[str],
    default_country_code: str = "+91",
) -> str:
    """Formats normalized phone cleanly for clinical display (e.g. '+91 98765 43210')."""
    e164 = normalize_e164_phone(raw_phone, default_country_code=default_country_code)
    if not e164:
        return ""
    if e164.startswith("+91") and len(e164) == 13:
        return f"+91 {e164[3:8]} {e164[8:]}"
    return e164


def create_public_report_token(visit_id: int) -> str:
    """Generates a deterministic HMAC-SHA256 hex token binding a visit_id to SECRET_KEY."""
    msg = f"netrax-public-report:{int(visit_id)}".encode("utf-8")
    return hmac.new(SECRET_KEY.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def verify_public_report_token(visit_id: int, token: Optional[str]) -> bool:
    """Constant-time verification of an HMAC-signed public report token."""
    if not token or not isinstance(token, str):
        return False
    expected = create_public_report_token(visit_id)
    return hmac.compare_digest(expected, token.strip())

