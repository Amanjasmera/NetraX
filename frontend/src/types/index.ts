export type EyeSide = 'LEFT' | 'RIGHT';

export type ReferralUrgency = 'ROUTINE' | 'NON_URGENT' | 'URGENT' | 'CRITICAL' | 'RETAKE';

export interface PatientVisitScanSummary {
  scan_id: number;
  eye_side: 'OD' | 'OS' | string;
  quality_status: string;
  ai_icdr_grade: number;
  verified_grade: number;
  doctor_override_grade?: number | null;
  doctor_notes?: string | null;
  recommended_action?: string | null;
  next_step_action?: string | null;
  verified_at?: string | null;
  original_image_url?: string | null;
  gradcam_image_url?: string | null;
}

export interface PatientVisitSummary {
  visit_id: number;
  visit_number: number;
  visit_date: string;
  status: string;
  priority_level: string;
  next_followup_date?: string | null;
  scans: PatientVisitScanSummary[];
}

export interface Patient {
  id: string | number;
  patient_code?: string;
  full_name: string;
  age: number;
  gender: string;
  phone?: string;
  email?: string | null;
  address_or_village?: string;
  diabetes_type?: string | null;
  diabetes_years?: number | null;
  diabetes_duration_years?: number | null;
  blood_sugar?: string | null;
  blood_sugar_mg_dl?: string | null;
  blood_pressure?: string | null;
  has_hypertension?: boolean;
  eye_symptoms?: string | null;
  prior_eye_treatment?: string | null;
  prior_treatment?: string | null;
  diabetes_history: string;
  visit_count?: number;
  latest_visit_date?: string | null;
  visits?: PatientVisitSummary[];
  created_at?: string;
  symptoms?: string;
}

export type QualityStatus = 'PASS' | 'RETAKE_BLUR' | 'RETAKE_DARK' | 'RETAKE_GLARE';

export interface ClinicalSummary {
  clinical_impression: string;
  patient_explanation: string;
  recommended_next_step: string;
  source: 'local_llm' | 'template_fallback' | string;
}

export interface IqaResult {
  passed: boolean;
  status?: QualityStatus | string;
  score?: number;
  reason?: string;
  error_codes: string[];
  blur_score: number;
  illumination_score: number;
  contrast_score: number;
  fov_score?: number;
  glare_pct?: number;
  feedback: string;
  recapture_instructions: string;
}

export interface Prediction {
  predicted_grade: number;
  grade_name: string;
  confidence: number;
  confidence_pct?: number;
  class_probabilities: Record<string, number>;
  entropy: number;
  uncertainty_score?: number;
  uncertainty_pct?: number;
  prediction_set?: number[];
  needs_doctor_review?: boolean;
  requires_manual_doctor_review?: boolean;
  epistemic_uncertainty?: number;
  aleatoric_uncertainty?: number;
  safety_rationale?: string[];
  confidence_interval?: Record<string, any> | null;
  inference_time_ms: number;
  temperature: number;
  gradcam_url?: string;
  model_status: string;
  model_provenance: string;
  is_verified_checkpoint: boolean;
}

export interface LesionSummary {
  microaneurysm_count: number;
  hemorrhage_count: number;
  hard_exudate_count: number;
  soft_exudate_count: number;
  mask_url?: string;
  classification_note: string;
  method: string;
  is_verified_model: boolean;
}

export interface DoctorReview {
  id: string;
  doctor_name: string;
  doctor_license?: string;
  confirmed_grade: number;
  was_overridden: boolean;
  referral_recommendation?: string;
  clinical_notes?: string;
  reviewed_at: string;
}

export interface ScreeningDetail {
  id: string;
  record_id?: string;
  visit_id?: number | null;
  scan_id?: number | null;
  priority_level?: string | null;
  next_followup_date?: string | null;
  recommended_action?: string | null;
  doctor_override_grade?: number | null;
  is_uncertain?: boolean;
  patient: Patient;
  eye_side: EyeSide;
  raw_image_url: string;
  preprocessed_image_url?: string;
  heatmap_image_url?: string;
  iqa: IqaResult;
  iqa_passed?: boolean;
  quality_status?: QualityStatus | string;
  quality_score?: number;
  predicted_grade?: number | null;
  prediction_set?: number[];
  confidence_pct?: number;
  prediction?: Prediction;
  lesions?: LesionSummary;
  doctor_review?: DoctorReview;
  referral_urgency: ReferralUrgency;
  status: string;
  uncertainty_score?: number;
  uncertainty_pct?: number;
  needs_doctor_review?: boolean;
  requires_manual_doctor_review?: boolean;
  llm_clinical_summary?: string | null;
  clinical_summary?: ClinicalSummary | null;
  created_at: string;
  report_pdf_url?: string;
  systemic_risk?: string;
  next_screening_interval?: string;
  patient_phone?: string;
  patient_email?: string;
  review_requested?: boolean;
  review_status?: string;
  doctor_suggestion?: string;
  doctor_contact_info?: string;
  reviewed_at?: string;
  reviewed_by_doctor_name?: string;
  doctor_final_grade?: number | null;
  ai_overridden?: boolean;
  bilingual_explanation?: {
    en: string;
    hi: string;
  };
}

