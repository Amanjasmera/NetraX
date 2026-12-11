import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Phone,
  MessageSquare,
  Copy,
  Check,
  X,
  QrCode,
  CheckCircle2,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import {
  buildPublicSignedReportUrl,
  formatDisplayPhone,
  normalizeToE164,
  toWhatsAppDigits,
} from '../utils/phoneUtils';
import {
  fetchVisitPublicReportLink,
  fetchVisitReportPdfBlob,
  sendVisitReportWhatsApp,
} from '../services/api';

export interface ContactNotice {
  type: 'success' | 'info' | 'error';
  text: string;
}

interface PatientContactActionsProps {
  phone?: string | null;
  patientName: string;
  patientCode?: string | null;
  mode: 'diagnostic' | 'reminder';
  visitId?: number | null;
  recordId?: string | null;
  reportToken?: string | null;
  doctorName?: string | null;
  eyeGradesSummary?: string[];
  recommendedNextStep?: string | null;
  nextFollowupDate?: string | null;
  lastVerifiedGrade?: number | null;
  reminderCalled?: boolean;
  onMarkReminded?: () => void | Promise<void>;
  getPdfBlob?: () => Promise<Blob | null>;
  variant?: 'bar' | 'table-row' | 'modal';
  hideCallButton?: boolean;
  whatsAppLabel?: string;
  onStatusNotice?: (notice: ContactNotice) => void;
}

