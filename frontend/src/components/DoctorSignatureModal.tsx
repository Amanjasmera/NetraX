import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  PenTool,
  Type,
  Upload,
  RotateCcw,
  Save,
  CheckCircle2,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { UserProfile } from '../types';
import { getStoredUser, saveDoctorSignature } from '../services/api';

type SignatureTab = 'draw' | 'type' | 'upload';

function formatDrPrefix(name?: string | null): string {
  const clean = (name || 'Clinician').trim();
  if (!clean) return 'Dr. Clinician';
  return /^dr\.?\s/i.test(clean) ? clean : `Dr. ${clean}`;
}

/**
 * Crops non-transparent pixels from a canvas onto a compact transparent PNG data URI.
 */
function cropCanvasToTransparentPng(source: HTMLCanvasElement): string | null {
  const ctx = source.getContext('2d');
  if (!ctx) return null;
  const { width, height } = source;
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const pad = 12;
  const sx = Math.max(0, minX - pad);
  const sy = Math.max(0, minY - pad);
  const sw = Math.min(width - sx, maxX - minX + 1 + pad * 2);
  const sh = Math.min(height - sy, maxY - minY + 1 + pad * 2);

  const out = document.createElement('canvas');
  out.width = Math.max(120, sw);
  out.height = Math.max(48, sh);
  const outCtx = out.getContext('2d');
  if (!outCtx) return null;
  outCtx.drawImage(source, sx, sy, sw, sh, (out.width - sw) / 2, (out.height - sh) / 2, sw, sh);
  return out.toDataURL('image/png');
}

/**
 * Renders a crisp dark-ink calligraphic transparent PNG signature from a clinician's name.
 * Reused both by the "Type Signature" preview tab and automatic sign-off generation.
 */
export function generateAutoCalligraphicSignaturePng(doctorName?: string | null): string {
  const label = formatDrPrefix(doctorName);
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 140;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'italic 42px "Brush Script MT", "Segoe Script", "Apple Chancery", Georgia, serif';
  ctx.fillStyle = '#0f2648';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 24, 62);

  const textWidth = Math.min(canvas.width - 44, Math.max(160, ctx.measureText(label).width));
  ctx.beginPath();
  ctx.moveTo(22, 96);
  ctx.quadraticCurveTo(22 + textWidth * 0.55, 84, 24 + textWidth, 90);
  ctx.strokeStyle = '#0d9488';
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.stroke();

  return cropCanvasToTransparentPng(canvas) || canvas.toDataURL('image/png');
}

/**
 * Ensures the logged-in clinician has a persisted PNG signature before scan sign-off,
 * auto-generating and storing a calligraphic PNG if none has been saved yet.
 */
export async function ensureDoctorSignatureSaved(
  user?: UserProfile | null,
  onUserUpdated?: (user: UserProfile) => void
): Promise<string | null> {
  const current = user || getStoredUser();
  if (!current) return null;
  if (current.signature_data) return current.signature_data;

  try {
    const generated = generateAutoCalligraphicSignaturePng(current.full_name);
    if (!generated) return null;
    const saved = await saveDoctorSignature(generated);
    if (saved?.user) {
      onUserUpdated?.(saved.user);
    } else if (saved?.signature_data) {
      onUserUpdated?.({ ...current, signature_data: saved.signature_data });
    }
    return saved?.signature_data || generated;
  } catch {
    return null;
  }
}

interface DoctorSignatureModalProps {
  isOpen: boolean;
  currentUser?: UserProfile | null;
  onClose: () => void;
  onSignatureSaved?: (user: UserProfile) => void;
}

