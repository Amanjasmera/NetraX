import React, { useEffect, useState } from 'react';
import {
  Download,
  Stethoscope,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  Phone,
  UserCheck,
  Info,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  ChevronDown,
  Sparkles,
} from 'lucide-react';
import { RequestReviewModal } from './RequestReviewModal';
import { ScreeningDetail } from '../types';
import { Language } from '../utils/language';
import { ProbabilityChart } from './ProbabilityChart';
import { getUserRole, resolveAssetUrl, formatEyeSideLabel } from '../services/api';

interface DiagnosticStudioProps {
  screening: ScreeningDetail;
  lang: Language;
  userRole?: string;
  onOpenReview: () => void;
  onOpenReport: () => void;
  onUpdateScreening?: (updated: ScreeningDetail) => void;
  onRetakeScan?: (eyeSide?: ScreeningDetail['eye_side']) => void;
}

const STAGE_META: Record<
  number,
  {
    shortLabel: string;
    headline: string;
    summary: string;
    nextStep: string;
    badgeText: string;
    cardStyle: string;
    dotColor: string;
    barColor: string;
    pillStyle: string;
  }
> = {
  0: {
    shortLabel: 'Normal',
    headline: 'Stage 0: Healthy Retina — No Diabetic Risk',
    summary: 'No signs of diabetic eye damage were found on this photo.',
    nextStep: 'Keep blood sugar controlled and schedule a routine eye check once a year.',
    badgeText: 'No Risk',
    cardStyle: 'bg-emerald-950/45 border-emerald-500/50',
    dotColor: 'bg-emerald-400',
    barColor: 'bg-emerald-500',
    pillStyle: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  },
  1: {
    shortLabel: 'Early',
    headline: 'Stage 1: Early Signs — Low Risk',
    summary: 'A few tiny spots were detected on retinal blood vessels.',
    nextStep: 'Manage blood sugar and blood pressure carefully, and re-check in 6 to 12 months.',
    badgeText: 'Low Risk',
    cardStyle: 'bg-amber-950/40 border-amber-500/50',
    dotColor: 'bg-amber-400',
    barColor: 'bg-amber-400',
    pillStyle: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  },
  2: {
    shortLabel: 'Moderate',
    headline: 'Stage 2: Moderate Damage — Medium Risk',
    summary: 'Multiple spots or mild fluid leakage signs are visible on the retina.',
    nextStep: 'Book an eye specialist appointment within the next 2 to 4 weeks.',
    badgeText: 'Medium Risk',
    cardStyle: 'bg-orange-950/40 border-orange-500/50',
    dotColor: 'bg-orange-400',
    barColor: 'bg-orange-400',
    pillStyle: 'bg-orange-500/20 text-orange-300 border-orange-500/40',
  },
  3: {
    shortLabel: 'Serious',
    headline: 'Stage 3: Severe Risk — Needs Prompt Doctor Check',
    summary: 'Widespread bleeding or blood-vessel stress detected across eye areas.',
    nextStep: 'Visit an eye specialist within 1 to 2 weeks to protect your vision.',
    badgeText: 'High Risk',
    cardStyle: 'bg-rose-950/45 border-rose-500/55',
    dotColor: 'bg-rose-400',
    barColor: 'bg-rose-500',
    pillStyle: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  },
  4: {
    shortLabel: 'Urgent',
    headline: 'Stage 4: Urgent / Advanced — Needs Immediate Care',
    summary: 'Fragile new blood vessels or severe changes pose high vision-loss risk.',
    nextStep: 'Seek urgent evaluation from a retina specialist within 72 hours.',
    badgeText: 'Urgent Care',
    cardStyle: 'bg-red-950/50 border-red-500/60',
    dotColor: 'bg-red-400',
    barColor: 'bg-red-500',
    pillStyle: 'bg-red-500/25 text-red-200 border-red-500/50',
  },
};

type OverlayLayer = 'all' | 'gradcam' | 'spots' | 'bleeding' | 'deposits';

const LAYER_STYLE_META: Record<OverlayLayer, { activeClass: string; dotClass: string }> = {
  all: {
    activeClass: 'bg-sky-500/20 border-sky-400 text-sky-200 shadow-sm',
    dotClass: 'bg-gradient-to-r from-orange-400 via-rose-400 to-sky-400',
  },
  gradcam: {
    activeClass: 'bg-orange-500/20 border-orange-400 text-orange-200 shadow-sm',
    dotClass: 'bg-gradient-to-r from-amber-400 to-rose-500',
  },
  spots: {
    activeClass: 'bg-cyan-500/20 border-cyan-400 text-cyan-200 shadow-sm',
    dotClass: 'bg-cyan-400',
  },
  bleeding: {
    activeClass: 'bg-rose-500/20 border-rose-400 text-rose-200 shadow-sm',
    dotClass: 'bg-rose-500',
  },
  deposits: {
    activeClass: 'bg-amber-500/20 border-amber-400 text-amber-200 shadow-sm',
    dotClass: 'bg-amber-400',
  },
};

