import base64
import io
import os
from pathlib import Path
from datetime import datetime
from typing import Optional, Dict, Any, Union, Iterable
from xml.sax.saxutils import escape

from reportlab.lib.pagesizes import letter
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image, KeepTogether, HRFlowable, Flowable
)

from app.config import REPORT_DIR, UPLOAD_DIR, DATA_DIR, BASE_DIR
from app.core.signature_utils import decode_signature_bytes, generate_fallback_signature_data_uri
from app.core.triage import get_triage_info, get_iqa_rejection_triage


class _DoctorSignatureSignOffFlowable(Flowable):
    """
    Renders Page 2 Doctor Signature PNG (decoded via ImageReader(io.BytesIO(...)))
    directly above the `Signature:` line alongside a vector verification stamp.
    """

    def __init__(
        self,
        doctor_name: str,
        doctor_license: str,
        verified_timestamp: str,
        clinic_date: str,
        is_signed: bool,
        signature_png_bytes: Optional[bytes] = None,
        width: float = 548.0,
        height: float = 92.0,
    ):
        super().__init__()
        self.doctor_name = str(doctor_name or "Clinician")
        self.doctor_license = str(doctor_license or "MCI-VERIFIED")
        self.verified_timestamp = str(verified_timestamp or "Pending")
        self.clinic_date = str(clinic_date or "")
        self.is_signed = bool(is_signed)
        self.signature_png_bytes = signature_png_bytes
        self.width = float(width)
        self.height = float(height)

    def wrap(self, availWidth, availHeight):
        return (self.width, self.height)

    def draw(self):
        c = self.canv
        c.saveState()

        # Left Panel: Signature Image + Baseline + Doctor Caption
        left_w = 330.0
        h = self.height
        c.setFillColor(colors.HexColor("#F8FAFC"))
        c.setStrokeColor(colors.HexColor("#0D9488") if self.is_signed else colors.HexColor("#CBD5E1"))
        c.setLineWidth(0.75)
        c.roundRect(0, 0, left_w, h, 4, stroke=1, fill=1)

        c.setFillColor(colors.HexColor("#475569"))
        c.setFont("Helvetica-Bold", 7.5)
        c.drawString(12, h - 13, "Authorized Clinician Signature:")

        if self.signature_png_bytes:
            try:
                img_reader = ImageReader(io.BytesIO(self.signature_png_bytes))
                c.drawImage(
                    img_reader,
                    14,
                    26,
                    width=175,
                    height=44,
                    mask="auto",
                    preserveAspectRatio=True,
                    anchor="sw",
                )
            except Exception:
                pass

        c.setStrokeColor(colors.HexColor("#64748B"))
        c.setLineWidth(0.7)
        c.line(12, 24, left_w - 14, 24)

        c.setFillColor(colors.HexColor("#0F172A"))
        c.setFont("Helvetica-Bold", 7.5)
        c.drawString(12, 11, "Clinician Name:")
        c.setFont("Helvetica", 7.5)
        c.drawString(80, 11, self.doctor_name[:30])
        if self.clinic_date:
            c.drawRightString(left_w - 12, 11, f"Date: {self.clinic_date}")

        # Right Panel: Clean Vector Verification Stamp
        stamp_x = 340.0
        stamp_w = self.width - stamp_x
        accent = colors.HexColor("#059669") if self.is_signed else colors.HexColor("#D97706")
        bg_tint = colors.HexColor("#ECFDF5") if self.is_signed else colors.HexColor("#FFFBEB")

        c.setFillColor(bg_tint)
        c.setStrokeColor(accent)
        c.setLineWidth(1.3)
        c.roundRect(stamp_x, 0, stamp_w, h, 5, stroke=1, fill=1)

        c.setLineWidth(0.5)
        c.roundRect(stamp_x + 3.5, 3.5, stamp_w - 7.0, h - 7.0, 3.5, stroke=1, fill=0)

        # Vector checkmark badge icon
        cx = stamp_x + 20.0
        cy = h - 21.0
        c.setFillColor(accent)
        c.circle(cx, cy, 8.5, stroke=0, fill=1)
        c.setStrokeColor(colors.white)
        c.setLineWidth(1.6)
        c.line(cx - 4.0, cy - 0.5, cx - 1.2, cy - 3.4)
        c.line(cx - 1.2, cy - 3.4, cx + 4.4, cy + 3.2)

        c.setFillColor(accent)
        c.setFont("Helvetica-Bold", 9.0)
        c.drawString(stamp_x + 34, h - 24.5, "VERIFIED & SIGNED" if self.is_signed else "PENDING VERIFICATION")

        c.setFillColor(colors.HexColor("#0F172A"))
        c.setFont("Helvetica-Bold", 7.5)
        c.drawString(stamp_x + 12, h - 43, f"Doctor: {self.doctor_name[:30]}")
        c.setFont("Helvetica", 7.3)
        c.setFillColor(colors.HexColor("#334155"))
        c.drawString(stamp_x + 12, h - 56, f"License / MCI ID: {self.doctor_license[:26]}")
        c.drawString(stamp_x + 12, h - 69, f"Timestamp: {self.verified_timestamp[:28]}")
        c.setFont("Helvetica-Oblique", 6.5)
        c.setFillColor(colors.HexColor("#64748B"))
        c.drawString(stamp_x + 12, h - 81, "NETRA X Tele-Ophthalmology Digital Audit")

        c.restoreState()


def _format_pdf_text(text: Any) -> str:
    """Safely escapes XML characters and converts newlines to ReportLab <br/> line breaks."""
    raw = str(text or "").replace("\r\n", "\n").strip()
    if not raw:
        return ""
    return "<br/>".join(escape(line) for line in raw.split("\n"))


