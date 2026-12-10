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
  ShieldCheck,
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

interface GroupedVisitCase extends DoctorQueueItem {
  siblingRows: DoctorQueueItem[];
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

function formatDoctorHeaderName(fullName?: string | null): string {
  const clean = (fullName || 'Ophthalmologist').trim();
  if (!clean) return 'Dr. Ophthalmologist';
  return /^dr\.?\s/i.test(clean) ? clean : `Dr. ${clean}`;
}

function getEyeBadgeData(
  visit: DoctorQueueItem,
  eye: 'OD' | 'OS'
): { present: boolean; isRetake: boolean; grade: number; verified: boolean } {
  const visitScans = visit.visit_scans || [];
  const match = visitScans.find((s) => String(s.eye_side).toUpperCase().includes(eye));
  if (match) {
    const qStatus = String(match.quality_status || (match.image_quality_ok === false ? 'RETAKE_BLUR' : 'PASS')).toUpperCase();
    const isRetake = qStatus !== 'PASS';
    const grade = match.doctor_override_grade ?? match.predicted_grade ?? match.ai_icdr_grade ?? 0;
    return {
      present: true,
      isRetake,
      grade,
      verified: Boolean(match.verified_at),
    };
  }

  const normalizedRowEye = String(visit.eye_side || '').toUpperCase();
  const matchesFallback =
    (eye === 'OD' && (normalizedRowEye.includes('OD') || normalizedRowEye.includes('RIGHT'))) ||
    (eye === 'OS' && (normalizedRowEye.includes('OS') || normalizedRowEye.includes('LEFT')));

  if (!matchesFallback) {
    return { present: false, isRetake: false, grade: 0, verified: false };
  }

  const qStatus = String(visit.quality_status || 'PASS').toUpperCase();
  const isRetake = qStatus !== 'PASS';
  const grade = visit.doctor_final_grade ?? visit.predicted_grade ?? visit.icdr_grade ?? 0;
  const verified =
    visit.visit_status === 'verified' ||
    visit.review_status === 'REVIEWED' ||
    visit.review_status === 'URGENT_FOLLOWUP';

  return { present: true, isRetake, grade, verified };
}

function isVisitVerified(item: DoctorQueueItem): boolean {
  const scans = item.visit_scans || [];
  if (scans.length > 0) {
    return scans.every((s) => Boolean(s.verified_at)) || item.visit_status === 'verified';
  }
  return (
    item.visit_status === 'verified' ||
    item.review_status === 'REVIEWED' ||
    item.review_status === 'URGENT_FOLLOWUP'
  );
}

function getVisitMaxGrade(item: DoctorQueueItem): number {
  const scans = item.visit_scans || [];
  if (scans.length > 0) {
    return Math.max(
      ...scans.map((s) => s.doctor_override_grade ?? s.predicted_grade ?? s.ai_icdr_grade ?? 0)
    );
  }
  return item.doctor_final_grade ?? item.predicted_grade ?? item.icdr_grade ?? 0;
}

function isVisitUncertain(item: DoctorQueueItem): boolean {
  const scans = item.visit_scans || [];
  if (scans.length > 0) {
    return scans.some(
      (s) =>
        Boolean(s.needs_doctor_review) ||
        Boolean(s.is_uncertain) ||
        (Array.isArray(s.prediction_set) && s.prediction_set.length > 1)
    );
  }
  return Boolean(
    item.needs_doctor_review ||
      item.is_uncertain ||
      (Array.isArray(item.prediction_set) && item.prediction_set.length > 1) ||
      item.priority_level === 'uncertain'
  );
}

function getVisitPriorityTier(item: DoctorQueueItem): 1 | 2 | 3 {
  const verified = isVisitVerified(item);
  const maxGrade = getVisitMaxGrade(item);
  const uncertain = isVisitUncertain(item);
  if (!verified && (maxGrade >= 3 || item.priority_level === 'high')) return 1;
  if (!verified && uncertain) return 2;
  return 3;
}

function groupQueueByVisit(rawItems: DoctorQueueItem[]): GroupedVisitCase[] {
  const map = new Map<string, DoctorQueueItem[]>();
  for (const item of rawItems) {
    const key = item.visit_id != null ? `visit:${item.visit_id}` : `record:${item.record_id}`;
    const list = map.get(key);
    if (list) {
      list.push(item);
    } else {
      map.set(key, [item]);
    }
  }

  const grouped: GroupedVisitCase[] = [];
  for (const rows of map.values()) {
    const sortedRows = [...rows].sort((a, b) => {
      const aVerified = a.review_status === 'REVIEWED' || a.review_status === 'URGENT_FOLLOWUP' ? 1 : 0;
      const bVerified = b.review_status === 'REVIEWED' || b.review_status === 'URGENT_FOLLOWUP' ? 1 : 0;
      if (aVerified !== bVerified) return aVerified - bVerified;
      const ga = a.predicted_grade ?? a.icdr_grade ?? 0;
      const gb = b.predicted_grade ?? b.icdr_grade ?? 0;
      if (gb !== ga) return gb - ga;
      const aIsOd = String(a.eye_side || '').toUpperCase().includes('OD') || String(a.eye_side || '').toUpperCase().includes('RIGHT') ? 0 : 1;
      const bIsOd = String(b.eye_side || '').toUpperCase().includes('OD') || String(b.eye_side || '').toUpperCase().includes('RIGHT') ? 0 : 1;
      return aIsOd - bIsOd;
    });

    const primary = sortedRows[0];
    const mergedVisitScans =
      primary.visit_scans && primary.visit_scans.length > 0
        ? primary.visit_scans
        : sortedRows.find((r) => r.visit_scans && r.visit_scans.length > 0)?.visit_scans;

    grouped.push({
      ...primary,
      visit_scans: mergedVisitScans,
      siblingRows: sortedRows,
    });
  }

  return grouped.sort((a, b) => {
    const ta = getVisitPriorityTier(a);
    const tb = getVisitPriorityTier(b);
    if (ta !== tb) return ta - tb;
    const va = isVisitVerified(a) ? 1 : 0;
    const vb = isVisitVerified(b) ? 1 : 0;
    if (va !== vb) return va - vb;
    const ga = getVisitMaxGrade(a);
    const gb = getVisitMaxGrade(b);
    if (gb !== ga) return gb - ga;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
}

export const DoctorPortal: React.FC<DoctorPortalProps> = ({
  onPendingCountChange,
  onNavigateHome,
  onOpenLoginModal,
}) => {
  const currentRole = (getUserRole() || '').toLowerCase();
  const currentUser: UserProfile | null = getStoredUser();
  const isDoctor = ['doctor', 'clinician', 'admin'].includes(currentRole);

  // KPI & Visit-Grouped Queue state
  const [stats, setStats] = useState<DoctorStats>({
    pending_reviews: 0,
    high_risk_cases: 0,
    completed_reviews: 0,
    total_screenings: 0,
  });
  const [queue, setQueue] = useState<GroupedVisitCase[]>([]);
  const [selectedCase, setSelectedCase] = useState<GroupedVisitCase | null>(null);
  const [activeScan, setActiveScan] = useState<DoctorQueueScanItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [statsLoading, setStatsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Preserve active eye across queue reloads after saving OD/OS verification
  const preferredEyeRef = useRef<{ visitKey: string; scanId?: number; eyeSide?: string } | null>(null);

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

  const isCaseSignedOff = (c?: GroupedVisitCase | null, s?: DoctorQueueScanItem | null): boolean => {
    if (!c) return false;
    if (s) return Boolean(s.verified_at);
    return isVisitVerified(c);
  };

  const getVisitKey = (c: DoctorQueueItem): string =>
    c.visit_id != null ? `visit:${c.visit_id}` : `record:${c.record_id}`;

  const loadStats = async () => {
    try {
      setStatsLoading(true);
      const [rawAll, fallbackStats] = await Promise.all([
        getDoctorQueue('ALL'),
        getDoctorStats().catch(() => null),
      ]);
      const groupedAll = groupQueueByVisit(rawAll);
      if (groupedAll.length > 0 || fallbackStats === null) {
        const totalVisits = groupedAll.length;
        const verifiedVisits = groupedAll.filter((v) => isVisitVerified(v)).length;
        const pendingVisits = totalVisits - verifiedVisits;
        const highRiskVisits = groupedAll.filter((v) => getVisitMaxGrade(v) >= 3).length;
        setStats({
          pending_reviews: pendingVisits,
          high_risk_cases: highRiskVisits,
          completed_reviews: verifiedVisits,
          total_screenings: totalVisits,
        });
        onPendingCountChange?.(pendingVisits);
      } else {
        setStats(fallbackStats);
        onPendingCountChange?.(fallbackStats.pending_reviews);
      }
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
      const groupedVisits = groupQueueByVisit(rawItems);
      setQueue(groupedVisits);

      if (groupedVisits.length > 0) {
        const currentKey = selectedCase ? getVisitKey(selectedCase) : null;
        const matchingVisit = currentKey
          ? groupedVisits.find((v) => getVisitKey(v) === currentKey)
          : null;
        setSelectedCase(matchingVisit || groupedVisits[0]);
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

  const syncFormForScan = (caseItem: GroupedVisitCase, scan: DoctorQueueScanItem | null) => {
    const baseGrade = scan?.predicted_grade ?? scan?.ai_icdr_grade ?? caseItem.icdr_grade ?? 0;
    const overrideGrade = scan?.doctor_override_grade ?? caseItem.doctor_final_grade;
    const wasOverridden = Boolean(
      (overrideGrade != null && overrideGrade !== baseGrade) || (!scan && caseItem.ai_overridden)
    );
    setDecisionMode(wasOverridden ? 'override' : 'agree');
    setConfirmedGrade(overrideGrade ?? baseGrade);

    const defaultPreset = baseGrade >= 3 ? PRESET_CLINICAL_ACTIONS[2] : PRESET_CLINICAL_ACTIONS[0];
    const signed = isCaseSignedOff(caseItem, scan);
    setActionStatus(
      caseItem.review_status === 'URGENT_FOLLOWUP' || caseItem.review_status === 'REVIEWED'
        ? caseItem.review_status
        : defaultPreset.reviewStatus
    );
    setDoctorSuggestion(
      signed ? scan?.doctor_notes || caseItem.doctor_suggestion || '' : ''
    );
    setRecommendedAction(
      signed
        ? scan?.recommended_action || caseItem.recommended_action || defaultPreset.label
        : defaultPreset.label
    );
    setNextFollowupDate(
      caseItem.next_followup_date ||
        computeFollowUpIsoDate(defaultPreset.monthsOffset, defaultPreset.daysOffset)
    );
    setIsEditingReview(false);
    setReviewFormError(null);
  };

  const [decisionMode, setDecisionMode] = useState<'agree' | 'override'>('agree');

  // Synchronize selected visit & repeat-patient history
  const prevVisitKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedCase) {
      prevVisitKeyRef.current = null;
      setActiveScan(null);
      setPatientHistory(null);
      setComparePreviousVisit(false);
      return;
    }

    const vKey = getVisitKey(selectedCase);
    const isSameVisitRefresh = prevVisitKeyRef.current === vKey;
    prevVisitKeyRef.current = vKey;

    const visitScans = selectedCase.visit_scans || [];
    let chosenScan: DoctorQueueScanItem | null = null;
    if (isSameVisitRefresh && preferredEyeRef.current?.visitKey === vKey) {
      chosenScan =
        visitScans.find((s) => s.scan_id === preferredEyeRef.current?.scanId) ||
        visitScans.find((s) => s.eye_side === preferredEyeRef.current?.eyeSide) ||
        null;
    }
    if (!chosenScan) {
      chosenScan =
        visitScans.find((s) => s.scan_id === selectedCase.scan_id) ||
        visitScans[0] ||
        null;
    }

    setActiveScan(chosenScan);
    if (chosenScan) {
      preferredEyeRef.current = {
        visitKey: vKey,
        scanId: chosenScan.scan_id,
        eyeSide: chosenScan.eye_side,
      };
    }

    syncFormForScan(selectedCase, chosenScan);

    if (!isSameVisitRefresh) {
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
    }
  }, [selectedCase]);

  const handleSelectVisitScan = (scan: DoctorQueueScanItem) => {
    if (!selectedCase) return;
    preferredEyeRef.current = {
      visitKey: getVisitKey(selectedCase),
      scanId: scan.scan_id,
      eyeSide: scan.eye_side,
    };
    setActiveScan(scan);
    syncFormForScan(selectedCase, scan);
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
      const baseGrade = activeScan?.predicted_grade ?? activeScan?.ai_icdr_grade ?? selectedCase.icdr_grade;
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
      await loadStats();
      await loadQueue();
      if (targetScanId && activeScan) {
        setActiveScan((prev) =>
          prev
            ? {
                ...prev,
                doctor_override_grade: finalGrade,
                doctor_notes: doctorSuggestion.trim(),
                recommended_action: recommendedAction.trim(),
                verified_at: updatedReviewedAt,
              }
            : prev
        );
      }
      void updatedReviewStatus;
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
            Signed in as: <span className="font-semibold text-white">{currentUser?.full_name || 'Guest'}</span> ({currentUser?.role || 'Guest'})
          </div>
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            {onOpenLoginModal && (
              <button
                type="button"
                onClick={onOpenLoginModal}
                className="flex-1 py-3 px-4 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs transition"
              >
                Doctor Login
              </button>
            )}
            {onNavigateHome && (
              <button
                type="button"
                onClick={onNavigateHome}
                className="flex-1 py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs transition"
              >
                Back
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Match active eye screening row so eye-specific confidence & lesions update when toggling OD/OS
  const eyeRow: DoctorQueueItem | null =
    selectedCase?.siblingRows?.find((r) =>
      activeScan ? r.scan_id === activeScan.scan_id : false
    ) ||
    selectedCase ||
    null;

  const inspectQualityStatus = String(
    activeScan?.quality_status || eyeRow?.quality_status || 'PASS'
  ).toUpperCase();
  const inspectIsRetake = inspectQualityStatus !== 'PASS';
  const inspectQualityScore = activeScan?.quality_score ?? eyeRow?.quality_score;

  const inspectAiGrade =
    activeScan?.predicted_grade ??
    activeScan?.ai_icdr_grade ??
    eyeRow?.predicted_grade ??
    eyeRow?.icdr_grade ??
    0;
  const inspectPredSet: number[] =
    Array.isArray(activeScan?.prediction_set) && activeScan.prediction_set.length > 0
      ? activeScan.prediction_set
      : Array.isArray(eyeRow?.prediction_set) && eyeRow.prediction_set.length > 0
      ? eyeRow.prediction_set
      : inspectIsRetake
      ? []
      : [inspectAiGrade];
  const inspectLowConfidence = Boolean(
    activeScan?.needs_doctor_review ??
      eyeRow?.needs_doctor_review ??
      eyeRow?.is_uncertain ??
      inspectPredSet.length > 1
  );
  const inspectClinicalSummary = activeScan?.clinical_summary ?? eyeRow?.clinical_summary ?? null;
  const inspectUncertainty =
    activeScan?.uncertainty_score ?? eyeRow?.uncertainty_score ?? eyeRow?.entropy ?? 0;

  const rawUrl = activeScan?.original_image_url || eyeRow?.raw_image_url;
  const heatmapUrl = activeScan?.gradcam_image_url || eyeRow?.heatmap_image_url;

  // Locate previous visit & matching eye scan for repeat-patient comparison
  const currentVisitId = selectedCase?.visit_id;
  const previousVisits = (patientHistory?.visits || []).filter((v) => v.visit_id !== currentVisitId);
  const previousVisit = previousVisits[0] || null;
  const targetEyeCode =
    activeScan?.eye_side ||
    (String(eyeRow?.eye_side || '').toUpperCase().includes('OS') ? 'OS' : 'OD');
  const previousEyeScan = previousVisit
    ? previousVisit.scans.find((s) => s.eye_side === targetEyeCode) || previousVisit.scans[0] || null
    : null;
  const hasMultipleVisits = (patientHistory?.visit_count ?? 0) >= 2 && Boolean(previousVisit);

  return (
    <div className="w-full max-w-[1720px] mx-auto px-4 sm:px-6 space-y-4 animate-fade-in">
      {/* Compact Single-Row Clinical Header Bar */}
      <div className="px-4 sm:px-5 py-3 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-lg flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        {/* Left: Dashboard Title & Clinician Badge */}
        <div className="flex items-center flex-wrap gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/30 text-teal-400 flex items-center justify-center shrink-0">
            <Stethoscope className="w-4 h-4" />
          </div>
          <div className="flex items-center flex-wrap gap-2 min-w-0">
            <h1 className="text-base sm:text-lg font-bold text-white tracking-tight">
              Doctor Cabin Dashboard
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-300 border border-teal-500/30 whitespace-nowrap">
              {formatDoctorHeaderName(currentUser?.full_name)}
              {currentUser?.license_id ? ` • ${currentUser.license_id}` : ''}
            </span>
          </div>
        </div>

        {/* Right: Sleek Inline Stat Pills + Refresh Queue */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setStatusFilter('PENDING_REVIEW')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition ${
              statusFilter === 'PENDING_REVIEW'
                ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-amber-500/40'
            }`}
          >
            <Clock className="w-3.5 h-3.5 text-amber-400" />
            <span>Pending: {statsLoading ? '—' : stats.pending_reviews}</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('HIGH_RISK')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition ${
              statusFilter === 'HIGH_RISK'
                ? 'bg-rose-500/20 border-rose-400 text-rose-200'
                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-rose-500/40'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
            <span>High Risk: {statsLoading ? '—' : stats.high_risk_cases}</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('REVIEWED')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition ${
              statusFilter === 'REVIEWED'
                ? 'bg-teal-500/20 border-teal-400 text-teal-200'
                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-teal-500/40'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-teal-400" />
            <span>Verified: {statsLoading ? '—' : stats.completed_reviews}</span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('ALL')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition ${
              statusFilter === 'ALL'
                ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-sky-500/40'
            }`}
          >
            <Eye className="w-3.5 h-3.5 text-sky-400" />
            <span>Total Visits: {statsLoading ? '—' : stats.total_screenings}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              loadStats();
              loadQueue();
            }}
            className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 hover:text-white transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Queue</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Main Clinical Workspace: Sticky Left Visit Queue + Wide Right Diagnostic Stage */}
      <div className="flex flex-col lg:flex-row items-start gap-6">
        {/* LEFT SIDEBAR: Fixed Width Sticky Patient Visit Queue (1 Card per Visit) */}
        <aside className="w-full lg:w-[340px] shrink-0 lg:sticky lg:top-20 max-h-[calc(100vh-6rem)] flex flex-col bg-[#0b1324] border border-slate-800/80 rounded-2xl p-4 shadow-xl">
          <div className="shrink-0 space-y-2.5 pb-3 border-b border-slate-800/80">
            <div className="grid grid-cols-4 gap-1 p-1 bg-slate-950 rounded-xl border border-slate-800/80 text-[11px] font-medium">
              {[
                { key: 'ALL', label: 'All' },
                { key: 'PENDING_REVIEW', label: `Pending` },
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
                  placeholder="Search patient, ID, phone..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400"
                />
              </div>
              <select
                value={gradeFilter}
                onChange={(e) => setGradeFilter(e.target.value)}
                className="bg-slate-950 text-xs text-white border border-slate-800 rounded-xl px-2.5 py-1.5 focus:outline-none focus:border-teal-400"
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

          <div className="flex-1 min-h-[200px] overflow-y-auto py-3 pr-1 space-y-2.5">
            {loading ? (
              <div className="py-12 flex flex-col items-center justify-center text-slate-400 text-xs space-y-2">
                <RefreshCw className="w-5 h-5 animate-spin text-teal-400" />
                <p>Loading priority patient visits...</p>
              </div>
            ) : queue.length === 0 ? (
              <div className="py-10 px-4 flex flex-col items-center justify-center text-center text-slate-400 text-xs space-y-1.5 rounded-xl bg-slate-950/60 border border-slate-800/80">
                <CheckCircle2 className="w-7 h-7 text-teal-400 opacity-70" />
                <p className="font-semibold text-slate-200">No patient visits in this view.</p>
                <p className="text-[11px] text-slate-400">
                  Cleared OD/OS scans submitted from Reception Desk appear here grouped by visit.
                </p>
              </div>
            ) : (
              queue.map((visitCase) => {
                const isSelected = selectedCase ? getVisitKey(selectedCase) === getVisitKey(visitCase) : false;
                const tier = getVisitPriorityTier(visitCase);
                const verified = isVisitVerified(visitCase);
                const odInfo = getEyeBadgeData(visitCase, 'OD');
                const osInfo = getEyeBadgeData(visitCase, 'OS');

                const cardStyle = isSelected
                  ? 'ring-2 ring-teal-400/85 bg-slate-900 border-teal-400/70'
                  : tier === 1
                  ? 'border-rose-500/50 bg-rose-950/20 hover:bg-rose-950/35'
                  : tier === 2
                  ? 'border-amber-500/50 bg-amber-950/20 hover:bg-amber-950/35'
                  : 'border-slate-800/80 bg-slate-950/60 hover:bg-slate-900/70';

                return (
                  <button
                    key={getVisitKey(visitCase)}
                    type="button"
                    onClick={() => setSelectedCase(visitCase)}
                    className={`w-full text-left p-3.5 rounded-xl border transition space-y-2 ${cardStyle}`}
                  >
                    {/* Top Line: Priority Dot + Patient ID + Name + Status Pill */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            tier === 1
                              ? 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.75)]'
                              : tier === 2
                              ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]'
                              : 'bg-emerald-400'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {visitCase.patient.patient_code && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-teal-300 border border-slate-700 shrink-0">
                                {visitCase.patient.patient_code}
                              </span>
                            )}
                            <span className="font-semibold text-white text-xs sm:text-sm truncate">
                              {visitCase.patient_name}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                            {visitCase.age ? `${visitCase.age} yrs` : 'Age N/A'}
                            {visitCase.gender ? `, ${visitCase.gender}` : ''}
                            {visitCase.created_at
                              ? ` • ${new Date(visitCase.created_at).toLocaleDateString()}`
                              : ''}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 whitespace-nowrap ${
                          tier === 1
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/45'
                            : tier === 2
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                            : verified
                            ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                            : 'bg-slate-800 text-slate-300 border-slate-700'
                        }`}
                      >
                        {tier === 1
                          ? 'High Risk'
                          : tier === 2
                          ? 'Review Needed'
                          : verified
                          ? 'Verified'
                          : 'Routine'}
                      </span>
                    </div>

                    {/* Eye Status Badges Line (OD & OS in one clean row) */}
                    <div className="flex items-center flex-wrap gap-1.5 pt-0.5">
                      {odInfo.present && (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border ${
                            odInfo.isRetake
                              ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                              : odInfo.grade >= 3
                              ? 'bg-rose-500/15 text-rose-200 border-rose-500/40'
                              : 'bg-slate-900 text-sky-300 border-slate-700'
                          }`}
                        >
                          <span>{odInfo.isRetake ? 'OD: Retake' : `OD: G${odInfo.grade}`}</span>
                          {odInfo.verified && <Check className="w-3 h-3 text-emerald-400" />}
                        </span>
                      )}
                      {osInfo.present && (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold border ${
                            osInfo.isRetake
                              ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                              : osInfo.grade >= 3
                              ? 'bg-rose-500/15 text-rose-200 border-rose-500/40'
                              : 'bg-slate-900 text-cyan-300 border-slate-700'
                          }`}
                        >
                          <span>{osInfo.isRetake ? 'OS: Retake' : `OS: G${osInfo.grade}`}</span>
                          {osInfo.verified && <Check className="w-3 h-3 text-emerald-400" />}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="shrink-0 pt-2.5 border-t border-slate-800/80 text-[11px] text-slate-400 flex items-center justify-between gap-2">
            <span>
              {queue.length} {queue.length === 1 ? 'visit' : 'visits'}
            </span>
            <span className="text-slate-500">🔴 High • 🟡 Uncertain • 🟢 Routine</span>
          </div>
        </aside>

        {/* RIGHT STAGE: Wide Clinical Inspection, Side-by-Side Viewer & 2-Col Bottom Assessment */}
        <section className="flex-1 min-w-0 w-full space-y-5">
          {!selectedCase ? (
            <div className="min-h-[460px] rounded-2xl bg-[#0b1324] border border-slate-800/80 p-8 flex flex-col items-center justify-center text-center shadow-xl space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-500">
                <Stethoscope className="w-7 h-7" />
              </div>
              <h3 className="text-base font-semibold text-white">No Patient Visit Selected</h3>
              <p className="text-xs max-w-md text-slate-400 leading-relaxed">
                Select a patient visit from the priority queue on the left—or submit OD/OS retinal images from Reception Desk—to review fundus photos, Grad-CAM heatmaps, and issue clinical sign-off.
              </p>
            </div>
          ) : (
            <>
              {/* 1. Patient Context Strip */}
              <div className="p-4 sm:p-5 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center flex-wrap gap-2">
                    {selectedCase.patient.patient_code && (
                      <span className="px-2.5 py-0.5 rounded-md bg-teal-500/15 border border-teal-500/35 text-xs font-mono font-bold text-teal-300">
                        {selectedCase.patient.patient_code}
                      </span>
                    )}
                    <h2 className="text-lg font-bold text-white tracking-tight">
                      {selectedCase.patient_name}
                    </h2>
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

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                    <span>
                      Diabetes:{' '}
                      <b className="text-slate-200 font-medium">
                        {selectedCase.patient.diabetes_years != null
                          ? `${selectedCase.patient.diabetes_years} yrs`
                          : selectedCase.patient.diabetes_history || 'N/A'}
                      </b>
                    </span>
                    <span>
                      Blood Sugar:{' '}
                      <b className="text-slate-200 font-medium">
                        {selectedCase.patient.blood_sugar || 'N/A'}
                      </b>
                    </span>
                    <span>
                      Blood Pressure:{' '}
                      <b className="text-slate-200 font-medium">
                        {selectedCase.patient.blood_pressure || 'N/A'}
                      </b>
                    </span>
                    {selectedCase.patient.phone && (
                      <span>
                        Phone:{' '}
                        <b className="text-slate-200 font-mono font-medium">
                          {selectedCase.patient.phone}
                        </b>
                      </span>
                    )}
                  </div>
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
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 text-xs font-semibold transition"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>1-Click PDF Report</span>
                  </a>

                  {hasMultipleVisits && (
                    <button
                      type="button"
                      onClick={() => setComparePreviousVisit((v) => !v)}
                      className={`inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl border text-xs font-semibold transition ${
                        comparePreviousVisit
                          ? 'bg-sky-500 text-slate-950 border-sky-400'
                          : 'bg-slate-900 border-sky-500/35 text-sky-300 hover:bg-sky-500/15'
                      }`}
                    >
                      <GitCompare className="w-3.5 h-3.5" />
                      <span>Compare Previous Visit</span>
                    </button>
                  )}

                  {selectedCase.patient.phone && (
                    <>
                      <a
                        href={`tel:${selectedCase.patient.phone.replace(/[^0-9+]/g, '')}`}
                        className="inline-flex items-center space-x-1 px-3 py-2 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-300 text-xs font-semibold transition"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>Call</span>
                      </a>
                      <a
                        href={`https://wa.me/${selectedCase.patient.phone.replace(/[^0-9]/g, '')}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center space-x-1 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold transition"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>WhatsApp</span>
                      </a>
                    </>
                  )}
                </div>
              </div>

              {/* 2. Generous Side-by-Side Fundus & Grad-CAM Viewer Card */}
              <div className="p-4 sm:p-5 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl space-y-4">
                {/* Viewer Toolbar: Eye Tabs + Sync Zoom/Pan/Reset */}
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
                  <div className="flex items-center gap-2 flex-wrap">
                    {selectedCase.visit_scans && selectedCase.visit_scans.length > 0 ? (
                      selectedCase.visit_scans.map((scan) => {
                        const isCurrent = (activeScan?.scan_id ?? selectedCase.scan_id) === scan.scan_id;
                        const scanGrade = scan.doctor_override_grade ?? scan.predicted_grade ?? scan.ai_icdr_grade;
                        return (
                          <button
                            key={scan.scan_id}
                            type="button"
                            onClick={() => handleSelectVisitScan(scan)}
                            className={`px-3.5 py-1.5 rounded-xl border text-xs font-semibold flex items-center space-x-2 transition ${
                              isCurrent
                                ? 'bg-teal-500/20 border-teal-400 text-white shadow-sm'
                                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                            }`}
                          >
                            <span>{scan.eye_side === 'OD' ? 'OD (Right Eye)' : 'OS (Left Eye)'}</span>
                            <span className="font-mono text-[11px] text-sky-300">
                              {scan.quality_status && scan.quality_status !== 'PASS'
                                ? 'Retake'
                                : `G${scanGrade}`}
                            </span>
                            {scan.verified_at && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                          </button>
                        );
                      })
                    ) : (
                      <span className="px-3 py-1 rounded-lg bg-slate-950 border border-slate-800 text-xs font-semibold text-teal-300">
                        {selectedCase.eye_side}
                      </span>
                    )}
                    {historyLoading && (
                      <span className="text-[11px] text-slate-500 ml-1">Checking prior visits...</span>
                    )}
                  </div>

                  {/* Synchronized Zoom (1x–4x), Pan & Reset */}
                  <div className="flex items-center space-x-1.5 text-xs">
                    <span className="text-slate-400 text-[11px] mr-1">Sync Zoom / Pan:</span>
                    <button
                      type="button"
                      onClick={handleZoomOut}
                      disabled={zoom <= 1}
                      className="p-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 transition"
                      title="Zoom Out"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="font-mono text-[11px] text-teal-300 w-11 text-center font-semibold">
                      {zoom.toFixed(1)}x
                    </span>
                    <button
                      type="button"
                      onClick={handleZoomIn}
                      disabled={zoom >= 4}
                      className="p-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 transition"
                      title="Zoom In (up to 4x)"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleResetView}
                      disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-[11px] text-slate-300 hover:text-white disabled:opacity-40 flex items-center space-x-1 transition"
                      title="Reset View"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset</span>
                    </button>
                  </div>
                </div>

                {/* Balanced Large Side-by-Side Viewing Frames */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {[
                    {
                      title: `Original Fundus Photo (${targetEyeCode})`,
                      url: rawUrl,
                      emptyText: 'Original retinal photograph unavailable',
                      isHeatmap: false,
                    },
                    {
                      title: `Grad-CAM Lesion Heatmap (${targetEyeCode})`,
                      url: heatmapUrl,
                      emptyText: inspectIsRetake
                        ? `Retake requested (${inspectQualityStatus}) — heatmap skipped`
                        : 'Grad-CAM heatmap unavailable',
                      isHeatmap: true,
                    },
                  ].map((pane) => (
                    <div key={pane.title} className="space-y-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-slate-300 px-0.5">
                        <span>{pane.title}</span>
                        {zoom > 1 ? (
                          <span className="text-[11px] text-sky-400">Drag image to pan both views</span>
                        ) : (
                          <span className="text-[11px] text-slate-500">
                            {pane.isHeatmap ? 'Model Attention Map' : 'Raw Capture'}
                          </span>
                        )}
                      </div>
                      <div
                        onMouseDown={handleMouseDown}
                        onMouseMove={handleMouseMove}
                        onMouseUp={handleMouseUp}
                        onMouseLeave={handleMouseUp}
                        className={`relative aspect-[4/3] min-h-[380px] lg:min-h-[430px] w-full rounded-xl overflow-hidden bg-slate-950 border border-slate-800/80 flex items-center justify-center select-none ${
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
                          <span className="text-xs text-slate-500 px-4 text-center">{pane.emptyText}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Repeat-Patient Visit History Comparison Drawer */}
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

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-300">
                            Previous Visit ({new Date(previousVisit.visit_date).toLocaleDateString()})
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-800 text-sky-300 border border-slate-700">
                            Verified Grade {previousEyeScan?.verified_grade ?? '-'}
                          </span>
                        </div>
                        <div className="h-52 rounded-lg overflow-hidden bg-black flex items-center justify-center border border-slate-800">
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
                          <p className="text-[11px] text-slate-300">Notes: {previousEyeScan.doctor_notes}</p>
                        )}
                      </div>

                      <div className="p-3.5 rounded-xl bg-slate-950/80 border border-teal-500/35 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-teal-200">
                            Current Visit (
                            {selectedCase.created_at
                              ? new Date(selectedCase.created_at).toLocaleDateString()
                              : 'Today'}
                            )
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/20 text-teal-200 border border-teal-500/40">
                            Grade {activeScan?.doctor_override_grade ?? inspectAiGrade}
                          </span>
                        </div>
                        <div className="h-52 rounded-lg overflow-hidden bg-black flex items-center justify-center border border-slate-800">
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
                          Conformal Set: [{inspectPredSet.join(', ')}] • Uncertainty:{' '}
                          {inspectUncertainty.toFixed(3)}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Side-by-Side 2-Column Bottom Grid: AI Diagnostic Summary (50%) vs Doctor Sign-Off (50%) */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-stretch">
                {/* LEFT COLUMN (50%): Read-Only AI Diagnostic Summary */}
                <div className="p-5 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl flex flex-col justify-between space-y-4">
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
                      <div className="flex items-center space-x-2">
                        <ShieldCheck className="w-4 h-4 text-sky-400" />
                        <h3 className="text-sm font-bold text-white">AI Diagnostic Summary</h3>
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-slate-900 text-slate-400 border border-slate-800">
                          Read-Only
                        </span>
                      </div>

                      {inspectIsRetake ? (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/45">
                          Retake: {inspectQualityStatus}
                        </span>
                      ) : inspectLowConfidence || inspectPredSet.length > 1 ? (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/50">
                          Review Required — [{inspectPredSet.join(', ')}]
                        </span>
                      ) : (
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
                          High Confidence
                        </span>
                      )}
                    </div>

                    {/* Conformal & Staging Metrics Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                      <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80">
                        <span className="text-[11px] text-slate-400 block">AI ICDR Grade</span>
                        <span className="font-bold text-base text-white mt-0.5 block">
                          {inspectIsRetake ? '—' : `Grade ${inspectAiGrade}`}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80">
                        <span className="text-[11px] text-slate-400 block">Conformal Set</span>
                        <span className="font-mono font-bold text-base text-teal-300 mt-0.5 block">
                          [{inspectPredSet.join(', ')}]
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80">
                        <span className="text-[11px] text-slate-400 block">Uncertainty</span>
                        <span className="font-mono font-semibold text-base text-sky-300 mt-0.5 block">
                          {inspectUncertainty.toFixed(3)}
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950/75 border border-slate-800/80">
                        <span className="text-[11px] text-slate-400 block">AI Confidence</span>
                        <span className="font-mono font-bold text-base text-emerald-300 mt-0.5 block">
                          {((eyeRow?.model_confidence ?? selectedCase.model_confidence) * 100).toFixed(1)}%
                        </span>
                      </div>
                    </div>

                    {/* Lesion Burden & Quality Gate Strip */}
                    <div className="grid grid-cols-3 gap-2.5 text-xs">
                      <div className="p-2.5 rounded-xl bg-slate-950/60 border border-slate-800/80 flex items-center justify-between">
                        <span className="text-slate-400">Hard Exudates</span>
                        <b className="font-mono text-white">
                          {eyeRow?.hard_exudates ?? selectedCase.hard_exudates ?? 0}
                        </b>
                      </div>
                      <div className="p-2.5 rounded-xl bg-slate-950/60 border border-slate-800/80 flex items-center justify-between">
                        <span className="text-slate-400">Soft Exudates</span>
                        <b className="font-mono text-white">
                          {eyeRow?.soft_exudates ?? selectedCase.soft_exudates ?? 0}
                        </b>
                      </div>
                      <div className="p-2.5 rounded-xl bg-slate-950/60 border border-slate-800/80 flex items-center justify-between">
                        <span className="text-slate-400">Quality Gate</span>
                        <b className={`font-mono ${inspectIsRetake ? 'text-rose-300' : 'text-emerald-300'}`}>
                          {inspectQualityScore != null
                            ? `${inspectQualityStatus} (${Math.round(inspectQualityScore * 100)}%)`
                            : inspectQualityStatus}
                        </b>
                      </div>
                    </div>
                  </div>

                  {/* Grounded Clinical Impression Box */}
                  <div className="p-3.5 rounded-xl bg-slate-950/80 border border-sky-500/20 text-xs space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                        Grounded Clinical Impression
                      </span>
                      {inspectClinicalSummary?.source && (
                        <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-900 text-slate-300 border border-slate-800">
                          {inspectClinicalSummary.source === 'local_llm' ? 'Local AI' : 'Clinical Protocol'}
                        </span>
                      )}
                    </div>
                    <p className="text-slate-200 leading-relaxed">
                      {inspectClinicalSummary?.clinical_impression ||
                        `Automated screening suggests ICDR Grade ${inspectAiGrade} (${selectedCase.stage_label}).`}
                    </p>
                    {inspectClinicalSummary?.recommended_next_step && (
                      <p className="text-[11px] text-teal-300/95 pt-1 border-t border-slate-800/80">
                        <b>AI Suggested Protocol:</b> {inspectClinicalSummary.recommended_next_step}
                      </p>
                    )}
                  </div>
                </div>

                {/* RIGHT COLUMN (50%): Interactive Doctor Sign-Off & Next-Step Plan */}
                {isCaseSignedOff(selectedCase, activeScan) && !isEditingReview ? (
                  <div className="p-5 rounded-2xl bg-emerald-950/25 border border-emerald-500/45 shadow-xl flex flex-col justify-between space-y-4">
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 pb-3">
                        <div className="flex items-center space-x-2 text-sm font-bold text-emerald-300">
                          <CheckCircle2 className="w-4 h-4" />
                          <span>
                            Verified &amp; Signed ({targetEyeCode}) — Final Grade{' '}
                            {activeScan?.doctor_override_grade ??
                              selectedCase.doctor_final_grade ??
                              inspectAiGrade}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setDoctorSuggestion(
                              activeScan?.doctor_notes || selectedCase.doctor_suggestion || ''
                            );
                            setRecommendedAction(
                              activeScan?.recommended_action ||
                                selectedCase.recommended_action ||
                                PRESET_CLINICAL_ACTIONS[0].label
                            );
                            setNextFollowupDate(
                              selectedCase.next_followup_date || computeFollowUpIsoDate(6)
                            );
                            setIsEditingReview(true);
                          }}
                          className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-emerald-400/35 text-xs font-semibold text-emerald-200 transition"
                        >
                          Edit Verification
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <div className="p-3 rounded-xl bg-slate-950/65 border border-emerald-500/20">
                          <span className="text-slate-400 text-[11px] block">Recommended Next Step</span>
                          <span className="font-semibold text-teal-200 mt-1 block">
                            {activeScan?.recommended_action ||
                              selectedCase.recommended_action ||
                              'Routine follow-up'}
                          </span>
                        </div>
                        <div className="p-3 rounded-xl bg-slate-950/65 border border-emerald-500/20">
                          <span className="text-slate-400 text-[11px] block">Next Follow-Up Date</span>
                          <span className="font-mono text-white mt-1 block">
                            {selectedCase.next_followup_date || 'Not set'}
                          </span>
                        </div>
                        <div className="p-3 rounded-xl bg-slate-950/65 border border-emerald-500/20">
                          <span className="text-slate-400 text-[11px] block">Verified By</span>
                          <span className="text-slate-200 mt-1 block">
                            {selectedCase.reviewed_by_doctor_name || currentUser?.full_name}
                          </span>
                        </div>
                      </div>
                    </div>

                    {(activeScan?.doctor_notes || selectedCase.doctor_suggestion) && (
                      <div className="p-3.5 rounded-xl bg-slate-950/75 border border-slate-800 text-xs text-slate-200 space-y-1">
                        <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 block">
                          Doctor Clinical Notes
                        </span>
                        <p className="leading-relaxed">
                          {activeScan?.doctor_notes || selectedCase.doctor_suggestion}
                        </p>
                      </div>
                    )}
                  </div>
                ) : (
                  <form
                    onSubmit={handleReviewSubmit}
                    className="p-5 rounded-2xl bg-[#0b1324] border border-teal-500/40 shadow-xl flex flex-col justify-between space-y-4"
                  >
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
                        <div className="flex items-center space-x-2">
                          <Stethoscope className="w-4 h-4 text-teal-400" />
                          <h3 className="text-sm font-bold text-white">
                            Clinician Verification &amp; Next-Step Plan ({targetEyeCode})
                          </h3>
                        </div>
                        <div className="flex items-center gap-2">
                          {submitSuccess && (
                            <span className="text-xs font-semibold text-emerald-300 flex items-center space-x-1">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Saved</span>
                            </span>
                          )}
                          {isEditingReview && (
                            <button
                              type="button"
                              onClick={() => setIsEditingReview(false)}
                              className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-300"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </div>

                      {reviewFormError && (
                        <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 flex items-center space-x-2">
                          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                          <span>{reviewFormError}</span>
                        </div>
                      )}

                      {/* Confirm AI or Override Final Verified ICDR Grade (0 to 4) */}
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                        <div className="sm:col-span-6 flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setDecisionMode('agree');
                              setConfirmedGrade(inspectAiGrade);
                            }}
                            className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 transition ${
                              decisionMode === 'agree'
                                ? 'bg-emerald-500/20 border-emerald-400 text-white'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5 text-emerald-400" />
                            <span>Agree (G{inspectAiGrade})</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setDecisionMode('override')}
                            className={`flex-1 py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 transition ${
                              decisionMode === 'override'
                                ? 'bg-amber-500/20 border-amber-400 text-white'
                                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                            }`}
                          >
                            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                            <span>Override</span>
                          </button>
                        </div>

                        <div className="sm:col-span-6">
                          <label
                            htmlFor="final-verified-grade"
                            className="block text-[11px] font-medium text-slate-400 mb-1"
                          >
                            Final Verified ICDR Grade (0–4)
                          </label>
                          <select
                            id="final-verified-grade"
                            value={decisionMode === 'override' ? confirmedGrade : inspectAiGrade}
                            onChange={(e) => {
                              const g = parseInt(e.target.value, 10);
                              setDecisionMode(g !== inspectAiGrade ? 'override' : 'agree');
                              setConfirmedGrade(g);
                            }}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-teal-400"
                          >
                            {ICDR_GRADE_OPTIONS.map((opt) => (
                              <option key={opt.grade} value={opt.grade}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Preset Recommended Next Step + Follow-Up Date */}
                      <div className="space-y-2">
                        <label className="block text-xs font-medium text-slate-300">
                          Recommended Next Step
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {PRESET_CLINICAL_ACTIONS.map((preset) => {
                            const selected = recommendedAction === preset.label;
                            return (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => handleSelectPresetAction(preset.label)}
                                className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition ${
                                  selected
                                    ? 'bg-teal-500/20 border-teal-400 text-teal-200 font-semibold'
                                    : 'bg-slate-950 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div>
                            <label
                              htmlFor="recommended-action-select"
                              className="block text-[11px] font-medium text-slate-400 mb-1"
                            >
                              Selected Action
                            </label>
                            <input
                              id="recommended-action-select"
                              type="text"
                              value={recommendedAction}
                              onChange={(e) => setRecommendedAction(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-teal-400"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="next-followup-date"
                              className="block text-[11px] font-medium text-slate-400 mb-1 flex items-center space-x-1"
                            >
                              <Calendar className="w-3 h-3 text-teal-400" />
                              <span>Next Follow-Up Date</span>
                            </label>
                            <input
                              id="next-followup-date"
                              type="date"
                              value={nextFollowupDate}
                              onChange={(e) => setNextFollowupDate(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-teal-400"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Clinical Notes */}
                      <div>
                        <label
                          htmlFor="doctor-clinical-notes"
                          className="block text-xs font-medium text-slate-300 mb-1"
                        >
                          Clinical Notes <span className="text-rose-400">*</span>
                        </label>
                        <textarea
                          id="doctor-clinical-notes"
                          rows={3}
                          required
                          value={doctorSuggestion}
                          onChange={(e) => setDoctorSuggestion(e.target.value)}
                          placeholder="Enter fundus observations, macular edema risk, or treatment instructions..."
                          className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400 resize-none"
                        />
                      </div>
                    </div>

                    <div className="flex justify-end pt-1">
                      <button
                        type="submit"
                        disabled={submittingReview}
                        className="w-full sm:w-auto px-5 py-2.5 rounded-xl bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 text-slate-950 font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 shadow-lg transition disabled:opacity-50"
                      >
                        <Send className="w-4 h-4" />
                        <span>
                          {submittingReview ? 'Saving Verification...' : `Verify & Sign Off (${targetEyeCode})`}
                        </span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
