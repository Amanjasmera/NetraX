import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  FileText,
  Save,
  RefreshCw,
  Mail,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Eye,
  Send,
  PenTool,
} from 'lucide-react';
import { UserProfile } from '../types';
import {
  fetchScreeningReportPdfBlob,
  fetchVisitPublicReportLink,
  fetchVisitReportPdfBlob,
  getStoredUser,
  sendVisitReportEmail,
  verifyRetinalScan,
} from '../services/api';
import { buildPublicSignedReportUrl } from '../utils/phoneUtils';
import { PatientContactActions } from './PatientContactActions';
import {
  DoctorSignatureModal,
  ensureDoctorSignatureSaved,
} from './DoctorSignatureModal';

export interface FinalReportEditableScan {
  scan_id: number;
  eye_side: 'OD' | 'OS' | string;
  quality_status?: string;
  ai_icdr_grade: number;
  predicted_grade?: number | null;
  doctor_override_grade?: number | null;
  doctor_notes?: string | null;
  recommended_action?: string | null;
  verified_at?: string | null;
}

export interface FinalReportVisitContext {
  visitId?: number | null;
  recordId?: string | null;
  patientCode?: string | null;
  patientName: string;
  patientPhone?: string | null;
  patientEmail?: string | null;
  nextFollowupDate?: string | null;
  doctorName?: string | null;
  reportToken?: string | null;
  initialScanId?: number | null;
  scans: FinalReportEditableScan[];
}

interface FinalReportModalProps {
  visit: FinalReportVisitContext;
  onClose: () => void;
  onReportSaved?: () => void | Promise<void>;
}

const PRESET_NEXT_STEPS: { label: string; monthsOffset?: number; daysOffset?: number }[] = [
  { label: 'Follow-up in 6 months', monthsOffset: 6 },
  { label: 'Follow-up in 3 months', monthsOffset: 3 },
  { label: 'Urgent OCT Scan', daysOffset: 7 },
  { label: 'Laser Photocoagulation', daysOffset: 7 },
  { label: 'Anti-VEGF Injection', daysOffset: 7 },
  { label: 'Routine Annual Screening', monthsOffset: 12 },
];

const ICDR_GRADE_LABELS: { grade: number; label: string }[] = [
  { grade: 0, label: 'Grade 0 — No Apparent DR' },
  { grade: 1, label: 'Grade 1 — Mild NPDR' },
  { grade: 2, label: 'Grade 2 — Moderate NPDR' },
  { grade: 3, label: 'Grade 3 — Severe NPDR' },
  { grade: 4, label: 'Grade 4 — Proliferative DR' },
];

