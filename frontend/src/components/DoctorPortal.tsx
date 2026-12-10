import React, { useState, useEffect, useRef } from 'react';
import { 
  Stethoscope, AlertTriangle, Clock, CheckCircle2, Eye, Phone, Mail, 
  MessageSquare, ExternalLink, Search, Filter, RefreshCw, Send, Check, 
  FileText, ShieldCheck, Sparkles, User, AlertCircle, ArrowRight,
  ZoomIn, ZoomOut, RotateCcw, Camera, Video, Plus, Trash2, Copy,
  Upload, Play, Square, Laptop, Key, Compass
} from 'lucide-react';
import { 
  DoctorStats, DoctorQueueItem, DoctorQueueScanItem, DoctorReviewActionPayload, UserProfile,
  ClinicDevice
} from '../types';
import { 
  getDoctorStats, getDoctorQueue, submitDoctorPortalReview, verifyRetinalScan,
  getUserRole, getStoredUser, getDoctorDevices, registerDoctorDevice,
  deleteDoctorDevice, captureDeviceEyeImage, resolveAssetUrl
} from '../services/api';

const PRIORITY_BADGES: Record<string, { label: string; cls: string }> = {
  high: { label: 'High Risk', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40' },
  uncertain: { label: 'Uncertain', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  moderate: { label: 'Moderate', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/35' },
  normal: { label: 'Normal', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35' },
};

interface DoctorPortalProps {
  activeSection?: 'queue' | 'machine-capture';
  onSectionChange?: (section: 'queue' | 'machine-capture') => void;
  onPendingCountChange?: (count: number) => void;
  onNavigateHome?: () => void;
  onOpenLoginModal?: () => void;
}

const URGENCY_LABELS: Record<string, string> = {
  ROUTINE: 'Routine Screening',
  NON_URGENT: 'Follow-Up Advised',
  URGENT: 'Urgent Referral',
  CRITICAL: 'Immediate Care (<24h)',
  RETAKE: 'Retake Needed',
};

const formatUrgencyLabel = (raw?: string | null): string => {
  if (!raw) return 'Routine Screening';
  return URGENCY_LABELS[raw.toUpperCase()] || raw;
};

export const DoctorPortal: React.FC<DoctorPortalProps> = ({
  activeSection,
  onSectionChange,
  onPendingCountChange,
  onNavigateHome,
  onOpenLoginModal
}) => {
  const currentRole = (getUserRole() || '').toLowerCase();
  const currentUser: UserProfile | null = getStoredUser();
  const isDoctor = ['doctor', 'clinician', 'admin'].includes(currentRole);

  // Statistics
  const [stats, setStats] = useState<DoctorStats>({
    pending_reviews: 0,
    high_risk_cases: 0,
    completed_reviews: 0,
    total_screenings: 0
  });

  // Review Queue state
  const [queue, setQueue] = useState<DoctorQueueItem[]>([]);
  const [selectedCase, setSelectedCase] = useState<DoctorQueueItem | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [statsLoading, setStatsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('PENDING_REVIEW');
  const [gradeFilter, setGradeFilter] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');

  // Active view layer on selected case
  const [viewLayer, setViewLayer] = useState<'normal' | 'heatmap'>('heatmap');

  // Zoom & Pan state for interactive retinal inspection
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Doctor Review Form state & Clinical Decision Mode
  const [activeScan, setActiveScan] = useState<DoctorQueueScanItem | null>(null);
  const [decisionMode, setDecisionMode] = useState<'agree' | 'override'>('agree');
  const [confirmedGrade, setConfirmedGrade] = useState<number>(0);
  const [actionStatus, setActionStatus] = useState<string>('REVIEWED');
  const [doctorSuggestion, setDoctorSuggestion] = useState<string>('');
  const [recommendedAction, setRecommendedAction] = useState<string>('');
  const [nextFollowupDate, setNextFollowupDate] = useState<string>('');
  const [clinicContact, setClinicContact] = useState<string>('');
  const [submittingReview, setSubmittingReview] = useState<boolean>(false);
  const [submitSuccess, setSubmitSuccess] = useState<boolean>(false);
  const [reviewFormError, setReviewFormError] = useState<string | null>(null);
  const [isEditingReview, setIsEditingReview] = useState<boolean>(false);

  const isCaseSignedOff = (item: DoctorQueueItem | null, scan: DoctorQueueScanItem | null = activeScan): boolean => {
    if (scan) {
      return Boolean(scan.verified_at);
    }
    return Boolean(
      item &&
        (item.review_status === 'REVIEWED' || item.review_status === 'URGENT_FOLLOWUP' || item.visit_status === 'verified')
    );
  };

  // Sync section tab with dedicated top Doctor navbar
  const [internalPortalTab, setInternalPortalTab] = useState<'queue' | 'machine-capture'>(activeSection || 'queue');
  const portalTab = activeSection ?? internalPortalTab;
  const setPortalTab = (next: 'queue' | 'machine-capture') => {
    setInternalPortalTab(next);
    onSectionChange?.(next);
  };

  // Clinic Devices State
  const [devices, setDevices] = useState<ClinicDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState<boolean>(false);
  const [isAddDeviceModalOpen, setIsAddDeviceModalOpen] = useState<boolean>(false);
  const [newDeviceName, setNewDeviceName] = useState<string>('');
  const [newDeviceModel, setNewDeviceModel] = useState<string>('Topcon TRC-NW400 Retinal Camera');
  const [newDeviceConn, setNewDeviceConn] = useState<string>('USB_LIVE_CAMERA');
  const [addingDevice, setAddingDevice] = useState<boolean>(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Live Camera Capture Studio State
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const [isStreaming, setIsStreaming] = useState<boolean>(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);

  // Live Retinal Patient Demographics
  const [capturePatientName, setCapturePatientName] = useState<string>('');
  const [capturePatientPhone, setCapturePatientPhone] = useState<string>('');
  const [capturePatientAge, setCapturePatientAge] = useState<number>(55);
  const [capturePatientGender, setCapturePatientGender] = useState<string>('Male');
  const [captureEyeSide, setCaptureEyeSide] = useState<'Right Eye (OD)' | 'Left Eye (OS)'>('Right Eye (OD)');
  const [selectedDeviceId, setSelectedDeviceId] = useState<number | ''>('');
  const [isAnalyzingCapture, setIsAnalyzingCapture] = useState<boolean>(false);
  const [captureError, setCaptureError] = useState<string | null>(null);

  // Load KPI Stats and Queue
  const loadStats = async () => {
    if (!isDoctor) return;
    try {
      setStatsLoading(true);
      const data = await getDoctorStats();
      setStats(data);
      onPendingCountChange?.(data.pending_reviews);
    } catch (err: any) {
      console.warn('Could not load doctor stats:', err.message);
    } finally {
      setStatsLoading(false);
    }
  };

  const loadQueue = async () => {
    if (!isDoctor) return;
    try {
      setLoading(true);
      setError(null);
      const grade = gradeFilter !== 'ALL' ? parseInt(gradeFilter, 10) : undefined;
      const items = await getDoctorQueue(statusFilter, grade, searchTerm);
      setQueue(items);

      // Keep selection or pick first
      if (items.length > 0) {
        if (!selectedCase || !items.some(i => i.record_id === selectedCase.record_id)) {
          setSelectedCase(items[0]);
        } else {
          const updatedSelected = items.find(i => i.record_id === selectedCase.record_id);
          if (updatedSelected) setSelectedCase(updatedSelected);
        }
      } else {
        setSelectedCase(null);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to fetch doctor review queue.');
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

  useEffect(() => {
    if (!isDoctor) return;
    if (portalTab === 'machine-capture') {
      loadDevices();
      enumerateCameras();
    } else {
      stopCamera();
    }
  }, [isDoctor, portalTab]);

  // Synchronize active scan & form when selected case changes
  useEffect(() => {
    if (selectedCase) {
      const visitScans = selectedCase.visit_scans || [];
      const initialScan =
        visitScans.find((s) => s.scan_id === selectedCase.scan_id) ||
        visitScans[0] ||
        null;
      setActiveScan(initialScan);

      const baseGrade = initialScan?.ai_icdr_grade ?? selectedCase.icdr_grade;
      const overrideGrade = initialScan?.doctor_override_grade ?? selectedCase.doctor_final_grade;
      const isOverridden = Boolean(
        (overrideGrade != null && overrideGrade !== baseGrade) || selectedCase.ai_overridden
      );
      setDecisionMode(isOverridden ? 'override' : 'agree');
      setConfirmedGrade(overrideGrade ?? baseGrade);
      const existingReviewStatus =
        selectedCase.review_status === 'URGENT_FOLLOWUP' || selectedCase.review_status === 'REVIEWED'
          ? selectedCase.review_status
          : baseGrade >= 3
          ? 'URGENT_FOLLOWUP'
          : 'REVIEWED';
      setActionStatus(existingReviewStatus);
      const signed = isCaseSignedOff(selectedCase, initialScan);
      setDoctorSuggestion(
        signed ? (initialScan?.doctor_notes || selectedCase.doctor_suggestion || '') : ''
      );
      setRecommendedAction(
        signed ? (initialScan?.recommended_action || selectedCase.recommended_action || '') : ''
      );
      setNextFollowupDate(selectedCase.next_followup_date || '');
      setClinicContact(signed ? (selectedCase.doctor_contact_info || '') : '');
      setIsEditingReview(false);
      setReviewFormError(null);
      setSubmitSuccess(false);
      // Reset zoom and pan for new case inspection
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setIsDragging(false);
    } else {
      setActiveScan(null);
    }
  }, [selectedCase?.record_id]);

  // Synchronize inspection form when toggling OD/OS scan within a visit
  const handleSelectVisitScan = (scan: DoctorQueueScanItem) => {
    if (!selectedCase) return;
    setActiveScan(scan);
    const isOverridden =
      scan.doctor_override_grade != null && scan.doctor_override_grade !== scan.ai_icdr_grade;
    setDecisionMode(isOverridden ? 'override' : 'agree');
    setConfirmedGrade(scan.doctor_override_grade ?? scan.ai_icdr_grade);
    const signed = Boolean(scan.verified_at);
    setDoctorSuggestion(signed ? (scan.doctor_notes || '') : '');
    setRecommendedAction(signed ? (scan.recommended_action || '') : '');
    setNextFollowupDate(selectedCase.next_followup_date || '');
    setIsEditingReview(false);
    setReviewFormError(null);
    setSubmitSuccess(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Zoom & Pan inspection handlers
  const handleZoomIn = () => setZoom((prev) => Math.min(prev + 0.5, 3));
  const handleZoomOut = () => setZoom((prev) => Math.max(prev - 0.5, 1));
  const handleResetZoom = () => {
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
      setPan({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y
      });
    }
  };

  const handleMouseUp = () => setIsDragging(false);
  const handleMouseLeave = () => setIsDragging(false);

  // Submit doctor review (prefers PATCH /api/scans/{scan_id}/verify)
  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCase) return;
    if (!doctorSuggestion.trim()) {
      setReviewFormError('Please enter clinical guidance or referral instructions before signing off.');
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
          doctor_contact_info: clinicContact.trim() || undefined,
        });
        updatedReviewStatus =
          actionStatus === 'URGENT_FOLLOWUP' ? 'URGENT_FOLLOWUP' : scanRes.visit_status === 'verified' ? 'REVIEWED' : actionStatus;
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
          doctor_contact_info: clinicContact.trim() || undefined,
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
              visit_status: actionStatus === 'PENDING_REVIEW' ? 'pending_review' : 'verified',
              next_followup_date: nextFollowupDate || prev.next_followup_date,
              recommended_action: recommendedAction.trim() || prev.recommended_action,
              doctor_suggestion: doctorSuggestion.trim(),
              doctor_contact_info: clinicContact.trim() || prev.doctor_contact_info,
              doctor_final_grade: finalGrade,
              ai_overridden: finalGrade !== baseGrade,
              reviewed_by_doctor_name: currentUser?.full_name || prev.reviewed_by_doctor_name,
              reviewed_at: updatedReviewedAt,
            }
          : prev
      );

      // Refresh list & stats
      await loadStats();
      await loadQueue();
    } catch (err: any) {
      setReviewFormError(err.message || 'Failed to submit clinical evaluation.');
    } finally {
      setSubmittingReview(false);
    }
  };

  // Quick suggestion templates
  const applyTemplate = (template: string) => {
    setDoctorSuggestion(template);
  };

  // Devices & Hardware Lifecycle
  const loadDevices = async () => {
    try {
      setDevicesLoading(true);
      const list = await getDoctorDevices();
      setDevices(list);
      if (list.length > 0 && selectedDeviceId === '') {
        setSelectedDeviceId(list[0].id);
      }
    } catch (err: any) {
      console.warn('Could not load clinic devices:', err);
    } finally {
      setDevicesLoading(false);
    }
  };

  const handleAddDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeviceName.trim()) return;
    try {
      setAddingDevice(true);
      const created = await registerDoctorDevice({
        device_name: newDeviceName.trim(),
        device_model: newDeviceModel.trim() || 'USB Retinal Adapter',
        connection_type: newDeviceConn
      });
      setDevices(prev => [created, ...prev]);
      setSelectedDeviceId(created.id);
      setIsAddDeviceModalOpen(false);
      setNewDeviceName('');
    } catch (err: any) {
      alert(err.message || 'Failed to register machine.');
    } finally {
      setAddingDevice(false);
    }
  };

  const handleDeleteDevice = async (id: number) => {
    if (!confirm('Are you sure you want to remove this imaging machine?')) return;
    try {
      await deleteDoctorDevice(id);
      setDevices(prev => prev.filter(d => d.id !== id));
      if (selectedDeviceId === id) {
        setSelectedDeviceId('');
      }
    } catch (err: any) {
      alert(err.message || 'Failed to remove device.');
    }
  };

  const handleCopyApiKey = (key: string) => {
    navigator.clipboard.writeText(key);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2500);
  };

  const enumerateCameras = async () => {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        setStreamError('Live camera API not supported on this browser.');
        return;
      }
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = allDevices.filter(d => d.kind === 'videoinput');
      setVideoDevices(videoInputs);
      if (videoInputs.length > 0 && !selectedCameraId) {
        setSelectedCameraId(videoInputs[0].deviceId);
      }
    } catch (err: any) {
      console.warn('Could not enumerate cameras:', err);
    }
  };

  const startCamera = async (devId?: string) => {
    try {
      setStreamError(null);
      stopCamera();
      const targetId = devId || selectedCameraId;
      const constraints: MediaStreamConstraints = {
        video: targetId ? { deviceId: { exact: targetId }, width: { ideal: 1280 }, height: { ideal: 720 } } : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      };
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setIsStreaming(true);
    } catch (err: any) {
      console.warn('Camera stream error:', err);
      setStreamError('Unable to access camera feed. Please check hardware connection or browser permissions.');
      setIsStreaming(false);
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsStreaming(false);
  };

  const captureFrame = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (blob) {
        setCapturedBlob(blob);
        setCapturedPreviewUrl(URL.createObjectURL(blob));
      }
    }, 'image/jpeg', 0.95);
  };

  const retakeFrame = () => {
    setCapturedBlob(null);
    if (capturedPreviewUrl) {
      URL.revokeObjectURL(capturedPreviewUrl);
      setCapturedPreviewUrl(null);
    }
    setCaptureError(null);
  };

  const handleFallbackFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setCapturedBlob(file);
      setCapturedPreviewUrl(URL.createObjectURL(file));
      setCaptureError(null);
    }
  };

  const handleAnalyzeCapture = async () => {
    if (!capturedBlob) return;
    if (!capturePatientName.trim()) {
      setCaptureError('Please enter the patient full name before running AI analysis.');
      return;
    }
    try {
      setIsAnalyzingCapture(true);
      setCaptureError(null);

      const formData = new FormData();
      formData.append('file', capturedBlob, 'captured_retina.jpg');
      formData.append('patient_name', capturePatientName.trim());
      formData.append('patient_age', String(capturePatientAge || 50));
      formData.append('patient_gender', capturePatientGender);
      formData.append('eye_side', captureEyeSide);
      if (capturePatientPhone.trim()) {
        formData.append('patient_phone', capturePatientPhone.trim());
      }
      if (selectedDeviceId !== '') {
        formData.append('device_id', String(selectedDeviceId));
      }

      const createdRecord = await captureDeviceEyeImage(formData);
      stopCamera();
      retakeFrame();
      setCapturePatientName('');
      setCapturePatientPhone('');
      await loadStats();
      const items = await getDoctorQueue('PENDING_REVIEW');
      setQueue(items);
      setPortalTab('queue');
      setStatusFilter('PENDING_REVIEW');
      const targetId = (createdRecord as any)?.record_id || createdRecord?.id;
      if (targetId) {
        const found = items.find((i: DoctorQueueItem) => i.record_id === targetId || i.id === targetId);
        if (found) {
          setSelectedCase(found);
        } else if (items.length > 0) {
          setSelectedCase(items[0]);
        }
      }
    } catch (err: any) {
      setCaptureError(err.message || 'AI Retinal Analysis failed. Please try again.');
    } finally {
      setIsAnalyzingCapture(false);
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  // 1. ROUTE GUARD: Not a Doctor
  if (!isDoctor) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center p-4">
        <div className="max-w-md w-full p-8 rounded-3xl bg-[#0F172A] border border-rose-500/30 text-center shadow-2xl space-y-5 animate-fade-in">
          <div className="w-16 h-16 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-rose-400 mx-auto flex items-center justify-center">
            <AlertTriangle className="w-8 h-8" />
          </div>
          <div>
            <h2 className="text-xl font-bold text-white font-heading">Access Denied — Doctors Only</h2>
            <p className="text-xs text-slate-400 mt-2 leading-relaxed">
              The Doctor Portal is restricted exclusively to certified ophthalmologists and licensed clinicians for signing off diagnostic reviews.
            </p>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 border border-white/5 text-xs text-slate-300">
            Currently signed in as: <span className="font-semibold text-white">{currentUser?.full_name || 'Guest / Patient'}</span> ({currentUser?.role || 'user'})
          </div>
          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            {onOpenLoginModal && (
              <button
                type="button"
                onClick={onOpenLoginModal}
                className="flex-1 py-3 px-4 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs transition-all shadow-lg shadow-teal-500/20"
              >
                Sign In as Doctor
              </button>
            )}
            {onNavigateHome && (
              <button
                type="button"
                onClick={onNavigateHome}
                className="flex-1 py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs transition-colors"
              >
                Return to Home
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-4 animate-fade-in">
      {/* Compact Clinical Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-3 border-b border-white/10">
        <div className="flex items-center space-x-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/30 text-teal-400 flex items-center justify-center shrink-0">
            <Stethoscope className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <h1 className="text-base sm:text-lg font-semibold text-white tracking-tight">
                {portalTab === 'machine-capture' ? 'Machine Capture Studio' : 'Doctor Review Queue'}
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-teal-500/15 text-teal-300 border border-teal-500/30">
                Ophthalmology Workspace
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5 truncate">
              Clinician: <span className="text-slate-200 font-medium">{currentUser?.full_name || 'Ophthalmologist'}</span>
              {currentUser?.license_id && <span className="text-slate-400"> • License {currentUser.license_id}</span>}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {portalTab === 'queue' && (
            <button
              type="button"
              onClick={() => {
                loadStats();
                loadQueue();
              }}
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs font-medium text-slate-200 hover:text-white transition"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Queue</span>
            </button>
          )}
        </div>
      </div>

      {portalTab === 'queue' && (
        <div className="space-y-4">
          {/* Compact 4-Card KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => setStatusFilter('PENDING_REVIEW')}
              className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
                statusFilter === 'PENDING_REVIEW'
                  ? 'border-amber-400/50 shadow-md'
                  : 'border-white/10 hover:border-amber-500/35'
              }`}
            >
              <div className="min-w-0">
                <span className="text-xs text-slate-400 block font-medium">Pending Reviews</span>
                <div className="text-xl font-bold text-amber-300 tabular-nums mt-0.5">
                  {statsLoading ? '—' : stats.pending_reviews}
                </div>
                <span className="text-[11px] text-slate-400 block">Awaiting sign-off</span>
              </div>
              <div className="p-2 rounded-xl bg-amber-500/10 text-amber-400 shrink-0">
                <Clock className="w-4 h-4" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter('HIGH_RISK')}
              className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
                statusFilter === 'HIGH_RISK'
                  ? 'border-rose-400/50 shadow-md'
                  : 'border-white/10 hover:border-rose-500/35'
              }`}
            >
              <div className="min-w-0">
                <span className="text-xs text-slate-400 block font-medium">Urgent / High-Risk</span>
                <div className="text-xl font-bold text-rose-300 tabular-nums mt-0.5">
                  {statsLoading ? '—' : stats.high_risk_cases}
                </div>
                <span className="text-[11px] text-slate-400 block">Stage 3–4 cases</span>
              </div>
              <div className="p-2 rounded-xl bg-rose-500/10 text-rose-400 shrink-0">
                <AlertTriangle className="w-4 h-4" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter('REVIEWED')}
              className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
                statusFilter === 'REVIEWED'
                  ? 'border-teal-400/50 shadow-md'
                  : 'border-white/10 hover:border-teal-500/35'
              }`}
            >
              <div className="min-w-0">
                <span className="text-xs text-slate-400 block font-medium">Completed Reviews</span>
                <div className="text-xl font-bold text-teal-300 tabular-nums mt-0.5">
                  {statsLoading ? '—' : stats.completed_reviews}
                </div>
                <span className="text-[11px] text-slate-400 block">Clinician signed</span>
              </div>
              <div className="p-2 rounded-xl bg-teal-500/10 text-teal-400 shrink-0">
                <CheckCircle2 className="w-4 h-4" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter('ALL')}
              className={`p-3.5 rounded-xl bg-[#0b1324] border text-left transition flex items-center justify-between gap-3 ${
                statusFilter === 'ALL'
                  ? 'border-sky-400/50 shadow-md'
                  : 'border-white/10 hover:border-sky-500/35'
              }`}
            >
              <div className="min-w-0">
                <span className="text-xs text-slate-400 block font-medium">Total Screenings</span>
                <div className="text-xl font-bold text-sky-300 tabular-nums mt-0.5">
                  {statsLoading ? '—' : stats.total_screenings}
                </div>
                <span className="text-[11px] text-slate-400 block">All patient records</span>
              </div>
              <div className="p-2 rounded-xl bg-sky-500/10 text-sky-400 shrink-0">
                <Eye className="w-4 h-4" />
              </div>
            </button>
          </div>

          {/* Balanced Equal-Height 2-Column Clinical Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* LEFT COLUMN (4 Cols): Equal-Height Patient Queue Card */}
            <div className="lg:col-span-4 min-w-0 h-full flex flex-col bg-[#0b1324] border border-white/10 rounded-2xl p-5 shadow-xl">
              {/* Filter & Search Header */}
              <div className="shrink-0 space-y-3 pb-3 border-b border-white/10">
                <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 rounded-xl border border-white/10 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => setStatusFilter('PENDING_REVIEW')}
                    className={`py-1.5 px-2 rounded-lg transition-all text-center ${
                      statusFilter === 'PENDING_REVIEW'
                        ? 'bg-amber-400 text-slate-950 font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Pending ({stats.pending_reviews})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('HIGH_RISK')}
                    className={`py-1.5 px-2 rounded-lg transition-all text-center ${
                      statusFilter === 'HIGH_RISK'
                        ? 'bg-rose-500 text-white font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    High Risk ({stats.high_risk_cases})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('REVIEWED')}
                    className={`py-1.5 px-2 rounded-lg transition-all text-center ${
                      statusFilter === 'REVIEWED'
                        ? 'bg-teal-400 text-slate-950 font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Reviewed ({stats.completed_reviews})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatusFilter('ALL')}
                    className={`py-1.5 px-2 rounded-lg transition-all text-center ${
                      statusFilter === 'ALL'
                        ? 'bg-sky-400 text-slate-950 font-semibold shadow-sm'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    All Cases
                  </button>
                </div>

                {/* Search & Severity Filter */}
                <div className="space-y-2">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search patient, phone, or ID..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') loadQueue();
                      }}
                      className="w-full pl-8 pr-7 py-1.5 rounded-xl bg-slate-950 border border-white/10 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-teal-400"
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        aria-label="Clear search"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs font-semibold"
                      >
                        ×
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-xs text-slate-400 px-0.5">
                    <span>Filter by Stage</span>
                    <select
                      value={gradeFilter}
                      onChange={(e) => setGradeFilter(e.target.value)}
                      className="bg-slate-950 text-xs text-white border border-white/10 rounded-lg px-2.5 py-1 focus:outline-none focus:border-teal-400"
                    >
                      <option value="ALL">All Stages (0–4)</option>
                      <option value="0">Stage 0 — Normal</option>
                      <option value="1">Stage 1 — Early</option>
                      <option value="2">Stage 2 — Moderate</option>
                      <option value="3">Stage 3 — Severe</option>
                      <option value="4">Stage 4 — Proliferative</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Scrollable Queue List Area */}
              <div className="flex-1 min-h-0 overflow-y-auto py-3 pr-1 space-y-2">
                {loading ? (
                  <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center text-slate-400 text-xs space-y-2">
                    <RefreshCw className="w-5 h-5 animate-spin text-teal-400" />
                    <p>Loading clinical cases...</p>
                  </div>
                ) : queue.length === 0 ? (
                  <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center py-8 px-4 text-slate-400 text-xs space-y-1.5 rounded-xl bg-slate-950/50 border border-white/5">
                    <CheckCircle2 className="w-7 h-7 text-teal-400 mx-auto opacity-60" />
                    <p className="font-medium text-slate-200">
                      {statusFilter === 'PENDING_REVIEW' && !searchTerm && gradeFilter === 'ALL'
                        ? 'No pending patient reviews right now'
                        : 'No cases match this filter.'}
                    </p>
                    <p className="text-[11px] text-slate-400 leading-relaxed max-w-xs">
                      {statusFilter === 'PENDING_REVIEW' && !searchTerm && gradeFilter === 'ALL'
                        ? 'New screenings submitted via Patient Intake or Machine Capture appear here.'
                        : 'Switch filter tabs above or clear your search.'}
                    </p>
                  </div>
                ) : (
                  queue.map((item) => {
                    const isSelected = selectedCase?.record_id === item.record_id;
                    const isPending = item.review_status === 'PENDING_REVIEW';
                    const isCompleted = item.review_status === 'REVIEWED' || item.review_status === 'URGENT_FOLLOWUP';
                    const qStatus = (item.quality_status || 'PASS').toUpperCase();
                    const isRetakeItem = qStatus !== 'PASS' || item.predicted_grade === null;
                    const predSet =
                      Array.isArray(item.prediction_set) && item.prediction_set.length > 0
                        ? item.prediction_set
                        : isRetakeItem
                        ? []
                        : [item.icdr_grade];
                    const reviewNeeded = Boolean(item.needs_doctor_review ?? item.is_uncertain ?? predSet.length > 1);

                    return (
                      <div
                        key={item.record_id}
                        onClick={() => setSelectedCase(item)}
                        className={`p-3 rounded-xl border transition-all cursor-pointer ${
                          isSelected
                            ? 'bg-slate-900 border-teal-400/75 shadow-md'
                            : 'bg-slate-950/60 border-white/10 hover:border-white/25 hover:bg-slate-900/60'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center space-x-1.5 flex-wrap gap-y-0.5">
                              {item.patient.patient_code && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-teal-300 border border-white/10">
                                  {item.patient.patient_code}
                                </span>
                              )}
                              <div className="font-semibold text-white text-xs sm:text-sm truncate">
                                {item.patient_name}
                              </div>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                              {item.age ? `${item.age} yrs, ${item.gender} • ` : ''}
                              {item.eye_side}
                              {item.visit_scans && item.visit_scans.length > 1 ? ' (OD + OS)' : ''}
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1 shrink-0">
                            {isRetakeItem ? (
                              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap border bg-amber-500/15 text-amber-300 border-amber-500/40">
                                {qStatus}
                              </span>
                            ) : (
                              <div className="flex items-center gap-1 flex-wrap justify-end">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap border ${
                                    item.icdr_grade === 0
                                      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                                      : item.icdr_grade <= 2
                                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                                      : 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                                  }`}
                                >
                                  Stage {item.icdr_grade}
                                </span>
                                {predSet.length > 0 && (
                                  <span
                                    className="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-slate-900 text-sky-300 border border-sky-500/30 whitespace-nowrap"
                                    title="Split Conformal Prediction Set"
                                  >
                                    Set [{predSet.join(', ')}]
                                  </span>
                                )}
                              </div>
                            )}

                            <div className="flex items-center gap-1 flex-wrap justify-end">
                              {reviewNeeded && !isRetakeItem && (
                                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold border whitespace-nowrap bg-amber-500/20 text-amber-200 border-amber-400/50">
                                  Review Needed
                                </span>
                              )}
                              {item.priority_level && PRIORITY_BADGES[item.priority_level] && (
                                <span
                                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold border whitespace-nowrap ${
                                    PRIORITY_BADGES[item.priority_level].cls
                                  }`}
                                >
                                  {PRIORITY_BADGES[item.priority_level].label}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="mt-2 pt-2 border-t border-white/5 flex items-center justify-between gap-2 text-[11px]">
                          {isPending ? (
                            <span className="flex items-center space-x-1 text-amber-300 font-medium">
                              <Clock className="w-3 h-3 shrink-0" />
                              <span>Pending Review</span>
                            </span>
                          ) : isCompleted ? (
                            <span className="flex items-center space-x-1 text-teal-300 font-medium">
                              <CheckCircle2 className="w-3 h-3 shrink-0" />
                              <span>
                                {item.review_status === 'URGENT_FOLLOWUP'
                                  ? 'Urgent Referral'
                                  : 'Reviewed'}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-400">Scan Complete</span>
                          )}

                          <span className="text-slate-400 font-mono text-[10.5px] truncate">
                            {item.patient.phone
                              ? item.patient.phone
                              : item.created_at
                              ? new Date(item.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                              : ''}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Subtle Balanced Queue Footer */}
              <div className="pt-3 border-t border-white/10 shrink-0 flex items-center justify-between text-[11px] text-slate-400">
                <span>
                  {(() => {
                    const filterTotal =
                      statusFilter === 'PENDING_REVIEW'
                        ? stats.pending_reviews
                        : statusFilter === 'HIGH_RISK'
                        ? stats.high_risk_cases
                        : statusFilter === 'REVIEWED'
                        ? stats.completed_reviews
                        : stats.total_screenings;
                    return `Showing ${queue.length} of ${filterTotal} ${filterTotal === 1 ? 'case' : 'cases'}`;
                  })()}
                </span>
                <span className="text-slate-500 font-medium">
                  {statusFilter === 'PENDING_REVIEW'
                    ? 'Pending Queue'
                    : statusFilter === 'HIGH_RISK'
                    ? 'High-Risk Queue'
                    : statusFilter === 'REVIEWED'
                    ? 'Completed Log'
                    : 'All Screenings'}
                </span>
              </div>
            </div>

            {/* RIGHT COLUMN (8 Cols): Equal-Height Case Inspection & Sign-Off Card */}
            <div className="lg:col-span-8 min-w-0 h-full flex flex-col bg-[#0b1324] border border-white/10 rounded-2xl p-5 shadow-xl">
              {!selectedCase ? (
                <div className="flex-1 min-h-[320px] flex flex-col items-center justify-center text-center p-6 text-slate-400 space-y-2.5">
                  <Stethoscope className="w-10 h-10 text-slate-600" />
                  <h3 className="text-base font-semibold text-white">
                    {statusFilter === 'PENDING_REVIEW' && stats.pending_reviews === 0
                      ? 'No Pending Patient Reviews Right Now'
                      : 'No Case Selected'}
                  </h3>
                  <p className="text-xs max-w-md text-slate-400 leading-relaxed">
                    {statusFilter === 'PENDING_REVIEW' && stats.pending_reviews === 0
                      ? 'Real patient screenings submitted from Patient Intake and Eye Scan (or Machine Capture) will appear in the left queue for evaluation and sign-off.'
                      : 'Select a patient screening from the left queue to inspect retinal imaging, AI metrics, and record your clinical sign-off.'}
                  </p>
                </div>
              ) : (
                <div className="flex-1 flex flex-col justify-between gap-4">
                  {/* Compact Patient Banner & Contact Bar */}
                  <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center flex-wrap gap-2">
                        {selectedCase.patient.patient_code && (
                          <span className="px-2 py-0.5 rounded-md bg-teal-500/15 border border-teal-500/35 text-[11px] font-mono font-bold text-teal-300">
                            {selectedCase.patient.patient_code}
                          </span>
                        )}
                        <h2 className="text-base font-semibold text-white tracking-tight">
                          {selectedCase.patient_name}
                        </h2>
                        {selectedCase.age && (
                          <span className="text-xs text-slate-400">
                            ({selectedCase.age} yrs, {selectedCase.gender})
                          </span>
                        )}
                        <span className="px-2.5 py-0.5 rounded-full bg-slate-900 border border-teal-500/25 text-xs font-medium text-teal-300">
                          {activeScan
                            ? activeScan.eye_side === 'OD'
                              ? 'Right Eye (OD)'
                              : 'Left Eye (OS)'
                            : selectedCase.eye_side}
                        </span>
                        {selectedCase.priority_level && PRIORITY_BADGES[selectedCase.priority_level] && (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                              PRIORITY_BADGES[selectedCase.priority_level].cls
                            }`}
                          >
                            {PRIORITY_BADGES[selectedCase.priority_level].label} Priority
                          </span>
                        )}
                        {selectedCase.created_at && (
                          <span className="text-[11px] text-slate-400">
                            • {new Date(selectedCase.created_at).toLocaleString()}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-400 mt-1 leading-snug">
                        History: <span className="text-slate-200">{selectedCase.patient.diabetes_history || 'Not specified'}</span>
                        {selectedCase.patient.diabetes_years != null && (
                          <> • DM: <span className="text-slate-200">{selectedCase.patient.diabetes_years} yrs</span></>
                        )}
                        {selectedCase.patient.blood_sugar && (
                          <> • Sugar: <span className="text-slate-200">{selectedCase.patient.blood_sugar}</span></>
                        )}
                        {selectedCase.patient.blood_pressure && (
                          <> • BP: <span className="text-slate-200">{selectedCase.patient.blood_pressure}</span></>
                        )}
                        {selectedCase.patient.address_or_village && (
                          <> • Village: <span className="text-slate-200">{selectedCase.patient.address_or_village}</span></>
                        )}
                        {selectedCase.patient.symptoms && (
                          <> • Symptoms: <span className="text-slate-200">{selectedCase.patient.symptoms}</span></>
                        )}
                      </p>
                    </div>

                    {/* Direct Patient Contact Actions & Live Clinic PDF Report */}
                    <div className="flex items-center gap-1.5 flex-wrap shrink-0">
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
                        className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 text-xs font-semibold transition-colors"
                        title="Open printable bilingual PDF report from PostgreSQL"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        <span>Clinic PDF</span>
                      </a>
                      {selectedCase.patient.phone ? (
                        <>
                          <a
                            href={`tel:${selectedCase.patient.phone.replace(/[^0-9+]/g, '')}`}
                            className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-300 text-xs font-semibold transition-colors"
                            title={`Call ${selectedCase.patient.phone}`}
                          >
                            <Phone className="w-3.5 h-3.5" />
                            <span>Call</span>
                          </a>
                          <a
                            href={`https://wa.me/${selectedCase.patient.phone.replace(/[^0-9]/g, '')}?text=Hello%20${encodeURIComponent(selectedCase.patient_name)},%20regarding%20your%20NETRA%20X%20retinal%20screening%20report.`}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold transition-colors"
                            title="Send WhatsApp message"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            <span>WhatsApp</span>
                          </a>
                        </>
                      ) : (
                        <span className="text-[11px] text-slate-500 px-2">No phone on file</span>
                      )}

                      {selectedCase.patient.email && (
                        <a
                          href={`mailto:${selectedCase.patient.email}?subject=Retinal%20Screening%20Evaluation%20-%20NETRA%20X&body=Dear%20${encodeURIComponent(selectedCase.patient_name)},%0A%0ARegarding%20your%20screening%20for%20${encodeURIComponent(selectedCase.eye_side)}:`}
                          className="flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 text-xs font-semibold transition-colors"
                          title={`Email ${selectedCase.patient.email}`}
                        >
                          <Mail className="w-3.5 h-3.5" />
                          <span>Email</span>
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Visit OD / OS Eye Switcher Tabs (from PostgreSQL retinal_scans) */}
                  {selectedCase.visit_scans && selectedCase.visit_scans.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 border border-white/10">
                      <span className="text-xs font-medium text-slate-300 flex items-center space-x-1.5">
                        <Eye className="w-3.5 h-3.5 text-teal-400" />
                        <span>Visit Scans ({selectedCase.visit_scans.length === 2 ? 'Bilateral OD + OS' : 'Single Eye'}):</span>
                      </span>
                      <div className="flex items-center gap-2 flex-wrap">
                        {selectedCase.visit_scans.map((scan) => {
                          const isCurrent = (activeScan?.scan_id ?? selectedCase.scan_id) === scan.scan_id;
                          const scanQStatus = (scan.quality_status || 'PASS').toUpperCase();
                          const scanIsRetake = scanQStatus !== 'PASS' || scan.predicted_grade === null;
                          const scanPredSet =
                            Array.isArray(scan.prediction_set) && scan.prediction_set.length > 0
                              ? scan.prediction_set
                              : scanIsRetake
                              ? []
                              : [scan.ai_icdr_grade];
                          const scanReviewNeeded = Boolean(
                            scan.needs_doctor_review ?? scan.is_uncertain ?? scanPredSet.length > 1
                          );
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
                              {scanIsRetake ? (
                                <span className="font-mono text-[10px] text-amber-300">{scanQStatus}</span>
                              ) : (
                                <>
                                  <span className="font-mono text-[11px] text-sky-300">
                                    G{scan.doctor_override_grade ?? scan.ai_icdr_grade}
                                  </span>
                                  {scanPredSet.length > 0 && (
                                    <span className="font-mono text-[10px] text-slate-300">
                                      [{scanPredSet.join(',')}]
                                    </span>
                                  )}
                                  {scanReviewNeeded && !scan.verified_at && (
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" title="Review Needed" />
                                  )}
                                </>
                              )}
                              {scan.verified_at && (
                                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Compact Retinal Viewer + AI Diagnostic Summary */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
                    <div className="space-y-2 min-w-0 flex flex-col">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-slate-300">
                        <div className="flex items-center space-x-2">
                          <span>Clinical Inspection</span>
                          <span className="font-mono text-[11px] text-teal-300 bg-teal-500/10 px-2 py-0.5 rounded-md border border-teal-500/25">
                            {Math.round(zoom * 100)}%
                          </span>
                        </div>

                        <div className="flex items-center space-x-1.5">
                          <div className="flex items-center space-x-0.5 bg-slate-950 p-0.5 rounded-lg border border-white/10 text-slate-300">
                            <button
                              type="button"
                              onClick={handleZoomIn}
                              disabled={zoom >= 3}
                              className="p-1 rounded hover:bg-slate-800 hover:text-white disabled:opacity-40 transition"
                              title="Zoom In (up to 3x)"
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={handleZoomOut}
                              disabled={zoom <= 1}
                              className="p-1 rounded hover:bg-slate-800 hover:text-white disabled:opacity-40 transition"
                              title="Zoom Out"
                            >
                              <ZoomOut className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={handleResetZoom}
                              disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
                              className="p-1 rounded hover:bg-slate-800 hover:text-white disabled:opacity-40 transition"
                              title="Reset Zoom & Pan"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="flex items-center space-x-0.5 bg-slate-950 p-0.5 rounded-lg border border-white/10">
                            <button
                              type="button"
                              onClick={() => setViewLayer('normal')}
                              className={`px-2.5 py-1 rounded text-xs transition ${
                                viewLayer === 'normal'
                                  ? 'bg-sky-500 text-slate-950 font-semibold'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              Normal
                            </button>
                            <button
                              type="button"
                              onClick={() => setViewLayer('heatmap')}
                              className={`px-2.5 py-1 rounded text-xs transition ${
                                viewLayer === 'heatmap'
                                  ? 'bg-rose-500 text-white font-semibold'
                                  : 'text-slate-400 hover:text-white'
                              }`}
                            >
                              Grad-CAM
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Compact Bounded Retinal Viewport */}
                      {(() => {
                        const rawUrl = activeScan?.original_image_url || selectedCase.raw_image_url;
                        const heatmapUrl = activeScan?.gradcam_image_url || selectedCase.heatmap_image_url;
                        return (
                          <div
                            onMouseDown={handleMouseDown}
                            onMouseMove={handleMouseMove}
                            onMouseUp={handleMouseUp}
                            onMouseLeave={handleMouseLeave}
                            className={`relative aspect-[4/3] max-h-[280px] w-full rounded-xl overflow-hidden bg-slate-950 border border-white/10 flex items-center justify-center select-none ${
                              zoom > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
                            }`}
                          >
                            {viewLayer === 'heatmap' && heatmapUrl ? (
                              <img
                                src={resolveAssetUrl(heatmapUrl)}
                                alt="Grad-CAM Saliency"
                                draggable={false}
                                style={{
                                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                                  transition: isDragging ? 'none' : 'transform 0.15s ease-out',
                                }}
                                className="w-full h-full object-contain pointer-events-none"
                              />
                            ) : rawUrl ? (
                              <img
                                src={resolveAssetUrl(rawUrl)}
                                alt="Retinal Fundus"
                                draggable={false}
                                style={{
                                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                                  transition: isDragging ? 'none' : 'transform 0.15s ease-out',
                                }}
                                className="w-full h-full object-contain pointer-events-none"
                              />
                            ) : (
                              <div className="text-slate-500 text-xs">No image asset available</div>
                            )}

                            {zoom > 1 && (
                              <div className="absolute bottom-2 left-2 px-2 py-0.5 rounded-md bg-slate-950/85 backdrop-blur-md text-[11px] text-slate-200 border border-white/10 pointer-events-none">
                                Drag to pan
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </div>

                    {/* Compact AI Diagnostic Summary */}
                    {(() => {
                      const inspectQualityStatus = String(
                        activeScan?.quality_status || selectedCase.quality_status || 'PASS'
                      ).toUpperCase();
                      const inspectQualityScore =
                        typeof activeScan?.quality_score === 'number'
                          ? activeScan.quality_score
                          : typeof selectedCase.quality_score === 'number'
                          ? selectedCase.quality_score
                          : null;
                      const inspectIsRetake =
                        inspectQualityStatus !== 'PASS' ||
                        (activeScan ? activeScan.predicted_grade === null : selectedCase.predicted_grade === null);
                      const inspectGrade =
                        activeScan?.predicted_grade ??
                        activeScan?.ai_icdr_grade ??
                        selectedCase.predicted_grade ??
                        selectedCase.icdr_grade;
                      const inspectPredSet: number[] =
                        Array.isArray(activeScan?.prediction_set) && activeScan.prediction_set.length > 0
                          ? activeScan.prediction_set
                          : Array.isArray(selectedCase.prediction_set) && selectedCase.prediction_set.length > 0
                          ? selectedCase.prediction_set
                          : inspectIsRetake
                          ? []
                          : [inspectGrade];
                      const inspectUncertainty =
                        activeScan?.uncertainty_score ??
                        selectedCase.uncertainty_score ??
                        selectedCase.entropy ??
                        0;
                      const inspectNeedsReview = Boolean(
                        activeScan?.needs_doctor_review ??
                          selectedCase.needs_doctor_review ??
                          selectedCase.is_uncertain ??
                          inspectPredSet.length > 1
                      );
                      const inspectClinicalSummary =
                        activeScan?.clinical_summary ?? selectedCase.clinical_summary ?? null;

                      return (
                        <div className="space-y-2.5 flex flex-col justify-between min-w-0">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 block">
                              AI Diagnostic Summary ({activeScan ? activeScan.eye_side : selectedCase.eye_side})
                            </span>
                            {!inspectIsRetake && (
                              inspectNeedsReview ? (
                                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-200 border border-amber-400/50">
                                  Review Needed
                                </span>
                              ) : (
                                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                                  High Confidence
                                </span>
                              )
                            )}
                          </div>

                          {inspectIsRetake ? (
                            <div className="p-4 rounded-xl bg-amber-950/35 border border-amber-500/45 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-amber-300">
                                  Retake Required — {inspectQualityStatus}
                                </span>
                                {inspectQualityScore !== null && (
                                  <span className="font-mono text-[11px] text-slate-200">
                                    Quality: {inspectQualityScore.toFixed(2)}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-300 leading-relaxed">
                                AI DR grading was skipped because image quality did not pass the automated fundus gate.
                              </p>
                            </div>
                          ) : (
                            <>
                              <div className="grid grid-cols-2 gap-2">
                                <div className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-0.5">
                                  <span className="text-slate-400 text-[11px] block">Model Grade</span>
                                  <span className="font-semibold text-white text-xs sm:text-sm block leading-snug">
                                    Stage {inspectGrade} — {selectedCase.stage_label}
                                  </span>
                                </div>
                                <div className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-0.5">
                                  <span className="text-slate-400 text-[11px] block">Conformal Set</span>
                                  <span className="font-bold text-teal-300 text-xs sm:text-sm font-mono block">
                                    [{inspectPredSet.join(', ')}]
                                  </span>
                                </div>
                                <div className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-0.5">
                                  <span className="text-slate-400 text-[11px] block">Referral Urgency</span>
                                  <span className="font-semibold text-amber-300 text-xs sm:text-sm block leading-snug">
                                    {formatUrgencyLabel(selectedCase.referral_urgency)}
                                  </span>
                                </div>
                                <div className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-0.5">
                                  <span className="text-slate-400 text-[11px] block">Uncertainty / Conf</span>
                                  <span className="font-semibold text-sky-300 text-xs sm:text-sm font-mono tabular-nums block">
                                    {inspectUncertainty.toFixed(3)} ({(selectedCase.model_confidence * 100).toFixed(0)}%)
                                  </span>
                                </div>
                              </div>

                              {inspectClinicalSummary && (
                                <div className="p-3 rounded-xl bg-slate-950/85 border border-sky-500/25 space-y-1.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                                      Clinical Impression
                                    </span>
                                    <span className="text-[10px] font-mono text-slate-400">
                                      {inspectClinicalSummary.source === 'local_llm' ? 'Local AI' : 'Clinical Protocol'}
                                    </span>
                                  </div>
                                  <p className="text-xs text-slate-200 leading-relaxed">
                                    {inspectClinicalSummary.clinical_impression}
                                  </p>
                                </div>
                              )}
                            </>
                          )}

                          <div className="grid grid-cols-2 gap-2 text-xs">
                            <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/75 border border-white/10">
                              <span className="text-slate-400">Hard Exudates</span>
                              <span className="font-mono text-white font-semibold">{selectedCase.hard_exudates}</span>
                            </div>
                            <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/75 border border-white/10">
                              <span className="text-slate-400">Soft Exudates</span>
                              <span className="font-mono text-white font-semibold">{selectedCase.soft_exudates}</span>
                            </div>
                          </div>

                          <div className="px-3 py-2 rounded-xl bg-slate-950/80 border border-white/10 text-xs text-slate-400 flex items-center justify-between gap-2">
                            <span>{activeScan?.scan_id ? `Visit #${selectedCase.visit_id || '-'} • Scan #${activeScan.scan_id}` : 'Screening ID'}</span>
                            <span className="font-mono text-slate-200 truncate">{selectedCase.record_id.slice(0, 14)}</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Signed Summary Banner vs Evaluation & Sign-Off Form (Never stacked redundantly) */}
                  {isCaseSignedOff(selectedCase, activeScan) && !isEditingReview ? (
                    <div className="p-4 rounded-xl bg-gradient-to-r from-emerald-950/50 via-teal-950/40 to-slate-900 border border-emerald-500/45 text-white shadow-md space-y-3.5 animate-fade-in">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-500/20 pb-2.5">
                        <div className="flex items-center space-x-2">
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="text-xs font-semibold text-emerald-300 uppercase tracking-wider">
                            Clinically Verified & Signed ({activeScan?.eye_side || selectedCase.eye_side})
                          </span>
                          {(() => {
                            const aiG = activeScan?.ai_icdr_grade ?? selectedCase.icdr_grade;
                            const ovG = activeScan?.doctor_override_grade ?? selectedCase.doctor_final_grade;
                            const wasOverridden = (ovG != null && ovG !== aiG) || selectedCase.ai_overridden;
                            return wasOverridden ? (
                              <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-500/20 text-amber-200 border border-amber-400/40">
                                <Sparkles className="w-3 h-3 shrink-0" />
                                <span>Overridden: Stage {ovG ?? confirmedGrade}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/20 text-emerald-200 border border-emerald-400/40">
                                <Check className="w-3 h-3 shrink-0" />
                                <span>AI Confirmed: Stage {ovG ?? aiG}</span>
                              </span>
                            );
                          })()}
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setDoctorSuggestion(activeScan?.doctor_notes || selectedCase.doctor_suggestion || '');
                            setRecommendedAction(activeScan?.recommended_action || selectedCase.recommended_action || '');
                            setNextFollowupDate(selectedCase.next_followup_date || '');
                            setClinicContact(selectedCase.doctor_contact_info || '');
                            setIsEditingReview(true);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-emerald-400/35 text-xs font-semibold text-emerald-200 hover:text-white transition"
                        >
                          Edit Review
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <div>
                          <span className="text-slate-400 text-[11px] block">Reviewing Specialist</span>
                          <span className="font-semibold text-white">
                            {selectedCase.reviewed_by_doctor_name || currentUser?.full_name || 'Ophthalmologist'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 text-[11px] block">Referral Outcome</span>
                          <span className="font-semibold text-white">
                            {selectedCase.review_status === 'URGENT_FOLLOWUP'
                              ? 'Urgent Specialist Referral (<72h)'
                              : 'Routine Review Completed'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 text-[11px] block">Signed At</span>
                          <span className="text-slate-200 font-mono text-[11px]">
                            {(activeScan?.verified_at || selectedCase.reviewed_at)
                              ? new Date(activeScan?.verified_at || selectedCase.reviewed_at || '').toLocaleString()
                              : new Date().toLocaleString()}
                          </span>
                        </div>
                      </div>

                      {(activeScan?.recommended_action || selectedCase.recommended_action || selectedCase.next_followup_date) && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          {(activeScan?.recommended_action || selectedCase.recommended_action) && (
                            <div className="p-2.5 rounded-xl bg-slate-950/60 border border-white/10">
                              <span className="text-slate-400 text-[11px] block">Recommended Action</span>
                              <span className="text-teal-200 font-medium">
                                {activeScan?.recommended_action || selectedCase.recommended_action}
                              </span>
                            </div>
                          )}
                          {selectedCase.next_followup_date && (
                            <div className="p-2.5 rounded-xl bg-slate-950/60 border border-white/10">
                              <span className="text-slate-400 text-[11px] block">Next Follow-Up Date</span>
                              <span className="text-white font-mono">
                                {selectedCase.next_followup_date}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {(activeScan?.doctor_notes || selectedCase.doctor_suggestion || doctorSuggestion) && (
                        <div className="p-3 rounded-xl bg-slate-950/60 border border-white/10 text-xs space-y-1">
                          <span className="text-slate-400 text-[11px] block">Doctor's Advice & Clinical Notes</span>
                          <p className="text-slate-100 leading-relaxed whitespace-pre-line">
                            {activeScan?.doctor_notes || selectedCase.doctor_suggestion || doctorSuggestion}
                          </p>
                        </div>
                      )}

                      {selectedCase.doctor_contact_info && (
                        <div className="text-xs text-slate-300">
                          <span className="text-slate-400">Clinic Helpline: </span>
                          <span className="font-medium text-white">{selectedCase.doctor_contact_info}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Compact Doctor Evaluation & Clinical Sign-Off Form */
                    <form onSubmit={handleReviewSubmit} className="p-4 rounded-xl bg-slate-950/65 border border-teal-500/25 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
                        <div className="flex items-center space-x-2">
                          <Stethoscope className="w-4 h-4 text-teal-400 shrink-0" />
                          <h3 className="text-sm font-semibold text-white">
                            Doctor's Clinical Evaluation & Sign-Off
                          </h3>
                        </div>
                        <div className="flex items-center gap-2">
                          {submitSuccess && (
                            <span className="flex items-center space-x-1.5 text-emerald-300 text-xs font-semibold animate-fade-in">
                              <CheckCircle2 className="w-4 h-4 shrink-0" />
                              <span>Review Saved & Signed Off</span>
                            </span>
                          )}
                          {isEditingReview && (
                            <button
                              type="button"
                              onClick={() => {
                                setIsEditingReview(false);
                                setReviewFormError(null);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs text-slate-300 hover:text-white transition"
                            >
                              Cancel
                            </button>
                          )}
                        </div>
                      </div>

                      {reviewFormError && (
                        <div className="p-2.5 rounded-xl bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs flex items-center space-x-2">
                          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                          <span>{reviewFormError}</span>
                        </div>
                      )}

                      {/* Clinical Grading Decision */}
                      <div className="p-3 rounded-xl bg-slate-900/80 border border-white/10 space-y-2.5">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                          <span className="text-xs font-medium text-slate-300">
                            Clinical Grading — AI Suggestion:{' '}
                            <span className="text-sky-300 font-semibold">
                              Stage {activeScan?.ai_icdr_grade ?? selectedCase.icdr_grade} ({selectedCase.stage_label})
                            </span>
                          </span>
                          {decisionMode === 'override' && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-200 border border-amber-500/35 self-start sm:self-auto">
                              Override: Stage {confirmedGrade}
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setDecisionMode('agree');
                              setConfirmedGrade(activeScan?.ai_icdr_grade ?? selectedCase.icdr_grade);
                            }}
                            className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center space-x-1.5 ${
                              decisionMode === 'agree'
                                ? 'bg-emerald-500/20 border-emerald-400 text-white shadow-sm'
                                : 'bg-slate-950 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>Agree with AI (Stage {activeScan?.ai_icdr_grade ?? selectedCase.icdr_grade})</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setDecisionMode('override')}
                            className={`py-2 px-3 rounded-xl border text-xs font-semibold transition-all flex items-center justify-center space-x-1.5 ${
                              decisionMode === 'override'
                                ? 'bg-amber-500/20 border-amber-400 text-white shadow-sm'
                                : 'bg-slate-950 border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            <span>Override Stage</span>
                          </button>
                        </div>

                        {decisionMode === 'override' && (
                          <div className="pt-1 animate-fade-in">
                            <label className="block text-xs font-medium text-amber-300 mb-1">
                              Select Final Clinical Stage
                            </label>
                            <select
                              value={confirmedGrade}
                              onChange={(e) => setConfirmedGrade(parseInt(e.target.value, 10))}
                              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-amber-500/40 text-white text-xs focus:outline-none focus:border-amber-400 font-medium"
                            >
                              <option value={0}>Stage 0 — Healthy Retina (No DR)</option>
                              <option value={1}>Stage 1 — Mild Non-Proliferative DR</option>
                              <option value={2}>Stage 2 — Moderate Non-Proliferative DR</option>
                              <option value={3}>Stage 3 — Severe Non-Proliferative DR</option>
                              <option value={4}>Stage 4 — Proliferative DR (Urgent)</option>
                            </select>
                          </div>
                        )}
                      </div>

                      {/* Referral Status + Configurable Clinic Helpline */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="final-referral-status" className="block text-xs font-medium text-slate-300 mb-1">
                            Final Referral Status
                          </label>
                          <select
                            id="final-referral-status"
                            value={actionStatus}
                            onChange={(e) => setActionStatus(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-white text-xs font-medium focus:outline-none focus:border-teal-400"
                          >
                            <option value="REVIEWED">Routine Review Completed (Standard Sign-Off)</option>
                            <option value="URGENT_FOLLOWUP">Urgent Specialist Referral (&lt;72h)</option>
                            <option value="PENDING_REVIEW">Follow-Up / Retake Scan Needed</option>
                          </select>
                        </div>

                        <div>
                          <label htmlFor="doctor-helpline" className="block text-xs font-medium text-slate-300 mb-1">
                            Clinic Helpline Contact
                          </label>
                          <input
                            id="doctor-helpline"
                            type="text"
                            value={clinicContact}
                            onChange={(e) => setClinicContact(e.target.value)}
                            placeholder="e.g. Clinic desk phone or helpline (optional)"
                            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-white text-xs placeholder-slate-500 focus:outline-none focus:border-teal-400"
                          />
                        </div>
                      </div>

                      {/* Recommended Action + Next Follow-Up Date */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label htmlFor="recommended-action-input" className="block text-xs font-medium text-slate-300 mb-1">
                            Recommended Action
                          </label>
                          <input
                            id="recommended-action-input"
                            type="text"
                            value={recommendedAction}
                            onChange={(e) => setRecommendedAction(e.target.value)}
                            placeholder="e.g. Dilated fundus exam / Anti-VEGF consult"
                            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-white text-xs placeholder-slate-500 focus:outline-none focus:border-teal-400"
                          />
                        </div>

                        <div>
                          <label htmlFor="next-followup-date" className="block text-xs font-medium text-slate-300 mb-1">
                            Next Follow-Up Date
                          </label>
                          <input
                            id="next-followup-date"
                            type="date"
                            value={nextFollowupDate}
                            onChange={(e) => setNextFollowupDate(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 text-white text-xs focus:outline-none focus:border-teal-400"
                          />
                        </div>
                      </div>

                      {/* 3 Aligned Quick Action Templates */}
                      <div className="space-y-1.5">
                        <span className="text-xs text-slate-300 font-medium block">Quick Action Templates</span>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setActionStatus('URGENT_FOLLOWUP');
                              setRecommendedAction('Urgent retina specialist referral (<72h)');
                              setDoctorSuggestion("High-risk retinal changes detected. Please visit an ophthalmologist within 72 hours for dilation and further treatment.");
                              setReviewFormError(null);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all flex flex-col justify-between space-y-1 ${
                              actionStatus === 'URGENT_FOLLOWUP'
                                ? 'bg-rose-950/65 border-rose-400/60 text-rose-100'
                                : 'bg-rose-950/35 hover:bg-rose-950/60 border-rose-500/30 text-rose-200'
                            }`}
                          >
                            <div className="text-xs font-semibold flex items-center space-x-1.5 text-rose-300">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              <span>Urgent Referral</span>
                            </div>
                            <p className="text-[11px] text-rose-200/80 leading-snug">
                              Visit specialist within 72 hours.
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setActionStatus('REVIEWED');
                              setRecommendedAction('Routine repeat retinal screening in 6 months');
                              setDoctorSuggestion("No immediate vision threat detected. Maintain steady blood sugar control and schedule a repeat retinal screening in 6 months.");
                              setReviewFormError(null);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all flex flex-col justify-between space-y-1 ${
                              actionStatus === 'REVIEWED'
                                ? 'bg-emerald-950/65 border-emerald-400/60 text-emerald-100'
                                : 'bg-emerald-950/35 hover:bg-emerald-950/60 border-emerald-500/30 text-emerald-200'
                            }`}
                          >
                            <div className="text-xs font-semibold flex items-center space-x-1.5 text-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              <span>Routine Follow-up</span>
                            </div>
                            <p className="text-[11px] text-emerald-200/80 leading-snug">
                              Repeat retinal check in 6 months.
                            </p>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setActionStatus('PENDING_REVIEW');
                              setRecommendedAction('Recapture high-clarity fundus photograph');
                              setDoctorSuggestion("Image clarity is insufficient for final evaluation. Please recapture the retinal photograph in better lighting.");
                              setReviewFormError(null);
                            }}
                            className={`p-2.5 rounded-xl border text-left transition-all flex flex-col justify-between space-y-1 ${
                              actionStatus === 'PENDING_REVIEW'
                                ? 'bg-amber-950/65 border-amber-400/60 text-amber-100'
                                : 'bg-amber-950/35 hover:bg-amber-950/60 border-amber-500/30 text-amber-200'
                            }`}
                          >
                            <div className="text-xs font-semibold flex items-center space-x-1.5 text-amber-300">
                              <Camera className="w-3.5 h-3.5 shrink-0" />
                              <span>Retake Scan Needed</span>
                            </div>
                            <p className="text-[11px] text-amber-200/80 leading-snug">
                              Request a clearer retinal photo.
                            </p>
                          </button>
                        </div>
                      </div>

                      {/* Doctor Notes */}
                      <div>
                        <label htmlFor="doctor-suggestion-text" className="block text-xs font-medium text-slate-300 mb-1">
                          Doctor's Advice & Clinical Notes <span className="text-rose-400">*</span>
                        </label>
                        <textarea
                          id="doctor-suggestion-text"
                          rows={3}
                          value={doctorSuggestion}
                          onChange={(e) => setDoctorSuggestion(e.target.value)}
                          placeholder="Enter clinical advice, medication guidance, or choose a quick template above..."
                          className="w-full px-3.5 py-2 rounded-xl bg-slate-900 border border-white/15 text-white text-xs placeholder-slate-500 focus:outline-none focus:border-teal-400 leading-relaxed resize-none"
                          required
                        />
                      </div>

                      <div className="flex items-center justify-end">
                        <button
                          type="submit"
                          disabled={submittingReview}
                          className="flex items-center space-x-2 px-5 py-2 rounded-xl bg-teal-400 hover:bg-teal-300 text-slate-950 font-semibold text-xs sm:text-sm shadow-md shadow-teal-500/20 transition-all disabled:opacity-50 active:scale-[0.99]"
                        >
                          <Send className="w-4 h-4 shrink-0" />
                          <span>{submittingReview ? 'Submitting Sign-Off...' : 'Submit Review & Digital Sign-Off'}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </div>

      </div>
      </div>
      )}

      {/* =====================================================================
          VIEW 2: DIRECT MACHINE & LIVE CAMERA CAPTURE STUDIO
          ===================================================================== */}
      {portalTab === 'machine-capture' && (
        <div className="space-y-4 animate-fade-in">
          {/* Compact Studio Subheader */}
          <div className="p-4 sm:p-5 rounded-2xl bg-[#0b1324] border border-white/10 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center space-x-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-sky-500/15 text-sky-400 flex items-center justify-center border border-sky-400/30 shrink-0">
                <Camera className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight">
                  Direct Machine & Live Retinal Capture Studio
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                  Connect USB fundus cameras, capture live retinal frames, or receive network camera pushes for instant AI grading.
                </p>
              </div>
            </div>

            <div className="flex items-center shrink-0">
              <button
                type="button"
                onClick={() => setIsAddDeviceModalOpen(true)}
                className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs flex items-center space-x-1.5 shadow-md shadow-sky-500/20 transition-all active:scale-95"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>Register Machine</span>
              </button>
            </div>
          </div>

          {/* Equal-Height 2-Column Studio Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* LEFT COLUMN (4 Cols): Equal-Height Registered Machines Card */}
            <div className="lg:col-span-4 min-w-0 h-full flex flex-col gap-4 bg-[#0b1324] border border-white/10 rounded-2xl p-5 shadow-xl">
              <div className="shrink-0 flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center space-x-2">
                  <Laptop className="w-4 h-4 text-sky-400 shrink-0" />
                  <h3 className="text-sm font-semibold text-white">
                    Registered Machines ({devices.length})
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={loadDevices}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                  title="Refresh device list"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${devicesLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {/* Device List / Vertically Centered Empty State */}
              <div
                className={
                  devices.length === 0 || (devicesLoading && devices.length === 0)
                    ? 'flex-1 flex flex-col justify-center'
                    : 'flex-1 min-h-0 overflow-y-auto pr-1 space-y-2.5'
                }
              >
                {devicesLoading && devices.length === 0 ? (
                  <div className="text-center py-8 text-xs text-slate-400 space-y-2">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto text-sky-400" />
                    <p>Loading registered machines...</p>
                  </div>
                ) : devices.length === 0 ? (
                  <div className="text-center py-8 px-4 space-y-3 rounded-xl bg-slate-950/60 border border-dashed border-white/10">
                    <Camera className="w-8 h-8 text-slate-500 mx-auto" />
                    <div className="space-y-1">
                      <div className="text-xs text-slate-200 font-semibold">No Machines Registered</div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        Register your clinic fundus camera or USB adapter to enable direct hardware capture.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsAddDeviceModalOpen(true)}
                      className="px-3.5 py-1.5 rounded-lg bg-sky-500/15 text-sky-300 border border-sky-500/30 text-xs font-semibold hover:bg-sky-500/25 transition-colors"
                    >
                      + Add Machine
                    </button>
                  </div>
                ) : (
                  devices.map((device) => {
                    const isSelected = selectedDeviceId === device.id;
                    return (
                      <div
                        key={device.id}
                        className={`p-3.5 rounded-xl border transition-all ${
                          isSelected
                            ? 'bg-sky-950/35 border-sky-400/60 shadow-[0_0_15px_rgba(56,189,248,0.12)]'
                            : 'bg-slate-950/60 border-white/10 hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                              <h4 className="text-xs font-semibold text-white truncate">{device.device_name}</h4>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                {device.status}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 mt-0.5 truncate">{device.device_model}</p>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleDeleteDevice(device.id)}
                            className="p-1 rounded text-slate-500 hover:text-rose-400 transition-colors shrink-0"
                            title="Delete Device"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="mt-2.5 pt-2 border-t border-white/5 flex items-center justify-between text-[11px]">
                          <span className="text-slate-400 font-medium">
                            {device.connection_type === 'USB_LIVE_CAMERA' ? 'USB Direct Feed' : 'Network API Push'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedDeviceId(device.id)}
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors ${
                              isSelected ? 'bg-sky-500 text-slate-950' : 'text-sky-400 hover:text-sky-300'
                            }`}
                          >
                            {isSelected ? 'Active Target' : 'Select'}
                          </button>
                        </div>

                        {/* Copyable API key */}
                        <div className="mt-2 flex items-center justify-between bg-slate-950 px-2.5 py-1 rounded-lg border border-white/5 text-[10.5px] font-mono text-slate-400">
                          <span className="truncate">{device.device_api_key}</span>
                          <button
                            type="button"
                            onClick={() => handleCopyApiKey(device.device_api_key)}
                            className="text-sky-400 hover:text-sky-300 ml-2 shrink-0"
                            title="Copy API Key"
                          >
                            {copiedKey === device.device_api_key ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Integration Info Box Pinned Cleanly at Bottom */}
              <div className="mt-auto shrink-0 p-3.5 rounded-xl bg-sky-950/20 border border-sky-500/20 text-[11px] text-slate-300 space-y-1.5">
                <div className="font-semibold text-sky-400 flex items-center space-x-1.5">
                  <Key className="w-3.5 h-3.5 shrink-0" />
                  <span>Machine Push Integration</span>
                </div>
                <p className="text-slate-400 leading-relaxed text-[11px]">
                  To push fundus captures directly from an automated imaging device, include the <code className="text-sky-300">X-Device-Key</code> header with your machine's secret key to <code className="text-sky-300">POST /api/v1/doctor/device-capture</code>.
                </p>
              </div>
            </div>

            {/* RIGHT COLUMN (8 Cols): Equal-Height Live Retinal Camera Panel */}
            <div className="lg:col-span-8 min-w-0 h-full flex flex-col justify-between gap-4 bg-[#0b1324] border border-white/10 rounded-2xl p-5 shadow-xl">
              {/* Camera Selector Bar */}
              <div className="shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-slate-950/75 border border-white/10">
                <div className="flex items-center space-x-2 text-xs">
                  <Video className="w-4 h-4 text-sky-400 shrink-0" />
                  <span className="text-slate-300 font-medium">Video Source:</span>
                  <select
                    value={selectedCameraId}
                    onChange={(e) => {
                      setSelectedCameraId(e.target.value);
                      if (isStreaming) {
                        startCamera(e.target.value);
                      }
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-white text-xs focus:outline-none focus:border-sky-400 max-w-[240px]"
                  >
                    {videoDevices.length === 0 ? (
                      <option value="">Default Video Camera</option>
                    ) : (
                      videoDevices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Camera ${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="flex items-center space-x-2">
                  {!isStreaming ? (
                    <button
                      type="button"
                      onClick={() => startCamera()}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs flex items-center space-x-1.5 transition-colors shadow-sm"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Start Stream</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="px-3.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 font-semibold text-xs flex items-center space-x-1.5 transition-colors"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Stop Stream</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Viewfinder Window */}
              <div className="relative flex-1 min-h-[260px] max-h-[360px] w-full rounded-xl overflow-hidden bg-slate-950 border-2 border-dashed border-sky-500/30 flex items-center justify-center shadow-inner">
                {/* Case 1: Frozen Captured Frame */}
                {capturedPreviewUrl ? (
                  <div className="relative w-full h-full flex items-center justify-center bg-black">
                    <img
                      src={capturedPreviewUrl}
                      alt="Captured retina"
                      className="max-h-full max-w-full object-contain"
                    />
                    <div className="absolute top-3 left-3 bg-emerald-500/90 text-slate-950 font-bold text-xs px-3 py-1 rounded-full shadow-lg flex items-center space-x-1.5">
                      <Check className="w-3.5 h-3.5" />
                      <span>Frame Captured</span>
                    </div>
                  </div>
                ) : isStreaming ? (
                  /* Case 2: Live Video Stream with Retinal HUD Alignment Guide */
                  <div className="relative w-full h-full flex items-center justify-center">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover"
                    />

                    {/* Retinal Alignment Overlay Guide */}
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="w-52 h-52 sm:w-64 sm:h-64 rounded-full border-2 border-dashed border-sky-400/60 shadow-[0_0_30px_rgba(56,189,248,0.3)] animate-pulse flex items-center justify-center">
                        <div className="w-20 h-20 rounded-full border border-sky-300/40" />
                      </div>
                      <div className="absolute w-full h-[1px] bg-sky-400/20" />
                      <div className="absolute h-full w-[1px] bg-sky-400/20" />

                      <div className="absolute bottom-4 bg-slate-900/85 backdrop-blur-md px-3.5 py-1 rounded-full text-[11px] font-mono text-sky-300 border border-sky-500/30">
                        Align pupil & retina within focal circle
                      </div>
                    </div>
                  </div>
                ) : (
                  /* Case 3: Offline / No Active Stream */
                  <div className="p-6 text-center space-y-3.5 max-w-md">
                    <div className="w-14 h-14 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-400 mx-auto flex items-center justify-center">
                      <Eye className="w-7 h-7" />
                    </div>
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold text-white">Live Retinal Camera Ready</h4>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        Click "Start Stream" above to connect your USB fundus adapter or webcam, or load a fundus photo from disk.
                      </p>
                    </div>

                    {streamError && (
                      <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">
                        {streamError}
                      </div>
                    )}

                    <div>
                      <label className="inline-flex items-center space-x-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs text-slate-300 hover:text-white cursor-pointer transition-colors">
                        <Upload className="w-3.5 h-3.5" />
                        <span>Load Test Fundus Image File</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleFallbackFileSelect}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {/* Analyzing Overlay */}
                {isAnalyzingCapture && (
                  <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-sm flex flex-col items-center justify-center space-y-3 z-30">
                    <div className="w-10 h-10 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
                    <div className="text-sm font-semibold text-white">
                      Running AI Retinal Screening...
                    </div>
                    <p className="text-xs text-slate-400">
                      Image Quality Assessment (IQA) & 5-Stage ICDR Neural Classification
                    </p>
                  </div>
                )}
              </div>

              {/* Error Banner */}
              {captureError && (
                <div className="shrink-0 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center space-x-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{captureError}</span>
                </div>
              )}

              {/* Bottom Patient Intake & Capture Actions */}
              <div className="shrink-0 space-y-3">
                <div className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 space-y-3">
                  <div className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                    Patient & Scan Identification
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Patient Name <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        value={capturePatientName}
                        onChange={(e) => setCapturePatientName(e.target.value)}
                        placeholder="e.g. Ramesh Kumar"
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-white/10 text-white text-xs focus:outline-none focus:border-sky-400"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Phone (Optional)</label>
                      <input
                        type="tel"
                        value={capturePatientPhone}
                        onChange={(e) => setCapturePatientPhone(e.target.value)}
                        placeholder="+91 98XXXXXXXX"
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-white/10 text-white text-xs focus:outline-none focus:border-sky-400"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Age</label>
                      <input
                        type="number"
                        value={capturePatientAge}
                        onChange={(e) => setCapturePatientAge(parseInt(e.target.value, 10) || 50)}
                        min={1}
                        max={120}
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-white/10 text-white text-xs focus:outline-none focus:border-sky-400"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">Eye Evaluated</label>
                      <select
                        value={captureEyeSide}
                        onChange={(e) => setCaptureEyeSide(e.target.value as any)}
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-white/10 text-white text-xs focus:outline-none focus:border-sky-400"
                      >
                        <option value="Right Eye (OD)">Right Eye (OD)</option>
                        <option value="Left Eye (OS)">Left Eye (OS)</option>
                      </select>
                    </div>
                  </div>
                </div>

                {(isStreaming || capturedPreviewUrl) && (
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
                    <div className="flex items-center space-x-2">
                      {isStreaming && !capturedPreviewUrl && (
                        <button
                          type="button"
                          onClick={captureFrame}
                          className="px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs sm:text-sm flex items-center space-x-2 shadow-lg shadow-sky-500/25 transition-all active:scale-95"
                        >
                          <Camera className="w-4 h-4" />
                          <span>Capture Eye Image</span>
                        </button>
                      )}

                      {capturedPreviewUrl && (
                        <button
                          type="button"
                          onClick={retakeFrame}
                          className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold text-xs flex items-center space-x-1.5 transition-colors"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retake</span>
                        </button>
                      )}
                    </div>

                    {capturedPreviewUrl && (
                      <button
                        type="button"
                        onClick={handleAnalyzeCapture}
                        disabled={isAnalyzingCapture}
                        className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-amber-300 hover:from-amber-300 hover:to-amber-200 text-slate-950 font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 shadow-lg shadow-amber-400/25 transition-all active:scale-95 disabled:opacity-50"
                      >
                        <Sparkles className="w-4 h-4 text-slate-950" />
                        <span>Run AI Analysis →</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          ADD NEW MACHINE MODAL
          ===================================================================== */}
      {isAddDeviceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-[#0F172A] border border-sky-500/30 rounded-3xl p-6 sm:p-7 max-w-md w-full shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-white/5 pb-3">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 rounded-xl bg-sky-500/10 text-sky-400">
                  <Camera className="w-5 h-5" />
                </div>
                <h3 className="text-base font-bold text-white font-heading">
                  Register Retinal Imaging Device
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAddDeviceModalOpen(false)}
                className="text-slate-400 hover:text-white text-lg font-bold"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleAddDevice} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Device Name <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={newDeviceName}
                  onChange={(e) => setNewDeviceName(e.target.value)}
                  placeholder="e.g. Clinic Room 1 Fundus Cam"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white text-xs placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Machine Model / Hardware Type
                </label>
                <input
                  type="text"
                  value={newDeviceModel}
                  onChange={(e) => setNewDeviceModel(e.target.value)}
                  placeholder="e.g. Topcon TRC-NW400 / USB Retinal Adapter"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white text-xs placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Connection Mode
                </label>
                <select
                  value={newDeviceConn}
                  onChange={(e) => setNewDeviceConn(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/10 text-white text-xs focus:outline-none focus:ring-1 focus:ring-sky-500"
                >
                  <option value="USB_LIVE_CAMERA">USB Live Viewfinder Feed</option>
                  <option value="NETWORK_API_PUSH">Network Machine API Push (X-Device-Key)</option>
                </select>
              </div>

              <div className="pt-2 flex items-center justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setIsAddDeviceModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addingDevice || !newDeviceName.trim()}
                  className="px-5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs transition-all disabled:opacity-50 shadow-md shadow-sky-500/20"
                >
                  {addingDevice ? 'Registering...' : 'Register Machine'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};


