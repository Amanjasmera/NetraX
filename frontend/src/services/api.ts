import {
  ScreeningDetail,
  ScreeningListItem,
  DoctorReview,
  SystemHealth,
  IqaResult,
  UserProfile,
  UserRole,
  UserProfileUpdateRequest,
  AuthSession,
  ReviewRequestPayload,
  DoctorReviewActionPayload,
  DoctorStats,
  DoctorQueueItem,
  ClinicDevice,
  Patient,
  ScanVerifyPayload,
  FollowUpItem,
  FollowUpWindow,
  PatientHistoryResponse,
  SendVisitReportResponse,
  SendWhatsAppReportResponse
} from '../types';

const useSameOrigin = (import.meta.env.VITE_SAME_ORIGIN || '').trim().toLowerCase() === 'true';
const rawEnvUrl = (import.meta.env.VITE_API_URL || '').trim();
const cleanEnvUrl =
  rawEnvUrl && rawEnvUrl !== 'undefined' && rawEnvUrl !== 'null'
    ? rawEnvUrl.replace(/\/$/, '')
    : '';
export const API_BASE_URL = useSameOrigin ? '' : cleanEnvUrl;
export const BACKEND_URL = API_BASE_URL;
export const API_ROOT = API_BASE_URL ? `${API_BASE_URL}/api` : '/api';
export const API_BASE = API_BASE_URL ? `${API_BASE_URL}/api/v1` : '/api/v1';

const COLD_START_TIMEOUT_MS = 65_000;
const MAX_COLD_START_RETRIES = 3;
const WAKING_NOTICE_DELAY_MS = 2500;
const RETRYABLE_GATEWAY_STATUSES = new Set([502, 503, 504]);
export const WAKING_SERVER_MESSAGE = 'Waking up clinic server...';

type ServerStatusListener = (message: string | null) => void;
const serverStatusListeners = new Set<ServerStatusListener>();
const wakingRequestIds = new Set<number>();
let nextRequestSeq = 1;

function emitServerStatus() {
  const message = wakingRequestIds.size > 0 ? WAKING_SERVER_MESSAGE : null;
  serverStatusListeners.forEach((listener) => listener(message));
}

export function subscribeServerStatus(listener: ServerStatusListener): () => void {
  serverStatusListeners.add(listener);
  listener(wakingRequestIds.size > 0 ? WAKING_SERVER_MESSAGE : null);
  return () => {
    serverStatusListeners.delete(listener);
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function readApiErrorDetail(res: Response, fallback: string): Promise<string> {
  if (RETRYABLE_GATEWAY_STATUSES.has(res.status)) {
    return `${WAKING_SERVER_MESSAGE} Please wait a moment and try again.`;
  }
  const err = await res.json().catch(() => ({}));
  return err.detail || fallback;
}

async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  const reqId = nextRequestSeq++;
  const parentSignal = init?.signal;
  const wakingTimer = window.setTimeout(() => {
    wakingRequestIds.add(reqId);
    emitServerStatus();
  }, WAKING_NOTICE_DELAY_MS);

  try {
    for (let attempt = 0; attempt <= MAX_COLD_START_RETRIES; attempt += 1) {
      if (parentSignal?.aborted) {
        throw new DOMException('Request aborted', 'AbortError');
      }

      const controller = new AbortController();
      const onParentAbort = () => controller.abort();
      parentSignal?.addEventListener('abort', onParentAbort, { once: true });
      const timeoutId = window.setTimeout(() => controller.abort(), COLD_START_TIMEOUT_MS);

      try {
        const res = await fetch(input, { ...init, signal: controller.signal });
        if (!RETRYABLE_GATEWAY_STATUSES.has(res.status) || attempt === MAX_COLD_START_RETRIES) {
          return res;
        }
        wakingRequestIds.add(reqId);
        emitServerStatus();
      } catch (err: any) {
        if (parentSignal?.aborted) {
          throw err;
        }
        const isTransient =
          err?.name === 'AbortError' ||
          err?.name === 'TypeError' ||
          /failed to fetch|network|timed out|load failed/i.test(String(err?.message || ''));

        if (!isTransient || attempt === MAX_COLD_START_RETRIES) {
          if (err?.name === 'AbortError') {
            throw new Error(`${WAKING_SERVER_MESSAGE} Request timed out after 65s — please try again.`);
          }
          if (isTransient) {
            throw new Error(
              'Unable to reach the clinic server right now. Please wait a moment and try again.'
            );
          }
          throw err;
        }
        wakingRequestIds.add(reqId);
        emitServerStatus();
      } finally {
        window.clearTimeout(timeoutId);
        parentSignal?.removeEventListener('abort', onParentAbort);
      }

      await sleepMs(1500 * (attempt + 1));
    }

    throw new Error(`${WAKING_SERVER_MESSAGE} Please try again in a moment.`);
  } finally {
    window.clearTimeout(wakingTimer);
    wakingRequestIds.delete(reqId);
    emitServerStatus();
  }
}

/**
 * Silent cold-start warm-up probe on app mount (`GET /api/health/db`).
 * Retries 502/503/504 responses up to 3 times (65s timeout) without triggering blocking banners.
 */
export async function warmUpClinicServer(): Promise<void> {
  for (let attempt = 0; attempt <= MAX_COLD_START_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), COLD_START_TIMEOUT_MS);
    try {
      const res = await fetch(`${API_ROOT}/health/db`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!RETRYABLE_GATEWAY_STATUSES.has(res.status)) {
        return;
      }
    } catch {
      // Silent background wake-up: ignore errors cleanly
    } finally {
      window.clearTimeout(timeoutId);
    }
    if (attempt < MAX_COLD_START_RETRIES) {
      await sleepMs(1500 * (attempt + 1));
    }
  }
}

