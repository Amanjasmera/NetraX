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
  PatientHistoryResponse
} from '../types';

const useSameOrigin = (import.meta.env.VITE_SAME_ORIGIN || '').trim().toLowerCase() === 'true';
const rawEnvUrl = (import.meta.env.VITE_API_URL || '').trim();
const cleanEnvUrl = rawEnvUrl && rawEnvUrl !== 'undefined' && rawEnvUrl !== 'null' ? rawEnvUrl : '';
export const BACKEND_URL = useSameOrigin
  ? ''
  : (cleanEnvUrl || 'https://ai-manthan-ps14.onrender.com').replace(/\/$/, '');
export const API_ROOT = BACKEND_URL ? `${BACKEND_URL}/api` : '/api';
export const API_BASE = BACKEND_URL ? `${BACKEND_URL}/api/v1` : '/api/v1';

async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch (err: any) {
    if (err?.name === 'TypeError' || /failed to fetch|network/i.test(String(err?.message || ''))) {
      throw new Error(
        `Unable to reach the NETRA X server at ${BACKEND_URL || window.location.origin}. Please check that the backend is running.`
      );
    }
    throw err;
  }
}

/**
 * Resolves backend-served relative paths (e.g. /api/v1/files/... or /api/v1/screenings/.../report.pdf)
 * against BACKEND_URL when configured, while keeping frontend /samples/ assets relative.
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
  if (BACKEND_URL && path.startsWith('/')) {
    return `${BACKEND_URL}${path}`;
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
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.detail || `Server error: ${res.status}`);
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
    throw new Error('IQA check failed');
  }
  return res.json();
}

export async function getScreeningDetail(id: string): Promise<ScreeningDetail> {
  const headers = getAuthHeaders();
  const res = await safeFetch(`${API_BASE}/screenings/${id}`, { headers });
  if (!res.ok) {
    throw new Error(`Screening not found: ${id}`);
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
    throw new Error('Failed to fetch screenings');
  }
  return res.json();
}

export async function signOffScreening(
  recordId: string,
  clinicianNotes: string
): Promise<{ status: string; record_id: string; approval_status: string; clinician_notes: string; updated_at: string; screening: ScreeningDetail }> {
  const res = await fetch(`${API_BASE}/screenings/${recordId}/sign-off`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify({ clinician_notes: clinicianNotes }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Clinician sign-off failed.');
  }
  return res.json();
}

export async function deleteScreening(recordId: string): Promise<{ status: string; record_id: string; message: string }> {
  const res = await fetch(`${API_BASE}/screenings/${recordId}`, {
    method: 'DELETE',
    headers: getAuthHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to delete screening record.');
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
    throw new Error('Failed to fetch screenings from database');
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
  const res = await fetch(`${API_BASE}/screenings/${screeningId}/doctor-review`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(review),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to submit review');
  }
  return res.json();
}

export async function getActiveLearningStats(tag?: string): Promise<any> {
  const url = tag ? `${API_BASE}/screenings/active-learning/stats?tag=${encodeURIComponent(tag)}` : `${API_BASE}/screenings/active-learning/stats`;
  const res = await fetch(url, { headers: getAuthHeaders() });
  if (!res.ok) {
    throw new Error('Failed to fetch active learning stats');
  }
  return res.json();
}

export async function exportActiveLearningManifest(tag?: string): Promise<any> {
  const url = tag ? `${API_BASE}/screenings/active-learning/export?tag=${encodeURIComponent(tag)}` : `${API_BASE}/screenings/active-learning/export`;
  const res = await fetch(url, { headers: getAuthHeaders() });
  if (!res.ok) {
    throw new Error('Failed to export active learning manifest');
  }
  return res.json();
}

export async function getSystemHealth(): Promise<SystemHealth> {
  const res = await fetch(`${API_BASE}/health`);
  if (!res.ok) {
    throw new Error('Health check failed');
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

export async function getPatientHistory(patientId: number): Promise<PatientHistoryResponse> {
  const res = await safeFetch(`${API_ROOT}/patients/${patientId}/history`, {
    headers: getAuthHeaders(),
  });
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

// =====================================================================
// AUTHENTICATION & RBAC APIS
// =====================================================================

export async function loginUser(
  identifier: string,
  password: string,
  role?: string
): Promise<AuthSession> {
  const payload: any = { password };
  if (identifier.includes('@')) {
    payload.email = identifier.trim();
  } else {
    payload.username = identifier.trim();
    payload.email = identifier.trim();
  }
  if (role) {
    payload.role = role.toLowerCase();
  }

  const res = await safeFetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Login failed. Please check credentials.');
  }

  const data = await res.json();
  const token = data.access_token || data.token;
  const userRole = (data.role || (data.user && data.user.role) || role || 'user').toLowerCase();
  const user = data.user || {
    id: data.id || '1',
    full_name: data.full_name || identifier,
    email: data.email || identifier,
    role: userRole === 'doctor' ? 'Doctor' : 'User'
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

export async function registerUser(data: {
  full_name: string;
  email: string;
  password: string;
  role: string;
  license_id?: string;
  license_number?: string;
  username?: string;
}): Promise<AuthSession> {
  const payload = {
    ...data,
    role: data.role.toLowerCase()
  };

  const res = await safeFetch(`${API_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Registration failed.');
  }

  const resData = await res.json();
  const token = resData.access_token || resData.token;
  const userRole = (resData.role || (resData.user && resData.user.role) || data.role || 'user').toLowerCase();
  const user = resData.user || {
    id: resData.id || '1',
    full_name: data.full_name,
    email: data.email,
    role: userRole === 'doctor' ? 'Doctor' : 'User',
    license_id: data.license_id
  };

  setAuthSession(token, user, userRole);
  return {
    token,
    access_token: token,
    role: userRole,
    full_name: resData.full_name || data.full_name,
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
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to update profile.');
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
    const res = await fetch(`${API_BASE}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      if (res.status === 401) {
        clearAuthSession();
      }
      return null;
    }
    return res.json();
  } catch {
    return null;
  }
}

export async function demoSwitchRole(role: string): Promise<AuthSession> {
  const res = await safeFetch(`${API_BASE}/auth/demo-switch?role=${encodeURIComponent(role)}`, {
    method: 'POST',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Demo switch failed');
  }
  const resData = await res.json();
  const token = resData.access_token || resData.token;
  const user = resData.user;
  const userRole = (resData.role || user.role).toLowerCase();
  setAuthSession(token, user, userRole);
  return {
    token,
    access_token: token,
    role: userRole,
    full_name: resData.full_name || user.full_name,
    user
  };
}


// =====================================================================
// DOCTOR REVIEW & CLINICAL PORTAL APIS
// =====================================================================

export async function requestDoctorReview(
  recordId: string,
  payload: ReviewRequestPayload
): Promise<any> {
  const res = await fetch(`${API_BASE}/screenings/${recordId}/request-review`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to submit review request to ophthalmologist.');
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
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to fetch doctor portal metrics.');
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
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to load doctor review queue.');
  }
  return res.json();
}

export async function submitDoctorPortalReview(
  recordId: string,
  payload: DoctorReviewActionPayload
): Promise<any> {
  const res = await fetch(`${API_BASE}/doctor/screenings/${recordId}/review`, {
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
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to submit clinical evaluation.');
  }
  return res.json();
}

// =====================================================================
// CLINIC DEVICES & DIRECT RETINAL CAPTURE APIS
// =====================================================================

export async function getDoctorDevices(): Promise<ClinicDevice[]> {
  const res = await fetch(`${API_BASE}/doctor/devices`, {
    headers: {
      ...getAuthHeaders()
    }
  });
  if (!res.ok) {
    if (res.status === 403) throw new Error('Doctor credentials required.');
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to fetch registered devices.');
  }
  return res.json();
}

export async function registerDoctorDevice(payload: {
  device_name: string;
  device_model: string;
  connection_type: string;
}): Promise<ClinicDevice> {
  const res = await fetch(`${API_BASE}/doctor/devices`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders()
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to register machine.');
  }
  return res.json();
}

export async function deleteDoctorDevice(deviceId: number): Promise<{ status: string; message: string }> {
  const res = await fetch(`${API_BASE}/doctor/devices/${deviceId}`, {
    method: 'DELETE',
    headers: {
      ...getAuthHeaders()
    }
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Failed to delete device.');
  }
  return res.json();
}

export async function captureDeviceEyeImage(formData: FormData): Promise<ScreeningDetail> {
  const res = await fetch(`${API_BASE}/doctor/device-capture`, {
    method: 'POST',
    headers: {
      ...getAuthHeaders()
    },
    body: formData
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || 'Device retinal capture analysis failed.');
  }
  return res.json();
}

