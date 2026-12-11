import React, { useEffect, useRef, useState } from 'react';
import {
  Stethoscope,
  AlertTriangle,
  CheckCircle2,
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
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Microscope,
  PenTool,
} from 'lucide-react';
import {
  DoctorStats,
  DoctorQueueItem,
  DoctorQueueScanItem,
  DoctorReviewActionPayload,
  LesionSummary,
  PatientHistoryResponse,
  UserProfile,
} from '../types';
import {
  getDoctorStats,
  getDoctorQueue,
  getPatientHistory,
  getScreeningDetail,
  submitDoctorPortalReview,
  verifyRetinalScan,
  getUserRole,
  getStoredUser,
  resolveAssetUrl,
} from '../services/api';
import {
  FinalReportModal,
  FinalReportEditableScan,
  FinalReportVisitContext,
} from './FinalReportModal';
import { PatientContactActions } from './PatientContactActions';
import {
  DoctorSignatureModal,
  ensureDoctorSignatureSaved,
} from './DoctorSignatureModal';

interface DoctorPortalProps {
  activeSection?: 'queue' | 'machine-capture';
  onSectionChange?: (section: 'queue' | 'machine-capture') => void;
  onPendingCountChange?: (count: number) => void;
  onNavigateHome?: () => void;
  onOpenLoginModal?: () => void;
  isActive?: boolean;
  refreshTrigger?: number;
  currentUserProp?: UserProfile | null;
  onUserUpdated?: (user: UserProfile) => void;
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

function getVisitKey(c: DoctorQueueItem): string {
  return c.visit_id != null ? `visit:${c.visit_id}` : `record:${c.record_id}`;
}

function getEyeBadgeData(
  visit: DoctorQueueItem,
  eye: 'OD' | 'OS'
): { present: boolean; isRetake: boolean; grade: number; predSet: number[]; verified: boolean } {
  const visitScans = visit.visit_scans || [];
  const match = visitScans.find((s) => String(s.eye_side).toUpperCase().includes(eye));
  if (match) {
    const qStatus = String(
      match.quality_status || (match.image_quality_ok === false ? 'RETAKE_BLUR' : 'PASS')
    ).toUpperCase();
    const isRetake = qStatus !== 'PASS';
    const grade = match.doctor_override_grade ?? match.predicted_grade ?? match.ai_icdr_grade ?? 0;
    const predSet =
      Array.isArray(match.prediction_set) && match.prediction_set.length > 0
        ? match.prediction_set
        : isRetake
        ? []
        : [match.predicted_grade ?? match.ai_icdr_grade ?? 0];
    return {
      present: true,
      isRetake,
      grade,
      predSet,
      verified: Boolean(match.verified_at),
    };
  }

  const normalizedRowEye = String(visit.eye_side || '').toUpperCase();
  const matchesFallback =
    (eye === 'OD' && (normalizedRowEye.includes('OD') || normalizedRowEye.includes('RIGHT'))) ||
    (eye === 'OS' && (normalizedRowEye.includes('OS') || normalizedRowEye.includes('LEFT')));

  if (!matchesFallback) {
    return { present: false, isRetake: false, grade: 0, predSet: [], verified: false };
  }

  const qStatus = String(visit.quality_status || 'PASS').toUpperCase();
  const isRetake = qStatus !== 'PASS';
  const grade = visit.doctor_final_grade ?? visit.predicted_grade ?? visit.icdr_grade ?? 0;
  const predSet =
    Array.isArray(visit.prediction_set) && visit.prediction_set.length > 0
      ? visit.prediction_set
      : isRetake
      ? []
      : [visit.predicted_grade ?? visit.icdr_grade ?? 0];
  const verified =
    visit.visit_status === 'verified' ||
    visit.review_status === 'REVIEWED' ||
    visit.review_status === 'URGENT_FOLLOWUP';

  return { present: true, isRetake, grade, predSet, verified };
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
    const key = getVisitKey(item);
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
      const aIsOd =
        String(a.eye_side || '').toUpperCase().includes('OD') ||
        String(a.eye_side || '').toUpperCase().includes('RIGHT')
          ? 0
          : 1;
      const bIsOd =
        String(b.eye_side || '').toUpperCase().includes('OD') ||
        String(b.eye_side || '').toUpperCase().includes('RIGHT')
          ? 0
          : 1;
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
  isActive = true,
  refreshTrigger = 0,
  currentUserProp,
  onUserUpdated,
}) => {
  const currentRole = (getUserRole() || '').toLowerCase();
  const [localCurrentUser, setLocalCurrentUser] = useState<UserProfile | null>(
    () => currentUserProp ?? getStoredUser()
  );
  const currentUser = currentUserProp ?? localCurrentUser;
  const isDoctor = ['doctor', 'clinician', 'admin'].includes(currentRole);

  useEffect(() => {
    if (currentUserProp) {
      setLocalCurrentUser(currentUserProp);
    }
  }, [currentUserProp]);

  const handleUserProfileUpdated = (updated: UserProfile) => {
    setLocalCurrentUser(updated);
    onUserUpdated?.(updated);
  };

  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState<boolean>(false);

  // KPI & Queue Data State
  const [stats, setStats] = useState<DoctorStats>({
    pending_reviews: 0,
    high_risk_cases: 0,
    completed_reviews: 0,
    total_screenings: 0,
  });
  const [allVisits, setAllVisits] = useState<GroupedVisitCase[]>([]);
  const [queue, setQueue] = useState<GroupedVisitCase[]>([]);

  // Master-Detail Routing State (null = View 1 Queue List; string = View 2 Patient Detail)
  const [selectedVisitKey, setSelectedVisitKey] = useState<string | null>(null);
  const [activeScan, setActiveScan] = useState<DoctorQueueScanItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [statsLoading, setStatsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Preserve chosen eye across queue reload after verification
  const preferredEyeRef = useRef<{ visitKey: string; scanId?: number; eyeSide?: string } | null>(null);

  // Cache detailed screening lesions (Microaneurysms, Hemorrhages, Exudates) per record_id
  const [lesionCache, setLesionCache] = useState<Record<string, LesionSummary>>({});

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [gradeFilter, setGradeFilter] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Synchronized Side-by-Side Zoom (1x..4x), Pan & Grad-CAM Opacity
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [heatmapOpacity, setHeatmapOpacity] = useState<number>(75);
  const [viewerOverlayMode, setViewerOverlayMode] = useState<'heatmap' | 'outline'>('heatmap');

  // Doctor Sign-Off & Action Form State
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

  // Repeat-Patient Visit History Comparison & Final Report Modal
  const [patientHistory, setPatientHistory] = useState<PatientHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [comparePreviousVisit, setComparePreviousVisit] = useState<boolean>(false);
  const [reportModalVisit, setReportModalVisit] = useState<FinalReportVisitContext | null>(null);

  const hasCaseAnyVerifiedEye = (c?: GroupedVisitCase | null): boolean => {
    if (!c) return false;
    const scans = c.visit_scans || [];
    if (scans.some((s) => Boolean(s.verified_at))) return true;
    return (
      c.visit_status === 'verified' ||
      c.review_status === 'REVIEWED' ||
      c.review_status === 'URGENT_FOLLOWUP'
    );
  };

  const openFinalReportForCase = (
    c: GroupedVisitCase,
    preferredScan?: DoctorQueueScanItem | null
  ) => {
    const rawScans = c.visit_scans || [];
    const editableScans: FinalReportEditableScan[] =
      rawScans.length > 0
        ? rawScans.map((s) => ({
            scan_id: s.scan_id,
            eye_side: s.eye_side,
            quality_status: s.quality_status,
            ai_icdr_grade: s.ai_icdr_grade,
            predicted_grade: s.predicted_grade,
            doctor_override_grade: s.doctor_override_grade,
            doctor_notes: s.doctor_notes,
            recommended_action: s.recommended_action,
            verified_at: s.verified_at,
          }))
        : c.scan_id
        ? [
            {
              scan_id: c.scan_id,
              eye_side:
                String(c.eye_side || '').toUpperCase().includes('LEFT') ||
                String(c.eye_side || '').toUpperCase().includes('OS')
                  ? 'OS'
                  : 'OD',
              quality_status: c.quality_status,
              ai_icdr_grade: c.icdr_grade,
              predicted_grade: c.predicted_grade,
              doctor_override_grade: c.doctor_final_grade,
              doctor_notes: c.doctor_suggestion,
              recommended_action: c.recommended_action,
              verified_at: c.reviewed_at,
            },
          ]
        : [];

    setReportModalVisit({
      visitId: c.visit_id,
      recordId: c.record_id,
      patientCode: c.patient?.patient_code,
      patientName: c.patient?.name || c.patient_name,
      patientPhone: c.patient?.phone,
      patientEmail: c.patient?.email,
      nextFollowupDate: c.next_followup_date,
      doctorName: c.reviewed_by_doctor_name || currentUser?.full_name,
      reportToken: c.report_token,
      initialScanId: preferredScan?.scan_id ?? c.scan_id,
      scans: editableScans,
    });
  };

  const selectedCase: GroupedVisitCase | null = selectedVisitKey
    ? queue.find((v) => getVisitKey(v) === selectedVisitKey) ||
      allVisits.find((v) => getVisitKey(v) === selectedVisitKey) ||
      null
    : null;

  const isCaseSignedOff = (c?: GroupedVisitCase | null, s?: DoctorQueueScanItem | null): boolean => {
    if (!c) return false;
    if (s) return Boolean(s.verified_at);
    return isVisitVerified(c);
  };

  const loadStats = async () => {
    try {
      setStatsLoading(true);
      const [rawAll, fallbackStats] = await Promise.all([
        getDoctorQueue('ALL'),
        getDoctorStats().catch(() => null),
      ]);
      const groupedAll = groupQueueByVisit(rawAll);
      setAllVisits(groupedAll);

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
      const backendStatus = statusFilter === 'UNCERTAIN' ? 'ALL' : statusFilter;
      const rawItems = await getDoctorQueue(backendStatus, parsedGrade, searchTerm);
      let groupedVisits = groupQueueByVisit(rawItems);
      if (statusFilter === 'UNCERTAIN') {
        groupedVisits = groupedVisits.filter((v) => isVisitUncertain(v));
      }
      setQueue(groupedVisits);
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

  const tabRefreshMountedRef = useRef(false);
  useEffect(() => {
    if (!tabRefreshMountedRef.current) {
      tabRefreshMountedRef.current = true;
      return;
    }
    if (!isDoctor) return;
    if (isActive || refreshTrigger > 0) {
      loadStats();
      loadQueue();
    }
  }, [isDoctor, isActive, refreshTrigger]);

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
    setDoctorSuggestion(signed ? scan?.doctor_notes || caseItem.doctor_suggestion || '' : '');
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

  // Synchronize selected visit & repeat-patient history whenever View 2 opens or refreshes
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

      const pid = selectedCase.patient?.id ?? selectedCase.patient?.patient_code;
      if (pid !== null && pid !== undefined && String(pid).trim() !== '') {
        setHistoryLoading(true);
        getPatientHistory(pid)
          .then((hist) => setPatientHistory(hist))
          .catch(() => setPatientHistory(null))
          .finally(() => setHistoryLoading(false));
      } else {
        setPatientHistory(null);
      }
    }
  }, [selectedVisitKey, selectedCase]);

  // Fetch detailed screening lesions (Microaneurysms, Hemorrhages, Exudates) for active eye in View 2
  useEffect(() => {
    if (!selectedCase) return;
    const eyeRecId = activeScan?.screening_record_id || selectedCase.record_id;
    if (!eyeRecId || lesionCache[eyeRecId]) return;

    let cancelled = false;
    getScreeningDetail(eyeRecId)
      .then((detail) => {
        if (!cancelled && detail?.lesions) {
          setLesionCache((prev) => ({ ...prev, [eyeRecId]: detail.lesions! }));
        }
      })
      .catch(() => {
        // Non-blocking: fall back cleanly to queue exudate counts
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCase?.record_id, activeScan?.screening_record_id]);

  const handleOpenPatientDetail = (visitCase: GroupedVisitCase) => {
    preferredEyeRef.current = null;
    setSelectedVisitKey(getVisitKey(visitCase));
    setSubmitSuccess(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBackToQueue = () => {
    setSelectedVisitKey(null);
    setComparePreviousVisit(false);
    setSubmitSuccess(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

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

      // Auto-generate and save a calligraphic doctor signature PNG if none saved yet
      await ensureDoctorSignatureSaved(currentUser, handleUserProfileUpdated);

      let updatedReviewedAt = new Date().toISOString();

      if (targetScanId) {
        const scanRes = await verifyRetinalScan(targetScanId, {
          doctor_override_grade: finalGrade,
          doctor_notes: doctorSuggestion.trim(),
          recommended_action: recommendedAction.trim() || undefined,
          next_followup_date: nextFollowupDate || null,
          review_status: actionStatus,
        });
        updatedReviewedAt = scanRes.verified_at || updatedReviewedAt;
      } else {
        const payload: DoctorReviewActionPayload = {
          doctor_suggestion: doctorSuggestion.trim(),
          review_status: actionStatus,
          confirmed_grade: finalGrade,
          doctor_final_grade: finalGrade,
        };
        const res = await submitDoctorPortalReview(selectedCase.record_id, payload);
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
              Doctor Cabin — Clinician Sign-In Required
            </h2>
            <p className="text-xs text-slate-400 mt-2 leading-relaxed">
              Only licensed ophthalmologists can access the priority patient queue, inspect Grad-CAM heatmaps, override ICDR grades, and sign clinical reports.
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-white/5 text-xs text-slate-300">
            Signed in as: <span className="font-semibold text-white">{currentUser?.full_name || 'Guest'}</span>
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

  // =========================================================================
  // VIEW 1: ALL PATIENTS QUEUE PAGE (Default Screen when selectedVisitKey === null)
  // =========================================================================
  if (!selectedCase) {
    const uncertainCount = allVisits.filter((v) => isVisitUncertain(v)).length;

    return (
      <div className="w-full max-w-[1520px] mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-4 animate-fade-in">
        {/* Clean Minimal Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/30 text-teal-400 flex items-center justify-center shrink-0">
              <Stethoscope className="w-4 h-4" />
            </div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Doctor Cabin — Patient Queue
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-teal-500/15 text-teal-300 border border-teal-500/30 whitespace-nowrap">
              {formatDoctorHeaderName(currentUser?.full_name)}
              {currentUser?.license_id ? ` • ${currentUser.license_id}` : ''}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setIsSignatureModalOpen(true)}
            className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition ${
              currentUser?.signature_data
                ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-200'
                : 'bg-sky-500/15 hover:bg-sky-500/25 border-sky-500/40 text-sky-200'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            <span>{currentUser?.signature_data ? 'Manage Signature ✓' : 'Manage Signature'}</span>
          </button>
        </div>

        {/* Unified Single-Row Control Bar: Filter Tabs with Live Counts + Search + Stage + Refresh */}
        <div className="p-3.5 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-lg flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: 'ALL', label: `All Visits (${statsLoading ? '—' : stats.total_screenings})` },
              { key: 'PENDING_REVIEW', label: `Pending (${statsLoading ? '—' : stats.pending_reviews})` },
              { key: 'HIGH_RISK', label: `High Risk (${statsLoading ? '—' : stats.high_risk_cases})` },
              { key: 'UNCERTAIN', label: `Uncertain (${statsLoading ? '—' : uncertainCount})` },
              { key: 'REVIEWED', label: `Verified (${statsLoading ? '—' : stats.completed_reviews})` },
            ].map((tab) => {
              const active = statusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setStatusFilter(tab.key)}
                  className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition whitespace-nowrap ${
                    active
                      ? 'bg-sky-500 text-slate-950 border-sky-400 shadow-sm'
                      : 'bg-slate-950/75 text-slate-300 border-slate-800 hover:text-white hover:border-slate-700'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 xl:w-[460px] shrink-0">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                placeholder="Patient ID, Name, or Phone..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400"
              />
            </div>
            <select
              value={gradeFilter}
              onChange={(e) => setGradeFilter(e.target.value)}
              className="bg-slate-950 text-xs text-white border border-slate-800 rounded-xl px-2.5 py-1.5 focus:outline-none focus:border-teal-400 shrink-0"
            >
              <option value="ALL">All Stages</option>
              <option value="4">Grade 4 — Proliferative</option>
              <option value="3">Grade 3 — Severe</option>
              <option value="2">Grade 2 — Moderate</option>
              <option value="1">Grade 1 — Mild</option>
              <option value="0">Grade 0 — No DR</option>
            </select>
            <button
              type="button"
              onClick={() => {
                loadStats();
                loadQueue();
              }}
              title="Refresh Queue"
              aria-label="Refresh Queue"
              className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 hover:text-white transition shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 flex items-center space-x-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Full-Width Clean Patient Table */}
        <div className="rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl overflow-hidden">
          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center text-slate-400 text-xs space-y-2.5">
              <RefreshCw className="w-6 h-6 animate-spin text-teal-400" />
              <p>Loading patient queue...</p>
            </div>
          ) : queue.length === 0 ? (
            <div className="py-20 px-6 flex flex-col items-center justify-center text-center text-slate-400 space-y-2">
              <CheckCircle2 className="w-10 h-10 text-teal-400/70" />
              <p className="text-base font-semibold text-white">No patient visits match this filter</p>
              <p className="text-xs max-w-md text-slate-400">
                Clear filters or submit quality-checked OD/OS scans from Reception Desk to queue a visit.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-950/90 border-b border-slate-800/80 text-[11px] uppercase tracking-wider text-slate-400">
                    <th className="py-3.5 px-5 font-semibold">Priority &amp; Status</th>
                    <th className="py-3.5 px-4 font-semibold">Patient Info</th>
                    <th className="py-3.5 px-4 font-semibold">Clinical Vitals</th>
                    <th className="py-3.5 px-4 font-semibold">Eye Grades</th>
                    <th className="py-3.5 px-5 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-xs">
                  {queue.map((visitCase) => {
                    const tier = getVisitPriorityTier(visitCase);
                    const verified = isVisitVerified(visitCase);
                    const odInfo = getEyeBadgeData(visitCase, 'OD');
                    const osInfo = getEyeBadgeData(visitCase, 'OS');

                    const rowAccent =
                      tier === 1
                        ? 'bg-rose-950/10 hover:bg-rose-950/25'
                        : tier === 2
                        ? 'bg-amber-950/10 hover:bg-amber-950/25'
                        : 'hover:bg-slate-900/60';

                    return (
                      <tr
                        key={getVisitKey(visitCase)}
                        onClick={() => handleOpenPatientDetail(visitCase)}
                        className={`cursor-pointer transition-colors ${rowAccent}`}
                      >
                        {/* 1. Priority & Status Badge */}
                        <td className="py-4 px-5 align-middle whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${
                                tier === 1
                                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/45'
                                  : tier === 2
                                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                                  : verified
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}
                            >
                              <span
                                className={`w-2 h-2 rounded-full ${
                                  tier === 1
                                    ? 'bg-rose-400'
                                    : tier === 2
                                    ? 'bg-amber-400'
                                    : 'bg-emerald-400'
                                }`}
                              />
                              <span>
                                {tier === 1
                                  ? 'High Risk'
                                  : tier === 2
                                  ? 'Review Needed'
                                  : verified
                                  ? 'Verified'
                                  : 'Routine'}
                              </span>
                            </span>
                            {visitCase.created_at && (
                              <span className="text-[11px] text-slate-500 pl-1">
                                {new Date(visitCase.created_at).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 2. Patient Info */}
                        <td className="py-4 px-4 align-middle">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              {visitCase.patient.patient_code && (
                                <span className="px-2 py-0.5 rounded bg-slate-800 text-[11px] font-mono font-semibold text-teal-300 border border-slate-700">
                                  {visitCase.patient.patient_code}
                                </span>
                              )}
                              <span className="text-sm font-bold text-white">
                                {visitCase.patient_name}
                              </span>
                            </div>
                            <div className="text-[11.5px] text-slate-400 flex items-center flex-wrap gap-x-3 gap-y-0.5">
                              <span>
                                {visitCase.age ? `${visitCase.age} yrs` : 'Age N/A'}
                                {visitCase.gender ? ` / ${visitCase.gender}` : ''}
                              </span>
                              {visitCase.patient.phone && (
                                <span className="font-mono text-slate-300">
                                  {visitCase.patient.phone}
                                </span>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* 3. Clinical Vitals */}
                        <td className="py-4 px-4 align-middle text-[11.5px] text-slate-300 whitespace-nowrap">
                          <div className="space-y-0.5">
                            <div>
                              <span className="text-slate-500">Diabetes:</span>{' '}
                              <b className="text-white font-medium">
                                {visitCase.patient.diabetes_years != null
                                  ? `${visitCase.patient.diabetes_years} yrs`
                                  : visitCase.patient.diabetes_history || 'N/A'}
                              </b>
                            </div>
                            <div className="flex items-center gap-3">
                              <span>
                                <span className="text-slate-500">Sugar:</span>{' '}
                                <b className="text-slate-200 font-medium">
                                  {visitCase.patient.blood_sugar || 'N/A'}
                                </b>
                              </span>
                              <span>
                                <span className="text-slate-500">BP:</span>{' '}
                                <b className="text-slate-200 font-medium">
                                  {visitCase.patient.blood_pressure || 'N/A'}
                                </b>
                              </span>
                            </div>
                          </div>
                        </td>

                        {/* 4. Separate OD & OS Grades (Show Conformal brackets only when ambiguous > 1) */}
                        <td className="py-4 px-4 align-middle">
                          <div className="flex flex-wrap items-center gap-2">
                            {odInfo.present && (
                              <div
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-mono font-semibold ${
                                  odInfo.isRetake
                                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                                    : odInfo.grade >= 3
                                    ? 'bg-rose-500/15 text-rose-200 border-rose-500/40'
                                    : 'bg-slate-950 text-sky-300 border-slate-800'
                                }`}
                              >
                                <span>
                                  {odInfo.isRetake ? 'OD: Retake' : `OD: Grade ${odInfo.grade}`}
                                </span>
                                {!odInfo.isRetake && odInfo.predSet.length > 1 && (
                                  <span className="text-[11px] text-amber-300">
                                    [{odInfo.predSet.join(', ')}]
                                  </span>
                                )}
                                {odInfo.verified && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                              </div>
                            )}

                            {osInfo.present && (
                              <div
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-mono font-semibold ${
                                  osInfo.isRetake
                                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                                    : osInfo.grade >= 3
                                    ? 'bg-rose-500/15 text-rose-200 border-rose-500/40'
                                    : 'bg-slate-950 text-cyan-300 border-slate-800'
                                }`}
                              >
                                <span>
                                  {osInfo.isRetake ? 'OS: Retake' : `OS: Grade ${osInfo.grade}`}
                                </span>
                                {!osInfo.isRetake && osInfo.predSet.length > 1 && (
                                  <span className="text-[11px] text-amber-300">
                                    [{osInfo.predSet.join(', ')}]
                                  </span>
                                )}
                                {osInfo.verified && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* 5. Review Patient Action */}
                        <td className="py-4 px-5 align-middle text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenPatientDetail(visitCase);
                            }}
                            className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-teal-400 hover:from-sky-400 hover:to-teal-300 text-slate-950 text-xs font-bold shadow-md transition active:scale-[0.98]"
                          >
                            <span>Review Patient</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {queue.length > 10 && (
            <div className="px-5 py-2.5 bg-slate-950/60 border-t border-slate-800/80 text-[11px] text-slate-400">
              {queue.length} visits
            </div>
          )}
        </div>

        <DoctorSignatureModal
          isOpen={isSignatureModalOpen}
          currentUser={currentUser}
          onClose={() => setIsSignatureModalOpen(false)}
          onSignatureSaved={handleUserProfileUpdated}
        />
      </div>
    );
  }

  // =========================================================================
  // VIEW 2: PATIENT DETAIL & EYE REVIEW PAGE (Full-Width Dedicated Screen)
  // =========================================================================
  const eyeRow: DoctorQueueItem | null =
    selectedCase.siblingRows?.find((r) => (activeScan ? r.scan_id === activeScan.scan_id : false)) ||
    selectedCase;

  const inspectQualityStatus = String(
    activeScan?.quality_status || eyeRow.quality_status || 'PASS'
  ).toUpperCase();
  const inspectIsRetake = inspectQualityStatus !== 'PASS';
  const inspectQualityScore = activeScan?.quality_score ?? eyeRow.quality_score;

  const inspectAiGrade =
    activeScan?.predicted_grade ??
    activeScan?.ai_icdr_grade ??
    eyeRow.predicted_grade ??
    eyeRow.icdr_grade ??
    0;
  const inspectPredSet: number[] =
    Array.isArray(activeScan?.prediction_set) && activeScan.prediction_set.length > 0
      ? activeScan.prediction_set
      : Array.isArray(eyeRow.prediction_set) && eyeRow.prediction_set.length > 0
      ? eyeRow.prediction_set
      : inspectIsRetake
      ? []
      : [inspectAiGrade];
  const inspectClinicalSummary = activeScan?.clinical_summary ?? eyeRow.clinical_summary ?? null;
  const inspectUncertainty =
    activeScan?.uncertainty_score ?? eyeRow.uncertainty_score ?? eyeRow.entropy ?? 0;

  const inspectUncertaintyPct = (() => {
    const rawPct = activeScan?.uncertainty_pct ?? eyeRow.uncertainty_pct;
    if (typeof rawPct === 'number' && !Number.isNaN(rawPct)) {
      return Number(Math.min(Math.max(rawPct, 0), 100).toFixed(1));
    }
    const normalized = inspectUncertainty <= 1 ? inspectUncertainty * 100 : inspectUncertainty;
    return Number(Math.min(Math.max(normalized, 0), 100).toFixed(1));
  })();

  const inspectConfidencePct = (() => {
    const directPct = activeScan?.confidence_pct ?? eyeRow.confidence_pct;
    if (typeof directPct === 'number' && directPct > 0 && !Number.isNaN(directPct)) {
      return Number(Math.min(Math.max(directPct, 0), 100).toFixed(1));
    }
    const rawConf =
      activeScan?.confidence ??
      (activeScan?.scan_id === eyeRow.scan_id ? eyeRow.model_confidence : undefined) ??
      eyeRow.model_confidence ??
      0;
    if (!rawConf || Number.isNaN(rawConf) || rawConf <= 0) return 0;
    const pct = rawConf <= 1 ? rawConf * 100 : rawConf;
    return Number(Math.min(Math.max(pct, 0), 100).toFixed(1));
  })();

  const inspectUncertaintyTier: 'low' | 'moderate' | 'high' =
    inspectUncertaintyPct < 25 ? 'low' : inspectUncertaintyPct <= 45 ? 'moderate' : 'high';

  const inspectLowConfidence = Boolean(
    (activeScan?.needs_doctor_review ??
      eyeRow.needs_doctor_review ??
      eyeRow.is_uncertain ??
      inspectPredSet.length > 1) ||
      inspectUncertaintyPct >= 25.0
  );

  const rawUrl = activeScan?.original_image_url || eyeRow.raw_image_url;
  const heatmapUrl = activeScan?.gradcam_image_url || eyeRow.heatmap_image_url;

  const eyeRecId = activeScan?.screening_record_id || eyeRow.record_id;
  const cachedLesions = eyeRecId ? lesionCache[eyeRecId] : undefined;
  const lesionMaskUrl =
    activeScan?.lesion_mask_url ||
    cachedLesions?.mask_url ||
    (activeScan?.scan_id === eyeRow.scan_id ? eyeRow.lesion_mask_url : null) ||
    null;
  const maCount = cachedLesions?.microaneurysm_count ?? 0;
  const hemCount = cachedLesions?.hemorrhage_count ?? 0;
  const hardExCount = cachedLesions?.hard_exudate_count ?? eyeRow.hard_exudates ?? 0;
  const softExCount = cachedLesions?.soft_exudate_count ?? eyeRow.soft_exudates ?? 0;

  const targetEyeCode =
    activeScan?.eye_side ||
    (String(eyeRow.eye_side || '').toUpperCase().includes('OS') ? 'OS' : 'OD');
  const targetEyeLabel = targetEyeCode === 'OS' ? 'Left Eye' : 'Right Eye';
  const inspectStageName =
    eyeRow.stage_label ||
    ICDR_GRADE_OPTIONS.find((opt) => opt.grade === inspectAiGrade)
      ?.label.split('—')[1]
      ?.trim() ||
    'Evaluated';
  const detectedLesionLabels = [
    maCount > 0 ? 'microaneurysms' : null,
    hemCount > 0 ? 'retinal hemorrhages' : null,
    hardExCount > 0 ? 'hard exudates' : null,
    softExCount > 0 ? 'soft exudates' : null,
  ].filter(Boolean) as string[];
  const plainLesionFindings =
    inspectClinicalSummary?.source === 'local_llm' && inspectClinicalSummary.clinical_impression
      ? inspectClinicalSummary.clinical_impression
      : detectedLesionLabels.length > 0
      ? `Detected ${
          detectedLesionLabels.length === 1
            ? detectedLesionLabels[0]
            : detectedLesionLabels.length === 2
            ? `${detectedLesionLabels[0]} and ${detectedLesionLabels[1]}`
            : `${detectedLesionLabels.slice(0, -1).join(', ')}, and ${detectedLesionLabels[detectedLesionLabels.length - 1]}`
        }${inspectAiGrade >= 2 ? ' requiring specialist intervention.' : ' for clinical correlation.'}`
      : inspectClinicalSummary?.clinical_impression &&
        !/\d+\s+suspected/i.test(inspectClinicalSummary.clinical_impression)
      ? inspectClinicalSummary.clinical_impression
      : 'No focal microaneurysms, hemorrhages, or exudates detected on automated scan.';
  const activeOverlayUrl = viewerOverlayMode === 'outline' ? lesionMaskUrl : heatmapUrl;

  // Next pending patient (excluding current visit) & sibling unverified eye on current visit
  const currentKey = getVisitKey(selectedCase);
  const pendingCandidates = allVisits.filter(
    (v) => getVisitKey(v) !== currentKey && !isVisitVerified(v)
  );
  const nextPendingVisit = pendingCandidates[0] || null;
  const otherPendingScan =
    (selectedCase.visit_scans || []).find(
      (s) => s.scan_id !== activeScan?.scan_id && !s.verified_at
    ) || null;

  // Locate previous visit & matching eye scan for repeat-patient comparison
  const currentVisitId = selectedCase.visit_id;
  const previousVisits = (patientHistory?.visits || []).filter((v) => v.visit_id !== currentVisitId);
  const previousVisit = previousVisits[0] || null;
  const previousEyeScan = previousVisit
    ? previousVisit.scans.find((s) => s.eye_side === targetEyeCode) || previousVisit.scans[0] || null
    : null;
  const hasMultipleVisits = (patientHistory?.visit_count ?? 0) >= 2 && Boolean(previousVisit);

  return (
    <div className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-5 animate-fade-in">
      {/* Top Action Strip: Back to Patient List + Next Pending Patient */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={handleBackToQueue}
          className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-[#0b1324] hover:bg-slate-900 border border-slate-700/90 text-xs sm:text-sm font-semibold text-white transition shadow-sm"
        >
          <ArrowLeft className="w-4 h-4 text-sky-400" />
          <span>Back to Patient List</span>
        </button>

        {nextPendingVisit && (
          <button
            type="button"
            onClick={() => handleOpenPatientDetail(nextPendingVisit)}
            className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/45 text-amber-200 text-xs sm:text-sm font-semibold transition"
          >
            <span>Next Pending Patient: {nextPendingVisit.patient_name}</span>
            <ArrowRight className="w-4 h-4 text-amber-300" />
          </button>
        )}
      </div>

      {/* Patient Context Strip */}
      <div className="p-4 sm:p-5 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center flex-wrap gap-2">
            {selectedCase.patient.patient_code && (
              <span className="px-2.5 py-0.5 rounded-md bg-teal-500/15 border border-teal-500/35 text-xs font-mono font-bold text-teal-300">
                {selectedCase.patient.patient_code}
              </span>
            )}
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              {selectedCase.patient_name}
            </h1>
            {selectedCase.age && (
              <span className="text-xs sm:text-sm text-slate-400">
                ({selectedCase.age} yrs, {selectedCase.gender})
              </span>
            )}
            {inspectLowConfidence && !inspectIsRetake && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/50">
                Low Confidence (Uncertainty {inspectUncertaintyPct.toFixed(1)}%) – Doctor Review Required
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-400">
            {selectedCase.patient.phone && (
              <span>
                Phone:{' '}
                <b className="text-slate-200 font-mono font-medium">{selectedCase.patient.phone}</b>
              </span>
            )}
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
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {hasCaseAnyVerifiedEye(selectedCase) ? (
            <button
              type="button"
              onClick={() => openFinalReportForCase(selectedCase, activeScan)}
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-indigo-100 text-xs font-semibold transition shadow-sm"
            >
              <FileText className="w-3.5 h-3.5 text-indigo-300" />
              <span>View Final Report</span>
            </button>
          ) : (
            <button
              type="button"
              disabled
              title="Verify at least one eye scan to unlock Final Report preview & send"
              className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-500 text-xs font-semibold cursor-not-allowed opacity-70"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>View Final Report</span>
            </button>
          )}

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
            <PatientContactActions
              mode="diagnostic"
              variant="bar"
              phone={selectedCase.patient.phone}
              patientName={selectedCase.patient_name}
              patientCode={selectedCase.patient.patient_code}
              visitId={selectedCase.visit_id}
              recordId={selectedCase.record_id}
              reportToken={selectedCase.report_token}
              doctorName={
                selectedCase.reviewed_by_doctor_name ||
                formatDoctorHeaderName(currentUser?.full_name)
              }
              eyeGradesSummary={(selectedCase.visit_scans || []).map((sc) => {
                const g = sc.doctor_override_grade ?? sc.predicted_grade ?? sc.ai_icdr_grade ?? 0;
                const q = String(sc.quality_status || 'PASS').toUpperCase();
                if (q !== 'PASS') return `${sc.eye_side}: Retake Required (${q})`;
                return `${sc.eye_side}: Grade ${g}${
                  sc.recommended_action ? ` (${sc.recommended_action})` : ''
                }`;
              })}
              recommendedNextStep={
                activeScan?.recommended_action || selectedCase.recommended_action
              }
              nextFollowupDate={selectedCase.next_followup_date}
            />
          )}
        </div>
      </div>

      {/* Full-Width Side-by-Side Retina Viewer Card */}
      <div className="p-4 sm:p-5 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl space-y-4">
        {/* Eye Switcher Tabs + Synchronized Zoom / Pan Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5 flex-wrap">
            {selectedCase.visit_scans && selectedCase.visit_scans.length > 0 ? (
              selectedCase.visit_scans.map((scan) => {
                const isCurrent = (activeScan?.scan_id ?? selectedCase.scan_id) === scan.scan_id;
                const scanIsRetake =
                  String(scan.quality_status || (scan.image_quality_ok === false ? 'RETAKE' : 'PASS')).toUpperCase() !==
                  'PASS';
                const scanGrade = scan.doctor_override_grade ?? scan.predicted_grade ?? scan.ai_icdr_grade;
                return (
                  <button
                    key={scan.scan_id}
                    type="button"
                    onClick={() => handleSelectVisitScan(scan)}
                    className={`px-4 py-2 rounded-xl border text-xs sm:text-sm font-semibold flex items-center space-x-2.5 transition ${
                      isCurrent
                        ? 'bg-teal-500/20 border-teal-400 text-white shadow-md'
                        : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                    }`}
                  >
                    <span>{scan.eye_side === 'OD' ? 'Right Eye (OD)' : 'Left Eye (OS)'}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-bold ${
                        scanIsRetake
                          ? 'bg-rose-500/20 text-rose-300'
                          : scanGrade >= 3
                          ? 'bg-rose-500/20 text-rose-200'
                          : 'bg-slate-900 text-sky-300'
                      }`}
                    >
                      {scanIsRetake ? 'Retake' : `Grade ${scanGrade}`}
                    </span>
                    {scan.verified_at && <CheckCircle2 className="w-4 h-4 text-emerald-400" />}
                  </button>
                );
              })
            ) : (
              <span className="px-3.5 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-teal-300">
                {selectedCase.eye_side}
              </span>
            )}
            {historyLoading && (
              <span className="text-[11px] text-slate-500 ml-1">Checking visit history...</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            {/* Interactive Overlay Opacity Slider & Scale Legend */}
            <div className="flex items-center space-x-2.5 px-3 py-1.5 rounded-xl bg-slate-950/90 border border-slate-800">
              <span className="text-[11px] font-medium text-slate-300 whitespace-nowrap">
                Overlay Opacity
              </span>
              <input
                type="range"
                aria-label="Overlay Opacity"
                min={0}
                max={100}
                value={heatmapOpacity}
                onChange={(e) => setHeatmapOpacity(Number(e.target.value))}
                className="w-20 sm:w-24 accent-amber-400 cursor-pointer"
              />
              <span className="font-mono text-[11px] font-bold text-amber-300 w-9 text-right">
                {heatmapOpacity}%
              </span>
              {viewerOverlayMode === 'heatmap' && (
                <div className="hidden xl:flex items-center space-x-1.5 pl-2 border-l border-slate-800">
                  <span className="text-[10px] text-slate-400">Low</span>
                  <span
                    aria-hidden="true"
                    className="w-14 h-2 rounded-full bg-gradient-to-r from-slate-800 via-amber-400 to-rose-500 border border-white/10"
                  />
                  <span className="text-[10px] font-semibold text-rose-300">Focal Hotspot</span>
                </div>
              )}
            </div>

            <div className="flex items-center space-x-2">
              <span className="text-slate-400 text-[11px] hidden sm:inline">Viewer:</span>
              <button
                type="button"
                onClick={handleZoomOut}
                disabled={zoom <= 1}
                className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 transition"
                title="Zoom Out (-)"
              >
                <ZoomOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">-</span>
              </button>
              <span className="font-mono text-xs text-teal-300 w-12 text-center font-bold">
                {zoom.toFixed(1)}x
              </span>
              <button
                type="button"
                onClick={handleZoomIn}
                disabled={zoom >= 4}
                className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 hover:text-white disabled:opacity-40 transition"
                title="Zoom In (+)"
              >
                <ZoomIn className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">+</span>
              </button>
              <button
                type="button"
                onClick={handleResetView}
                disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
                className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-300 hover:text-white disabled:opacity-40 inline-flex items-center space-x-1.5 transition"
                title="Reset View"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset View</span>
              </button>
            </div>
          </div>
        </div>

        {/* Retake Required Banner when Quality Gate Failed for Selected Eye */}
        {inspectIsRetake && (
          <div className="p-3.5 rounded-xl bg-rose-950/45 border border-rose-500/45 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>
                <b>Retake Required ({inspectQualityStatus})</b> for <b>{targetEyeCode}</b>
                {inspectQualityScore != null ? ` (Quality Score: ${Math.round(inspectQualityScore * 100)}%)` : ''}. Automated DR grading and Grad-CAM were skipped for this eye.
              </span>
            </div>
            <span className="text-[11px] text-rose-300">
              Switch eye tabs above or re-capture cleanly at Reception Desk.
            </span>
          </div>
        )}

        {/* Generous Unobstructed Side-by-Side Retina Panels */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Left Panel: Original Fundus Photograph */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-300 px-0.5">
              <span>Original Fundus Photo ({targetEyeCode})</span>
              {zoom > 1 ? (
                <span className="text-[11px] text-sky-400">Click &amp; drag to pan both panels</span>
              ) : (
                <span className="text-[11px] text-slate-500">Native Capture</span>
              )}
            </div>
            <div
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              className={`relative h-[440px] lg:h-[500px] w-full rounded-xl overflow-hidden bg-black border border-slate-800/80 flex items-center justify-center select-none ${
                zoom > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
              }`}
            >
              {rawUrl ? (
                <img
                  src={resolveAssetUrl(rawUrl)}
                  alt={`Original Fundus Photo (${targetEyeCode})`}
                  draggable={false}
                  style={{
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transition: isDragging ? 'none' : 'transform 0.12s ease-out',
                  }}
                  className="w-full h-full object-contain pointer-events-none"
                />
              ) : (
                <span className="text-xs text-slate-500 px-4 text-center">
                  Original retinal photograph unavailable
                </span>
              )}
            </div>
          </div>

          {/* Right Panel: Focal Lesion-Guided Grad-CAM or Lesion Outline Overlay */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between text-xs font-semibold text-slate-300 px-0.5 gap-2">
              <div className="flex items-center space-x-2">
                <span>
                  {viewerOverlayMode === 'outline'
                    ? `Lesion Outline Map (${targetEyeCode})`
                    : `Focal Grad-CAM Heatmap (${targetEyeCode})`}
                </span>
                <div className="inline-flex rounded-lg bg-slate-950 border border-slate-800 p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewerOverlayMode('heatmap')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition ${
                      viewerOverlayMode === 'heatmap'
                        ? 'bg-amber-500/20 text-amber-200 border border-amber-400/50'
                        : 'text-slate-400 hover:text-white border border-transparent'
                    }`}
                  >
                    Focal Heatmap
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewerOverlayMode('outline')}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition ${
                      viewerOverlayMode === 'outline'
                        ? 'bg-sky-500/20 text-sky-200 border border-sky-400/50'
                        : 'text-slate-400 hover:text-white border border-transparent'
                    }`}
                  >
                    Lesion Outline
                  </button>
                </div>
              </div>
              <div className="flex items-center space-x-2">
                {viewerOverlayMode === 'heatmap' && (
                  <div className="flex xl:hidden items-center space-x-1">
                    <span className="text-[10px] text-slate-400">Low</span>
                    <span
                      aria-hidden="true"
                      className="w-10 h-1.5 rounded-full bg-gradient-to-r from-slate-800 via-amber-400 to-rose-500"
                    />
                    <span className="text-[10px] text-rose-300">Focal Hotspot</span>
                  </div>
                )}
                <span className="text-[11px] text-slate-500 hidden sm:inline">
                  Opacity ({heatmapOpacity}%)
                </span>
              </div>
            </div>
            <div
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              className={`relative h-[440px] lg:h-[500px] w-full rounded-xl overflow-hidden bg-black border border-slate-800/80 flex items-center justify-center select-none ${
                zoom > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
              }`}
            >
              {activeOverlayUrl ? (
                <>
                  {rawUrl && (
                    <img
                      src={resolveAssetUrl(rawUrl)}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      style={{
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                        transition: isDragging ? 'none' : 'transform 0.12s ease-out',
                      }}
                      className="w-full h-full object-contain pointer-events-none"
                    />
                  )}
                  <img
                    src={resolveAssetUrl(activeOverlayUrl)}
                    alt={
                      viewerOverlayMode === 'outline'
                        ? `Lesion Outline (${targetEyeCode})`
                        : `Focal Grad-CAM Heatmap (${targetEyeCode})`
                    }
                    draggable={false}
                    style={{
                      opacity: heatmapOpacity / 100,
                      transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                      transition: isDragging ? 'none' : 'transform 0.12s ease-out, opacity 0.1s ease-out',
                    }}
                    className={`${
                      rawUrl ? 'absolute inset-0' : ''
                    } w-full h-full object-contain pointer-events-none`}
                  />
                </>
              ) : (
                <span className="text-xs text-slate-500 px-4 text-center">
                  {inspectIsRetake
                    ? `Retake requested (${inspectQualityStatus}) — heatmap skipped`
                    : viewerOverlayMode === 'outline'
                    ? 'Lesion outline map unavailable for this scan — switch to Focal Heatmap'
                    : 'Grad-CAM heatmap unavailable'}
                </span>
              )}
            </div>
          </div>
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
                    {previousVisit.visit_number ? `Visit #${previousVisit.visit_number}` : 'Previous Visit'} (
                    {new Date(previousVisit.visit_date).toLocaleDateString()})
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-800 text-sky-300 border border-slate-700">
                    Verified Grade {previousEyeScan?.verified_grade ?? '-'}
                  </span>
                </div>
                <div className="h-56 rounded-lg overflow-hidden bg-black flex items-center justify-center border border-slate-800">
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
                <div className="h-56 rounded-lg overflow-hidden bg-black flex items-center justify-center border border-slate-800">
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
                  {inspectPredSet.length > 1
                    ? `AI Certainty: Uncertain — Possible Grades: [${inspectPredSet.join(', ')}]`
                    : `AI Certainty: High Certainty — Grade ${inspectPredSet[0] ?? inspectAiGrade}`}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Clean 2-Column Assessment & Verification Grid Below Viewer */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* LEFT CARD — AI Diagnostic Summary (Read-Only) */}
        <div className="p-5 sm:p-6 rounded-2xl bg-[#0b1324] border border-slate-800/80 shadow-xl flex flex-col justify-between space-y-5">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
              <div className="flex items-center space-x-2">
                <ShieldCheck className="w-4 h-4 text-sky-400" />
                <h2 className="text-sm sm:text-base font-bold text-white">
                  AI Diagnostic Summary ({targetEyeCode})
                </h2>
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-slate-900 text-slate-400 border border-slate-800">
                  Read-Only
                </span>
              </div>

              {inspectIsRetake ? (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/45">
                  Retake: {inspectQualityStatus}
                </span>
              ) : inspectPredSet.length > 1 ? (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/50">
                  Uncertain — Possible Grades: [{inspectPredSet.join(', ')}]
                </span>
              ) : inspectUncertaintyTier !== 'low' ? (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-200 border border-amber-400/50">
                  Uncertainty {inspectUncertaintyPct.toFixed(1)}% — Review Suggested
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
                  High Confidence — Grade {inspectPredSet[0] ?? inspectAiGrade}
                </span>
              )}
            </div>

            {inspectLowConfidence && !inspectIsRetake && (
              <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/15 border border-amber-400/45 text-xs font-semibold text-amber-200 flex items-center space-x-2">
                <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" />
                <span>
                  Low Confidence (Uncertainty {inspectUncertaintyPct.toFixed(1)}%) – Doctor Review Required
                </span>
              </div>
            )}

            {/* 3 Clean AI Metric Cards: Stage, Confidence, Uncertainty */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block">AI Suggested Stage</span>
                <span className="font-bold text-sm sm:text-base text-white mt-1 block leading-snug">
                  {inspectIsRetake ? '—' : `Grade ${inspectAiGrade} — ${inspectStageName}`}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block">AI Confidence</span>
                {inspectIsRetake ? (
                  <span className="font-bold text-sm text-rose-300 mt-1 block">
                    Retake Required
                  </span>
                ) : (
                  <div className="mt-1 space-y-1">
                    <span className="font-bold text-base sm:text-lg text-sky-300 font-mono block">
                      {inspectConfidencePct.toFixed(1)}%
                    </span>
                    {inspectPredSet.length > 1 && (
                      <span className="inline-block px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-200 border border-amber-400/40">
                        Conformal Set: [{inspectPredSet.join(', ')}]
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-slate-950/80 border border-slate-800/80">
                <span className="text-[11px] text-slate-400 block">Uncertainty</span>
                {inspectIsRetake ? (
                  <span className="font-bold text-sm text-slate-400 mt-1 block">—</span>
                ) : (
                  <div className="mt-1 space-y-1">
                    <span
                      className={`font-bold text-base sm:text-lg font-mono block ${
                        inspectUncertaintyTier === 'low'
                          ? 'text-emerald-300'
                          : inspectUncertaintyTier === 'moderate'
                          ? 'text-amber-300'
                          : 'text-rose-300'
                      }`}
                    >
                      {inspectUncertaintyPct.toFixed(1)}%
                    </span>
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        inspectUncertaintyTier === 'low'
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : inspectUncertaintyTier === 'moderate'
                          ? 'bg-amber-500/15 text-amber-200 border-amber-400/45'
                          : 'bg-rose-500/15 text-rose-200 border-rose-500/45'
                      }`}
                    >
                      {inspectUncertaintyTier === 'low'
                        ? 'Low Uncertainty'
                        : inspectUncertaintyTier === 'moderate'
                        ? 'Moderate'
                        : 'High Uncertainty'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Doctor-Friendly Lesion Presence Pills (No Noisy Pixel Counts) */}
            <div className="space-y-2">
              <div className="flex items-center space-x-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <Microscope className="w-3.5 h-3.5 text-sky-400" />
                <span>Detected Retinal Lesions</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                {[
                  { label: 'Microaneurysms', detected: maCount > 0 },
                  { label: 'Hemorrhages', detected: hemCount > 0 },
                  { label: 'Hard Exudates', detected: hardExCount > 0 },
                  { label: 'Soft Exudates', detected: softExCount > 0 },
                ].map((lesion) => (
                  <div
                    key={lesion.label}
                    className="p-3 rounded-xl bg-slate-950/65 border border-slate-800/80 space-y-1.5"
                  >
                    <span className="text-[11px] text-slate-400 block">{lesion.label}</span>
                    <span
                      className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                        lesion.detected
                          ? 'bg-amber-500/15 text-amber-200 border-amber-500/40'
                          : 'bg-slate-900 text-slate-400 border-slate-700/80'
                      }`}
                    >
                      {lesion.detected ? 'Detected' : 'Not Detected'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* 3-Line Scannable Clinical Situation Brief */}
          <div className="p-4 rounded-xl bg-slate-950/85 border border-sky-500/20 text-xs space-y-2.5">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-800/80">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                Clinical Situation Brief
              </span>
              {inspectClinicalSummary?.source && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-slate-900 text-slate-300 border border-slate-800">
                  {inspectClinicalSummary.source === 'local_llm' ? 'Local AI' : 'Clinical Protocol'}
                </span>
              )}
            </div>
            <div className="space-y-1.5 text-slate-200 leading-relaxed">
              <p>
                <b className="text-slate-300">Severity &amp; Certainty:</b>{' '}
                {inspectIsRetake
                  ? `${targetEyeLabel} (${targetEyeCode}): Image retake required (${inspectQualityStatus}).`
                  : `${targetEyeLabel} (${targetEyeCode}): Grade ${inspectAiGrade} (${inspectStageName}) • Confidence ${inspectConfidencePct.toFixed(
                      1
                    )}% (Uncertainty ${inspectUncertaintyPct.toFixed(1)}%)${
                      inspectPredSet.length > 1
                        ? ` • Possible Grades [${inspectPredSet.join(', ')}]`
                        : ''
                    }.`}
              </p>
              <p>
                <b className="text-slate-300">Key Retinal Findings:</b>{' '}
                {inspectIsRetake
                  ? 'Retinal biomarker evaluation skipped pending clear image capture.'
                  : plainLesionFindings}
              </p>
              <p className="text-teal-300/95">
                <b className="text-teal-200">Recommended Action:</b>{' '}
                {inspectIsRetake
                  ? 'Re-capture focused fundus image in dim room and re-submit.'
                  : inspectClinicalSummary?.recommended_next_step ||
                    (inspectAiGrade >= 4
                      ? 'Urgent vitreoretinal specialist evaluation / OCT / Anti-VEGF or Laser within 48–72 hours.'
                      : inspectAiGrade >= 2 || inspectPredSet.length > 1
                      ? 'Ophthalmologist evaluation recommended.'
                      : 'Continue routine annual retinal screening.')}
              </p>
            </div>
          </div>
        </div>

        {/* RIGHT CARD — Clinician Verification & Next-Step Plan */}
        {isCaseSignedOff(selectedCase, activeScan) && !isEditingReview ? (
          <div className="p-5 sm:p-6 rounded-2xl bg-emerald-950/25 border border-emerald-500/45 shadow-xl flex flex-col justify-between space-y-5">
            <div className="space-y-4">
              {submitSuccess && (
                <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-400/50 text-xs text-emerald-200 flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>
                    Verification saved to PostgreSQL for <b>{targetEyeCode}</b>.
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 pb-3">
                <div className="flex items-center space-x-2 text-sm sm:text-base font-bold text-emerald-300">
                  <CheckCircle2 className="w-5 h-5" />
                  <span>
                    Verified &amp; Signed ({targetEyeCode}) — Final Grade{' '}
                    {activeScan?.doctor_override_grade ??
                      selectedCase.doctor_final_grade ??
                      inspectAiGrade}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsSignatureModalOpen(true)}
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-sky-400/35 text-xs font-semibold text-sky-200 inline-flex items-center space-x-1.5 transition"
                  >
                    <PenTool className="w-3.5 h-3.5 text-sky-300" />
                    <span>{currentUser?.signature_data ? 'Manage Signature ✓' : 'Manage Signature'}</span>
                  </button>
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
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-slate-950/65 border border-emerald-500/20">
                  <span className="text-slate-400 text-[11px] block">Recommended Next Step</span>
                  <span className="font-semibold text-teal-200 mt-1 block">
                    {activeScan?.recommended_action ||
                      selectedCase.recommended_action ||
                      'Routine follow-up'}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-950/65 border border-emerald-500/20">
                  <span className="text-slate-400 text-[11px] block">Next Follow-Up Date</span>
                  <span className="font-mono text-white mt-1 block">
                    {selectedCase.next_followup_date || 'Not set'}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-950/65 border border-emerald-500/20">
                  <span className="text-slate-400 text-[11px] block">Verified By</span>
                  <span className="text-slate-200 mt-1 block">
                    {selectedCase.reviewed_by_doctor_name || currentUser?.full_name}
                  </span>
                </div>
              </div>

              {(activeScan?.doctor_notes || selectedCase.doctor_suggestion) && (
                <div className="p-4 rounded-xl bg-slate-950/75 border border-slate-800 text-xs text-slate-200 space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 block">
                    Clinical Notes
                  </span>
                  <p className="leading-relaxed">
                    {activeScan?.doctor_notes || selectedCase.doctor_suggestion}
                  </p>
                </div>
              )}
            </div>

            {/* Post-Sign-Off Navigation Actions */}
            <div className="pt-3 border-t border-emerald-500/20 flex flex-wrap items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={handleBackToQueue}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-white inline-flex items-center space-x-1.5 transition"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-sky-400" />
                <span>Return to Patient List</span>
              </button>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openFinalReportForCase(selectedCase, activeScan)}
                  className="px-4 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-xs font-semibold text-indigo-100 inline-flex items-center space-x-1.5 transition"
                >
                  <FileText className="w-3.5 h-3.5 text-indigo-300" />
                  <span>View Final Report</span>
                </button>
                {otherPendingScan && (
                  <button
                    type="button"
                    onClick={() => handleSelectVisitScan(otherPendingScan)}
                    className="px-4 py-2 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/50 text-xs font-semibold text-teal-200 transition"
                  >
                    Review {otherPendingScan.eye_side === 'OD' ? 'Right Eye (OD)' : 'Left Eye (OS)'} →
                  </button>
                )}
                {nextPendingVisit && (
                  <button
                    type="button"
                    onClick={() => handleOpenPatientDetail(nextPendingVisit)}
                    className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-500 to-teal-400 hover:from-sky-400 hover:to-teal-300 text-slate-950 text-xs font-bold inline-flex items-center space-x-1.5 transition"
                  >
                    <span>Next Pending Patient</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleReviewSubmit}
            className="p-5 sm:p-6 rounded-2xl bg-[#0b1324] border border-teal-500/40 shadow-xl flex flex-col justify-between space-y-4"
          >
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
                <div className="flex items-center space-x-2">
                  <Stethoscope className="w-4 h-4 text-teal-400" />
                  <h2 className="text-sm sm:text-base font-bold text-white">
                    Clinician Verification &amp; Next-Step Plan ({targetEyeCode})
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsSignatureModalOpen(true)}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-semibold inline-flex items-center space-x-1.5 transition ${
                      currentUser?.signature_data
                        ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/40 text-emerald-200'
                        : 'bg-sky-500/15 hover:bg-sky-500/25 border-sky-500/40 text-sky-200'
                    }`}
                  >
                    <PenTool className="w-3.5 h-3.5" />
                    <span>{currentUser?.signature_data ? 'Manage Signature ✓' : 'Manage Signature'}</span>
                  </button>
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
                <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200 flex items-center space-x-2">
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span>{reviewFormError}</span>
                </div>
              )}

              {/* Confirm / Override Grade Toggle + Conditional Override Dropdown */}
              <div className="space-y-3">
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDecisionMode('agree');
                      setConfirmedGrade(inspectAiGrade);
                    }}
                    className={`flex-1 min-w-[160px] py-2.5 px-4 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 whitespace-nowrap transition ${
                      decisionMode === 'agree'
                        ? 'bg-emerald-500/20 border-emerald-400 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span>Confirm Grade {inspectAiGrade}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setDecisionMode('override')}
                    className={`flex-1 min-w-[160px] py-2.5 px-4 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 whitespace-nowrap transition ${
                      decisionMode === 'override'
                        ? 'bg-amber-500/20 border-amber-400 text-white'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>Override Grade</span>
                  </button>
                </div>

                {decisionMode === 'override' && (
                  <div>
                    <label
                      htmlFor="final-verified-grade"
                      className="block text-[11px] font-medium text-amber-200 mb-1"
                    >
                      Final Verified ICDR Grade (0–4)
                    </label>
                    <select
                      id="final-verified-grade"
                      value={confirmedGrade}
                      onChange={(e) => setConfirmedGrade(parseInt(e.target.value, 10))}
                      className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-amber-500/50 text-xs text-white focus:outline-none focus:border-amber-400"
                    >
                      {ICDR_GRADE_OPTIONS.map((opt) => (
                        <option key={opt.grade} value={opt.grade}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* One-Click Preset Recommended Next Step Buttons (Non-Clipping Wrap) */}
              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-slate-300">
                  Recommended Next Step
                </label>
                <div className="flex flex-wrap gap-2">
                  {PRESET_CLINICAL_ACTIONS.map((preset) => {
                    const selected = recommendedAction === preset.label;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => handleSelectPresetAction(preset.label)}
                        className={`px-3.5 py-2 rounded-xl border text-xs font-medium whitespace-nowrap transition ${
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
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400 resize-none"
                />
              </div>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="submit"
                disabled={submittingReview}
                className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-teal-400 to-emerald-400 hover:from-teal-300 hover:to-emerald-300 text-slate-950 font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 shadow-lg transition disabled:opacity-50"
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

      {reportModalVisit && (
        <FinalReportModal
          visit={reportModalVisit}
          onClose={() => setReportModalVisit(null)}
          onReportSaved={async () => {
            await Promise.all([loadStats(), loadQueue()]);
          }}
        />
      )}

      <DoctorSignatureModal
        isOpen={isSignatureModalOpen}
        currentUser={currentUser}
        onClose={() => setIsSignatureModalOpen(false)}
        onSignatureSaved={handleUserProfileUpdated}
      />
    </div>
  );
};