/**
 * Resolves backend-served relative paths (e.g. /api/v1/files/... or /uploads/...)
 * against API_BASE_URL when explicitly overridden, while defaulting to same-origin relative URLs.
 */
export function resolveAssetUrl(path?: string | null): string | undefined {
  if (!path) return undefined;
  if (
    path.startsWith('http://') ||
    path.startsWith('https://') ||
    path.startsWith('data:') ||
    path.startsWith('blob:') ||
    path.startsWith('/samples/')
  ) {
    return path;
  }
  if (API_BASE_URL && path.startsWith('/')) {
    return `${API_BASE_URL}${path}`;
  }
  return path;
}

export function isRightEyeSide(eyeSide?: string | null): boolean {
  if (!eyeSide) return true;
  const normalized = eyeSide.toUpperCase();
  return normalized === 'RIGHT' || normalized.includes('RIGHT') || normalized.includes('(OD)');
}

export function formatEyeSideLabel(eyeSide?: string | null, lang: 'en' | 'hi' = 'en'): string {
  const right = isRightEyeSide(eyeSide);
  if (lang === 'hi') {
    return right ? 'दाहिनी आँख (Right Eye - OD)' : 'बाईं आँख (Left Eye - OS)';
  }
  return right ? 'Right Eye (OD)' : 'Left Eye (OS)';
}

// =====================================================================
// AUTHENTICATION STORAGE & JWT HELPERS
// =====================================================================

export function isDoctorUser(user?: UserProfile | null): boolean {
  const role = (user?.role || '').trim().toLowerCase();
  return ['doctor', 'clinician', 'admin'].includes(role);
}

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem('netra_auth_token') || localStorage.getItem('token') || null;
  } catch {
    return null;
  }
}

export function getUserRole(): string | null {
  try {
    return localStorage.getItem('netra_user_role') || null;
  } catch {
    return null;
  }
}

