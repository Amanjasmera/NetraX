import React, { useEffect, useRef, useState } from 'react';
import {
  Stethoscope,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Eye,
  Phone,
  MessageSquare,
  Search,
  RefreshCw,
  Send,
  Check,
  FileText,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  GitCompare,
  Sparkles,
  AlertCircle,
  Calendar,
} from 'lucide-react';
import {
  DoctorStats,
  DoctorQueueItem,
  DoctorQueueScanItem,
  DoctorReviewActionPayload,
  PatientHistoryResponse,
  UserProfile,
} from '../types';
import {
  getDoctorStats,
  getDoctorQueue,
  getPatientHistory,
  submitDoctorPortalReview,
  verifyRetinalScan,
  getUserRole,
  getStoredUser,
  resolveAssetUrl,
} from '../services/api';

interface DoctorPortalProps {
  activeSection?: 'queue' | 'machine-capture';
  onSectionChange?: (section: 'queue' | 'machine-capture') => void;
  onPendingCountChange?: (count: number) => void;
  onNavigateHome?: () => void;
  onOpenLoginModal?: () => void;
}

const PRESET_CLINICAL_ACTIONS: {
  label: string;
  monthsOffset?: number;
  daysOffset?: number;
  reviewStatus: 'REVIEWED' | 'URGENT_FOLLOWUP';
}[] = [
  { label: 'Follow-up in 6 months', monthsOffset: 6, reviewStatus: 'REVIEWED' },
  { label: 'Follow-up in 3 months', monthsOffset: 3, reviewStatus: 'REVIEWED' },
  { label: 'Urgent OCT Scan', daysOffset: 7, reviewStatus: 'URGENT_FOLLOWUP' },
  { label: 'Laser Photocoagulation', daysOffset: 7, reviewStatus: 'URGENT_FOLLOWUP' },
  { label: 'Anti-VEGF Injection', daysOffset: 7, reviewStatus: 'URGENT_FOLLOWUP' },
  { label: 'Routine Annual Screening', monthsOffset: 12, reviewStatus: 'REVIEWED' },
];

const ICDR_GRADE_OPTIONS = [
  { grade: 0, label: 'Grade 0 — No Apparent DR' },
  { grade: 1, label: 'Grade 1 — Mild NPDR' },
  { grade: 2, label: 'Grade 2 — Moderate NPDR' },
  { grade: 3, label: 'Grade 3 — Severe NPDR' },
  { grade: 4, label: 'Grade 4 — Proliferative DR' },
];