function computeFollowUpDateIso(monthsOffset?: number, daysOffset?: number): string {
  const dt = new Date();
  if (typeof monthsOffset === 'number') dt.setMonth(dt.getMonth() + monthsOffset);
  if (typeof daysOffset === 'number') dt.setDate(dt.getDate() + daysOffset);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const FinalReportModal: React.FC<FinalReportModalProps> = ({
  visit,
  onClose,
  onReportSaved,
}) => {
  const [localScans, setLocalScans] = useState<FinalReportEditableScan[]>(visit.scans || []);
  const [selectedScanId, setSelectedScanId] = useState<number | null>(() => {
    const scans = visit.scans || [];
    if (visit.initialScanId) {
      const exact = scans.find((s) => s.scan_id === visit.initialScanId);
      if (exact) return exact.scan_id;
    }
    const verifiedFirst = scans.find((s) => Boolean(s.verified_at));
    return verifiedFirst?.scan_id ?? scans[0]?.scan_id ?? null;
  });

  const activeScan =
    localScans.find((s) => s.scan_id === selectedScanId) || localScans[0] || null;

  // Quick-Edit Form State
  const [verifiedGrade, setVerifiedGrade] = useState<number>(0);
  const [recommendedAction, setRecommendedAction] = useState<string>('Follow-up in 6 months');
  const [followupDate, setFollowupDate] = useState<string>(visit.nextFollowupDate || '');
  const [clinicalNotes, setClinicalNotes] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState<boolean>(false);
  const [editNotice, setEditNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // In-Memory PDF Preview State (Zero file download)
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfVersion, setPdfVersion] = useState<number>(1);
  const [loadingPdf, setLoadingPdf] = useState<boolean>(true);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const pdfBlobRef = useRef<Blob | null>(null);
  const activeUrlRef = useRef<string | null>(null);

  // Direct Send Controls (WhatsApp + Email)
  const [phoneInput, setPhoneInput] = useState<string>(visit.patientPhone || '');
  const [emailInput, setEmailInput] = useState<string>(visit.patientEmail || '');
  const [sendingEmail, setSendingEmail] = useState<boolean>(false);
  const [sendNotice, setSendNotice] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(
    null
  );
  const [doctorUser, setDoctorUser] = useState<UserProfile | null>(() => getStoredUser());
  const [isSignatureModalOpen, setIsSignatureModalOpen] = useState<boolean>(false);

  // Sync quick-edit fields whenever switching OD/OS scan or opening
  useEffect(() => {
    if (!activeScan) return;
    const effectiveGrade =
      activeScan.doctor_override_grade ?? activeScan.predicted_grade ?? activeScan.ai_icdr_grade ?? 0;
    setVerifiedGrade(effectiveGrade);
    setRecommendedAction(activeScan.recommended_action || 'Follow-up in 6 months');
    setClinicalNotes(activeScan.doctor_notes || '');
    setEditNotice(null);
  }, [activeScan?.scan_id]);

  const loadPdfIntoMemory = async () => {
    try {
      setLoadingPdf(true);
      setPdfError(null);
      let blob: Blob;
      if (visit.visitId) {
        blob = await fetchVisitReportPdfBlob(visit.visitId);
      } else if (visit.recordId) {
        blob = await fetchScreeningReportPdfBlob(visit.recordId);
      } else {
        throw new Error('Visit or Screening reference is unavailable for PDF generation.');
      }

      const typedBlob = blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
      pdfBlobRef.current = typedBlob;

      const nextUrl = URL.createObjectURL(typedBlob);
      if (activeUrlRef.current) {
        URL.revokeObjectURL(activeUrlRef.current);
      }
      activeUrlRef.current = nextUrl;
      setPdfBlobUrl(nextUrl);
      setPdfVersion((v) => v + 1);
    } catch (err: any) {
      setPdfError(err?.message || 'Unable to generate PDF preview.');
    } finally {
      setLoadingPdf(false);
    }
  };

  useEffect(() => {
    loadPdfIntoMemory();
    return () => {
      if (activeUrlRef.current) {
        URL.revokeObjectURL(activeUrlRef.current);
        activeUrlRef.current = null;
      }
    };
  }, [visit.visitId, visit.recordId]);

  // Escape key closes modal
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSaveAndRefreshPdf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeScan?.scan_id) {
      setEditNotice({
        type: 'error',
        text: 'Scan record ID not available for quick editing.',
      });
      return;
    }
    if (!clinicalNotes.trim()) {
      setEditNotice({
        type: 'error',
        text: 'Please enter Doctor Clinical Notes before saving.',
      });
      return;
    }

    try {
      setSavingEdit(true);
      setEditNotice(null);
      await ensureDoctorSignatureSaved(doctorUser, setDoctorUser);
      const reviewStatus = verifiedGrade >= 3 ? 'URGENT_FOLLOWUP' : 'REVIEWED';

      const res = await verifyRetinalScan(activeScan.scan_id, {
        doctor_override_grade: verifiedGrade,
        doctor_notes: clinicalNotes.trim(),
        recommended_action: recommendedAction.trim() || undefined,
        next_followup_date: followupDate || null,
        review_status: reviewStatus,
      });

      setLocalScans((prev) =>
        prev.map((sc) =>
          sc.scan_id === activeScan.scan_id
            ? {
                ...sc,
                doctor_override_grade: verifiedGrade,
                doctor_notes: clinicalNotes.trim(),
                recommended_action: recommendedAction.trim() || sc.recommended_action,
                verified_at: res.verified_at || new Date().toISOString(),
              }
            : sc
        )
      );

      await loadPdfIntoMemory();
      await onReportSaved?.();

      setEditNotice({
        type: 'success',
        text: `Saved ${activeScan.eye_side} changes & refreshed PDF preview.`,
      });
    } catch (err: any) {
      setEditNotice({
        type: 'error',
        text: err?.message || 'Failed to save changes.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const [resolvedToken, setResolvedToken] = useState<string | null>(visit.reportToken || null);

  useEffect(() => {
    setResolvedToken(visit.reportToken || null);
    if (visit.visitId && !visit.reportToken) {
      fetchVisitPublicReportLink(visit.visitId)
        .then((r) => setResolvedToken(r.report_token))
        .catch(() => {});
    }
  }, [visit.visitId, visit.reportToken]);

  const getPublicReportLink = (): string =>
    buildPublicSignedReportUrl(visit.visitId, resolvedToken, visit.recordId);

  const buildShareSummaryText = (): string => {
    const code = visit.patientCode || (visit.visitId ? `VISIT-${visit.visitId}` : 'NETRA-X');
    const eyeSummaryLines = localScans.map((sc) => {
      const g = sc.doctor_override_grade ?? sc.predicted_grade ?? sc.ai_icdr_grade ?? 0;
      const q = String(sc.quality_status || 'PASS').toUpperCase();
      if (q !== 'PASS') return `${sc.eye_side}: Retake Required (${q})`;
      return `${sc.eye_side}: Grade ${g}${sc.recommended_action ? ` (${sc.recommended_action})` : ''}`;
    });

    return [
      `*NETRA X Retina Clinic — Final Report*`,
      `Patient: ${visit.patientName} (${code})`,
      ...eyeSummaryLines,
      `Next Follow-Up: ${followupDate || 'As advised by specialist'}`,
      clinicalNotes.trim() ? `Doctor Advice: ${clinicalNotes.trim()}` : '',
      `Signed Report Link: ${getPublicReportLink()}`,
    ]
      .filter(Boolean)
      .join('\n');
  };

  const modalEyeSummaryLines = localScans.map((sc) => {
    const g = sc.doctor_override_grade ?? sc.predicted_grade ?? sc.ai_icdr_grade ?? 0;
    const q = String(sc.quality_status || 'PASS').toUpperCase();
    if (q !== 'PASS') return `${sc.eye_side}: Retake Required (${q})`;
    return `${sc.eye_side}: Grade ${g}${sc.recommended_action ? ` (${sc.recommended_action})` : ''}`;
  });

  const handleSendViaEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = emailInput.trim();
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setSendNotice({
        type: 'error',
        text: 'Enter a valid patient email address first.',
      });
      return;
    }

    if (!visit.visitId) {
      const subject = `NETRA X Retina Clinic - Final Screening Report (${visit.patientName})`;
      const mailto = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(
        subject
      )}&body=${encodeURIComponent(buildShareSummaryText())}`;
      window.location.href = mailto;
      return;
    }

    try {
      setSendingEmail(true);
      setSendNotice(null);
      const res = await sendVisitReportEmail(visit.visitId, {
        recipient_email: email,
      });

      if (res.delivery_method === 'smtp') {
        setSendNotice({
          type: 'success',
          text: res.message || `PDF report sent via email to ${email}.`,
        });
      } else {
        if (res.mailto_url) {
          window.location.href = res.mailto_url;
        }
        setSendNotice({
          type: 'info',
          text:
            res.message ||
            'SMTP not configured — opened your default email app with verified clinical summary & report link.',
        });
      }
    } catch (err: any) {
      setSendNotice({
        type: 'error',
        text: err?.message || 'Failed to send clinical report email.',
      });
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Final Clinical Report Preview Modal"
    >
      <div className="max-w-6xl w-full h-[88vh] rounded-2xl bg-[#0b1324] border border-sky-500/30 shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-5 py-3.5 bg-slate-950/90 border-b border-white/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/35 text-sky-300 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center space-x-2 flex-wrap">
                <h2 className="text-sm sm:text-base font-bold text-white truncate">
                  Final Clinical Report — {visit.patientName}
                </h2>
                {visit.patientCode && (
                  <span className="px-2 py-0.5 rounded-full bg-teal-500/15 border border-teal-500/35 text-[11px] font-mono font-semibold text-teal-300">
                    {visit.patientCode}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                In-memory clinic PDF preview • Edit clinical verification fields &amp; send directly without disk downloads
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Final Report Modal"
            className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-300 hover:text-white transition shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main 70 / 30 Split Workspace */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Left Panel (70%): Live Embedded PDF Viewer */}
          <div className="lg:w-[70%] w-full h-[46vh] lg:h-full bg-slate-950 border-b lg:border-b-0 lg:border-r border-white/10 relative flex flex-col">
            {loadingPdf && (
              <div className="absolute inset-0 z-10 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center space-y-2.5 text-slate-200 text-xs">
                <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
                <span>Rendering updated clinic PDF in memory...</span>
              </div>
            )}

            {pdfError ? (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
                <AlertTriangle className="w-8 h-8 text-rose-400" />
                <p className="text-sm font-semibold text-white">Failed to load PDF preview</p>
                <p className="text-xs text-rose-200 max-w-md">{pdfError}</p>
                <button
                  type="button"
                  onClick={loadPdfIntoMemory}
                  className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold inline-flex items-center space-x-1.5 transition"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Preview</span>
                </button>
              </div>
            ) : pdfBlobUrl ? (
              <iframe
                key={pdfVersion}
                src={`${pdfBlobUrl}#toolbar=0&navpanes=0`}
                title={`Final Report Preview for ${visit.patientName}`}
                className="w-full h-full border-0 bg-white"
              />
            ) : null}
          </div>

          {/* Right Panel (30%): Quick Edit & Direct Send Controls */}
          <div className="lg:w-[30%] w-full flex-1 lg:h-full overflow-y-auto p-4 sm:p-5 space-y-5 bg-[#0b1324]">
            {/* Section 1: Quick Edit */}
            <form onSubmit={handleSaveAndRefreshPdf} className="space-y-3.5 pb-5 border-b border-white/10">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-sky-300">
                    Need Changes? Edit Before Sending
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Updates PostgreSQL verification &amp; refreshes the live PDF preview.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSignatureModalOpen(true)}
                  className="shrink-0 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-sky-400/40 text-[11px] font-semibold text-sky-200 inline-flex items-center space-x-1 transition"
                  title="Draw, type, or upload digital signature"
                >
                  <PenTool className="w-3 h-3 text-sky-300" />
                  <span>{doctorUser?.signature_data ? 'Edit Signature' : 'Add Signature'}</span>
                </button>
              </div>

              {localScans.length > 1 && (
                <div className="grid grid-cols-2 gap-1.5">
                  {localScans.map((sc) => {
                    const active = activeScan?.scan_id === sc.scan_id;
                    const g = sc.doctor_override_grade ?? sc.predicted_grade ?? sc.ai_icdr_grade ?? 0;
                    return (
                      <button
                        key={sc.scan_id}
                        type="button"
                        onClick={() => setSelectedScanId(sc.scan_id)}
                        className={`px-2.5 py-2 rounded-xl border text-[11px] font-semibold flex items-center justify-center space-x-1 transition ${
                          active
                            ? 'bg-sky-500/20 border-sky-400 text-white'
                            : 'bg-slate-950 border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        <Eye className="w-3 h-3 text-sky-400 shrink-0" />
                        <span>
                          {sc.eye_side} (G{g})
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div>
                <label
                  htmlFor="final-report-grade"
                  className="block text-[11px] font-medium text-slate-300 mb-1"
                >
                  Verified ICDR Grade (0–4){activeScan ? ` — ${activeScan.eye_side}` : ''}
                </label>
                <select
                  id="final-report-grade"
                  value={verifiedGrade}
                  onChange={(e) => setVerifiedGrade(parseInt(e.target.value, 10))}
                  disabled={!activeScan}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white focus:outline-none disabled:opacity-50"
                >
                  {ICDR_GRADE_LABELS.map((opt) => (
                    <option key={opt.grade} value={opt.grade}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="final-report-action-preset"
                  className="block text-[11px] font-medium text-slate-300 mb-1"
                >
                  Recommended Next Step
                </label>
                <select
                  id="final-report-action-preset"
                  value={
                    PRESET_NEXT_STEPS.some((p) => p.label === recommendedAction)
                      ? recommendedAction
                      : '__custom__'
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__custom__') return;
                    setRecommendedAction(val);
                    const preset = PRESET_NEXT_STEPS.find((p) => p.label === val);
                    if (preset) {
                      setFollowupDate(computeFollowUpDateIso(preset.monthsOffset, preset.daysOffset));
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white focus:outline-none mb-2"
                >
                  {PRESET_NEXT_STEPS.map((p) => (
                    <option key={p.label} value={p.label}>
                      {p.label}
                    </option>
                  ))}
                  <option value="__custom__">Custom Clinical Plan...</option>
                </select>
                <input
                  type="text"
                  aria-label="Custom Recommended Next Step"
                  value={recommendedAction}
                  onChange={(e) => setRecommendedAction(e.target.value)}
                  placeholder="Enter custom procedure or follow-up advice..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white placeholder-slate-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="final-report-followup-date"
                  className="block text-[11px] font-medium text-slate-300 mb-1"
                >
                  Next Follow-Up Date
                </label>
                <input
                  id="final-report-followup-date"
                  type="date"
                  value={followupDate}
                  onChange={(e) => setFollowupDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs font-mono text-white focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="final-report-notes"
                  className="block text-[11px] font-medium text-slate-300 mb-1"
                >
                  Doctor Clinical Notes
                </label>
                <textarea
                  id="final-report-notes"
                  rows={3}
                  value={clinicalNotes}
                  onChange={(e) => setClinicalNotes(e.target.value)}
                  placeholder="Enter clinical findings, macular status, or patient instructions..."
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white placeholder-slate-500 focus:outline-none resize-none"
                />
              </div>

              {editNotice && (
                <div
                  className={`p-2.5 rounded-xl border text-[11px] flex items-center space-x-1.5 ${
                    editNotice.type === 'success'
                      ? 'bg-emerald-950/60 border-emerald-500/45 text-emerald-200'
                      : 'bg-rose-950/60 border-rose-500/45 text-rose-200'
                  }`}
                >
                  {editNotice.type === 'success' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  )}
                  <span>{editNotice.text}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={savingEdit || !activeScan}
                className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-teal-400 hover:from-sky-400 hover:to-teal-300 text-slate-950 font-bold text-xs flex items-center justify-center space-x-1.5 shadow-lg transition disabled:opacity-50"
              >
                {savingEdit ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>{savingEdit ? 'Saving & Refreshing PDF...' : 'Save & Refresh PDF'}</span>
              </button>
            </form>

            {/* Section 2: Direct Send (Zero File Download) */}
            <div className="space-y-4">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-teal-300">
                  Direct Send to Patient
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Send verified summary &amp; clinic report directly without local file downloads.
                </p>
              </div>

              {/* WhatsApp & QR Call Block */}
              <div className="p-3.5 rounded-xl bg-slate-950/75 border border-emerald-500/25 space-y-2.5">
                <label
                  htmlFor="final-report-whatsapp-phone"
                  className="block text-[11px] font-medium text-emerald-200"
                >
                  Patient WhatsApp / Phone Number
                </label>
                <input
                  id="final-report-whatsapp-phone"
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="+91 9876543210"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 focus:border-emerald-400 text-xs font-mono text-white placeholder-slate-500 focus:outline-none"
                />
                <PatientContactActions
                  mode="diagnostic"
                  variant="modal"
                  phone={phoneInput}
                  patientName={visit.patientName}
                  patientCode={visit.patientCode}
                  visitId={visit.visitId}
                  recordId={visit.recordId}
                  reportToken={resolvedToken}
                  doctorName={visit.doctorName}
                  eyeGradesSummary={modalEyeSummaryLines}
                  recommendedNextStep={recommendedAction}
                  nextFollowupDate={followupDate}
                  getPdfBlob={async () => pdfBlobRef.current}
                  whatsAppLabel="Send PDF on WhatsApp"
                  onStatusNotice={setSendNotice}
                />
              </div>

              {/* Email Send Block */}
              <form
                onSubmit={handleSendViaEmail}
                className="p-3.5 rounded-xl bg-slate-950/75 border border-indigo-500/25 space-y-2.5"
              >
                <label
                  htmlFor="final-report-patient-email"
                  className="block text-[11px] font-medium text-indigo-200"
                >
                  Patient Email Address
                </label>
                <input
                  id="final-report-patient-email"
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="patient@example.com"
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-white/15 focus:border-indigo-400 text-xs text-white placeholder-slate-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sendingEmail}
                  className="w-full py-2.5 px-4 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-indigo-200 font-bold text-xs flex items-center justify-center space-x-2 transition disabled:opacity-50"
                >
                  {sendingEmail ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-300" />
                  ) : (
                    <Mail className="w-3.5 h-3.5 text-indigo-300" />
                  )}
                  <span>{sendingEmail ? 'Sending Email...' : 'Send Report Email'}</span>
                </button>
              </form>

              {sendNotice && (
                <div
                  className={`p-2.5 rounded-xl border text-[11px] flex items-start space-x-1.5 ${
                    sendNotice.type === 'success'
                      ? 'bg-emerald-950/60 border-emerald-500/45 text-emerald-200'
                      : sendNotice.type === 'info'
                      ? 'bg-sky-950/60 border-sky-500/45 text-sky-200'
                      : 'bg-rose-950/60 border-rose-500/45 text-rose-200'
                  }`}
                >
                  {sendNotice.type === 'error' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
                  ) : (
                    <Send className="w-3.5 h-3.5 text-sky-300 shrink-0 mt-0.5" />
                  )}
                  <span>{sendNotice.text}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <DoctorSignatureModal
        isOpen={isSignatureModalOpen}
        currentUser={doctorUser}
        onClose={() => setIsSignatureModalOpen(false)}
        onSignatureSaved={async (updatedUser) => {
          setDoctorUser(updatedUser);
          await loadPdfIntoMemory();
        }}
      />
    </div>
  );
};