export function getStoredUser(): UserProfile | null {
  try {
    const raw = localStorage.getItem('netra_user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setAuthSession(token: string, user: UserProfile, role: string) {
  try {
    localStorage.setItem('netra_auth_token', token);
    localStorage.setItem('token', token);
    localStorage.setItem('netra_user_role', role.toLowerCase());
    localStorage.setItem('netra_user', JSON.stringify(user));
  } catch (e) {
    console.error('Failed to save auth session:', e);
  }
}

export function updateStoredUser(patch: Partial<UserProfile>): UserProfile | null {
  try {
    const existing = getStoredUser();
    if (!existing) return null;
    const merged = { ...existing, ...patch };
    localStorage.setItem('netra_user', JSON.stringify(merged));
    return merged;
  } catch {
    return null;
  }
}

export function clearAuthSession() {
  try {
    localStorage.removeItem('netra_auth_token');
    localStorage.removeItem('token');
    localStorage.removeItem('netra_user_role');
    localStorage.removeItem('netra_user');
  } catch (e) {
    console.error('Failed to clear auth session:', e);
  }
}

export function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// =====================================================================
// SCREENING INTAKE & INFERENCE APIS
// =====================================================================

export async function uploadAndAnalyzeScreening(formData: FormData): Promise<ScreeningDetail> {
  const headers = getAuthHeaders();
  const res = await safeFetch(`${API_BASE}/screenings/analyze`, {
    method: 'POST',
    headers,
    body: formData,
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, `Server error: ${res.status}`));
  }
  return res.json();
}

export async function precheckIqa(file: File): Promise<IqaResult> {
  const formData = new FormData();
  formData.append('file', file);
  const res = await safeFetch(`${API_BASE}/screenings/iqa-check`, {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'IQA check failed'));
  }
  return res.json();
}

export async function getScreeningDetail(id: string): Promise<ScreeningDetail> {
  const headers = getAuthHeaders();
  const res = await safeFetch(`${API_BASE}/screenings/${id}`, { headers });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, `Screening not found: ${id}`));
  }
  return res.json();
}

export async function listScreenings(page = 1, limit = 20, urgency?: string): Promise<{ total: number; items: ScreeningListItem[] }> {
  const params = new URLSearchParams({
    page: page.toString(),
    limit: limit.toString(),
  });
  if (urgency) {
    params.append('urgency', urgency);
  }
  const headers = getAuthHeaders();
  const res = await safeFetch(`${API_BASE}/screenings?${params.toString()}`, { headers });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to fetch screenings'));
  }
  return res.json();
}

export async function signOffScreening(
  recordId: string,
  clinicianNotes: string
): Promise<{ status: string; record_id: string; approval_status: string; clinician_notes: string; updated_at: string; screening: ScreeningDetail }> {
  const res = await safeFetch(`${API_BASE}/screenings/${recordId}/sign-off`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify({ clinician_notes: clinicianNotes }),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Clinician sign-off failed.'));
  }
  return res.json();
}