export const DiagnosticStudio: React.FC<DiagnosticStudioProps> = ({
  screening,
  lang,
  userRole,
  onOpenReview,
  onOpenReport,
  onUpdateScreening,
  onRetakeScan,
}) => {
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [screeningData, setScreeningData] = useState<ScreeningDetail>(screening);

  React.useEffect(() => {
    setScreeningData(screening);
  }, [screening]);

  const handleReviewSubmitted = (updated: ScreeningDetail) => {
    setScreeningData(updated);
    onUpdateScreening?.(updated);
  };

  const role = (userRole || getUserRole() || 'user').toLowerCase();
  const isDoctor = role === 'doctor';

  // Unified Image Viewer Controls
  const [imageViewMode, setImageViewMode] = useState<'heatmap' | 'original'>('heatmap');
  const [overlayLayer, setOverlayLayer] = useState<OverlayLayer>('all');
  const [heatmapOpacity, setHeatmapOpacity] = useState(0.65);
  const [showLesions, setShowLesions] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [filteredMasks, setFilteredMasks] = useState<{
    spots?: string;
    bleeding?: string;
    deposits?: string;
  }>({});

  const p = screeningData.patient;
  const pred = screeningData.prediction;
  const lesions = screeningData.lesions;
  const iqa = screeningData.iqa;
  const doctor = screeningData.doctor_review;

  const rawImgUrl = resolveAssetUrl(screeningData.raw_image_url);
  const prepImgUrl = resolveAssetUrl(screeningData.preprocessed_image_url);
  const gradcamImgUrl = resolveAssetUrl(pred?.gradcam_url || screeningData.heatmap_image_url);
  const lesionMaskUrl = resolveAssetUrl(lesions?.mask_url);
  const baseImageUrl = imageViewMode === 'original' ? (rawImgUrl || prepImgUrl) : (prepImgUrl || rawImgUrl);

  // Split combined RGBA lesion mask (cyan=MA, crimson=HE, yellow/amber=EX) into per-layer overlays
  useEffect(() => {
    let cancelled = false;
    if (!lesionMaskUrl) {
      setFilteredMasks({});
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (cancelled) return;
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) return;

        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = w;
        srcCanvas.height = h;
        const srcCtx = srcCanvas.getContext('2d');
        if (!srcCtx) return;
        srcCtx.drawImage(img, 0, 0, w, h);
        const srcData = srcCtx.getImageData(0, 0, w, h).data;

        const buildMask = (predicate: (r: number, g: number, b: number, a: number) => boolean) => {
          const outCanvas = document.createElement('canvas');
          outCanvas.width = w;
          outCanvas.height = h;
          const outCtx = outCanvas.getContext('2d');
          if (!outCtx) return undefined;
          const outImg = outCtx.createImageData(w, h);
          const dst = outImg.data;
          let matched = 0;

          for (let i = 0; i < srcData.length; i += 4) {
            const r = srcData[i];
            const g = srcData[i + 1];
            const b = srcData[i + 2];
            const a = srcData[i + 3];
            if (a > 20 && predicate(r, g, b, a)) {
              dst[i] = r;
              dst[i + 1] = g;
              dst[i + 2] = b;
              dst[i + 3] = a;
              matched++;
            }
          }
          if (matched === 0) return undefined;
          outCtx.putImageData(outImg, 0, 0);
          return outCanvas.toDataURL('image/png');
        };

        // Backend BGR->RGB mapping:
        // MA cyan=(0,220,255), HE crimson=(235,20,30), HardEx yellow=(255,230,0), SoftEx cream=(255,240,180)
        const spots = buildMask((r, g, b) => b > 170 && g > 150 && r < 110);
        const bleeding = buildMask((r, g, b) => r > 165 && g < 95 && b < 95);
        const deposits = buildMask((r, g, b) => r > 185 && g > 175 && b < 225 && !(r > 240 && g > 240 && b > 240));

        if (!cancelled) {
          setFilteredMasks({ spots, bleeding, deposits });
        }
      } catch {
        // Fallback cleanly if canvas pixel access is restricted
        if (!cancelled) setFilteredMasks({});
      }
    };
    img.src = lesionMaskUrl;

    return () => {
      cancelled = true;
    };
  }, [lesionMaskUrl]);

  const resolvedQualityStatus = String(
    screeningData.quality_status ||
      iqa?.status ||
      (iqa?.passed === false || screeningData.iqa_passed === false ? 'RETAKE_BLUR' : 'PASS')
  ).toUpperCase();

  const isRetakeRequired =
    resolvedQualityStatus !== 'PASS' ||
    iqa?.passed === false ||
    screeningData.iqa_passed === false;

  const resolvedQualityScore =
    typeof screeningData.quality_score === 'number'
      ? screeningData.quality_score
      : typeof iqa?.score === 'number'
      ? iqa.score
      : null;

  const RETAKE_CAUSE_META: Record<string, { label: string; guidance: string }> = {
    RETAKE_BLUR: {
      label: 'Image Blurry',
      guidance: 'Focus lock was soft or camera movement blurred retinal vessels. Clean the lens, stabilize head rest, and refocus before recapturing.',
    },
    RETAKE_DARK: {
      label: 'Too Dark / Underexposed',
      guidance: 'Insufficient fundus illumination or small pupil aperture. Dim ambient glare, allow pupil dilation/alignment, and increase flash brightness.',
    },
    RETAKE_GLARE: {
      label: 'Overexposed / Glare',
      guidance: 'Strong corneal reflection or flash washout obscured the macula. Adjust camera angle slightly and reduce illumination intensity.',
    },
  };

  // Quality Guard: hide DR grade, Grad-CAM, & clinical summary when retake is required
  if (isRetakeRequired) {
    const causeMeta = RETAKE_CAUSE_META[resolvedQualityStatus] || {
      label: 'Quality Check Failed',
      guidance: 'The captured photo did not meet diagnostic clarity standards. Please recapture a clear, centered fundus photograph.',
    };
    const scoreDisplay =
      resolvedQualityScore !== null
        ? `${resolvedQualityScore.toFixed(2)} (${Math.round(resolvedQualityScore * 100)}%)`
        : iqa?.blur_score
        ? `Sharpness ${iqa.blur_score.toFixed(1)}`
        : 'Below threshold';

    return (
      <div className="min-h-[340px] glass-panel p-6 sm:p-8 border border-amber-500/45 bg-[#0f172a]/95 rounded-2xl shadow-xl flex flex-col items-center justify-center text-center space-y-5 pop-in">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-300">
          <AlertTriangle className="w-7 h-7 text-amber-400" />
        </div>

        <div className="max-w-lg space-y-2.5">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/40 text-[11px] font-mono font-bold text-amber-300">
              {resolvedQualityStatus}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-slate-900 border border-white/10 text-[11px] font-mono text-slate-300">
              Quality Score: {scoreDisplay}
            </span>
          </div>

          <h3 className="font-bold text-base sm:text-lg text-white">
            Retake Required — {causeMeta.label}
          </h3>

          <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
            {iqa?.reason || iqa?.recapture_instructions || causeMeta.guidance}
          </p>
        </div>

        {onRetakeScan && (
          <button
            type="button"
            onClick={() => onRetakeScan(screeningData.eye_side)}
            className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs sm:text-sm transition shadow-lg shadow-sky-500/20"
          >
            <RotateCcw className="w-4 h-4 shrink-0" />
            <span>Retake Scan ({formatEyeSideLabel(screeningData.eye_side, lang)})</span>
          </button>
        )}
      </div>
    );
  }

  const aiPrimaryGrade =
    screeningData.predicted_grade ?? pred?.predicted_grade ?? 0;

  const predictionSet: number[] =
    Array.isArray(screeningData.prediction_set) && screeningData.prediction_set.length > 0
      ? screeningData.prediction_set
      : Array.isArray(pred?.prediction_set) && pred.prediction_set.length > 0
      ? pred.prediction_set
      : [aiPrimaryGrade];

  const uncertaintyScore =
    typeof screeningData.uncertainty_score === 'number'
      ? screeningData.uncertainty_score
      : typeof pred?.uncertainty_score === 'number'
      ? pred.uncertainty_score
      : pred?.entropy ?? 0;

  const needsDoctorReview = Boolean(
    screeningData.needs_doctor_review ??
      pred?.needs_doctor_review ??
      screeningData.requires_manual_doctor_review ??
      pred?.requires_manual_doctor_review ??
      predictionSet.length > 1
  );

  const clinicalSummary = screeningData.clinical_summary ?? null;
  const isHighConfidence = predictionSet.length === 1 && !needsDoctorReview;

  const currentGrade = Math.min(
    4,
    Math.max(0, doctor ? doctor.confirmed_grade : (screeningData.doctor_final_grade ?? pred?.predicted_grade ?? 0))
  );
  const stageMeta = STAGE_META[currentGrade] || STAGE_META[0];

  const isDoctorReviewed = Boolean(
    doctor ||
      screeningData.doctor_suggestion ||
      screeningData.review_status === 'REVIEWED' ||
      screeningData.review_status === 'URGENT_FOLLOWUP' ||
      screeningData.status === 'Doctor Verified'
  );
  const isReviewPending = !isDoctorReviewed && Boolean(screeningData.review_requested || screeningData.review_status === 'PENDING_REVIEW');

  const statusPill = isDoctorReviewed
    ? {
        label: 'Status: Reviewed by Doctor',
        classes: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
      }
    : isReviewPending
    ? {
        label: 'Status: Sent for Doctor Review',
        classes: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      }
    : {
        label: 'Status: Awaiting Doctor Review',
        classes: 'bg-sky-500/15 text-sky-300 border-sky-500/35',
      };

  const findingsList = [
    {
      title: 'Microaneurysms',
      subtitle: 'Tiny vessel spots',
      count: lesions?.microaneurysm_count ?? 0,
      accent: 'text-sky-300',
    },
    {
      title: 'Hemorrhages',
      subtitle: 'Small blood spots',
      count: lesions?.hemorrhage_count ?? 0,
      accent: 'text-rose-300',
    },
    {
      title: 'Hard Exudates',
      subtitle: 'Lipid deposits',
      count: lesions?.hard_exudate_count ?? 0,
      accent: 'text-amber-300',
    },
    {
      title: 'Soft Exudates',
      subtitle: 'Surface spots',
      count: lesions?.soft_exudate_count ?? 0,
      accent: 'text-yellow-200',
    },
  ];

  const maCount = lesions?.microaneurysm_count ?? 0;
  const heCount = lesions?.hemorrhage_count ?? 0;
  const exudateCount = (lesions?.hard_exudate_count ?? 0) + (lesions?.soft_exudate_count ?? 0);

  const OVERLAY_LAYERS: { id: OverlayLayer; label: string; legend: string; count?: number }[] = [
    {
      id: 'all',
      label: 'All Layers',
      legend: 'Combined view: AI thermal focus map plus all detected spot markers.',
    },
    {
      id: 'gradcam',
      label: 'Grad-CAM Heatmap',
      legend: 'Smooth thermal focus map showing where the AI looked most to decide the risk stage.',
    },
    {
      id: 'spots',
      label: 'Tiny Spots',
      legend: `Early pinpoint changes on blood vessel walls (microaneurysms). Detected: ${maCount}.`,
      count: maCount,
    },
    {
      id: 'bleeding',
      label: 'Bleeding',
      legend: `Small blood spots or leaks (hemorrhages) across the retina. Detected: ${heCount}.`,
      count: heCount,
    },
    {
      id: 'deposits',
      label: 'Deposits',
      legend: `Yellow-white lipid or surface spots (exudates) from leaking vessels. Detected: ${exudateCount}.`,
      count: exudateCount,
    },
  ];
  const activeLayerMeta = OVERLAY_LAYERS.find((l) => l.id === overlayLayer) ?? OVERLAY_LAYERS[0];

  // Determine active spot mask image and whether Grad-CAM should render
  const hasRealGradcam = Boolean(gradcamImgUrl && gradcamImgUrl !== baseImageUrl);
  const showGradcamOverlay =
    imageViewMode === 'heatmap' && (overlayLayer === 'all' || overlayLayer === 'gradcam');
  const resolvedSpotMaskUrl =
    overlayLayer === 'all'
      ? lesionMaskUrl
      : overlayLayer === 'spots'
      ? filteredMasks.spots || lesionMaskUrl
      : overlayLayer === 'bleeding'
      ? filteredMasks.bleeding || lesionMaskUrl
      : overlayLayer === 'deposits'
      ? filteredMasks.deposits || lesionMaskUrl
      : undefined;
  const showSpotOverlay =
    imageViewMode === 'heatmap' && overlayLayer !== 'gradcam' && showLesions;
  const isSpecificSpotLayer =
    overlayLayer === 'spots' || overlayLayer === 'bleeding' || overlayLayer === 'deposits';

  return (
    <div className="w-full space-y-5 pop-in">
      {/* 1. CLEAN HORIZONTAL 3-STEP STAGE PROGRESS BAR */}
      <div className="glass-panel p-4 sm:p-5 rounded-2xl border border-sky-500/20 bg-[#0a1324]/90 shadow-lg">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Step 1 */}
          <div className="flex items-center space-x-3 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
            <div className="w-7 h-7 rounded-full bg-emerald-500 text-slate-950 font-bold text-xs flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-white">1. Eye Scan Complete</div>
              <div className="text-[11px] text-emerald-300/90 truncate">AI screening finished</div>
            </div>
          </div>

          {/* Step 2 */}
          <div
            className={`flex items-center space-x-3 p-3 rounded-xl border ${
              isDoctorReviewed
                ? 'bg-emerald-500/10 border-emerald-500/30'
                : isReviewPending
                ? 'bg-amber-500/10 border-amber-500/35'
                : 'bg-slate-900/70 border-sky-500/30'
            }`}
          >
            <div
              className={`w-7 h-7 rounded-full font-bold text-xs flex items-center justify-center shrink-0 ${
                isDoctorReviewed
                  ? 'bg-emerald-500 text-slate-950'
                  : isReviewPending
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-sky-500/20 text-sky-300 border border-sky-400/50'
              }`}
            >
              {isDoctorReviewed ? <CheckCircle2 className="w-4 h-4" /> : '2'}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-white">2. Doctor Review</div>
              <div
                className={`text-[11px] truncate ${
                  isDoctorReviewed ? 'text-emerald-300' : isReviewPending ? 'text-amber-300' : 'text-sky-300'
                }`}
              >
                {isDoctorReviewed
                  ? 'Approved by specialist'
                  : isReviewPending
                  ? 'Sent • Pending specialist'
                  : 'Ready to send for review'}
              </div>
            </div>
          </div>

          {/* Step 3 */}
          <div
            className={`flex items-center space-x-3 p-3 rounded-xl border ${
              isDoctorReviewed
                ? 'bg-emerald-500/10 border-emerald-500/30'
                : 'bg-slate-900/50 border-white/10'
            }`}
          >
            <div
              className={`w-7 h-7 rounded-full font-bold text-xs flex items-center justify-center shrink-0 ${
                isDoctorReviewed
                  ? 'bg-emerald-500 text-slate-950'
                  : 'bg-slate-800 text-slate-400 border border-slate-700'
              }`}
            >
              {isDoctorReviewed ? <CheckCircle2 className="w-4 h-4" /> : '3'}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-white">3. Final Doctor-Verified Report</div>
              <div className={`text-[11px] truncate ${isDoctorReviewed ? 'text-emerald-300' : 'text-slate-400'}`}>
                {isDoctorReviewed ? 'Verified report ready' : 'Unlocks after doctor sign-off'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 2. PATIENT SUMMARY HEADER & ACTIONS */}
      <div className="glass-panel p-5 rounded-2xl border border-sky-500/20 bg-[#0a1324]/90 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center flex-wrap gap-2">
            <h1 className="font-bold text-lg sm:text-xl text-white tracking-tight">
              {p.full_name}
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-900 text-slate-300 border border-white/10">
              {p.age} yrs • {p.gender}
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30">
              {formatEyeSideLabel(screeningData.eye_side, lang)}
            </span>
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${statusPill.classes}`}>
              {statusPill.label}
            </span>
          </div>
          <p className="text-xs text-slate-400 truncate">
            Scan ID: <span className="font-mono text-slate-300">{screeningData.id.slice(0, 14)}</span> • {p.diabetes_history}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {isDoctor ? (
            <button
              type="button"
              onClick={onOpenReview}
              className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs sm:text-sm font-bold transition-all shadow-sm"
            >
              <Stethoscope className="w-4 h-4 shrink-0" />
              <span>{doctor ? 'Update Doctor Review' : 'Review & Sign Off'}</span>
            </button>
          ) : (
            !isDoctorReviewed && (
              <button
                type="button"
                onClick={() => setIsReviewModalOpen(true)}
                className={`flex items-center space-x-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all ${
                  isReviewPending
                    ? 'bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-sm'
                }`}
              >
                <UserCheck className="w-4 h-4 shrink-0" />
                <span>{isReviewPending ? 'Update Review Request' : 'Send to Doctor for Review'}</span>
              </button>
            )
          )}

          <button
            type="button"
            onClick={onOpenReport}
            className="flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs sm:text-sm font-bold transition-all shadow-sm"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>Download PDF Report</span>
          </button>
        </div>
      </div>

      {/* 3. BALANCED 2-COLUMN RESULT WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (6 cols): Retinal Image Viewer + Controls */}
        <div className="lg:col-span-6 min-w-0 glass-panel p-5 rounded-2xl border border-sky-500/20 bg-[#0a1324]/90 shadow-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <Eye className="w-4 h-4 text-sky-400 shrink-0" />
              <h2 className="font-bold text-sm sm:text-base text-white">Retinal Image View</h2>
            </div>

            {/* Simple View Mode Toggle */}
            <div className="inline-flex p-1 rounded-xl bg-slate-950 border border-white/10">
              <button
                type="button"
                onClick={() => setImageViewMode('original')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                  imageViewMode === 'original'
                    ? 'bg-sky-500 text-slate-950 font-bold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Original Photo
              </button>
              <button
                type="button"
                onClick={() => setImageViewMode('heatmap')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center space-x-1.5 ${
                  imageViewMode === 'heatmap'
                    ? 'bg-gradient-to-r from-amber-500 to-rose-500 text-white font-bold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>AI Highlighted Areas</span>
              </button>
            </div>
          </div>

          {/* Layer Selector Chips — only visible in AI Highlighted mode */}
          {imageViewMode === 'heatmap' && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap gap-2">
                {OVERLAY_LAYERS.map((layer) => {
                  const isActive = overlayLayer === layer.id;
                  const meta = LAYER_STYLE_META[layer.id];
                  return (
                    <button
                      key={layer.id}
                      type="button"
                      onClick={() => setOverlayLayer(layer.id)}
                      className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${
                        isActive
                          ? meta.activeClass
                          : 'bg-slate-900/80 border-white/10 text-slate-400 hover:text-white hover:border-white/25'
                      }`}
                    >
                      <span className={`w-2 h-2 rounded-full shrink-0 ${meta.dotClass}`} />
                      <span>{layer.label}</span>
                      {typeof layer.count === 'number' && (
                        <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-black/30 text-[10px] font-mono tabular-nums">
                          {layer.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Active Layer Legend */}
              <p className="text-xs text-slate-300 bg-slate-950/70 px-3 py-2 rounded-xl border border-white/5 flex items-start space-x-2 leading-relaxed">
                <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  <span className="text-sky-300 font-semibold">{activeLayerMeta.label}: </span>
                  {activeLayerMeta.legend}
                </span>
              </p>
            </div>
          )}

          {/* Retinal Image Canvas */}
          <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-white/10 flex items-center justify-center p-3 h-[340px] sm:h-[400px]">
            <div
              className="relative inline-flex items-center justify-center max-w-full max-h-full transition-transform duration-150"
              style={{ transform: `scale(${zoom})` }}
            >
              <img
                src={baseImageUrl}
                alt="Retinal Scan"
                className="max-h-[370px] w-auto max-w-full object-contain rounded-xl select-none block"
              />

              {/* Grad-CAM overlay — shown in 'All Layers' and 'Grad-CAM Heatmap' */}
              {showGradcamOverlay && hasRealGradcam && (
                <img
                  src={gradcamImgUrl}
                  alt="AI Highlighted Regions"
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none mix-blend-screen rounded-xl transition-opacity duration-150"
                  style={{ opacity: heatmapOpacity }}
                />
              )}

              {/* Thermal spotlight fallback for Demo Mode scans without separate Grad-CAM bitmap */}
              {showGradcamOverlay && !hasRealGradcam && currentGrade > 0 && (
                <div
                  className="absolute inset-0 pointer-events-none mix-blend-screen rounded-xl transition-opacity duration-150"
                  style={{
                    opacity: heatmapOpacity * 0.85,
                    background:
                      'radial-gradient(circle at 52% 48%, rgba(255,90,31,0.58) 0%, rgba(245,158,11,0.34) 32%, rgba(56,189,248,0.12) 60%, transparent 78%)',
                  }}
                />
              )}

              {/* Lesion mask overlay — full combined mask for 'all', color-filtered mask for 'spots'/'bleeding'/'deposits' */}
              {showSpotOverlay &&
                (() => {
                  const layerHasNone = isSpecificSpotLayer && (activeLayerMeta.count ?? 0) === 0;
                  if (layerHasNone) return null;
                  const maskSrc =
                    overlayLayer === 'all'
                      ? lesionMaskUrl
                      : resolvedSpotMaskUrl;
                  if (maskSrc) {
                    return (
                      <img
                        src={maskSrc}
                        alt={`${activeLayerMeta.label} Overlay`}
                        className="absolute inset-0 w-full h-full object-contain pointer-events-none rounded-xl transition-opacity duration-150"
                        style={{ opacity: isSpecificSpotLayer ? Math.max(0.35, heatmapOpacity) : 0.88 }}
                      />
                    );
                  }
                  // Clean color-tinted zone overlay for in-memory Demo scans with detected counts > 0
                  if (isSpecificSpotLayer && (activeLayerMeta.count ?? 0) > 0) {
                    const spotTintGradient =
                      overlayLayer === 'spots'
                        ? 'radial-gradient(circle at 44% 46%, rgba(34,211,238,0.45) 0%, rgba(56,189,248,0.18) 38%, transparent 72%)'
                        : overlayLayer === 'bleeding'
                        ? 'radial-gradient(circle at 56% 52%, rgba(244,63,94,0.5) 0%, rgba(225,29,72,0.2) 40%, transparent 74%)'
                        : 'radial-gradient(circle at 48% 44%, rgba(251,191,36,0.48) 0%, rgba(245,158,11,0.18) 38%, transparent 72%)';
                    return (
                      <div
                        className="absolute inset-0 pointer-events-none mix-blend-screen rounded-xl transition-opacity duration-150"
                        style={{
                          opacity: Math.max(0.35, heatmapOpacity) * 0.85,
                          background: spotTintGradient,
                        }}
                      />
                    );
                  }
                  return null;
                })()}
            </div>

            {/* Subtle top-left status pill inside canvas for specific layers */}
            {imageViewMode === 'heatmap' && isSpecificSpotLayer && (
              <div className="absolute top-3 left-3 px-2.5 py-1 rounded-full bg-slate-950/85 border border-white/10 text-[11px] font-semibold text-slate-200 backdrop-blur-sm pointer-events-none">
                {activeLayerMeta.label}:{' '}
                <span className="font-mono font-bold text-white">{activeLayerMeta.count ?? 0}</span>{' '}
                {showLesions ? 'detected' : '(markers hidden)'}
              </div>
            )}
          </div>

          {/* Clean Viewer Controls Row: Opacity + Lesion Toggle + Zoom */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs">
            <div className="flex items-center space-x-3 flex-1 min-w-[180px]">
              {imageViewMode === 'heatmap' && (
                <>
                  <label htmlFor="heatmap-opacity" className="text-slate-300 font-medium whitespace-nowrap">
                    Highlight Opacity
                  </label>
                  <input
                    id="heatmap-opacity"
                    type="range"
                    min={0.15}
                    max={1}
                    step={0.05}
                    value={heatmapOpacity}
                    onChange={(e) => setHeatmapOpacity(parseFloat(e.target.value))}
                    className="w-28 accent-sky-400 cursor-pointer"
                  />
                  <span className="text-slate-400 font-mono text-[11px] w-9">
                    {Math.round(heatmapOpacity * 100)}%
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center space-x-1.5">
              {imageViewMode === 'heatmap' && overlayLayer !== 'gradcam' && (
                <button
                  type="button"
                  onClick={() => setShowLesions((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold transition ${
                    showLesions
                      ? 'bg-sky-500/15 border-sky-400/50 text-sky-300'
                      : 'bg-slate-900 border-white/10 text-slate-400 hover:text-white'
                  }`}
                >
                  {showLesions ? 'Spots: On' : 'Spots: Off'}
                </button>
              )}

              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(1, Number((z - 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg bg-slate-900 border border-white/10 text-slate-300 hover:text-white"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono text-slate-400 w-10 text-center">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                className="p-1.5 rounded-lg bg-slate-900 border border-white/10 text-slate-300 hover:text-white"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="p-1.5 rounded-lg bg-slate-900 border border-white/10 text-slate-300 hover:text-white"
                title="Reset Zoom"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

        </div>

        {/* RIGHT COLUMN (6 cols): Risk Summary, Findings Counts & Next Step / Doctor Review */}
        <div className="lg:col-span-6 min-w-0 space-y-5">
          {/* Card 1: Clear Risk / Stage Summary & 0-4 Stage Bar */}
          <div className={`p-5 rounded-2xl border shadow-xl space-y-4 ${stageMeta.cardStyle}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center space-x-2">
                  <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${stageMeta.dotColor}`} />
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Eye Screening Result
                  </span>
                </div>
                <h2 className="font-bold text-base sm:text-lg text-white leading-snug">
                  {stageMeta.headline}
                </h2>
                <p className="text-xs sm:text-sm text-slate-200/90 leading-relaxed">
                  {stageMeta.summary}
                </p>
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-bold border shrink-0 whitespace-nowrap ${stageMeta.pillStyle}`}>
                {stageMeta.badgeText}
              </span>
            </div>

            {/* Conformal Uncertainty Badge */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {isHighConfidence ? (
                <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>High Confidence</span>
                </span>
              ) : (
                <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Doctor Review Required — Possible Grades: [{predictionSet.join(', ')}]
                  </span>
                </span>
              )}

              <span className="text-[11px] font-mono text-slate-300 bg-slate-950/70 px-2.5 py-1 rounded-lg border border-white/10">
                Conformal Set: [{predictionSet.join(', ')}] • Uncertainty: {uncertaintyScore.toFixed(3)}
              </span>
            </div>

            {/* Clean 0-4 Stage Bar */}
            <div className="pt-2 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="font-semibold">Severity Scale (0 to 4)</span>
                <span className="font-mono font-bold text-white">Stage {currentGrade} of 4</span>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {[0, 1, 2, 3, 4].map((stageNum) => {
                  const isActive = stageNum === currentGrade;
                  const meta = STAGE_META[stageNum];
                  return (
                    <div
                      key={stageNum}
                      className={`py-2 px-1 rounded-xl border text-center transition-all ${
                        isActive
                          ? `${meta.barColor} text-slate-950 border-white font-bold shadow-md`
                          : 'bg-slate-950/70 text-slate-400 border-white/10'
                      }`}
                    >
                      <div className="text-xs font-bold leading-none">{stageNum}</div>
                      <div className={`text-[10px] mt-1 leading-none ${isActive ? 'text-slate-950 font-bold' : 'text-slate-400'}`}>
                        {meta.shortLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Compact Clinical Summary Card */}
          {clinicalSummary && (
            <div className="glass-panel p-5 rounded-2xl border border-sky-500/20 bg-[#0a1324]/90 shadow-xl space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center space-x-2">
                  <Stethoscope className="w-4 h-4 text-sky-400 shrink-0" />
                  <h3 className="font-bold text-sm text-white">Clinical Summary</h3>
                </div>
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-slate-900 text-slate-300 border border-white/10">
                  {clinicalSummary.source === 'local_llm' ? 'Local AI' : 'Clinical Protocol'}
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-950/75 border border-white/10 space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-sky-300 block">
                    Clinical Impression (Doctor)
                  </span>
                  <p className="text-slate-200 leading-relaxed">
                    {clinicalSummary.clinical_impression}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-950/75 border border-white/10 space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 block">
                    Patient Explanation
                  </span>
                  <p className="text-slate-200 leading-relaxed">
                    {clinicalSummary.patient_explanation}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-950/75 border border-white/10 space-y-1">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 block">
                    Recommended Next Step
                  </span>
                  <p className="text-slate-200 leading-relaxed">
                    {clinicalSummary.recommended_next_step}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Card 2: Simple Findings Summary (2x2 Non-Overlapping Grid) */}
          <div className="glass-panel p-5 rounded-2xl border border-sky-500/20 bg-[#0a1324]/90 shadow-xl space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-white">Detected Eye Spots Summary</h3>
              <span className="text-[11px] text-slate-400">Counts found on photo</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {findingsList.map((item) => (
                <div
                  key={item.title}
                  className="p-3.5 rounded-xl bg-slate-950/75 border border-white/10 flex items-center justify-between gap-3 min-w-0"
                >
                  <div className="min-w-0">
                    <div className="text-xs sm:text-sm font-bold text-white truncate">
                      {item.title}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                      {item.subtitle}
                    </div>
                  </div>
                  <div className={`text-xl font-extrabold font-mono tabular-nums shrink-0 ${item.accent}`}>
                    {item.count}
                  </div>
                </div>
              ))}
            </div>
          </div>


          {/* Card 3: Next Step & Doctor Review */}
          <div className="glass-panel p-5 rounded-2xl border border-sky-500/20 bg-[#0a1324]/90 shadow-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center space-x-2">
                <Clock className="w-4 h-4 text-sky-400 shrink-0" />
                <h3 className="font-bold text-sm text-white">Next Step & Doctor Review</h3>
              </div>
              {isDoctorReviewed ? (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">
                  Doctor Verified
                </span>
              ) : isReviewPending ? (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/35">
                  In Doctor Queue
                </span>
              ) : null}
            </div>

            <p className="text-xs sm:text-sm text-slate-200 leading-relaxed bg-slate-950/70 p-3.5 rounded-xl border border-white/5">
              {stageMeta.nextStep}
            </p>

            {/* Doctor Verification Advice if Reviewed */}
            {isDoctorReviewed && (
              <div className="p-4 rounded-xl bg-emerald-950/35 border border-emerald-500/40 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-bold text-emerald-300 flex items-center space-x-1.5">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Reviewed by {screeningData.reviewed_by_doctor_name || doctor?.doctor_name || 'Ophthalmologist'}</span>
                  </span>
                  <span className="font-mono text-emerald-200 font-semibold">
                    Confirmed Stage {currentGrade}
                  </span>
                </div>
                {(screeningData.doctor_suggestion || doctor?.clinical_notes) && (
                  <p className="text-slate-200 leading-relaxed">
                    {screeningData.doctor_suggestion || doctor?.clinical_notes}
                  </p>
                )}
                {screeningData.doctor_contact_info && (
                  <a
                    href={`tel:${screeningData.doctor_contact_info.replace(/[^0-9+]/g, '')}`}
                    className="inline-flex items-center space-x-1.5 text-teal-300 hover:text-teal-200 font-semibold pt-1"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>{screeningData.doctor_contact_info}</span>
                  </a>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {!isDoctorReviewed && !isDoctor && (
                <button
                  type="button"
                  onClick={() => setIsReviewModalOpen(true)}
                  className={`flex-1 min-w-[200px] py-2.5 px-4 rounded-xl font-bold text-xs sm:text-sm transition-all flex items-center justify-center space-x-2 ${
                    isReviewPending
                      ? 'bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  }`}
                >
                  <UserCheck className="w-4 h-4 shrink-0" />
                  <span>{isReviewPending ? 'Update Review Request' : 'Send to Doctor for Review'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onOpenReport}
                className="flex-1 min-w-[180px] py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/15 hover:border-sky-400/50 text-white font-bold text-xs sm:text-sm transition-all flex items-center justify-center space-x-2"
              >
                <Download className="w-4 h-4 text-sky-400 shrink-0" />
                <span>Download PDF Report</span>
              </button>
            </div>
          </div>

        </div>
      </div>

      {/* 4. OPTIONAL COLLAPSED TECHNICAL DETAILS ACCORDION */}
      <details className="glass-panel rounded-2xl border border-white/10 bg-[#0a1324]/70 overflow-hidden group">
        <summary className="px-5 py-3.5 cursor-pointer list-none flex items-center justify-between text-xs font-semibold text-slate-300 hover:text-white select-none">
          <span>Technical Details (AI Confidence Breakdown & Model Info)</span>
          <ChevronDown className="w-4 h-4 text-slate-400 group-open:rotate-180 transition-transform" />
        </summary>
        <div className="px-5 pb-5 pt-2 border-t border-white/10 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 min-w-0">
            {pred?.class_probabilities && (
              <ProbabilityChart
                lang={lang}
                probabilities={pred.class_probabilities}
                predictedGrade={pred.predicted_grade}
              />
            )}
          </div>
          <div className="lg:col-span-5 min-w-0 p-4 rounded-xl bg-slate-950/75 border border-white/10 space-y-2.5 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Model Confidence</span>
              <span className="font-mono font-bold text-sky-300">{Math.round((pred?.confidence ?? 0) * 100)}%</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Conformal Prediction Set</span>
              <span className="font-mono font-bold text-white">[{predictionSet.join(', ')}]</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Normalized Uncertainty</span>
              <span className="font-mono text-white">{uncertaintyScore.toFixed(3)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Inference Time</span>
              <span className="font-mono text-white">{pred?.inference_time_ms ?? 0} ms</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-slate-400">Backbone</span>
              <span className="font-mono text-slate-200 truncate">{pred?.model_provenance || 'EfficientNet-B0'}</span>
            </div>
            <p className="text-[11px] text-slate-400 pt-2 border-t border-white/10 leading-relaxed">
              This automated AI check supports screening decisions; final diagnosis and treatment require a licensed eye doctor.
            </p>
          </div>
        </div>
      </details>

      {/* Request Review Modal */}
      <RequestReviewModal
        screening={screeningData}
        isOpen={isReviewModalOpen}
        onClose={() => setIsReviewModalOpen(false)}
        onSuccess={handleReviewSubmitted}
      />
    </div>
  );
};