class PDFReportGenerator:
    """
    Medical-grade English Clinical PDF Screening Report Generator.
    Pulls structured patient, scan, conformal, clinical summary, and verification data
    directly from PostgreSQL / SQLite or a screening dictionary.
    """

    @staticmethod
    def _resolve_image_source(candidate: Any) -> Optional[Union[str, io.BytesIO]]:
        """
        Resolves image candidates across local filesystem paths, Docker container paths,
        API file URLs (/api/v1/files/<name>), raw bytes/BytesIO buffers, or base64 data URIs.
        """
        if candidate is None or candidate == "":
            return None

        if isinstance(candidate, io.BytesIO):
            candidate.seek(0)
            return candidate

        if isinstance(candidate, (bytes, bytearray)):
            return io.BytesIO(bytes(candidate))

        cand_str = str(candidate).strip()
        if not cand_str:
            return None

        # 1. Base64 data URI support (e.g. data:image/jpeg;base64,...)
        if cand_str.startswith("data:image/") and ";base64," in cand_str:
            try:
                b64_payload = cand_str.split(";base64,", 1)[1]
                return io.BytesIO(base64.b64decode(b64_payload))
            except Exception:
                return None

        # Strip query params / fragments if candidate came from a URL
        clean_ref = cand_str.split("?", 1)[0].split("#", 1)[0].strip()

        # 2. Direct path check on current host
        direct_path = Path(clean_ref)
        if direct_path.exists() and direct_path.is_file():
            return str(direct_path)

        # 3. Relative paths or cross-OS/Docker paths -> check UPLOAD_DIR, DATA_DIR, BASE_DIR
        normalized_rel = clean_ref.replace("\\", "/").lstrip("/")
        filename = Path(normalized_rel).name
        candidate_paths = [
            UPLOAD_DIR / filename,
            DATA_DIR / filename,
            BASE_DIR / normalized_rel,
            BASE_DIR / "uploads" / filename,
        ]
        for path_opt in candidate_paths:
            if filename and path_opt.exists() and path_opt.is_file():
                return str(path_opt)

        return None

    @classmethod
    def generate_report(
        cls,
        screening_data_or_id: Union[dict, str],
        output_filename: Optional[str] = None,
        db=None
    ) -> str:
        """
        Generates clinical PDF report.
        If screening_data_or_id is a string ID and db is provided (or if db is passed),
        it pulls structured data directly from the SQLite database.
        """
        # 1. Resolve structured data
        if isinstance(screening_data_or_id, (str, int)):
            screening_id = str(screening_data_or_id)
            if db is not None:
                from app.services.screening_service import ScreeningService
                screening_data = ScreeningService.get_screening_dict(db, screening_id)
                if not screening_data:
                    raise ValueError(f"Screening record {screening_id} not found in database.")
            else:
                from app.database import SessionLocal
                from app.services.screening_service import ScreeningService
                local_db = SessionLocal()
                try:
                    screening_data = ScreeningService.get_screening_dict(local_db, screening_id)
                    if not screening_data:
                        raise ValueError(f"Screening record {screening_id} not found in database.")
                finally:
                    local_db.close()
        else:
            screening_data = screening_data_or_id
            screening_id = screening_data.get("id", "SCREENING-001")

        if output_filename is None:
            output_filename = f"RetinaVision_Report_{screening_id}.pdf"

        pdf_path = REPORT_DIR / output_filename

        doc = SimpleDocTemplate(
            str(pdf_path),
            pagesize=letter,
            rightMargin=32,
            leftMargin=32,
            topMargin=32,
            bottomMargin=32
        )

        styles = getSampleStyleSheet()

        title_style = ParagraphStyle(
            "DocTitle",
            parent=styles["Heading1"],
            fontSize=17,
            leading=21,
            textColor=colors.HexColor("#0D9488"),
            fontName="Helvetica-Bold",
            alignment=0
        )

        subtitle_style = ParagraphStyle(
            "DocSubTitle",
            parent=styles["Normal"],
            fontSize=8.5,
            leading=12,
            textColor=colors.HexColor("#475569"),
            fontName="Helvetica"
        )

        section_heading = ParagraphStyle(
            "SectionHeading",
            parent=styles["Heading2"],
            fontSize=10.5,
            leading=14,
            textColor=colors.HexColor("#0F172A"),
            fontName="Helvetica-Bold",
            spaceAfter=4
        )

        body_style = ParagraphStyle(
            "Body",
            parent=styles["Normal"],
            fontSize=8,
            leading=11.5,
            textColor=colors.HexColor("#1E293B"),
            fontName="Helvetica",
            wordWrap="LTR",
        )

        summary_label_style = ParagraphStyle(
            "SummaryLabel",
            parent=styles["Normal"],
            fontSize=8,
            leading=11.5,
            textColor=colors.HexColor("#0F172A"),
            fontName="Helvetica-Bold",
            wordWrap="LTR",
            spaceBefore=0,
            spaceAfter=0,
        )

        summary_body_style = ParagraphStyle(
            "SummaryBody",
            parent=styles["Normal"],
            fontSize=8,
            leading=11.5,
            textColor=colors.HexColor("#1E293B"),
            fontName="Helvetica",
            wordWrap="LTR",
            spaceBefore=0,
            spaceAfter=0,
        )

        bold_style = ParagraphStyle(
            "BodyBold",
            parent=body_style,
            fontName="Helvetica-Bold"
        )

        disclaimer_style = ParagraphStyle(
            "Disclaimer",
            parent=styles["Normal"],
            fontSize=7,
            leading=9.5,
            textColor=colors.HexColor("#64748B"),
            fontName="Helvetica-Oblique",
            alignment=1
        )

        elements = []

        # =====================================================================
        # 1. HEADER BANNER & IDENTIFIERS (NETRA X Retina Clinic)
        # =====================================================================
        raw_created = screening_data.get("created_at")
        visit_date_str = datetime.utcnow().strftime("%d %b %Y")
        if raw_created:
            try:
                visit_date_str = datetime.fromisoformat(str(raw_created).replace("Z", "")).strftime("%d %b %Y")
            except Exception:
                visit_date_str = str(raw_created)[:10]

        header_table = Table([
            [
                Paragraph("<b>NETRA X Retina Clinic</b>", title_style),
                Paragraph(
                    f"<b>Screening ID:</b> {escape(screening_id[:16])}<br/>"
                    f"<b>Visit Date:</b> {escape(visit_date_str)}",
                    subtitle_style,
                ),
            ],
            [
                Paragraph("Diabetic Retinopathy Tele-Ophthalmology &amp; Clinical Decision Support", subtitle_style),
                Paragraph(f"<b>Generated:</b> {datetime.utcnow().strftime('%Y-%m-%d %H:%M UTC')}", subtitle_style),
            ],
        ], colWidths=[353, 195])
        header_table.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('ALIGN', (1, 0), (1, -1), 'RIGHT'),
        ]))
        elements.append(header_table)
        elements.append(Spacer(1, 6))
        elements.append(HRFlowable(width="100%", thickness=1.5, color=colors.HexColor("#0D9488"), spaceAfter=8))

        # =====================================================================
        # 2. PATIENT DEMOGRAPHICS & CLINICAL CONTEXT (Pulled Live from PostgreSQL)
        # =====================================================================
        patient = screening_data.get("patient") or {}
        iqa = screening_data.get("iqa") or {}
        raw_iqa_passed = bool(iqa.get("passed", screening_data.get("iqa_passed", False)))
        quality_status = str(
            screening_data.get("quality_status")
            or iqa.get("status")
            or ("PASS" if raw_iqa_passed else "RETAKE_BLUR")
        ).upper()
        quality_score = screening_data.get("quality_score")
        if quality_score is None:
            quality_score = iqa.get("score")
        is_retake_required = (not raw_iqa_passed) or (quality_status != "PASS")
        iqa_passed = not is_retake_required

        visit_id_val = screening_data.get("visit_id")
        visit_scans_rows = []
        next_followup_val = screening_data.get("next_followup_date")
        if db is not None and visit_id_val:
            try:
                from app.models import Visit, RetinalScan, Patient as PatientORM
                visit_obj = db.query(Visit).filter(Visit.id == int(visit_id_val)).first()
                if visit_obj:
                    if visit_obj.next_followup_date:
                        next_followup_val = visit_obj.next_followup_date.isoformat()
                    if visit_obj.patient:
                        p_orm = visit_obj.patient
                        patient = {
                            **patient,
                            "patient_code": p_orm.patient_code,
                            "full_name": p_orm.full_name,
                            "age": p_orm.age,
                            "gender": p_orm.gender,
                            "phone": p_orm.phone,
                            "address_or_village": p_orm.address_or_village,
                            "diabetes_years": p_orm.diabetes_years,
                            "blood_sugar": p_orm.blood_sugar,
                            "blood_pressure": p_orm.blood_pressure,
                            "has_hypertension": p_orm.has_hypertension,
                            "eye_symptoms": p_orm.eye_symptoms,
                            "prior_eye_treatment": p_orm.prior_eye_treatment,
                            "diabetes_history": p_orm.diabetes_history,
                        }
                    visit_scans_rows = sorted(
                        visit_obj.retinal_scans or [],
                        key=lambda sc: (0 if sc.eye_side == "OD" else 1, sc.id),
                    )
            except Exception as db_pull_err:
                print(f"PDF report DB context notice: {db_pull_err}")

        patient_code_txt = patient.get("patient_code") or "N/A"
        phone_txt = patient.get("phone") or screening_data.get("patient_phone") or "Not provided"
        village_txt = patient.get("address_or_village") or "Not specified"
        diab_yrs_txt = f"{patient['diabetes_years']} yrs" if patient.get("diabetes_years") is not None else (patient.get("diabetes_history") or "Not specified")
        vitals_parts = []
        if patient.get("blood_sugar"):
            vitals_parts.append(f"Sugar: {patient['blood_sugar']}")
        if patient.get("blood_pressure"):
            vitals_parts.append(f"BP: {patient['blood_pressure']}")
        if patient.get("has_hypertension"):
            vitals_parts.append("HTN: Yes")
        vitals_txt = " | ".join(vitals_parts) if vitals_parts else "Not recorded"

        quality_gate_label = (
            f"PASSED ({escape(quality_status)}"
            + (f", Score: {float(quality_score):.2f}" if quality_score is not None else "")
            + ")"
            if iqa_passed
            else f"<font color='#B45309'><b>Retake Required ({escape(quality_status)})</b></font>"
            + (f" (Score: {float(quality_score):.2f})" if quality_score is not None else "")
        )

        patient_data = [
            [
                Paragraph(f"<b>Patient Code:</b> {patient_code_txt}", body_style),
                Paragraph(f"<b>Patient Name:</b> {patient.get('full_name', 'Anonymous')}", body_style),
                Paragraph(f"<b>Age / Sex:</b> {patient.get('age', 'N/A')} yrs / {patient.get('gender', 'N/A')}", body_style)
            ],
            [
                Paragraph(f"<b>Phone:</b> {phone_txt}", body_style),
                Paragraph(f"<b>Village / Address:</b> {village_txt}", body_style),
                Paragraph(f"<b>Eye Evaluated:</b> {screening_data.get('eye_side', 'RIGHT')}", body_style)
            ],
            [
                Paragraph(f"<b>Diabetes History:</b> {diab_yrs_txt}", body_style),
                Paragraph(f"<b>Vitals:</b> {vitals_txt}", body_style),
                Paragraph(f"<b>IQA Gate:</b> {quality_gate_label}", body_style)
            ]
        ]
        patient_table = Table(patient_data, colWidths=[175, 193, 180])
        patient_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#F8FAFC")),
            ('BOX', (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
            ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('LEFTPADDING', (0, 0), (-1, -1), 6),
            ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ]))
        elements.append(patient_table)
        elements.append(Spacer(1, 8))

        pred = screening_data.get("prediction") or {}

        # Resolve clinical triage metadata
        if not iqa_passed:
            triage = get_iqa_rejection_triage(
                error_codes=iqa.get("error_codes", []),
                feedback=iqa.get("feedback", ""),
                recapture_instructions=iqa.get("recapture_instructions", "")
            )
            triage["grade_code"] = f"Retake Required ({quality_status})"
            reason_txt = str(iqa.get("reason") or iqa.get("feedback") or triage.get("clinical_findings_en") or "Image failed quality gate.")
            recapture_txt = str(iqa.get("recapture_instructions") or triage.get("action_en") or "Please recapture a clear, well-lit retinal photograph.")
            triage["clinical_findings_en"] = reason_txt
            triage["action_en"] = recapture_txt
        else:
            grade = screening_data.get("predicted_grade")
            if grade is None:
                grade = pred.get("predicted_grade", 0)
            triage = get_triage_info(grade)

        # Resolve Conformal Prediction & Grounded Clinical Summary metadata (PASS scans only)
        prediction_set = []
        conformal_set_str = "N/A"
        uncertainty_val = float(screening_data.get("uncertainty_score") or pred.get("uncertainty_score") or pred.get("entropy") or 0.0)
        needs_review_flag = False
        clinical_summary_data = None
        if iqa_passed:
            primary_g = screening_data.get("predicted_grade")
            if primary_g is None:
                primary_g = pred.get("predicted_grade", 0)
            raw_set = screening_data.get("prediction_set")
            if raw_set is None:
                raw_set = pred.get("prediction_set")
            if isinstance(raw_set, (list, tuple)) and len(raw_set) > 0:
                prediction_set = [int(g) for g in raw_set]
            elif primary_g is not None:
                prediction_set = [int(primary_g)]
            conformal_set_str = "{" + ", ".join(f"Grade {g}" for g in prediction_set) + "}" if prediction_set else "{}"
            needs_review_flag = bool(
                screening_data.get("needs_doctor_review")
                if screening_data.get("needs_doctor_review") is not None
                else pred.get(
                    "needs_doctor_review",
                    screening_data.get("requires_manual_doctor_review", pred.get("requires_manual_doctor_review", len(prediction_set) > 1)),
                )
            )

            clinical_summary_data = screening_data.get("clinical_summary")
            if not clinical_summary_data and screening_data.get("llm_clinical_summary"):
                try:
                    from app.ml.clinical_llm import parse_stored_clinical_summary
                    clinical_summary_data = parse_stored_clinical_summary(screening_data.get("llm_clinical_summary"))
                except Exception:
                    clinical_summary_data = None

        # =====================================================================
        # 4. SYSTEMIC RISK STRATIFICATION & NEXT SCREENING INTERVAL
        # =====================================================================
        urgency_colors = {
            "ROUTINE": colors.HexColor("#10B981"),
            "NON_URGENT": colors.HexColor("#F59E0B"),
            "URGENT": colors.HexColor("#EA580C"),
            "CRITICAL": colors.HexColor("#DC2626"),
            "RETAKE": colors.HexColor("#64748B")
        }
        urgency_key = screening_data.get("referral_urgency", triage["urgency"])
        urgency_color = urgency_colors.get(urgency_key, colors.HexColor("#0D9488"))

        triage_box = [
            [
                Paragraph(f"<font color='white'><b>CLINICAL TRIAGE: {escape(str(triage['grade_code']))} - {escape(str(triage['title_en']).upper())}</b></font>", ParagraphStyle("BadgeT", parent=bold_style, textColor=colors.white, fontSize=9.5)),
                Paragraph(f"<font color='white'><b>REFERRAL PROTOCOL: {escape(str(triage['urgency_label_en']).upper())}</b></font>", ParagraphStyle("BadgeU", parent=bold_style, textColor=colors.white, alignment=2, fontSize=9))
            ]
        ]
        t_table = Table(triage_box, colWidths=[348, 200])
        t_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), urgency_color),
            ('TOPPADDING', (0, 0), (-1, -1), 4),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
            ('LEFTPADDING', (0, 0), (-1, -1), 6),
            ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ]))
        elements.append(t_table)

        # Risk Stratification & Screening Interval Table
        risk_interval_data = [
            [
                Paragraph("<b>Systemic Risk Stratification:</b>", summary_label_style),
                Paragraph(f"<b>{_format_pdf_text(triage['systemic_risk'])}</b>", summary_body_style)
            ],
            [
                Paragraph("<b>Next Screening Interval:</b>", summary_label_style),
                Paragraph(f"<b>{_format_pdf_text(triage['next_interval'])}</b>", summary_body_style)
            ]
        ]
        risk_table = Table(risk_interval_data, colWidths=[170, 378])
        risk_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#F8FAFC")),
            ('BOX', (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
            ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('TOPPADDING', (0, 0), (-1, -1), 5),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ('LEFTPADDING', (0, 0), (-1, -1), 6),
            ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ]))
        elements.append(risk_table)
        elements.append(Spacer(1, 8))

        # =====================================================================
        # 5. CLINICAL OBSERVATIONS, PROTOCOL & PATIENT INSTRUCTIONS (ENGLISH)
        # =====================================================================
        clinical_obs_en = _format_pdf_text(triage.get("clinical_findings_en", ""))
        action_obs_en = _format_pdf_text(triage.get("action_en", ""))
        patient_exp_en = _format_pdf_text(triage.get("patient_explanation_en", ""))

        obs_label_en = "Quality Gate Findings:" if not iqa_passed else "Clinical Observations:"
        act_label_en = "Recapture Instructions:" if not iqa_passed else "Recommended Clinical Protocol:"

        findings_table = Table([
            [
                Paragraph(f"<b>{obs_label_en}</b>", summary_label_style),
                Paragraph(clinical_obs_en or "N/A", summary_body_style),
            ],
            [
                Paragraph(f"<b>{act_label_en}</b>", summary_label_style),
                Paragraph(action_obs_en or "N/A", summary_body_style),
            ],
            [
                Paragraph("<b>Patient Instructions:</b>", summary_label_style),
                Paragraph(patient_exp_en or "Follow routine retinal screening guidance.", summary_body_style),
            ],
        ], colWidths=[140, 408])
        findings_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#F1F5F9")),
            ('BOX', (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
            ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('TOPPADDING', (0, 0), (-1, -1), 5),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ('LEFTPADDING', (0, 0), (-1, -1), 7),
            ('RIGHTPADDING', (0, 0), (-1, -1), 7),
        ]))
        elements.append(findings_table)
        elements.append(Spacer(1, 8))

        # =====================================================================
        # 6. MULTI-MODAL DIAGNOSTIC IMAGING & LESION MAPS
        # =====================================================================
        lesions_dict = screening_data.get("lesions") or {}
        eye_norm = "OS" if str(screening_data.get("eye_side", "")).upper() in ("LEFT", "OS") else "OD"
        matching_scan = next(
            (sc for sc in visit_scans_rows if str(sc.eye_side).upper() == eye_norm),
            visit_scans_rows[0] if visit_scans_rows else None,
        )

        raw_path = screening_data.get("raw_image_path")
        prep_path = screening_data.get("preprocessed_image_path")
        gradcam_path = pred.get("gradcam_path")
        mask_path = lesions_dict.get("mask_path")

        raw_url = screening_data.get("raw_image_url")
        prep_url = screening_data.get("preprocessed_image_url")
        gradcam_url = pred.get("gradcam_url") or screening_data.get("heatmap_image_url")
        mask_url = lesions_dict.get("mask_url")
        db_orig = matching_scan.original_image_path if matching_scan else None
        db_grad = matching_scan.gradcam_image_path if matching_scan else None

        def safe_image(
            primary_cand: Any,
            fallback_cands: Optional[Iterable[Any]] = None,
            composite_base_cand: Any = None,
        ):
            candidates = [primary_cand, *(fallback_cands or ())]
            for cand in candidates:
                resolved = cls._resolve_image_source(cand)
                if resolved is None:
                    continue
                try:
                    # Composite transparent 4-channel RGBA lesion overlays onto raw fundus so outlines remain crisp on paper
                    if (
                        isinstance(resolved, str)
                        and resolved.lower().endswith(".png")
                        and composite_base_cand is not None
                    ):
                        import cv2
                        import numpy as np

                        overlay_img = cv2.imread(resolved, cv2.IMREAD_UNCHANGED)
                        base_resolved = cls._resolve_image_source(composite_base_cand)
                        if (
                            overlay_img is not None
                            and overlay_img.ndim == 3
                            and overlay_img.shape[2] == 4
                            and isinstance(base_resolved, str)
                        ):
                            base_bgr = cv2.imread(base_resolved, cv2.IMREAD_COLOR)
                            if base_bgr is not None:
                                if overlay_img.shape[:2] != base_bgr.shape[:2]:
                                    overlay_img = cv2.resize(
                                        overlay_img,
                                        (base_bgr.shape[1], base_bgr.shape[0]),
                                        interpolation=cv2.INTER_LINEAR,
                                    )
                                alpha = (overlay_img[:, :, 3:4].astype(np.float32)) / 255.0
                                blended = (
                                    base_bgr.astype(np.float32) * (1.0 - alpha)
                                    + overlay_img[:, :, :3].astype(np.float32) * alpha
                                )
                                ok, enc = cv2.imencode(".png", np.clip(blended, 0, 255).astype(np.uint8))
                                if ok:
                                    return Image(io.BytesIO(enc.tobytes()), width=122, height=122, kind='proportional')

                    return Image(resolved, width=122, height=122, kind='proportional')
                except Exception:
                    continue
            return Paragraph("Scan Image<br/>Pending", body_style)

        if not iqa_passed:
            elements.append(Paragraph("Image Quality Gate Assessment (Retake Required)", section_heading))
            score_str = f"{float(quality_score):.2f}" if quality_score is not None else "N/A"
            retake_table = Table([
                [
                    safe_image(raw_path, [raw_url, db_orig, db_grad]),
                    Paragraph(
                        f"<b>Quality Status:</b> <font color='#B45309'><b>Retake Required ({escape(quality_status)})</b></font><br/>"
                        f"<b>Quality Score:</b> {score_str}<br/>"
                        f"<b>Automated Screening Decision:</b> AI Diabetic Retinopathy grading skipped to prevent unreliable staging.<br/>"
                        f"<b>Failure Reason:</b> {_format_pdf_text(triage.get('clinical_findings_en', 'Sub-optimal fundus clarity'))}<br/>"
                        f"<b>Recapture Instructions:</b> {_format_pdf_text(triage.get('action_en', 'Capture a well-illuminated, focused fundus photo.'))}",
                        summary_body_style
                    )
                ]
            ], colWidths=[140, 408])
            retake_table.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#FFFBEB")),
                ('BOX', (0, 0), (-1, -1), 0.75, colors.HexColor("#F59E0B")),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 6),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                ('LEFTPADDING', (0, 0), (-1, -1), 8),
                ('RIGHTPADDING', (0, 0), (-1, -1), 8),
            ]))
            elements.append(retake_table)
            elements.append(Spacer(1, 8))
        else:
            elements.append(Paragraph("Multi-Modal Diagnostic Imaging & Explainability Maps", section_heading))
            row_images = [
                safe_image(raw_path, [raw_url, db_orig, gradcam_path, db_grad]),
                safe_image(prep_path, [prep_url, raw_path, raw_url, db_orig]),
                safe_image(gradcam_path, [gradcam_url, db_grad, raw_path, raw_url, db_orig]),
                safe_image(
                    mask_path,
                    [mask_url, gradcam_path, gradcam_url, db_grad, raw_path, raw_url],
                    composite_base_cand=(raw_path or raw_url or db_orig),
                )
            ]
            row_labels = [
                Paragraph("<div align='center'><b>1. Raw Fundus Photo</b></div>", body_style),
                Paragraph("<div align='center'><b>2. Ben Graham CLAHE</b></div>", body_style),
                Paragraph("<div align='center'><b>3. Grad-CAM Saliency</b></div>", body_style),
                Paragraph("<div align='center'><b>4. Lesion Mask</b></div>", body_style)
            ]

            img_table = Table([row_images, row_labels], colWidths=[137, 137, 137, 137])
            img_table.setStyle(TableStyle([
                ('ALIGN', (0, 0), (-1, -1), 'CENTER'),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('BOTTOMPADDING', (0, 0), (-1, 0), 2),
                ('TOPPADDING', (0, 1), (-1, 1), 2),
            ]))
            elements.append(img_table)
            elements.append(Spacer(1, 6))

            # =====================================================================
            # 7. LESION CANDIDATES, CONFORMAL PREDICTION & UNCERTAINTY METRICS
            # =====================================================================
            lesions = screening_data.get("lesions") or {}
            probs = pred.get("class_probabilities", {})
            prob_str = " | ".join([f"{k}: {v*100:.1f}%" for k, v in probs.items()]) if probs else "N/A"

            ma_c = lesions.get("microaneurysm_count", lesions.get("microaneurysms", 0))
            he_c = lesions.get("hemorrhage_count", lesions.get("hemorrhages", 0))
            hard_ex_c = lesions.get("hard_exudate_count", lesions.get("hard_exudates", 0))
            soft_ex_c = lesions.get("soft_exudate_count", lesions.get("soft_exudates", 0))

            review_status_html = (
                "<font color='#D97706'><b>YES - DOCTOR REVIEW REQUIRED</b></font>"
                if needs_review_flag
                else "<font color='#059669'><b>NO - HIGH CONFIDENCE</b></font>"
            )

            metrics_table = Table([
                [
                    Paragraph("<b>Suspected Microvascular Biomarkers:</b>", summary_label_style),
                    Paragraph(f"Microaneurysms: <b>{ma_c}</b> | Hemorrhages: <b>{he_c}</b> | Hard Exudates: <b>{hard_ex_c}</b> | Soft Exudates: <b>{soft_ex_c}</b>", summary_body_style)
                ],
                [
                    Paragraph("<b>5-Class ICDR Softmax Distribution:</b>", summary_label_style),
                    Paragraph(prob_str, summary_body_style)
                ],
                [
                    Paragraph("<b>Model Provenance & Active Learning:</b>", summary_label_style),
                    Paragraph(f"{escape(str(pred.get('model_provenance', 'EfficientNet-B0')))} | Dataset Tag: <b>Indore_Hub_v2</b> | Temp: {pred.get('temperature', 1.0):.2f}", summary_body_style)
                ],
                [
                    Paragraph("<b>Split Conformal Uncertainty & Safety Gate:</b>", summary_label_style),
                    Paragraph(
                        f"Conformal Set: <b>{escape(conformal_set_str)}</b> | "
                        f"Uncertainty Score: <b>{uncertainty_val:.3f}</b> | "
                        f"Needs Doctor Review: {review_status_html}",
                        summary_body_style
                    )
                ]
            ], colWidths=[185, 363])
            metrics_table.setStyle(TableStyle([
                ('LINEBELOW', (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
                ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('TOPPADDING', (0, 0), (-1, -1), 3.5),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 3.5),
            ]))
            elements.append(metrics_table)
            elements.append(Spacer(1, 8))

            # =====================================================================
            # 7B. GROUNDED CLINICAL SUMMARY (PASS SCANS)
            # =====================================================================
            if isinstance(clinical_summary_data, dict):
                summary_source = "Local AI" if clinical_summary_data.get("source") == "local_llm" else "Clinical Protocol"
                elements.append(Paragraph(f"Grounded Clinical Summary ({summary_source})", section_heading))
                summary_rows = [
                    [
                        Paragraph("<b>Clinical Impression:</b>", summary_label_style),
                        Paragraph(_format_pdf_text(clinical_summary_data.get("clinical_impression", "")), summary_body_style),
                    ],
                    [
                        Paragraph("<b>Patient Explanation:</b>", summary_label_style),
                        Paragraph(_format_pdf_text(clinical_summary_data.get("patient_explanation", "")), summary_body_style),
                    ],
                    [
                        Paragraph("<b>Recommended Next Step:</b>", summary_label_style),
                        Paragraph(_format_pdf_text(clinical_summary_data.get("recommended_next_step", "")), summary_body_style),
                    ],
                ]
                summary_table = Table(summary_rows, colWidths=[140, 360], hAlign="LEFT")
                summary_table.setStyle(TableStyle([
                    ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#F0FDFA")),
                    ('BOX', (0, 0), (-1, -1), 0.6, colors.HexColor("#5EEAD4")),
                    ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#CCFBF1")),
                    ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                    ('TOPPADDING', (0, 0), (-1, -1), 6),
                    ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
                    ('LEFTPADDING', (0, 0), (-1, -1), 8),
                    ('RIGHTPADDING', (0, 0), (-1, -1), 8),
                ]))
                elements.append(summary_table)
                elements.append(Spacer(1, 8))

        # =====================================================================
        # 8. CLINICIAN TELE-OPHTHALMOLOGY REVIEW & VERIFIED DIGITAL STAMP
        # =====================================================================
        doctor = screening_data.get("doctor_review")
        doc_name = screening_data.get("reviewed_by_doctor_name") or (doctor.get("doctor_name") if doctor else None) or "Awaiting Clinician Review"
        doc_license = screening_data.get("doctor_license") or (doctor.get("doctor_license") if doctor else None) or "MCI-CLINICAL"
        doc_signature_data = screening_data.get("doctor_signature_data")

        if db is not None and not doc_signature_data:
            try:
                from app.models import User as UserORM
                doc_user = None
                verified_scan_with_doc = next((sc for sc in visit_scans_rows if sc.doctor_id), None)
                if verified_scan_with_doc and verified_scan_with_doc.doctor:
                    doc_user = verified_scan_with_doc.doctor
                elif screening_data.get("reviewed_by_doctor_id"):
                    doc_user = db.query(UserORM).filter(UserORM.id == int(screening_data["reviewed_by_doctor_id"])).first()
                if doc_user:
                    doc_name = doc_user.full_name or doc_user.username or doc_name
                    doc_license = getattr(doc_user, "license_id", None) or getattr(doc_user, "license_number", None) or doc_license
                    doc_signature_data = getattr(doc_user, "signature_data", None)
            except Exception:
                pass

        doc_notes = screening_data.get("doctor_suggestion") or (doctor.get("clinical_notes") if doctor else "Pending ophthalmologist review.")
        
        final_grade_val = screening_data.get("doctor_final_grade")
        if final_grade_val is None and doctor:
            final_grade_val = doctor.get("confirmed_grade")
        
        is_overridden = bool(screening_data.get("ai_overridden")) or (doctor.get("was_overridden") if doctor else False)
        
        if final_grade_val is not None:
            override_badge = "<font color='#DC2626'><b>[CLINICIAN OVERRIDDEN]</b></font>" if is_overridden else "<font color='#059669'><b>[AI AGREED]</b></font>"
            doc_grade = f"Grade {final_grade_val} {override_badge}"
        else:
            doc_grade = "Unconfirmed"

        stamp_status = "VERIFIED & SIGNED" if (screening_data.get("approval_status") == "CLINICIAN_SIGNED_OFF" or screening_data.get("review_status") in ("REVIEWED", "URGENT_FOLLOWUP") or any(sc.verified_at for sc in visit_scans_rows)) else "PENDING REVIEW"
        reviewed_time_str = screening_data.get("reviewed_at") or (doctor.get("reviewed_at") if doctor else "N/A")
        if reviewed_time_str and "T" in str(reviewed_time_str):
            try:
                reviewed_dt = datetime.fromisoformat(str(reviewed_time_str).replace("Z", ""))
                reviewed_time_str = reviewed_dt.strftime("%d %b %Y, %I:%M %p UTC")
            except Exception:
                pass

        recommended_action_txt = screening_data.get("recommended_action") or (doctor.get("referral_recommendation") if doctor else None) or triage.get("action_en", "")
        followup_txt = str(next_followup_val) if next_followup_val else triage.get("next_interval", "As advised")

        # Include OD / OS Visit Eye Scan Breakdown pulled directly from PostgreSQL retinal_scans
        if visit_scans_rows:
            eye_rows = [[
                Paragraph("<b>Eye</b>", bold_style),
                Paragraph("<b>AI ICDR Grade</b>", bold_style),
                Paragraph("<b>Doctor Verified Grade</b>", bold_style),
                Paragraph("<b>Uncertainty / Notes</b>", bold_style),
            ]]
            for sc in visit_scans_rows:
                sc_q_status = str(getattr(sc, "quality_status", None) or ("PASS" if getattr(sc, "image_quality_ok", True) else "RETAKE_BLUR")).upper()
                sc_is_retake = sc_q_status != "PASS" or getattr(sc, "predicted_grade", sc.ai_icdr_grade) is None
                if sc_is_retake:
                    ai_lbl = f"Retake Required ({sc_q_status})"
                    ver_lbl = "Retake Needed"
                    q_sc = getattr(sc, "quality_score", None)
                    note_lbl = f"Quality Score: {float(q_sc):.2f}" if q_sc is not None else "Image quality check failed"
                    if sc.doctor_notes:
                        note_lbl += f" • {sc.doctor_notes}"
                else:
                    ai_lbl = f"Grade {sc.ai_icdr_grade} ({get_triage_info(sc.ai_icdr_grade)['grade_code']})"
                    ver_lbl = (
                        f"Grade {sc.doctor_override_grade} {'(Overridden)' if sc.doctor_override_grade != sc.ai_icdr_grade else '(Confirmed)'}"
                        if sc.doctor_override_grade is not None
                        else ("Verified" if sc.verified_at else "Pending Doctor Review")
                    )
                    sc_set = getattr(sc, "prediction_set", None) or [sc.ai_icdr_grade]
                    sc_set_str = "{" + ", ".join(f"Grade {g}" for g in sc_set) + "}"
                    sc_review = "Yes" if getattr(sc, "needs_doctor_review", sc.is_uncertain) else "No"
                    note_lbl = (
                        f"Conformal Set: {sc_set_str} | Uncertainty: {float(sc.uncertainty_score or 0.0):.3f} | Review Needed: {sc_review}"
                        + (f" | {sc.doctor_notes}" if sc.doctor_notes else "")
                    )
                eye_rows.append([
                    Paragraph(f"<b>{escape(str(sc.eye_side))}</b>", summary_label_style),
                    Paragraph(_format_pdf_text(ai_lbl), summary_body_style),
                    Paragraph(_format_pdf_text(ver_lbl), summary_body_style),
                    Paragraph(_format_pdf_text(note_lbl), summary_body_style),
                ])
            eyes_table = Table(eye_rows, colWidths=[45, 130, 145, 228])
            eyes_table.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor("#E2E8F0")),
                ('BACKGROUND', (0, 1), (-1, -1), colors.HexColor("#F8FAFC")),
                ('BOX', (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
                ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
                ('VALIGN', (0, 0), (-1, -1), 'TOP'),
                ('TOPPADDING', (0, 0), (-1, -1), 4),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
                ('LEFTPADDING', (0, 0), (-1, -1), 5),
                ('RIGHTPADDING', (0, 0), (-1, -1), 5),
            ]))
            # Both OD (Right Eye) and OS (Left Eye) Side-by-Side Fundus Photos (when bilateral/visit scans present)
            if visit_scans_rows:
                od_scan = next((s for s in visit_scans_rows if str(s.eye_side).upper() in ("OD", "RIGHT")), None)
                os_scan = next((s for s in visit_scans_rows if str(s.eye_side).upper() in ("OS", "LEFT")), None)
                od_img_cell = (
                    safe_image(od_scan.original_image_path, [od_scan.gradcam_image_path, raw_path if eye_norm == "OD" else None, raw_url if eye_norm == "OD" else None])
                    if od_scan
                    else Paragraph("Right Eye (OD)<br/>Not Captured", body_style)
                )
                os_img_cell = (
                    safe_image(os_scan.original_image_path, [os_scan.gradcam_image_path, raw_path if eye_norm == "OS" else None, raw_url if eye_norm == "OS" else None])
                    if os_scan
                    else Paragraph("Left Eye (OS)<br/>Not Captured", body_style)
                )
                od_grade_str = (
                    f"Retake ({od_scan.quality_status})"
                    if od_scan and od_scan.quality_status != "PASS"
                    else (
                        f"AI Grade {od_scan.ai_icdr_grade} | Verified Grade {od_scan.doctor_override_grade if od_scan.doctor_override_grade is not None else 'Pending'}"
                        if od_scan
                        else "Not Scanned"
                    )
                )
                os_grade_str = (
                    f"Retake ({os_scan.quality_status})"
                    if os_scan and os_scan.quality_status != "PASS"
                    else (
                        f"AI Grade {os_scan.ai_icdr_grade} | Verified Grade {os_scan.doctor_override_grade if os_scan.doctor_override_grade is not None else 'Pending'}"
                        if os_scan
                        else "Not Scanned"
                    )
                )
                bilateral_table = Table(
                    [
                        [
                            Paragraph(f"<b>Right Eye (OD)</b> - {escape(od_grade_str)}", bold_style),
                            Paragraph(f"<b>Left Eye (OS)</b> - {escape(os_grade_str)}", bold_style),
                        ],
                        [od_img_cell, os_img_cell],
                    ],
                    colWidths=[274, 274],
                )
                bilateral_table.setStyle(TableStyle([
                    ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor("#F1F5F9")),
                    ('ALIGN', (0, 0), (-1, -1), 'CENTER'),
                    ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                    ('BOX', (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
                    ('INNERGRID', (0, 0), (-1, -1), 0.5, colors.HexColor("#E2E8F0")),
                    ('TOPPADDING', (0, 0), (-1, -1), 4),
                    ('BOTTOMPADDING', (0, 0), (-1, -1), 4),
                ]))
                elements.append(Paragraph("Side-by-Side Retinal Fundus Photographs (OD / OS)", section_heading))
                elements.append(bilateral_table)
                elements.append(Spacer(1, 6))

            elements.append(Paragraph("Clinic Visit - Both Eyes (OD / OS) Screening Summary", section_heading))
            elements.append(eyes_table)
            elements.append(Spacer(1, 6))

        is_verified_signed = stamp_status == "VERIFIED & SIGNED"
        if is_verified_signed and not doc_signature_data:
            doc_signature_data = generate_fallback_signature_data_uri(doc_name)
        sig_png_bytes = decode_signature_bytes(doc_signature_data) if is_verified_signed else None

        doc_table = Table([
            [
                Paragraph(f"<b>Reviewing Clinician:</b> {escape(str(doc_name))}", summary_body_style),
                Paragraph(f"<b>Doctor Confirmed Grade:</b> {doc_grade}", summary_body_style),
                Paragraph(f"<b>Digital Stamp:</b> <font color='{'#059669' if is_verified_signed else '#D97706'}'><b>[{stamp_status}]</b></font>", summary_body_style)
            ],
            [
                Paragraph(f"<b>Doctor Clinical Notes:</b> {_format_pdf_text(doc_notes)}", summary_body_style),
                Paragraph(f"<b>Recommended Procedure / Action:</b> {_format_pdf_text(recommended_action_txt)}", summary_body_style),
                Paragraph(f"<b>Next Follow-Up Date:</b> {escape(str(followup_txt))}<br/><b>Verified At:</b> {escape(str(reviewed_time_str))}", summary_body_style)
            ],
        ], colWidths=[198, 195, 155])
        doc_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), colors.HexColor("#F8FAFC")),
            ('BOX', (0, 0), (-1, -1), 0.75, colors.HexColor("#0D9488") if is_verified_signed else colors.HexColor("#CBD5E1")),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('TOPPADDING', (0, 0), (-1, -1), 5),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ('LEFTPADDING', (0, 0), (-1, -1), 6),
            ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ]))
        sig_block = _DoctorSignatureSignOffFlowable(
            doctor_name=str(doc_name),
            doctor_license=str(doc_license),
            verified_timestamp=str(reviewed_time_str),
            clinic_date=str(visit_date_str),
            is_signed=is_verified_signed,
            signature_png_bytes=sig_png_bytes,
            width=548.0,
            height=92.0,
        )
        elements.append(KeepTogether([doc_table, Spacer(1, 6), sig_block, Spacer(1, 6)]))

        # =====================================================================
        # 9. REGULATORY DISCLAIMER
        # =====================================================================
        elements.append(HRFlowable(width="100%", thickness=0.5, color=colors.HexColor("#CBD5E1"), spaceAfter=4))
        elements.append(Paragraph(
            "<b>REGULATORY NOTICE & DISCLAIMER:</b> RetinaVision-AI is an investigational clinical decision-support research prototype "
            "engineered for early triage under AI Manthan 2.0 (Problem Statement 14). It is NOT certified as an autonomous medical diagnostic device. "
            "All findings, Grad-CAM heatmaps, and suspected lesion candidates must be clinically correlated and validated by a licensed ophthalmologist.",
            disclaimer_style
        ))

        doc.build(elements)
        return str(pdf_path)

    @classmethod
    def generate_visit_report(
        cls,
        visit_id: int,
        output_filename: Optional[str] = None,
        db=None
    ) -> str:
        """Generates printable OD/OS clinic report directly from a Visit ID in PostgreSQL."""
        from app.database import SessionLocal
        from app.models import Screening
        from app.services.screening_service import ScreeningService

        own_db = db is None
        session = SessionLocal() if own_db else db
        try:
            screening = (
                session.query(Screening)
                .filter(Screening.visit_id == int(visit_id))
                .order_by(Screening.created_at.desc())
                .first()
            )
            if not screening:
                raise ValueError(f"No screening data found for visit {visit_id}.")
            data = ScreeningService.get_screening_dict(session, screening.record_id)
            return cls.generate_report(
                data,
                output_filename=output_filename or f"NETRA_X_Visit_{visit_id}_Report.pdf",
                db=session,
            )
        finally:
            if own_db:
                session.close()