export const PatientContactActions: React.FC<PatientContactActionsProps> = ({
  phone,
  patientName,
  patientCode,
  mode,
  visitId,
  recordId,
  reportToken,
  doctorName,
  eyeGradesSummary = [],
  recommendedNextStep,
  nextFollowupDate,
  lastVerifiedGrade,
  reminderCalled = false,
  onMarkReminded,
  getPdfBlob,
  variant = 'bar',
  hideCallButton = false,
  whatsAppLabel,
  onStatusNotice,
}) => {
  const [callPopoverOpen, setCallPopoverOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [waBusy, setWaBusy] = useState(false);
  const [offerMarkReminded, setOfferMarkReminded] = useState(false);
  const [markingReminded, setMarkingReminded] = useState(false);
  const [inlineToast, setInlineToast] = useState<ContactNotice | null>(null);

  const emitNotice = (notice: ContactNotice) => {
    if (onStatusNotice) {
      onStatusNotice(notice);
    } else {
      setInlineToast(notice);
      window.setTimeout(() => {
        setInlineToast((prev) => (prev === notice ? null : prev));
      }, 4500);
    }
  };

  const e164Phone = normalizeToE164(phone);
  const displayPhone = formatDisplayPhone(phone) || e164Phone;
  const waDigits = toWhatsAppDigits(phone);

  useEffect(() => {
    if (!callPopoverOpen || !e164Phone) return;
    let cancelled = false;
    QRCode.toDataURL(`tel:${e164Phone}`, {
      width: 176,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [callPopoverOpen, e164Phone]);

  useEffect(() => {
    if (!callPopoverOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCallPopoverOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [callPopoverOpen]);

  const handleCopyNumber = async () => {
    const val = displayPhone || e164Phone;
    if (!val) return;
    try {
      await navigator.clipboard.writeText(e164Phone || val);
      setCopiedPhone(true);
      window.setTimeout(() => setCopiedPhone(false), 1800);
    } catch {
      // Clipboard API may be blocked on insecure origins
    }
  };

  const handleCallClick = () => {
    if (!e164Phone) return;
    setCallPopoverOpen(true);
    try {
      window.location.href = `tel:${e164Phone}`;
    } catch {
      // Desktop PC without tel handler still keeps QR popover open cleanly
    }
  };

  const resolveSignedReportUrl = async (): Promise<string> => {
    let activeToken = reportToken || null;
    if (visitId && !activeToken) {
      try {
        const res = await fetchVisitPublicReportLink(visitId);
        activeToken = res.report_token;
      } catch {
        // Fallback to standard URL builder if token lookup unavailable
      }
    }
    return buildPublicSignedReportUrl(visitId, activeToken, recordId);
  };

  const buildDiagnosticWhatsAppMessage = (signedUrl: string): string => {
    const idLabel = patientCode || (visitId ? `VISIT-${visitId}` : 'NETRA-X');
    const doctorLine = doctorName ? `Reviewing Doctor: ${doctorName}` : 'Reviewed by NETRA X Ophthalmology Team';
    const findingsBlock =
      eyeGradesSummary.length > 0
        ? eyeGradesSummary
        : ['Retinal Screening Assessment Completed'];
    const lines = [
      `*NETRA X Retina Clinic — Diagnostic Report*`,
      doctorLine,
      `Patient: ${patientName} (${idLabel})`,
      ...findingsBlock,
      recommendedNextStep ? `Recommended Next Step: ${recommendedNextStep}` : '',
      nextFollowupDate ? `Next Follow-Up Date: ${nextFollowupDate}` : '',
      signedUrl ? `Signed PDF Report: ${signedUrl}` : '',
    ];
    return lines.filter(Boolean).join('\n');
  };

  const buildReminderWhatsAppMessage = (): string => {
    const idLabel = patientCode || (visitId ? `VISIT-${visitId}` : 'NETRA-X');
    const gradeText =
      lastVerifiedGrade !== null && lastVerifiedGrade !== undefined
        ? `Grade ${lastVerifiedGrade}`
        : 'Evaluated';
    return [
      `*NETRA X Retina Clinic — Retinal Follow-Up Reminder*`,
      `Namaste ${patientName} (${idLabel}),`,
      `This is a polite reminder from NETRA X Retina Clinic for your scheduled retinal screening follow-up.`,
      `Due Follow-Up Date: ${nextFollowupDate || 'Upcoming clinic visit'}`,
      `Last Verified Grade: ${gradeText}`,
      recommendedNextStep ? `Clinician Plan: ${recommendedNextStep}` : '',
      `Please reply or call the clinic desk to confirm your appointment slot.`,
    ]
      .filter(Boolean)
      .join('\n');
  };

  const handleWhatsAppClick = async () => {
    if (!waDigits && mode === 'reminder') return;
    setWaBusy(true);
    try {
      if (mode === 'diagnostic') {
        // 1. Call POST /api/visits/{visitId}/send-whatsapp when a visitId exists
        if (visitId) {
          try {
            const apiRes = await sendVisitReportWhatsApp(visitId, e164Phone || phone || undefined);

            // Mode A: Official WhatsApp Cloud API delivered document directly
            if (apiRes.status === 'sent_via_api') {
              emitNotice({
                type: 'success',
                text:
                  apiRes.message ||
                  `Signed PDF Sent Directly to Patient's WhatsApp (${apiRes.display_phone || displayPhone})`,
              });
              return;
            }

            // Mode B: Zero-config handoff (mobile Web Share file attach -> desktop wa.me + signed PDF link)
            const origin = typeof window !== 'undefined' ? window.location.origin : '';
            const directPdfLink = apiRes.public_path
              ? `${origin}${apiRes.public_path}`
              : apiRes.report_pdf_url || (await resolveSignedReportUrl());
            const messageText = buildDiagnosticWhatsAppMessage(directPdfLink);
            const targetDigits = apiRes.whatsapp_number || waDigits;
            const filename =
              apiRes.filename ||
              `NETRA_X_Report_${(patientCode || `Visit_${visitId}`).replace(/[^A-Za-z0-9_-]+/g, '_')}.pdf`;

            if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
              const blob = getPdfBlob
                ? await getPdfBlob().catch(() => null)
                : await fetchVisitReportPdfBlob(visitId).catch(() => null);
              if (blob) {
                const signedPdfFile = new File([blob], filename, { type: 'application/pdf' });
                const canShareFile =
                  typeof navigator.canShare === 'function' &&
                  navigator.canShare({ files: [signedPdfFile] });
                if (canShareFile) {
                  try {
                    await navigator.share({
                      files: [signedPdfFile],
                      title: `NETRA X Signed Report — ${patientName}`,
                      text: messageText,
                    });
                    emitNotice({
                      type: 'success',
                      text: 'Shared signed PDF report directly via mobile share sheet.',
                    });
                    return;
                  } catch (shareErr: any) {
                    if (shareErr?.name === 'AbortError') return;
                  }
                }
              }
            }

            const waBase = targetDigits ? `https://wa.me/${targetDigits}` : 'https://wa.me/';
            window.open(`${waBase}?text=${encodeURIComponent(messageText)}`, '_blank', 'noopener,noreferrer');
            emitNotice({
              type: 'info',
              text: targetDigits
                ? `Opened WhatsApp for ${apiRes.display_phone || displayPhone} with direct signed PDF link.`
                : 'Opened WhatsApp share with direct signed PDF link.',
            });
            return;
          } catch (err: any) {
            emitNotice({
              type: 'error',
              text: err?.message || 'Unable to send WhatsApp PDF report.',
            });
            return;
          }
        }

        const signedUrl = await resolveSignedReportUrl();
        const messageText = buildDiagnosticWhatsAppMessage(signedUrl);
        const waBase = waDigits ? `https://wa.me/${waDigits}` : 'https://wa.me/';
        window.open(`${waBase}?text=${encodeURIComponent(messageText)}`, '_blank', 'noopener,noreferrer');
        emitNotice({
          type: 'info',
          text: waDigits
            ? `Opened WhatsApp chat for ${displayPhone} with verified report summary & clickable PDF link.`
            : 'Opened WhatsApp share with verified report summary & clickable PDF link.',
        });
      } else {
        const reminderText = buildReminderWhatsAppMessage();
        const waUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(reminderText)}`;
        window.open(waUrl, '_blank', 'noopener,noreferrer');
        if (!reminderCalled && onMarkReminded) {
          setOfferMarkReminded(true);
        }
        emitNotice({
          type: 'info',
          text: `Opened WhatsApp follow-up reminder for ${patientName} (${displayPhone}).`,
        });
      }
    } finally {
      setWaBusy(false);
    }
  };

  const handleConfirmMarkReminded = async () => {
    if (!onMarkReminded) return;
    try {
      setMarkingReminded(true);
      await onMarkReminded();
      setOfferMarkReminded(false);
    } finally {
      setMarkingReminded(false);
    }
  };

  const callBtnClasses =
    variant === 'table-row'
      ? 'inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-200 text-[11px] font-semibold transition'
      : 'inline-flex items-center space-x-1 px-3 py-2 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-300 text-xs font-semibold transition';

  const waBtnClasses =
    variant === 'modal'
      ? 'w-full py-2.5 px-4 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 font-bold text-xs flex items-center justify-center space-x-2 transition disabled:opacity-50'
      : variant === 'table-row'
      ? 'inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-xs font-semibold transition disabled:opacity-50'
      : 'inline-flex items-center space-x-1 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-300 text-xs font-semibold transition disabled:opacity-50';

  return (
    <>
      <div className={variant === 'modal' ? 'space-y-2' : 'inline-flex items-center flex-wrap gap-1.5'}>
        {!hideCallButton && e164Phone && (
          <button
            type="button"
            onClick={handleCallClick}
            className={callBtnClasses}
            title={`Call ${displayPhone} or scan QR`}
          >
            <Phone className="w-3.5 h-3.5 shrink-0" />
            <span>{variant === 'table-row' ? displayPhone : 'Call'}</span>
          </button>
        )}

        {(waDigits || variant === 'modal') && (
          <button
            type="button"
            onClick={handleWhatsAppClick}
            disabled={waBusy || (!waDigits && mode === 'reminder')}
            className={waBtnClasses}
            title={mode === 'reminder' ? 'Send WhatsApp follow-up reminder' : 'Send diagnostic report via WhatsApp'}
          >
            {waBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <MessageSquare className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>
              {whatsAppLabel || (mode === 'reminder' ? 'WhatsApp Reminder' : visitId ? 'Send PDF on WhatsApp' : 'WhatsApp')}
            </span>
          </button>
        )}

        {mode === 'reminder' && offerMarkReminded && !reminderCalled && onMarkReminded && (
          <button
            type="button"
            disabled={markingReminded}
            onClick={handleConfirmMarkReminded}
            className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/50 text-sky-200 text-[11px] font-bold transition animate-fade-in"
          >
            {markingReminded ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3 h-3 text-sky-300" />
            )}
            <span>Mark Reminded?</span>
          </button>
        )}
      </div>

      {/* Floating Toast Notification when parent has no dedicated notice banner */}
      {inlineToast && (
        <div
          role="status"
          className={`fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-[75] px-4 py-2.5 rounded-xl border text-xs font-semibold shadow-2xl flex items-center space-x-2 max-w-md ${
            inlineToast.type === 'success'
              ? 'bg-emerald-950/95 border-emerald-400/60 text-emerald-200'
              : inlineToast.type === 'error'
              ? 'bg-rose-950/95 border-rose-400/60 text-rose-200'
              : 'bg-[#0b1324]/95 border-sky-400/50 text-sky-200'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{inlineToast.text}</span>
        </div>
      )}

      {/* Compact Desktop + Mobile Call Patient Popover with QR Code */}
      {callPopoverOpen && e164Phone && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setCallPopoverOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={`Call ${patientName}`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-xs w-full rounded-2xl bg-[#0b1324] border border-teal-500/40 shadow-2xl p-4 space-y-3.5 text-left"
          >
            <div className="flex items-start justify-between gap-2 pb-2 border-b border-white/10">
              <div className="min-w-0">
                <div className="flex items-center space-x-1.5 text-xs font-bold text-teal-300">
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span>Call Patient</span>
                </div>
                <p className="text-xs text-slate-300 truncate mt-0.5">{patientName}</p>
              </div>
              <button
                type="button"
                onClick={() => setCallPopoverOpen(false)}
                aria-label="Close Call Popover"
                className="p-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-400 hover:text-white transition"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-slate-950 border border-white/10 flex items-center justify-between gap-2">
              <span className="font-mono text-sm font-bold text-white tracking-wide">
                {displayPhone}
              </span>
              <button
                type="button"
                onClick={handleCopyNumber}
                className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-white/15 text-[11px] font-semibold text-slate-200 transition"
              >
                {copiedPhone ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-400" />
                    <span className="text-emerald-300">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>

            <div className="flex flex-col items-center p-3 rounded-xl bg-slate-950/90 border border-white/10 space-y-2">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR Code to dial ${displayPhone}`}
                  className="w-36 h-36 rounded-lg bg-white p-1.5"
                />
              ) : (
                <div className="w-36 h-36 rounded-lg bg-slate-900 flex items-center justify-center text-slate-500">
                  <QrCode className="w-8 h-8" />
                </div>
              )}
              <p className="text-[11px] text-slate-400 text-center leading-snug">
                On a desktop PC? Scan this QR code with your phone camera to dial immediately.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <a
                href={`tel:${e164Phone}`}
                className="flex-1 py-2 px-3 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs flex items-center justify-center space-x-1.5 transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open Dialer</span>
              </a>
              <button
                type="button"
                onClick={() => setCallPopoverOpen(false)}
                className="py-2 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-300 text-xs font-semibold transition"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