export interface ScreeningListItem {
  id: string;
  patient_name: string;
  age: number;
  gender: string;
  eye_side: EyeSide;
  iqa_passed: boolean;
  predicted_grade: number;
  grade_name: string;
  confidence: number;
  uncertainty_score?: number;
  requires_manual_doctor_review?: boolean;
  referral_urgency: ReferralUrgency;
  status: string;
  confirmed_grade?: number;
  created_at: string;
  patient_phone?: string;
  patient_email?: string;
  review_requested?: boolean;
  review_status?: string;
  doctor_suggestion?: string;
  doctor_contact_info?: string;
  reviewed_at?: string;
  reviewed_by_doctor_name?: string;
  doctor_final_grade?: number | null;
  ai_overridden?: boolean;
}

export interface SystemHealth {
  status: string;
  service: string;
  version: string;
  pytorch: {
    installed: boolean;
    version: string;
    device: string;
    backbone: string;
    weights_found: boolean;
    model_status: string;
    calibrated_temperature: number;
  };
  bayesian_deep_learning?: {
    mc_dropout_enabled: boolean;
    standards_reference: string;
    safe_entropy_threshold: number;
    epistemic_uncertainty_decomposition: boolean;
    aleatoric_uncertainty_decomposition: boolean;
    clinical_safety_gate: string;
  };
  datasets_supported: string[];
  compliance: string;
}

export type UserRole = 'User' | 'Doctor' | 'user' | 'doctor';

export interface UserProfile {
  id: string | number;
  username?: string;
  email: string;
  full_name: string;
  role: string;
  license_id?: string;
  license_number?: string;
  signature_data?: string | null;
}

export interface UserProfileUpdateRequest {
  full_name?: string;
  email?: string;
  password?: string;
  current_password?: string;
  new_password?: string;
  role?: string;
  license_id?: string;
  license_number?: string;
}

export interface AuthSession {
  token: string;
  access_token?: string;
  token_type?: string;
  role?: string;
  full_name?: string;
  user: UserProfile;
}

// Doctor Portal & Clinical Review Workflow Interfaces
export interface ReviewRequestPayload {
  patient_phone?: string;
  patient_email?: string;
  notes?: string;
}

export interface DoctorReviewActionPayload {
  doctor_suggestion: string;
  review_status: 'REVIEWED' | 'URGENT_FOLLOWUP' | string;
  doctor_contact_info?: string;
  confirmed_grade?: number;
  doctor_final_grade?: number;
}

export interface ScanVerifyPayload {
  doctor_override_grade?: number;
  doctor_notes: string;
  recommended_action?: string;
  next_followup_date?: string;
  review_status?: string;
  doctor_contact_info?: string;
}

export interface DoctorStats {
  pending_reviews: number;
  high_risk_cases: number;
  completed_reviews: number;
  total_screenings: number;
}

export interface DoctorQueuePatient {
  id?: number | null;
  patient_code?: string | null;
  name: string;
  age?: number | null;
  gender?: string | null;
  phone?: string | null;
  email?: string | null;
  address_or_village?: string | null;
  diabetes_years?: number | null;
  blood_sugar?: string | null;
  blood_pressure?: string | null;
  has_hypertension?: boolean;
  eye_symptoms?: string | null;
  prior_eye_treatment?: string | null;
  diabetes_history?: string | null;
  symptoms?: string | null;
}

export interface DoctorQueueScanItem {
  scan_id: number;
  visit_id: number;
  eye_side: 'OD' | 'OS' | string;
  original_image_url?: string | null;
  gradcam_image_url?: string | null;
  lesion_mask_url?: string | null;
  image_quality_ok: boolean;
  quality_status?: QualityStatus | string;
  quality_score?: number;
  ai_icdr_grade: number;
  predicted_grade?: number | null;
  prediction_set?: number[];
  confidence?: number;
  confidence_pct?: number;
  uncertainty_score: number;
  uncertainty_pct?: number;
  is_uncertain: boolean;
  needs_doctor_review?: boolean;
  llm_clinical_summary?: string | null;
  clinical_summary?: ClinicalSummary | null;
  doctor_id?: number | null;
  doctor_override_grade?: number | null;
  doctor_notes?: string | null;
  recommended_action?: string | null;
  verified_at?: string | null;
  screening_record_id?: string | null;
}

