"""
Doctor digital signature validation, PNG base64 sanitization,
and fallback calligraphic signature PNG generation for NETRA X clinic PDFs.
"""

import base64
import io
from typing import Optional
from PIL import Image, ImageDraw, ImageFont

MAX_SIGNATURE_BYTES = 2 * 1024 * 1024  # 2 MB safety limit


def validate_signature_data_uri(raw_data: str) -> str:
    """
    Validates a client-submitted signature image data URI (`data:image/...;base64,...`),
    normalizes it to a cropped/valid transparent PNG `data:image/png;base64,...` URI.
    Raises ValueError on malformed or oversized payloads.
    """
    text = (raw_data or "").strip()
    if not text or ";base64," not in text or not text.startswith("data:image/"):
        raise ValueError("Signature must be a valid base64 PNG/image data URI.")

    _, b64_part = text.split(";base64,", 1)
    try:
        decoded = base64.b64decode(b64_part, validate=True)
    except Exception as exc:
        raise ValueError("Invalid base64 encoding in signature payload.") from exc

    if len(decoded) > MAX_SIGNATURE_BYTES:
        raise ValueError("Signature image exceeds maximum allowed size (2 MB).")

    try:
        with Image.open(io.BytesIO(decoded)) as img:
            rgba = img.convert("RGBA")
            # Ensure image dimensions are bounded sensibly for PDF embedding
            max_w, max_h = 800, 320
            if rgba.width > max_w or rgba.height > max_h:
                rgba.thumbnail((max_w, max_h), Image.Resampling.LANCZOS)
            out_buf = io.BytesIO()
            rgba.save(out_buf, format="PNG")
            encoded = base64.b64encode(out_buf.getvalue()).decode("ascii")
            return f"data:image/png;base64,{encoded}"
    except Exception as exc:
        raise ValueError("Uploaded signature could not be decoded as a valid image.") from exc


def decode_signature_bytes(signature_data: Optional[str]) -> Optional[bytes]:
    """Extracts raw image bytes from a stored `data:image/...;base64,...` URI."""
    if not signature_data or ";base64," not in str(signature_data):
        return None
    try:
        _, b64_part = str(signature_data).strip().split(";base64,", 1)
        return base64.b64decode(b64_part)
    except Exception:
        return None


def generate_fallback_signature_data_uri(doctor_name: Optional[str]) -> str:
    """
    Generates a clean dark-ink calligraphic-style transparent PNG signature
    for clinicians who verify a scan before drawing/uploading a custom signature.
    """
    clean_name = (doctor_name or "Verified Ophthalmologist").strip()
    if clean_name and not clean_name.lower().startswith("dr"):
        display_text = f"Dr. {clean_name}"
    else:
        display_text = clean_name or "Dr. Clinician"

    width, height = 420, 110
    canvas_img = Image.new("RGBA", (width, height), (255, 255, 255, 0))
    draw = ImageDraw.Draw(canvas_img)

    font = None
    font_candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf",
        "C:/Windows/Fonts/seguiemj.ttf",
        "C:/Windows/Fonts/georgiai.ttf",
        "C:/Windows/Fonts/timesi.ttf",
    ]
    for fp in font_candidates:
        try:
            font = ImageFont.truetype(fp, 30)
            break
        except Exception:
            continue
    if font is None:
        font = ImageFont.load_default()

    ink_color = (15, 38, 72, 245)  # Clinical deep navy ink
    draw.text((20, 26), display_text, fill=ink_color, font=font)

    # Graceful signature underline flourish
    draw.line([(16, 74), (width - 28, 66)], fill=(13, 148, 136, 220), width=3)
    draw.line([(28, 82), (int(width * 0.62), 77)], fill=(15, 38, 72, 175), width=2)

    buf = io.BytesIO()
    canvas_img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"