export const DoctorSignatureModal: React.FC<DoctorSignatureModalProps> = ({
  isOpen,
  currentUser,
  onClose,
  onSignatureSaved,
}) => {
  const [activeTab, setActiveTab] = useState<SignatureTab>('draw');
  const [typedName, setTypedName] = useState<string>(() => formatDrPrefix(currentUser?.full_name));
  const [typedPreviewUrl, setTypedPreviewUrl] = useState<string>('');
  const [uploadedPreviewUrl, setUploadedPreviewUrl] = useState<string>('');
  const [hasDrawnInk, setHasDrawnInk] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const isDrawingRef = useRef<boolean>(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTypedName(formatDrPrefix(currentUser?.full_name));
    setNotice(null);
    setHasDrawnInk(false);
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [isOpen, currentUser?.full_name]);

  useEffect(() => {
    setTypedPreviewUrl(generateAutoCalligraphicSignaturePng(typedName));
  }, [typedName]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    const pt = getCanvasPoint(e);
    lastPointRef.current = pt;
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.3, 0, Math.PI * 2);
      ctx.fillStyle = '#0f2648';
      ctx.fill();
      setHasDrawnInk(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || !canvasRef.current || !lastPointRef.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;
    const nextPt = getCanvasPoint(e);
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(nextPt.x, nextPt.y);
    ctx.strokeStyle = '#0f2648';
    ctx.lineWidth = 2.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    lastPointRef.current = nextPt;
    setHasDrawnInk(true);
  };

  const handlePointerUp = () => {
    isDrawingRef.current = false;
    lastPointRef.current = null;
  };

  const handleClearPad = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setHasDrawnInk(false);
    setNotice(null);
  };

  const handleUploadImage = (file: File) => {
    setNotice(null);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxW = 520;
      const maxH = 200;
      const scale = Math.min(maxW / img.width, maxH / img.height, 1);
      const w = Math.max(60, Math.round(img.width * scale));
      const h = Math.max(30, Math.round(img.height * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);

      // Convert bright white paper backdrop to transparent alpha so scanned stamps look clean on PDFs
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 230 && d[i + 1] > 230 && d[i + 2] > 230) {
          d[i + 3] = 0;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      setUploadedPreviewUrl(cropCanvasToTransparentPng(c) || c.toDataURL('image/png'));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setNotice({ type: 'error', text: 'Could not read image file. Please select a valid PNG or JPG stamp.' });
    };
    img.src = url;
  };

  const handleSave = async () => {
    setNotice(null);
    let dataUri: string | null = null;
    if (activeTab === 'draw') {
      if (!canvasRef.current || !hasDrawnInk) {
        setNotice({ type: 'error', text: 'Draw your signature inside the pad first, or switch to Type / Upload.' });
        return;
      }
      dataUri = cropCanvasToTransparentPng(canvasRef.current);
    } else if (activeTab === 'type') {
      if (!typedName.trim()) {
        setNotice({ type: 'error', text: 'Enter your clinician display name to generate a signature.' });
        return;
      }
      dataUri = generateAutoCalligraphicSignaturePng(typedName);
    } else {
      if (!uploadedPreviewUrl) {
        setNotice({ type: 'error', text: 'Upload a PNG or JPG signature / clinic stamp first.' });
        return;
      }
      dataUri = uploadedPreviewUrl;
    }

    if (!dataUri) {
      setNotice({ type: 'error', text: 'Signature image could not be encoded cleanly.' });
      return;
    }

    try {
      setSaving(true);
      const res = await saveDoctorSignature(dataUri);
      const nextUser: UserProfile =
        res.user || {
          ...(currentUser || (getStoredUser() as UserProfile)),
          signature_data: res.signature_data || dataUri,
        };
      onSignatureSaved?.(nextUser);
      setNotice({ type: 'success', text: 'Doctor digital signature saved to PostgreSQL for all clinic PDFs.' });
      window.setTimeout(() => onClose(), 550);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.message || 'Failed to save doctor signature.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Manage Doctor Digital Signature"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-w-xl w-full rounded-2xl bg-[#0b1324] border border-teal-500/35 shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="px-5 py-4 bg-slate-950/90 border-b border-white/10 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm sm:text-base font-bold text-white flex items-center space-x-2">
              <PenTool className="w-4 h-4 text-teal-400" />
              <span>Doctor Digital Signature &amp; Stamp</span>
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Embedded directly above the signature line &amp; verification seal on Page 2 of signed clinic PDFs.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Signature Modal"
            className="p-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-slate-400 hover:text-white transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {currentUser?.signature_data && (
            <div className="p-3 rounded-xl bg-slate-950/80 border border-emerald-500/30 flex items-center justify-between gap-3">
              <div className="text-xs space-y-0.5">
                <span className="text-[11px] font-semibold text-emerald-300 flex items-center space-x-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Currently Active Signature</span>
                </span>
                <p className="text-[11px] text-slate-400">Used on verified Page 2 clinic PDF reports</p>
              </div>
              <div className="bg-white rounded-lg px-3 py-1.5 border border-slate-200 shrink-0">
                <img
                  src={currentUser.signature_data}
                  alt="Current Saved Signature"
                  className="h-9 max-w-[160px] object-contain"
                />
              </div>
            </div>
          )}

          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'draw' as SignatureTab, label: 'Draw Signature', Icon: PenTool },
              { id: 'type' as SignatureTab, label: 'Type Signature', Icon: Type },
              { id: 'upload' as SignatureTab, label: 'Upload Stamp', Icon: Upload },
            ].map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setActiveTab(id);
                  setNotice(null);
                }}
                className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center justify-center space-x-1.5 transition ${
                  activeTab === id
                    ? 'bg-teal-500/20 border-teal-400 text-teal-200'
                    : 'bg-slate-950 border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {/* Tab Body */}
          {activeTab === 'draw' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Sign with mouse, trackpad, stylus, or touchscreen inside the white paper pad:</span>
                <button
                  type="button"
                  onClick={handleClearPad}
                  className="inline-flex items-center space-x-1 text-slate-300 hover:text-white font-semibold"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              </div>
              <div className="rounded-xl bg-white border-2 border-dashed border-slate-300 overflow-hidden shadow-inner relative">
                <canvas
                  ref={canvasRef}
                  width={520}
                  height={170}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className="w-full h-44 touch-none cursor-crosshair block"
                />
                {!hasDrawnInk && (
                  <span className="pointer-events-none absolute inset-x-0 bottom-3 text-center text-[11px] text-slate-400">
                    Sign above line — exported as crisp transparent PNG
                  </span>
                )}
              </div>
            </div>
          )}

          {activeTab === 'type' && (
            <div className="space-y-3">
              <div>
                <label htmlFor="typed-sig-name" className="block text-[11px] font-medium text-slate-300 mb-1">
                  Clinician Name for Script Signature
                </label>
                <input
                  id="typed-sig-name"
                  type="text"
                  value={typedName}
                  onChange={(e) => setTypedName(e.target.value)}
                  placeholder="Dr. Rajesh Verma, MD"
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-teal-400 text-xs sm:text-sm text-white focus:outline-none"
                />
              </div>
              <div className="p-4 rounded-xl bg-white border border-slate-200 flex items-center justify-center min-h-[112px]">
                {typedPreviewUrl ? (
                  <img
                    src={typedPreviewUrl}
                    alt="Calligraphic signature preview"
                    className="max-h-20 object-contain"
                  />
                ) : (
                  <span className="text-xs text-slate-400">Enter name to preview signature</span>
                )}
              </div>
            </div>
          )}

          {activeTab === 'upload' && (
            <div className="space-y-3">
              <input
                ref={uploadInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUploadImage(f);
                }}
              />
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className="w-full py-6 px-4 rounded-xl border-2 border-dashed border-sky-500/35 hover:border-sky-400 bg-slate-950/70 hover:bg-slate-900 text-center space-y-1.5 transition"
              >
                <Upload className="w-6 h-6 text-sky-400 mx-auto" />
                <p className="text-xs font-semibold text-white">Choose Signature Photo or Clinic Stamp</p>
                <p className="text-[11px] text-slate-400">
                  White paper backgrounds are automatically removed into transparent PNG
                </p>
              </button>
              {uploadedPreviewUrl && (
                <div className="p-4 rounded-xl bg-white border border-slate-200 flex items-center justify-center min-h-[100px]">
                  <img
                    src={uploadedPreviewUrl}
                    alt="Uploaded signature preview"
                    className="max-h-24 object-contain"
                  />
                </div>
              )}
            </div>
          )}

          {notice && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-center space-x-2 ${
                notice.type === 'success'
                  ? 'bg-emerald-950/60 border-emerald-500/45 text-emerald-200'
                  : 'bg-rose-950/60 border-rose-500/45 text-rose-200'
              }`}
            >
              {notice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span>{notice.text}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/10">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs font-semibold text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-5 py-2 rounded-xl bg-gradient-to-r from-teal-400 to-sky-400 hover:from-teal-300 hover:to-sky-300 text-slate-950 text-xs font-bold inline-flex items-center space-x-1.5 shadow-lg transition disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>{saving ? 'Saving...' : 'Save Signature'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