export async function deleteScreening(recordId: string): Promise<{ status: string; record_id: string; message: string }> {
  const res = await safeFetch(`${API_BASE}/screenings/${recordId}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to delete screening record.'));
  }
  return res.json();
}

export async function listPostgresScreenings(
  page = 1,
  limit = 20,
  name?: string,
  icdrGrade?: number,
  urgency?: string
): Promise<{ total: number; page: number; limit: number; items: ScreeningListItem[] }> {
  const params = new URLSearchParams({
    page: page.toString(),
    limit: limit.toString(),
  });
  if (name) {
    params.append('name', name);
  }
  if (icdrGrade !== undefined && icdrGrade !== null) {
    params.append('icdr_grade', icdrGrade.toString());
  }
  if (urgency) {
    params.append('urgency', urgency);
  }
  const res = await safeFetch(`${API_BASE}/screenings?${params.toString()}`, { headers: getAuthHeaders() });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to fetch screenings from database'));
  }
  return res.json();
}

export async function submitDoctorReview(
  screeningId: string,
  review: {
    doctor_name: string;
    doctor_license?: string;
    confirmed_grade: number;
    referral_recommendation?: string;
    clinical_notes?: string;
    dataset_tag?: string;
  }
): Promise<DoctorReview> {
  const res = await safeFetch(`${API_BASE}/screenings/${screeningId}/doctor-review`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(review),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to submit review'));
  }
  return res.json();
}

export async function getActiveLearningStats(tag?: string): Promise<any> {
  const url = tag ? `${API_BASE}/screenings/active-learning/stats?tag=${encodeURIComponent(tag)}` : `${API_BASE}/screenings/active-learning/stats`;
  const res = await safeFetch(url, { headers: getAuthHeaders() });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to fetch active learning stats'));
  }
  return res.json();
}

export async function exportActiveLearningManifest(tag?: string): Promise<any> {
  const url = tag ? `${API_BASE}/screenings/active-learning/export?tag=${encodeURIComponent(tag)}` : `${API_BASE}/screenings/active-learning/export`;
  const res = await safeFetch(url, { headers: getAuthHeaders() });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to export active learning manifest'));
  }
  return res.json();
}

export async function getSystemHealth(): Promise<SystemHealth> {
  const res = await safeFetch(`${API_BASE}/health`);
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Health check failed'));
  }
  return res.json();
}

export async function getDatabaseHealth(): Promise<{ status: string; connected: boolean; database: string; total_patients: number }> {
  const res = await safeFetch(`${API_ROOT}/health/db`);
  if (!res.ok) {
    throw new Error('Database health check failed');
  }
  return res.json();
}

// =====================================================================
// CLINIC PATIENTS & VISIT VERIFICATION APIS (PostgreSQL)
// =====================================================================

export interface PatientCreatePayload {
  patient_code?: string | null;
  full_name: string;
  age: number;
  gender: string;
  phone?: string;
  address_or_village?: string;
  diabetes_years?: number | null;
  blood_sugar?: string | null;
  blood_pressure?: string | null;
  has_hypertension?: boolean;
  eye_symptoms?: string | null;
  prior_eye_treatment?: string | null;
  diabetes_history?: string | null;
}

export async function searchPatientsByPhone(phone: string): Promise<Patient[]> {
  const trimmed = phone.trim();
  if (!trimmed) return [];
  const res = await safeFetch(`${API_ROOT}/patients/search?phone=${encodeURIComponent(trimmed)}`, {
    headers: getAuthHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to search patients by phone.');
  }
  return res.json();
}

export async function getPatientHistory(patientIdentifier: number | string): Promise<PatientHistoryResponse> {
  const res = await safeFetch(
    `${API_ROOT}/patients/${encodeURIComponent(String(patientIdentifier))}/history`,
    {
      headers: getAuthHeaders(),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to load patient visit history.');
  }
  return res.json();
}

export async function getFollowUps(windowFilter: FollowUpWindow = 'all'): Promise<FollowUpItem[]> {
  const res = await safeFetch(`${API_ROOT}/followups?window=${encodeURIComponent(windowFilter)}`, {
    headers: getAuthHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to fetch scheduled follow-ups.');
  }
  return res.json();
}

export async function updateVisitReminderStatus(
  visitId: number,
  reminderCalled?: boolean
): Promise<{ status: string; visit_id: number; reminder_called: boolean; reminded_at: string | null }> {
  const res = await safeFetch(`${API_ROOT}/visits/${visitId}/reminder-status`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(reminderCalled === undefined ? {} : { reminder_called: reminderCalled }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to update reminder status.');
  }
  return res.json();
}

export async function createPatientRecord(payload: PatientCreatePayload): Promise<Patient> {
  const res = await safeFetch(`${API_ROOT}/patients`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to register patient in database.');
  }
  return res.json();
}

export async function updatePatientRecord(patientId: number | string, payload: Partial<PatientCreatePayload>): Promise<Patient> {
  const res = await safeFetch(`${API_ROOT}/patients/${patientId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to update patient record.');
  }
  return res.json();
}

export async function verifyRetinalScan(scanId: number, payload: ScanVerifyPayload): Promise<any> {
  const res = await safeFetch(`${API_ROOT}/scans/${scanId}/verify`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error('Access restricted: Only verified doctors can submit clinical verification.');
    }
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to verify scan in PostgreSQL.');
  }
  return res.json();
}