export interface DoctorQueueItem {
  id: string;
  record_id: string;
  visit_id?: number | null;
  scan_id?: number | null;
  priority_level?: 'high' | 'uncertain' | 'moderate' | 'normal' | string;
  visit_status?: 'pending_review' | 'verified' | string;
  next_followup_date?: string | null;
  recommended_action?: string | null;
  is_uncertain?: boolean;
  quality_status?: QualityStatus | string;
  quality_score?: number;
  predicted_grade?: number | null;
  prediction_set?: number[];
  uncertainty_score?: number;
  needs_doctor_review?: boolean;
  llm_clinical_summary?: string | null;
  clinical_summary?: ClinicalSummary | null;
  patient: DoctorQueuePatient;
  patient_name: string;
  age?: number | null;
  gender?: string | null;
  eye_side: string;
  icdr_grade: number;
  stage_label: string;
  model_confidence: number;
  confidence?: number;
  confidence_pct?: number;
  entropy: number;
  epistemic_uncertainty: number;
  aleatoric_uncertainty: number;
  uncertainty_pct?: number;
  hard_exudates: number;
  soft_exudates: number;
  raw_image_url?: string;
  heatmap_image_url?: string;
  lesion_mask_url?: string | null;
  review_requested: boolean;
  review_status: string; // 'NOT_REQUESTED' | 'PENDING_REVIEW' | 'REVIEWED' | 'URGENT_FOLLOWUP'
  doctor_suggestion?: string | null;
  doctor_contact_info?: string | null;
  reviewed_at?: string | null;
  reviewed_by_doctor_name?: string | null;
  doctor_final_grade?: number | null;
  ai_overridden?: boolean;
  created_at?: string | null;
  referral_urgency?: string;
  status?: string;
  report_token?: string | null;
  visit_scans?: DoctorQueueScanItem[];
}

export interface ClinicDevice {
  id: number;
  doctor_id: number;
  device_name: string;
  device_model: string;
  connection_type: 'USB_LIVE_CAMERA' | 'NETWORK_API_PUSH' | string;
  device_api_key: string;
  status: 'ONLINE' | 'OFFLINE' | string;
  created_at?: string;
}

export type FollowUpWindow = 'all' | '3m' | '6m' | 'overdue';

export interface RetinalScanSummary {
  id: number;
  visit_id: number;
  eye_side: 'OD' | 'OS' | string;
  original_image_path: string;
  gradcam_image_path?: string | null;
  original_image_url?: string | null;
  gradcam_image_url?: string | null;
  image_quality_ok: boolean;
  quality_status: QualityStatus | string;
  quality_score: number;
  ai_icdr_grade: number;
  predicted_grade?: number | null;
  prediction_set: number[];
  uncertainty_score: number;
  is_uncertain: boolean;
  needs_doctor_review: boolean;
  llm_clinical_summary?: string | null;
  clinical_summary?: ClinicalSummary | null;
  doctor_id?: number | null;
  doctor_override_grade?: number | null;
  doctor_notes?: string | null;
  recommended_action?: string | null;
  verified_at?: string | null;
  screening_record_id?: string | null;
}

export interface FollowUpItem {
  visit_id: number;
  patient_id: number;
  patient_code?: string | null;
  full_name: string;
  phone?: string | null;
  patient_email?: string | null;
  last_verified_grade?: number | null;
  recommended_action?: string | null;
  next_followup_date: string;
  is_overdue: boolean;
  reminder_called: boolean;
  reminded_at?: string | null;
  visit_status: string;
  is_reviewed?: boolean;
  report_token?: string | null;
  scans?: RetinalScanSummary[];
}

export interface SendVisitReportResponse {
  status: 'sent' | 'fallback' | string;
  delivery_method: 'smtp' | 'mailto_fallback' | string;
  visit_id: number;
  recipient_email: string;
  subject: string;
  message: string;
  summary_text: string;
  report_url?: string | null;
  mailto_url?: string | null;
}

export interface SendWhatsAppReportResponse {
  status: 'sent_via_api' | 'client_handoff' | string;
  whatsapp_number?: string;
  display_phone?: string;
  media_id?: string | null;
  message_id?: string | null;
  report_pdf_url?: string | null;
  public_path?: string | null;
  report_token?: string | null;
  filename?: string | null;
  message: string;
}

export interface PatientHistoryScanItem {
  scan_id: number;
  visit_id: number;
  eye_side: 'OD' | 'OS' | string;
  original_image_url?: string | null;
  gradcam_image_url?: string | null;
  quality_status: string;
  quality_score: number;
  ai_icdr_grade: number;
  predicted_grade?: number | null;
  prediction_set: number[];
  uncertainty_score: number;
  needs_doctor_review: boolean;
  doctor_override_grade?: number | null;
  verified_grade: number;
  doctor_notes?: string | null;
  recommended_action?: string | null;
  next_step_action?: string | null;
  verified_at?: string | null;
}

export interface PatientHistoryVisit {
  visit_id: number;
  visit_number?: number;
  visit_date: string;
  status: string;
  priority_level: string;
  next_followup_date?: string | null;
  reminder_called: boolean;
  reminded_at?: string | null;
  scans: PatientHistoryScanItem[];
}

export interface PatientHistoryResponse {
  patient: Patient;
  visit_count: number;
  visits: PatientHistoryVisit[];
}