function computeFollowUpIsoDate(monthsOffset?: number, daysOffset?: number): string {
  const dt = new Date();
  if (typeof monthsOffset === 'number') {
    dt.setMonth(dt.getMonth() + monthsOffset);
  } else if (typeof daysOffset === 'number') {
    dt.setDate(dt.getDate() + daysOffset);
  }
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const DoctorPortal: React.FC<DoctorPortalProps> = ({
  onPendingCountChange,
  onNavigateHome,
  onOpenLoginModal,
}) => {
  const currentRole = (getUserRole() || '').toLowerCase();
  const currentUser: UserProfile | null = getStoredUser();
  const isDoctor = ['doctor', 'clinician', 'admin'].includes(currentRole);

  // KPI & Queue state
  const [stats, setStats] = useState<DoctorStats>({
    pending_reviews: 0,
    high_risk_cases: 0,
    completed_reviews: 0,
    total_screenings: 0,
  });
  const [queue, setQueue] = useState<DoctorQueueItem[]>([]);
  const [selectedCase, setSelectedCase] = useState<DoctorQueueItem | null>(null);
  const [activeScan, setActiveScan] = useState<DoctorQueueScanItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [statsLoading, setStatsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [gradeFilter, setGradeFilter] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Synchronized Side-by-Side Zoom (1x..4x) & Pan
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Doctor Sign-Off & Action Form state
  const [decisionMode, setDecisionMode] = useState<'agree' | 'override'>('agree');
  const [confirmedGrade, setConfirmedGrade] = useState<number>(0);
  const [actionStatus, setActionStatus] = useState<string>('REVIEWED');
  const [recommendedAction, setRecommendedAction] = useState<string>('Follow-up in 6 months');
  const [nextFollowupDate, setNextFollowupDate] = useState<string>(() => computeFollowUpIsoDate(6));
  const [doctorSuggestion, setDoctorSuggestion] = useState<string>('');
  const [submittingReview, setSubmittingReview] = useState<boolean>(false);
  const [submitSuccess, setSubmitSuccess] = useState<boolean>(false);
  const [reviewFormError, setReviewFormError] = useState<string | null>(null);
  const [isEditingReview, setIsEditingReview] = useState<boolean>(false);

  // Repeat-Patient Visit History Comparison state
  const [patientHistory, setPatientHistory] = useState<PatientHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [comparePreviousVisit, setComparePreviousVisit] = useState<boolean>(false);

  const isCaseSignedOff = (c?: DoctorQueueItem | null, s?: DoctorQueueScanItem | null): boolean => {
    if (!c) return false;
    if (s) return Boolean(s.verified_at);
    return (
      c.visit_status === 'verified' ||
      c.review_status === 'REVIEWED' ||
      c.review_status === 'URGENT_FOLLOWUP'
    );
  };

  const getPriorityTier = (item: DoctorQueueItem): 1 | 2 | 3 => {
    const signed = isCaseSignedOff(item, null);
    const grade = item.predicted_grade ?? item.icdr_grade ?? 0;
    const isLowConf = Boolean(
      item.needs_doctor_review ||
        item.is_uncertain ||
        (Array.isArray(item.prediction_set) && item.prediction_set.length > 1) ||
        item.priority_level === 'uncertain'
    );
    if (!signed && (grade >= 3 || item.priority_level === 'high')) return 1; // Red: High Risk
    if (!signed && isLowConf) return 2; // Amber: Low Confidence / Uncertain
    return 3; // Green/Slate: Routine or Verified
  };

  const sortQueueByClinicalPriority = (items: DoctorQueueItem[]): DoctorQueueItem[] => {
    return [...items].sort((a, b) => {
      const ta = getPriorityTier(a);
      const tb = getPriorityTier(b);
      if (ta !== tb) return ta - tb;
      const sa = isCaseSignedOff(a, null) ? 1 : 0;
      const sb = isCaseSignedOff(b, null) ? 1 : 0;
      if (sa !== sb) return sa - sb;
      const ga = a.predicted_grade ?? a.icdr_grade ?? 0;
      const gb = b.predicted_grade ?? b.icdr_grade ?? 0;
      if (gb !== ga) return gb - ga;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  };

  const loadStats = async () => {
    try {
      setStatsLoading(true);
      const data = await getDoctorStats();
      setStats(data);
      onPendingCountChange?.(data.pending_reviews);
    } catch (err) {
      console.warn('Stats load failed:', err);
    } finally {
      setStatsLoading(false);
    }
  };

  const loadQueue = async () => {
    try {
      setLoading(true);
      setError(null);
      const parsedGrade = gradeFilter !== 'ALL' ? parseInt(gradeFilter, 10) : undefined;
      const rawItems = await getDoctorQueue(statusFilter, parsedGrade, searchTerm);
      const sortedItems = sortQueueByClinicalPriority(rawItems);
      setQueue(sortedItems);
      if (sortedItems.length > 0) {
        if (!selectedCase || !sortedItems.some((i) => i.record_id === selectedCase.record_id)) {
          setSelectedCase(sortedItems[0]);
        } else {
          const updatedSelected = sortedItems.find((i) => i.record_id === selectedCase.record_id);
          if (updatedSelected) setSelectedCase(updatedSelected);
        }
      } else {
        setSelectedCase(null);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch Doctor Cabin queue.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isDoctor) {
      loadStats();
      loadQueue();
    }
  }, [isDoctor, statusFilter, gradeFilter]);

  const searchMountedRef = useRef(false);
  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return;
    }
    if (!isDoctor) return;
    const timer = window.setTimeout(() => {
      loadQueue();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  // Synchronize selected case form & fetch repeat-patient history
  useEffect(() => {
    if (!selectedCase) {
      setActiveScan(null);
      setPatientHistory(null);
      setComparePreviousVisit(false);
      return;
    }

    const visitScans = selectedCase.visit_scans || [];
    const initialScan =
      visitScans.find((s) => s.scan_id === selectedCase.scan_id) || visitScans[0] || null;
    setActiveScan(initialScan);

    const baseGrade = initialScan?.ai_icdr_grade ?? selectedCase.icdr_grade;
    const overrideGrade = initialScan?.doctor_override_grade ?? selectedCase.doctor_final_grade;
    const wasOverridden = Boolean(
      (overrideGrade != null && overrideGrade !== baseGrade) || selectedCase.ai_overridden
    );
    setDecisionMode(wasOverridden ? 'override' : 'agree');
    setConfirmedGrade(overrideGrade ?? baseGrade);

    const defaultPreset = baseGrade >= 3 ? PRESET_CLINICAL_ACTIONS[2] : PRESET_CLINICAL_ACTIONS[0];
    const signed = isCaseSignedOff(selectedCase, initialScan);
    setActionStatus(
      selectedCase.review_status === 'URGENT_FOLLOWUP' || selectedCase.review_status === 'REVIEWED'
        ? selectedCase.review_status
        : defaultPreset.reviewStatus
    );
    setDoctorSuggestion(
      signed ? initialScan?.doctor_notes || selectedCase.doctor_suggestion || '' : ''
    );
    setRecommendedAction(
      signed
        ? initialScan?.recommended_action || selectedCase.recommended_action || defaultPreset.label
        : defaultPreset.label
    );
    setNextFollowupDate(
      selectedCase.next_followup_date ||
        computeFollowUpIsoDate(defaultPreset.monthsOffset, defaultPreset.daysOffset)
    );
    setIsEditingReview(false);
    setReviewFormError(null);
    setSubmitSuccess(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setComparePreviousVisit(false);

    const pid = selectedCase.patient?.id;
    if (typeof pid === 'number' && pid > 0) {
      setHistoryLoading(true);
      getPatientHistory(pid)
        .then((hist) => setPatientHistory(hist))
        .catch(() => setPatientHistory(null))
        .finally(() => setHistoryLoading(false));
    } else {
      setPatientHistory(null);
    }
  }, [selectedCase?.record_id]);

  const handleSelectVisitScan = (scan: DoctorQueueScanItem) => {
    if (!selectedCase) return;
    setActiveScan(scan);
    const isOverridden =
      scan.doctor_override_grade != null && scan.doctor_override_grade !== scan.ai_icdr_grade;
    setDecisionMode(isOverridden ? 'override' : 'agree');
    setConfirmedGrade(scan.doctor_override_grade ?? scan.ai_icdr_grade);
    const signed = Boolean(scan.verified_at);
    const defaultPreset = scan.ai_icdr_grade >= 3 ? PRESET_CLINICAL_ACTIONS[2] : PRESET_CLINICAL_ACTIONS[0];
    setDoctorSuggestion(signed ? scan.doctor_notes || '' : '');
    setRecommendedAction(
      signed ? scan.recommended_action || defaultPreset.label : defaultPreset.label
    );
    setNextFollowupDate(
      selectedCase.next_followup_date ||
        computeFollowUpIsoDate(defaultPreset.monthsOffset, defaultPreset.daysOffset)
    );
    setIsEditingReview(false);
    setReviewFormError(null);
    setSubmitSuccess(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Synchronized Zoom (1x to 4x) & Pan Controls
  const handleZoomIn = () => setZoom((z) => Math.min(4, Number((z + 0.5).toFixed(2))));
  const handleZoomOut = () => {
    setZoom((z) => {
      const next = Math.max(1, Number((z - 0.5).toFixed(2)));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  };
  const handleResetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (zoom > 1) {
      setIsDragging(true);
      setDragStart({ x: e.clientX - pan.x, y: e.clientY - pan.y });
    }
  };
  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDragging && zoom > 1) {
      setPan({ x: e.clientX - dragStart.x, y: e.clientY - dragStart.y });
    }
  };
  const handleMouseUp = () => setIsDragging(false);

  const handleSelectPresetAction = (actionLabel: string) => {
    setRecommendedAction(actionLabel);
    const preset = PRESET_CLINICAL_ACTIONS.find((p) => p.label === actionLabel);
    if (preset) {
      setActionStatus(preset.reviewStatus);
      setNextFollowupDate(computeFollowUpIsoDate(preset.monthsOffset, preset.daysOffset));
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase) return;
    if (!doctorSuggestion.trim()) {
      setReviewFormError('Please enter Clinical Notes before verifying the scan.');
      return;
    }

    try {
      setSubmittingReview(true);
      setReviewFormError(null);
      const baseGrade = activeScan?.ai_icdr_grade ?? selectedCase.icdr_grade;
      const finalGrade = decisionMode === 'override' ? confirmedGrade : baseGrade;
      const targetScanId = activeScan?.scan_id ?? selectedCase.scan_id;

      let updatedReviewStatus = actionStatus;
      let updatedReviewedAt = new Date().toISOString();

      if (targetScanId) {
        const scanRes = await verifyRetinalScan(targetScanId, {
          doctor_override_grade: finalGrade,
          doctor_notes: doctorSuggestion.trim(),
          recommended_action: recommendedAction.trim() || undefined,
          next_followup_date: nextFollowupDate || null,
          review_status: actionStatus,
        });
        updatedReviewStatus =
          actionStatus === 'URGENT_FOLLOWUP'
            ? 'URGENT_FOLLOWUP'
            : scanRes.visit_status === 'verified'
            ? 'REVIEWED'
            : actionStatus;
        updatedReviewedAt = scanRes.verified_at || updatedReviewedAt;

        if (activeScan) {
          setActiveScan((prev) =>
            prev
              ? {
                  ...prev,
                  doctor_override_grade: scanRes.doctor_override_grade ?? finalGrade,
                  doctor_notes: scanRes.doctor_notes ?? doctorSuggestion.trim(),
                  recommended_action: scanRes.recommended_action ?? recommendedAction.trim(),
                  verified_at: updatedReviewedAt,
                }
              : prev
          );
        }
      } else {
        const payload: DoctorReviewActionPayload = {
          doctor_suggestion: doctorSuggestion.trim(),
          review_status: actionStatus,
          confirmed_grade: finalGrade,
          doctor_final_grade: finalGrade,
        };
        const res = await submitDoctorPortalReview(selectedCase.record_id, payload);
        updatedReviewStatus = res.review_status || actionStatus;
        updatedReviewedAt = res.reviewed_at || updatedReviewedAt;
      }

      setSubmitSuccess(true);
      setIsEditingReview(false);
      setSelectedCase((prev) =>
        prev
          ? {
              ...prev,
              review_status: updatedReviewStatus,
              visit_status: 'verified',
              next_followup_date: nextFollowupDate || prev.next_followup_date,
              recommended_action: recommendedAction.trim() || prev.recommended_action,
              doctor_suggestion: doctorSuggestion.trim(),
              doctor_final_grade: finalGrade,
              ai_overridden: finalGrade !== baseGrade,
              reviewed_by_doctor_name: currentUser?.full_name || prev.reviewed_by_doctor_name,
              reviewed_at: updatedReviewedAt,
            }
          : prev
      );

      await loadStats();
      await loadQueue();
    } catch (err: any) {
      setReviewFormError(err.message || 'Failed to save clinical verification.');
    } finally {
      setSubmittingReview(false);
    }
  };

  if (!isDoctor) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full p-8 rounded-3xl bg-[#0F172A] border border-amber-500/35 text-center shadow-2xl space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-400 mx-auto flex items-center justify-center">
            <Stethoscope className="w-8 h-8" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-white font-heading">
              Doctor Cabin Dashboard — Clinician Sign-In Required
            </h2>
            <p className="text-xs text-slate-400 mt-2 leading-relaxed">
              Only licensed ophthalmologists can access the priority patient queue, review Grad-CAM heatmaps, override ICDR grades, and issue signed clinical reports.
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-white/5 text-xs text-slate-300">
            Signed in as: <span className="font-semibold text-white">{currentUser?.full_name || 'Guest'}</span> ({currentUser?.role || 'technician'})
          </div>
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            {onOpenLoginModal && (
              <button
                type="button"
                onClick={onOpenLoginModal}
                className="flex-1 py-3 px-4 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs transition"
              >
                Sign In as Doctor
              </button>
            )}
            {onNavigateHome && (
              <button
                type="button"
                onClick={onNavigateHome}
                className="flex-1 py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs transition"
              >
                Back to Desk
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Derive inspection fields for currently active scan
  const inspectIsRetake =
    String(activeScan?.quality_status || selectedCase?.quality_status || 'PASS').toUpperCase() !== 'PASS';
  const inspectAiGrade =
    activeScan?.predicted_grade ??
    activeScan?.ai_icdr_grade ??
    selectedCase?.predicted_grade ??
    selectedCase?.icdr_grade ??
    0;
  const inspectPredSet: number[] =
    Array.isArray(activeScan?.prediction_set) && activeScan.prediction_set.length > 0
      ? activeScan.prediction_set
      : Array.isArray(selectedCase?.prediction_set) && selectedCase.prediction_set.length > 0
      ? selectedCase.prediction_set
      : inspectIsRetake
      ? []
      : [inspectAiGrade];
  const inspectLowConfidence = Boolean(
    activeScan?.needs_doctor_review ??
      selectedCase?.needs_doctor_review ??
      selectedCase?.is_uncertain ??
      inspectPredSet.length > 1
  );
  const inspectClinicalSummary = activeScan?.clinical_summary ?? selectedCase?.clinical_summary ?? null;

  const rawUrl = activeScan?.original_image_url || selectedCase?.raw_image_url;
  const heatmapUrl = activeScan?.gradcam_image_url || selectedCase?.heatmap_image_url;

  // Locate previous visit & matching eye scan for repeat-patient comparison
  const currentVisitId = selectedCase?.visit_id;
  const previousVisits = (patientHistory?.visits || []).filter((v) => v.visit_id !== currentVisitId);
  const previousVisit = previousVisits[0] || null;
  const targetEyeCode = activeScan?.eye_side || (String(selectedCase?.eye_side || '').toUpperCase().includes('OS') ? 'OS' : 'OD');
  const previousEyeScan = previousVisit
    ? previousVisit.scans.find((s) => s.eye_side === targetEyeCode) || previousVisit.scans[0] || null
    : null;
  const hasMultipleVisits = (patientHistory?.visit_count ?? 0) >= 2 && Boolean(previousVisit);

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-4 animate-fade-in">
      {/* Compact Doctor Cabin Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-white/10">
        <div className="flex items-center space-x-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/30 text-teal-400 flex items-center justify-center shrink-0">
            <Stethoscope className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <h1 className="text-base sm:text-lg font-semibold text-white tracking-tight">
                Doctor Cabin Dashboard
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-teal-500/15 text-teal-300 border border-teal-500/30">
                Clinical Verification
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              Clinician: <span className="text-slate-200 font-medium">{currentUser?.full_name || 'Ophthalmologist'}</span>
              {currentUser?.license_id && <span className="text-slate-400"> • License {currentUser.license_id}</span>}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            loadStats();
            loadQueue();
          }}
          className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs font-medium text-slate-200 hover:text-white transition self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Live Queue</span>
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('PENDING_REVIEW')}
          className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
            statusFilter === 'PENDING_REVIEW' ? 'border-amber-400/50 shadow-md' : 'border-white/10 hover:border-amber-500/35'
          }`}
        >
          <div>
            <span className="text-xs text-slate-400 block font-medium">Pending Reviews</span>
            <div className="text-xl font-bold text-amber-300 tabular-nums mt-0.5">
              {statsLoading ? '—' : stats.pending_reviews}
            </div>
          </div>
          <Clock className="w-5 h-5 text-amber-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('HIGH_RISK')}
          className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
            statusFilter === 'HIGH_RISK' ? 'border-rose-400/50 shadow-md' : 'border-white/10 hover:border-rose-500/35'
          }`}
        >
          <div>
            <span className="text-xs text-slate-400 block font-medium">High Risk (Grade 3–4)</span>
            <div className="text-xl font-bold text-rose-300 tabular-nums mt-0.5">
              {statsLoading ? '—' : stats.high_risk_cases}
            </div>
          </div>
          <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('REVIEWED')}
          className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
            statusFilter === 'REVIEWED' ? 'border-teal-400/50 shadow-md' : 'border-white/10 hover:border-teal-500/35'
          }`}
        >
          <div>
            <span className="text-xs text-slate-400 block font-medium">Verified / Completed</span>
            <div className="text-xl font-bold text-teal-300 tabular-nums mt-0.5">
              {statsLoading ? '—' : stats.completed_reviews}
            </div>
          </div>
          <CheckCircle2 className="w-5 h-5 text-teal-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('ALL')}
          className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
            statusFilter === 'ALL' ? 'border-sky-400/50 shadow-md' : 'border-white/10 hover:border-sky-500/35'
          }`}
        >
          <div>
            <span className="text-xs text-slate-400 block font-medium">Total Clinic Visits</span>
            <div className="text-xl font-bold text-sky-300 tabular-nums mt-0.5">
              {statsLoading ? '—' : stats.total_screenings}
            </div>
          </div>
          <Eye className="w-5 h-5 text-sky-400 shrink-0" />
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Equal-Height Two-Column Clinical Dashboard */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* LEFT COLUMN (4 Cols): Priority Live Patient Queue */}
        <div className="lg:col-span-4 min-w-0 h-full flex flex-col bg-[#0b1324] border border-white/10 rounded-2xl p-4 sm:p-5 shadow-xl">
          <div className="shrink-0 space-y-3 pb-3 border-b border-white/10">
            <div className="grid grid-cols-4 gap-1 p-1 bg-slate-950 rounded-xl border border-white/10 text-[11px] font-medium">
              {[
                { key: 'ALL', label: 'All' },
                { key: 'PENDING_REVIEW', label: `Pending (${stats.pending_reviews})` },
                { key: 'HIGH_RISK', label: 'High Risk' },
                { key: 'REVIEWED', label: 'Verified' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setStatusFilter(t.key)}
                  className={`py-1.5 px-1.5 rounded-lg transition text-center truncate ${
                    statusFilter === t.key
                      ? 'bg-sky-500 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search patient, ID, or phone..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400"
                />
              </div>
              <select
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value)}
                className="bg-slate-950 text-xs text-white border border-white/10 rounded-xl px-2.5 py-1.5 focus:outline-none focus:border-teal-400"
              >
                <option value="ALL">All Stages</option>
                <option value="4">Grade 4</option>
                <option value="3">Grade 3</option>
                <option value="2">Grade 2</option>
                <option value="1">Grade 1</option>
                <option value="0">Grade 0</option>
              </select>
            </div>
          </div>

          <div className="flex-1 min-h-[300px] max-h-[760px] overflow-y-auto py-3 pr-1 space-y-2">
            {loading ? (
              <div className="h-48 flex flex-col items-center justify-center text-slate-400 text-xs space-y-2">
                <RefreshCw className="w-5 h-5 animate-spin text-teal-400" />
                <p>Loading priority patient queue...</p>
              </div>
            ) : queue.length === 0 ? (
              <div className="h-48 flex flex-col items-center justify-center text-center px-4 text-slate-400 text-xs space-y-1.5 rounded-xl bg-slate-950/50 border border-white/5">
                <CheckCircle2 className="w-7 h-7 text-teal-400 opacity-60" />
                <p className="font-medium text-slate-200">No patient cases match this filter.</p>
                <p className="text-[11px] text-slate-400">
                  Submit a scan from Reception / Technician Desk to populate the live queue.
                </p>
              </div>
            ) : (
              queue.map((item) => {
                const isSelected = selectedCase?.record_id === item.record_id;
                const tier = getPriorityTier(item);
                const signed = isCaseSignedOff(item, null);
                const grade = item.predicted_grade ?? item.icdr_grade ?? 0;
                const predSet =
                  Array.isArray(item.prediction_set) && item.prediction_set.length > 0
                    ? item.prediction_set
                    : [grade];

                const tierStyle =
                  tier === 1
                    ? 'border-rose-500/60 bg-rose-950/25 hover:bg-rose-950/40'
                    : tier === 2
                    ? 'border-amber-500/55 bg-amber-950/20 hover:bg-amber-950/35'
                    : 'border-white/10 bg-slate-950/60 hover:bg-slate-900/70';

                return (
                  <div
                    key={item.record_id}
                    onClick={() => setSelectedCase(item)}
                    className={`p-3 rounded-xl border transition cursor-pointer ${
                      isSelected ? 'ring-2 ring-teal-400/80 bg-slate-900 border-teal-400/70' : tierStyle
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center space-x-1.5 flex-wrap gap-y-0.5">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              tier === 1
                                ? 'bg-rose-500'
                                : tier === 2
                                ? 'bg-amber-400'
                                : 'bg-emerald-400'
                            }`}
                          />
                          {item.patient.patient_code && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-teal-300 border border-white/10">
                              {item.patient.patient_code}
                            </span>
                          )}
                          <span className="font-semibold text-white text-xs sm:text-sm truncate">
                            {item.patient_name}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                          {item.age ? `${item.age}y, ${item.gender} • ` : ''}
                          {item.eye_side}
                          {item.visit_scans && item.visit_scans.length > 1 ? ' (OD + OS)' : ''}
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                            tier === 1
                              ? 'bg-rose-500/20 text-rose-300 border-rose-500/45'
                              : tier === 2
                              ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                              : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                          }`}
                        >
                          Grade {grade} [{predSet.join(',')}]
                        </span>
                        {tier === 1 ? (
                          <span className="text-[10px] font-bold text-rose-300">High Risk</span>
                        ) : tier === 2 ? (
                          <span className="text-[10px] font-bold text-amber-300">Low Confidence</span>
                        ) : signed ? (
                          <span className="text-[10px] font-semibold text-emerald-300">Verified</span>
                        ) : (
                          <span className="text-[10px] font-medium text-slate-400">Routine Pending</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="pt-2.5 border-t border-white/10 text-[11px] text-slate-400 flex items-center justify-between">
            <span>Showing {queue.length} cases (Priority Ordered)</span>
            <span className="text-slate-500">🔴 High • 🟡 Uncertain • 🟢 Routine</span>
          </div>
        </div>

        {/* RIGHT COLUMN (8 Cols): Inspection, Sync Zoom/Pan Viewer, History Compare & Verify */}
        <div className="lg:col-span-8 min-w-0 h-full flex flex-col bg-[#0b1324] border border-white/10 rounded-2xl p-5 shadow-xl space-y-4">
          {!selectedCase ? (
            <div className="flex-1 min-h-[360px] flex flex-col items-center justify-center text-center p-6 text-slate-400 space-y-2.5">
              <Stethoscope className="w-10 h-10 text-slate-600" />
              <h3 className="text-base font-semibold text-white">No Patient Selected</h3>
              <p className="text-xs max-w-md text-slate-400">
                Select a patient screening from the priority queue on the left to inspect retinal scans side-by-side and record your verification.
              </p>
            </div>
          ) : (
            <>
              {/* Patient Banner + 1-Click Branded Clinic PDF */}
              <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center flex-wrap gap-2">
                    {selectedCase.patient.patient_code && (
                      <span className="px-2 py-0.5 rounded-md bg-teal-500/15 border border-teal-500/35 text-[11px] font-mono font-bold text-teal-300">
                        {selectedCase.patient.patient_code}
                      </span>
                    )}
                    <h2 className="text-base font-semibold text-white">{selectedCase.patient_name}</h2>
                    {selectedCase.age && (
                      <span className="text-xs text-slate-400">
                        ({selectedCase.age} yrs, {selectedCase.gender})
                      </span>
                    )}
                    {inspectLowConfidence && (
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/50">
                        Low Confidence – Doctor Review Required
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">
                    DM: <span className="text-slate-200">{selectedCase.patient.diabetes_years != null ? `${selectedCase.patient.diabetes_years} yrs` : selectedCase.patient.diabetes_history || 'N/A'}</span>
                    {selectedCase.patient.blood_sugar && (
                      <> • Sugar: <span className="text-slate-200">{selectedCase.patient.blood_sugar}</span></>
                    )}
                    {selectedCase.patient.blood_pressure && (
                      <> • BP: <span className="text-slate-200">{selectedCase.patient.blood_pressure}</span></>
                    )}
                    {selectedCase.patient.phone && (
                      <> • Phone: <span className="text-slate-200 font-mono">{selectedCase.patient.phone}</span></>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap shrink-0">
                  <a
                    href={
                      resolveAssetUrl(
                        selectedCase.visit_id
                          ? `/api/visits/${selectedCase.visit_id}/report.pdf`
                          : `/api/v1/screenings/${selectedCase.record_id}/report.pdf`
                      ) || '#'
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 text-xs font-semibold transition"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>1-Click Branded PDF</span>
                  </a>

                  {selectedCase.patient.phone && (
                    <>
                      <a
                        href={`tel:${selectedCase.patient.phone.replace(/[^0-9+]/g, '')}`}
                        className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-300 text-xs font-semibold transition"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>Call</span>
                      </a>
                      <a
                        href={`https://wa.me/${selectedCase.patient.phone.replace(/[^0-9]/g, '')}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold transition"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>WhatsApp</span>
                      </a>
                    </>
                  )}
                </div>
              </div>

              {/* Visit OD / OS Switcher + Sync Viewer Controls + Compare Previous Visit Toggle */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/75 border border-white/10">
                <div className="flex items-center gap-2 flex-wrap">
                  {selectedCase.visit_scans && selectedCase.visit_scans.length > 0 ? (
                    selectedCase.visit_scans.map((scan) => {
                      const isCurrent = (activeScan?.scan_id ?? selectedCase.scan_id) === scan.scan_id;
                      return (
                        <button
                          key={scan.scan_id}
                          type="button"
                          onClick={() => handleSelectVisitScan(scan)}
                          className={`px-3 py-1 rounded-lg border text-xs font-semibold flex items-center space-x-1.5 transition ${
                            isCurrent
                              ? 'bg-teal-500/20 border-teal-400 text-white'
                              : 'bg-slate-900 border-white/10 text-slate-300 hover:text-white'
                          }`}
                        >
                          <span>{scan.eye_side === 'OD' ? 'Right Eye (OD)' : 'Left Eye (OS)'}</span>
                          <span className="font-mono text-[11px] text-sky-300">
                            G{scan.doctor_override_grade ?? scan.ai_icdr_grade}
                          </span>
                          {scan.verified_at && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                        </button>
                      );
                    })
                  ) : (
                    <span className="text-xs font-semibold text-teal-300">{selectedCase.eye_side}</span>
                  )}

                  {hasMultipleVisits && (
                    <button
                      type="button"
                      onClick={() => setComparePreviousVisit((v) => !v)}
                      className={`px-3 py-1 rounded-lg border text-xs font-semibold flex items-center space-x-1.5 transition ${
                        comparePreviousVisit
                          ? 'bg-sky-500 text-slate-950 border-sky-400'
                          : 'bg-slate-900 border-sky-500/35 text-sky-300 hover:bg-sky-500/15'
                      }`}
                    >
                      <GitCompare className="w-3.5 h-3.5" />
                      <span>Compare Previous Visit</span>
                    </button>
                  )}
                  {historyLoading && <span className="text-[11px] text-slate-500">Checking history...</span>}
                </div>

                {/* Synchronized Zoom (1x-4x) & Reset Controls */}
                <div className="flex items-center space-x-1.5 text-xs">
                  <span className="text-slate-400 text-[11px] mr-1">Sync View:</span>
                  <button
                    type="button"
                    onClick={handleZoomOut}
                    disabled={zoom <= 1}
                    className="p-1.5 rounded-lg bg-slate-900 border border-white/10 text-slate-300 hover:text-white disabled:opacity-40"
                    title="Zoom Out"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono text-[11px] text-teal-300 w-10 text-center">
                    {zoom.toFixed(1)}x
                  </span>
                  <button
                    type="button"
                    onClick={handleZoomIn}
                    disabled={zoom >= 4}
                    className="p-1.5 rounded-lg bg-slate-900 border border-white/10 text-slate-300 hover:text-white disabled:opacity-40"
                    title="Zoom In (up to 4x)"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleResetView}
                    disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
                    className="px-2 py-1 rounded-lg bg-slate-900 border border-white/10 text-[11px] text-slate-300 hover:text-white disabled:opacity-40 flex items-center space-x-1"
                    title="Reset Synchronized View"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Reset</span>
                  </button>
                </div>
              </div>

              {/* Side-by-Side Original Fundus Image & Grad-CAM Lesion Heatmap (Synchronized Zoom + Pan) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  { title: 'Original Fundus Photo', url: rawUrl, emptyText: 'Original scan unavailable' },
                  { title: 'Grad-CAM Lesion Heatmap', url: heatmapUrl, emptyText: 'Heatmap unavailable' },
                ].map((pane) => (
                  <div key={pane.title} className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-300 font-semibold px-1">
                      <span>{pane.title}</span>
                      {zoom > 1 && <span className="text-sky-400">Click &amp; drag to pan both</span>}
                    </div>
                    <div
                      onMouseDown={handleMouseDown}
                      onMouseMove={handleMouseMove}
                      onMouseUp={handleMouseUp}
                      onMouseLeave={handleMouseUp}
                      className={`relative aspect-[4/3] max-h-[260px] w-full rounded-xl overflow-hidden bg-slate-950 border border-white/10 flex items-center justify-center select-none ${
                        zoom > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
                      }`}
                    >
                      {pane.url ? (
                        <img
                          src={resolveAssetUrl(pane.url)}
                          alt={pane.title}
                          draggable={false}
                          style={{
                            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                            transition: isDragging ? 'none' : 'transform 0.12s ease-out',
                          }}
                          className="w-full h-full object-contain pointer-events-none"
                        />
                      ) : (
                        <span className="text-xs text-slate-500">{pane.emptyText}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Repeat-Patient Side-by-Side Previous vs Current Visit Comparison */}
              {comparePreviousVisit && previousVisit && (
                <div className="p-4 rounded-xl bg-sky-950/25 border border-sky-500/40 space-y-3">
                  <div className="flex items-center justify-between gap-2 border-b border-sky-500/20 pb-2">
                    <div className="flex items-center space-x-2 text-xs font-bold text-sky-200">
                      <GitCompare className="w-4 h-4 text-sky-400" />
                      <span>Repeat-Patient Longitudinal Comparison ({targetEyeCode})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setComparePreviousVisit(false)}
                      className="text-[11px] text-slate-300 hover:text-white underline"
                    >
                      Close Comparison
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {/* Previous Visit Scan */}
                    <div className="p-3 rounded-xl bg-slate-950/80 border border-white/10 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-300">
                          Previous Visit ({new Date(previousVisit.visit_date).toLocaleDateString()})
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-800 text-sky-300 border border-white/10">
                          Verified Grade {previousEyeScan?.verified_grade ?? '-'}
                        </span>
                      </div>
                      <div className="h-40 rounded-lg overflow-hidden bg-black flex items-center justify-center border border-white/10">
                        {previousEyeScan?.original_image_url ? (
                          <img
                            src={resolveAssetUrl(previousEyeScan.original_image_url)}
                            alt="Previous Visit Scan"
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <span className="text-slate-500 text-[11px]">No prior image</span>
                        )}
                      </div>
                      {previousEyeScan?.doctor_notes && (
                        <p className="text-[11px] text-slate-300">
                          Notes: {previousEyeScan.doctor_notes}
                        </p>
                      )}
                    </div>

                    {/* Current Visit Scan */}
                    <div className="p-3 rounded-xl bg-slate-950/80 border border-teal-500/30 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-teal-200">
                          Current Visit ({selectedCase.created_at ? new Date(selectedCase.created_at).toLocaleDateString() : 'Today'})
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/20 text-teal-200 border border-teal-500/40">
                          Grade {activeScan?.doctor_override_grade ?? inspectAiGrade}
                        </span>
                      </div>
                      <div className="h-40 rounded-lg overflow-hidden bg-black flex items-center justify-center border border-white/10">
                        {rawUrl ? (
                          <img
                            src={resolveAssetUrl(rawUrl)}
                            alt="Current Visit Scan"
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <span className="text-slate-500 text-[11px]">No current image</span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-300">
                        AI Conformal Set: [{inspectPredSet.join(', ')}] • Uncertainty: {(activeScan?.uncertainty_score ?? selectedCase.uncertainty_score ?? selectedCase.entropy).toFixed(3)}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Compact AI Diagnostic & Clinical Summary Strip */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-stretch">
                <div className="md:col-span-5 grid grid-cols-2 gap-2 text-xs">
                  <div className="p-2.5 rounded-xl bg-slate-950/80 border border-white/10">
                    <span className="text-[11px] text-slate-400 block">AI ICDR Grade</span>
                    <span className="font-bold text-white">Grade {inspectAiGrade}</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-950/80 border border-white/10">
                    <span className="text-[11px] text-slate-400 block">Conformal Set</span>
                    <span className="font-mono font-bold text-teal-300">[{inspectPredSet.join(', ')}]</span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-950/80 border border-white/10">
                    <span className="text-[11px] text-slate-400 block">Uncertainty</span>
                    <span className="font-mono text-sky-300">
                      {(activeScan?.uncertainty_score ?? selectedCase.uncertainty_score ?? selectedCase.entropy).toFixed(3)}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-950/80 border border-white/10">
                    <span className="text-[11px] text-slate-400 block">AI Confidence</span>
                    <span className="font-mono font-bold text-emerald-300">
                      {(selectedCase.model_confidence * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>

                <div className="md:col-span-7 p-3 rounded-xl bg-slate-950/80 border border-sky-500/20 text-xs space-y-1 flex flex-col justify-center">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                    Clinical Impression
                  </span>
                  <p className="text-slate-200 leading-relaxed">
                    {inspectClinicalSummary?.clinical_impression ||
                      `Automated screening suggests ICDR Grade ${inspectAiGrade} (${selectedCase.stage_label}).`}
                  </p>
                </div>
              </div>

              {/* Signed Summary Banner vs Doctor Verification Form */}
              {isCaseSignedOff(selectedCase, activeScan) && !isEditingReview ? (
                <div className="p-4 rounded-xl bg-emerald-950/35 border border-emerald-500/45 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 pb-2">
                    <div className="flex items-center space-x-2 text-xs font-bold text-emerald-300">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        Verified &amp; Signed — Final Grade {activeScan?.doctor_override_grade ?? selectedCase.doctor_final_grade ?? inspectAiGrade}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDoctorSuggestion(activeScan?.doctor_notes || selectedCase.doctor_suggestion || '');
                        setRecommendedAction(activeScan?.recommended_action || selectedCase.recommended_action || PRESET_CLINICAL_ACTIONS[0].label);
                        setNextFollowupDate(selectedCase.next_followup_date || computeFollowUpIsoDate(6));
                        setIsEditingReview(true);
                      }}
                      className="px-3 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-emerald-400/35 text-xs font-semibold text-emerald-200"
                    >
                      Edit Verification
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    <div>
                      <span className="text-slate-400 text-[11px] block">Recommended Next Step</span>
                      <span className="font-semibold text-teal-200">
                        {activeScan?.recommended_action || selectedCase.recommended_action || 'Routine follow-up'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 text-[11px] block">Next Follow-Up Date</span>
                      <span className="font-mono text-white">{selectedCase.next_followup_date || 'Not set'}</span>
                    </div>
                    <div>
                      <span className="text-slate-400 text-[11px] block">Verified By</span>
                      <span className="text-slate-200">{selectedCase.reviewed_by_doctor_name || currentUser?.full_name}</span>
                    </div>
                  </div>

                  {(activeScan?.doctor_notes || selectedCase.doctor_suggestion) && (
                    <div className="p-2.5 rounded-lg bg-slate-950/60 border border-white/10 text-xs text-slate-200">
                      {activeScan?.doctor_notes || selectedCase.doctor_suggestion}
                    </div>
                  )}
                </div>
              ) : (
                <form onSubmit={handleReviewSubmit} className="p-4 rounded-xl bg-slate-950/75 border border-teal-500/30 space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
                    <h3 className="text-sm font-semibold text-white flex items-center space-x-2">
                      <Stethoscope className="w-4 h-4 text-teal-400" />
                      <span>Clinician Verification &amp; Next-Step Plan</span>
                    </h3>
                    <div className="flex items-center gap-2">
                      {submitSuccess && (
                        <span className="text-xs font-semibold text-emerald-300 flex items-center space-x-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Verified in PostgreSQL</span>
                        </span>
                      )}
                      {isEditingReview && (
                        <button
                          type="button"
                          onClick={() => setIsEditingReview(false)}
                          className="px-2.5 py-1 rounded-lg bg-slate-900 border border-white/10 text-xs text-slate-300"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>

                  {reviewFormError && (
                    <div className="p-2.5 rounded-lg bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 flex items-center space-x-2">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      <span>{reviewFormError}</span>
                    </div>
                  )}

                  {/* Confirm AI or Override Final Verified ICDR Grade (0 to 4) */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                    <div className="md:col-span-5 flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDecisionMode('agree');
                          setConfirmedGrade(inspectAiGrade);
                        }}
                        className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 transition ${
                          decisionMode === 'agree'
                            ? 'bg-emerald-500/20 border-emerald-400 text-white'
                            : 'bg-slate-900 border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Agree (Grade {inspectAiGrade})</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setDecisionMode('override')}
                        className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 transition ${
                          decisionMode === 'override'
                            ? 'bg-amber-500/20 border-amber-400 text-white'
                            : 'bg-slate-900 border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                        <span>Override Grade</span>
                      </button>
                    </div>

                    <div className="md:col-span-7">
                      <label htmlFor="final-verified-grade" className="block text-[11px] font-medium text-slate-400 mb-1">
                        Final Verified ICDR Grade (0 to 4)
                      </label>
                      <select
                        id="final-verified-grade"
                        value={decisionMode === 'override' ? confirmedGrade : inspectAiGrade}
                        onChange={(e) => {
                          const g = parseInt(e.target.value, 10);
                          setDecisionMode(g !== inspectAiGrade ? 'override' : 'agree');
                          setConfirmedGrade(g);
                        }}
                        className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-teal-400"
                      >
                        {ICDR_GRADE_OPTIONS.map((opt) => (
                          <option key={opt.grade} value={opt.grade}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Preset Recommended Next Step Actions + Auto Follow-Up Date */}
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-slate-300">
                      Recommended Next Step (Select Preset or Customize)
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      {PRESET_CLINICAL_ACTIONS.map((preset) => {
                        const selected = recommendedAction === preset.label;
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => handleSelectPresetAction(preset.label)}
                            className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition ${
                              selected
                                ? 'bg-teal-500/20 border-teal-400 text-teal-200 font-semibold'
                                : 'bg-slate-900 border-white/10 text-slate-300 hover:text-white hover:border-white/25'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label htmlFor="recommended-action-select" className="block text-[11px] font-medium text-slate-400 mb-1">
                          Selected Next-Step Action
                        </label>
                        <input
                          id="recommended-action-select"
                          type="text"
                          value={recommendedAction}
                          onChange={(e) => setRecommendedAction(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-teal-400"
                        />
                      </div>

                      <div>
                        <label htmlFor="next-followup-date" className="block text-[11px] font-medium text-slate-400 mb-1 flex items-center space-x-1">
                          <Calendar className="w-3 h-3 text-teal-400" />
                          <span>Next Follow-Up Date (Auto / Custom)</span>
                        </label>
                        <input
                          id="next-followup-date"
                          type="date"
                          value={nextFollowupDate}
                          onChange={(e) => setNextFollowupDate(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-xs text-white focus:outline-none focus:border-teal-400"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Clinical Notes */}
                  <div>
                    <label htmlFor="doctor-clinical-notes" className="block text-xs font-medium text-slate-300 mb-1">
                      Clinical Notes <span className="text-rose-400">*</span>
                    </label>
                    <textarea
                      id="doctor-clinical-notes"
                      rows={3}
                      required
                      value={doctorSuggestion}
                      onChange={(e) => setDoctorSuggestion(e.target.value)}
                      placeholder="Enter fundus observations, macular edema risk, or treatment instructions..."
                      className="w-full px-3.5 py-2 rounded-xl bg-slate-900 border border-white/15 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400 resize-none"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={submittingReview}
                      className="px-5 py-2.5 rounded-xl bg-teal-400 hover:bg-teal-300 text-slate-950 font-bold text-xs sm:text-sm flex items-center space-x-2 shadow-lg transition disabled:opacity-50"
                    >
                      <Send className="w-4 h-4" />
                      <span>{submittingReview ? 'Saving Verification...' : 'Verify & Sign Off'}</span>
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