export async function fetchVisitReportPdfBlob(visitId: number): Promise<Blob> {
  const res = await safeFetch(`${API_ROOT}/visits/${visitId}/report.pdf?t=${Date.now()}`, {
    method: 'GET',
    headers: {
      ...getAuthHeaders(),
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to load clinic PDF report.'));
  }
  return res.blob();
}

export async function fetchScreeningReportPdfBlob(recordId: string): Promise<Blob> {
  const res = await safeFetch(`${API_BASE}/screenings/${recordId}/report.pdf?t=${Date.now()}`, {
    method: 'GET',
    headers: {
      ...getAuthHeaders(),
    },
    cache: 'no-store',
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to load screening PDF report.'));
  }
  return res.blob();
}

export async function fetchVisitPublicReportLink(visitId: number): Promise<{
  visit_id: number;
  report_token: string;
  public_path: string;
  public_url: string;
}> {
  const res = await safeFetch(`${API_ROOT}/visits/${visitId}/public-link`, {
    method: 'GET',
    headers: {
      ...getAuthHeaders(),
    },
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to generate public report link.'));
  }
  return res.json();
}

export async function sendVisitReportEmail(
  visitId: number,
  payload: { recipient_email: string; custom_message?: string }
): Promise<SendVisitReportResponse> {
  const res = await safeFetch(`${API_ROOT}/visits/${visitId}/send-report`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to send clinical report email.'));
  }
  return res.json();
}

export async function sendVisitReportWhatsApp(
  visitId: number,
  phoneNumber?: string | null
): Promise<SendWhatsAppReportResponse> {
  const res = await safeFetch(`${API_ROOT}/visits/${visitId}/send-whatsapp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(phoneNumber ? { phone_number: phoneNumber } : {}),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to prepare WhatsApp PDF report delivery.'));
  }
  return res.json();
}

export async function saveDoctorSignature(
  signatureData: string
): Promise<{ status: string; signature_data: string; user: UserProfile }> {
  const res = await safeFetch(`${API_ROOT}/doctor/signature`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({ signature_data: signatureData }),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to save doctor signature.'));
  }
  const data = await res.json();
  if (data?.signature_data) {
    updateStoredUser({ signature_data: data.signature_data });
  }
  return data;
}

// =====================================================================
// AUTHENTICATION & RBAC APIS
// =====================================================================

export async function loginUser(
  identifier: string,
  password: string
): Promise<AuthSession> {
  const trimmed = identifier.trim();
  const payload: any = {
    password,
    role: 'doctor',
    username: trimmed,
    email: trimmed,
  };

  const res = await safeFetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Doctor login failed. Please check your credentials.'));
  }

  const data = await res.json();
  const token = data.access_token || data.token;
  const userRole = (data.role || (data.user && data.user.role) || 'doctor').toLowerCase();
  if (!['doctor', 'clinician', 'admin'].includes(userRole)) {
    throw new Error('General user login is disabled. Only authorized Doctor credentials are permitted.');
  }
  const user = data.user || {
    id: data.id || '1',
    full_name: data.full_name || trimmed,
    email: data.email || trimmed,
    role: 'Doctor'
  };

  setAuthSession(token, user, userRole);
  return {
    token,
    access_token: token,
    role: userRole,
    full_name: data.full_name || user.full_name,
    user
  };
}

export async function updateUserProfile(data: UserProfileUpdateRequest, token: string): Promise<AuthSession> {
  const res = await safeFetch(`${API_BASE}/auth/profile`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to update profile.'));
  }
  const resData = await res.json();
  const user = resData.user;
  const role = resData.role || user.role;
  setAuthSession(resData.token || resData.access_token, user, role);
  return resData;
}

export async function getCurrentUserProfile(): Promise<UserProfile | null> {
  const token = getAuthToken();
  if (!token) return null;
  try {
    const res = await safeFetch(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        clearAuthSession();
      }
      return null;
    }
    return res.json();
  } catch {
    return null;
  }
}


// =====================================================================
// DOCTOR REVIEW & CLINICAL PORTAL APIS
// =====================================================================

export async function requestDoctorReview(
  recordId: string,
  payload: ReviewRequestPayload
): Promise<any> {
  const res = await safeFetch(`${API_BASE}/screenings/${recordId}/request-review`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to submit review request to ophthalmologist.'));
  }
  return res.json();
}

export async function getDoctorStats(): Promise<DoctorStats> {
  const res = await safeFetch(`${API_BASE}/doctor/stats`, {
    headers: {
      ...getAuthHeaders()
    }
  });
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error('Access restricted: Doctor credentials required.');
    }
    if (res.status === 401) {
      throw new Error('Please log in with a doctor account.');
    }
    throw new Error(await readApiErrorDetail(res, 'Failed to fetch doctor portal metrics.'));
  }
  return res.json();
}

export async function getDoctorQueue(
  statusFilter?: string,
  icdrGrade?: number,
  search?: string
): Promise<DoctorQueueItem[]> {
  const params = new URLSearchParams();
  if (statusFilter && statusFilter !== 'ALL') params.append('status', statusFilter);
  if (icdrGrade !== undefined && icdrGrade !== null) params.append('icdr_grade', String(icdrGrade));
  if (search && search.trim()) params.append('search', search.trim());

  const queryString = params.toString();
  const url = queryString ? `${API_BASE}/doctor/queue?${queryString}` : `${API_BASE}/doctor/queue`;
  const res = await safeFetch(url, {
    headers: {
      ...getAuthHeaders()
    }
  });
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error('Access restricted: Doctor credentials required.');
    }
    if (res.status === 401) {
      throw new Error('Please log in with a doctor account.');
    }
    throw new Error(await readApiErrorDetail(res, 'Failed to load doctor review queue.'));
  }
  return res.json();
}

export async function submitDoctorPortalReview(
  recordId: string,
  payload: DoctorReviewActionPayload
): Promise<any> {
  const res = await safeFetch(`${API_BASE}/doctor/screenings/${recordId}/review`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    if (res.status === 403) {
      throw new Error('Access restricted: Only verified doctors can submit clinical evaluations.');
    }
    throw new Error(await readApiErrorDetail(res, 'Failed to submit clinical evaluation.'));
  }
  return res.json();
}

// =====================================================================
// CLINIC DEVICES & DIRECT RETINAL CAPTURE APIS
// =====================================================================

export async function getDoctorDevices(): Promise<ClinicDevice[]> {
  const res = await safeFetch(`${API_BASE}/doctor/devices`, {
    headers: {
      ...getAuthHeaders()
    }
  });
  if (!res.ok) {
    if (res.status === 403) throw new Error('Doctor credentials required.');
    throw new Error(await readApiErrorDetail(res, 'Failed to fetch registered devices.'));
  }
  return res.json();
}

export async function registerDoctorDevice(payload: {
  device_name: string;
  device_model: string;
  connection_type: string;
}): Promise<ClinicDevice> {
  const res = await safeFetch(`${API_BASE}/doctor/devices`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to register machine.'));
  }
  return res.json();
}

export async function deleteDoctorDevice(deviceId: number): Promise<{ status: string; message: string }> {
  const res = await safeFetch(`${API_BASE}/doctor/devices/${deviceId}`, {
    method: 'DELETE',
    headers: {
      ...getAuthHeaders()
    }
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Failed to delete device.'));
  }
  return res.json();
}

export async function captureDeviceEyeImage(formData: FormData): Promise<ScreeningDetail> {
  const res = await safeFetch(`${API_BASE}/doctor/device-capture`, {
    method: 'POST',
    headers: {
      ...getAuthHeaders()
    },
    body: formData
  });
  if (!res.ok) {
    throw new Error(await readApiErrorDetail(res, 'Device retinal capture analysis failed.'));
  }
  return res.json();
}

