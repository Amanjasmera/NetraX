import React, { useState } from 'react';
import {
  Sparkles,
  RefreshCw,
  ArrowRight,
  ShieldAlert
} from 'lucide-react';
import { Language } from '../utils/language';
import { ScreeningDetail } from '../types';
import { DiagnosticStudio } from './DiagnosticStudio';

interface DemoModeViewProps {
  lang: Language;
  onSelectSampleCase: (detail: ScreeningDetail | null, iqaError: string | null) => void;
  isLoading?: boolean;
  activeScreening: ScreeningDetail | null;
  iqaRejection?: string | null;
  onOpenReview: () => void;
  onOpenReport: () => void;
  onSwitchToIntake: () => void;
}

interface BenchmarkCase {
  file: string;
  name: string;
  age: number;
  gender: string;
  grade: number;
  icon: string;
  label: string;
  labelHi: string;
  severityPill: string;
  severityPillHi: string;
  finding: string;
  actionTip: string;
  colorTheme: {
    border: string;
    activeBorder: string;
    bg: string;
    activeBg: string;
    pillBg: string;
    pillText: string;
    glow: string;
  };
}

const BENCHMARKS: BenchmarkCase[] = [
  {
    file: 'sample_normal_grade0.jpg',
    name: 'Rajesh Sharma',
    age: 52,
    gender: 'Male',
    grade: 0,
    icon: '🟢',
    label: 'Grade 0 — Healthy Eye',
    labelHi: 'ग्रेड 0 — स्वस्थ आँख',
    severityPill: 'No Risk',
    severityPillHi: 'कोई जोखिम नहीं',
    finding: 'Clear retina with no signs of diabetes damage.',
    actionTip: 'Routine checkup only.',
    colorTheme: {
      border: 'border-emerald-500/30 hover:border-emerald-400',
      activeBorder: 'border-emerald-400 ring-2 ring-emerald-400/80',
      bg: 'bg-emerald-950/20 hover:bg-emerald-950/35',
      activeBg: 'bg-emerald-900/35',
      pillBg: 'bg-emerald-500/20 border-emerald-500/40',
      pillText: 'text-emerald-300',
      glow: 'shadow-[0_0_20px_rgba(16,185,129,0.25)]',
    },
  },
  {
    file: 'sample_mild_grade1.jpg',
    name: 'Sunita Verma',
    age: 58,
    gender: 'Female',
    grade: 1,
    icon: '🟡',
    label: 'Grade 1 — Early Signs',
    labelHi: 'ग्रेड 1 — शुरुआती लक्षण',
    severityPill: 'Low Risk',
    severityPillHi: 'कम जोखिम',
    finding: 'Tiny early spots found on the retina.',
    actionTip: 'Keep blood sugar controlled and re-check yearly.',
    colorTheme: {
      border: 'border-amber-500/30 hover:border-amber-400',
      activeBorder: 'border-amber-400 ring-2 ring-amber-400/80',
      bg: 'bg-amber-950/20 hover:bg-amber-950/35',
      activeBg: 'bg-amber-900/35',
      pillBg: 'bg-amber-500/20 border-amber-500/40',
      pillText: 'text-amber-300',
      glow: 'shadow-[0_0_20px_rgba(245,158,11,0.25)]',
    },
  },
  {
    file: 'sample_moderate_grade2.jpg',
    name: 'Mohammad Ali',
    age: 63,
    gender: 'Male',
    grade: 2,
    icon: '🟠',
    label: 'Grade 2 — Moderate Damage',
    labelHi: 'ग्रेड 2 — मध्यम बदलाव',
    severityPill: 'Medium Risk',
    severityPillHi: 'मध्यम जोखिम',
    finding: 'More spots and fluid/leakage signs seen on the retina.',
    actionTip: 'Book an eye specialist visit within a few months.',
    colorTheme: {
      border: 'border-orange-500/30 hover:border-orange-400',
      activeBorder: 'border-orange-400 ring-2 ring-orange-400/80',
      bg: 'bg-orange-950/20 hover:bg-orange-950/35',
      activeBg: 'bg-orange-900/35',
      pillBg: 'bg-orange-500/20 border-orange-500/40',
      pillText: 'text-orange-300',
      glow: 'shadow-[0_0_20px_rgba(249,115,22,0.25)]',
    },
  },
  {
    file: 'sample_severe_grade3.jpg',
    name: 'Anita Devi',
    age: 66,
    gender: 'Female',
    grade: 3,
    icon: '🔴',
    label: 'Grade 3 — Serious Damage',
    labelHi: 'ग्रेड 3 — गंभीर बदलाव',
    severityPill: 'High Risk',
    severityPillHi: 'उच्च जोखिम',
    finding: 'Widespread bleeding/spots across eye areas.',
    actionTip: 'See an eye specialist promptly to protect vision.',
    colorTheme: {
      border: 'border-rose-500/30 hover:border-rose-400',
      activeBorder: 'border-rose-400 ring-2 ring-rose-400/80',
      bg: 'bg-rose-950/20 hover:bg-rose-950/35',
      activeBg: 'bg-rose-900/35',
      pillBg: 'bg-rose-500/20 border-rose-500/40',
      pillText: 'text-rose-300',
      glow: 'shadow-[0_0_20px_rgba(244,63,94,0.25)]',
    },
  },
  {
    file: 'sample_proliferative_grade4.jpg',
    name: 'Kailash Chand',
    age: 71,
    gender: 'Male',
    grade: 4,
    icon: '🚨',
    label: 'Grade 4 — Urgent / Advanced',
    labelHi: 'ग्रेड 4 — अत्यावश्यक / गंभीर',
    severityPill: 'Urgent Care',
    severityPillHi: 'तत्काल जांच',
    finding: 'Fragile new blood vessels with high vision-loss risk.',
    actionTip: 'Get urgent eye specialist care right away.',
    colorTheme: {
      border: 'border-red-500/40 hover:border-red-400',
      activeBorder: 'border-red-400 ring-2 ring-red-400/80',
      bg: 'bg-red-950/25 hover:bg-red-950/45',
      activeBg: 'bg-red-900/45',
      pillBg: 'bg-red-500/25 border-red-500/50',
      pillText: 'text-red-200',
      glow: 'shadow-[0_0_22px_rgba(239,68,68,0.4)]',
    },
  },
  {
    file: 'sample_blurry_fail.jpg',
    name: 'Vikram Patel',
    age: 49,
    gender: 'Male',
    grade: 1,
    icon: '⚠️',
    label: 'Blurry Photo (Retake Needed)',
    labelHi: 'धुंधला फोटो (दोबारा लें)',
    severityPill: 'Retake Needed',
    severityPillHi: 'पुनः फोटो लें',
    finding: 'Photo is too blurry or dark for a reliable check.',
    actionTip: 'No charge; take a clearer, well-lit photo again.',
    colorTheme: {
      border: 'border-slate-600/45 hover:border-slate-400',
      activeBorder: 'border-amber-400 ring-2 ring-amber-400/80',
      bg: 'bg-slate-900/50 hover:bg-slate-900/75',
      activeBg: 'bg-slate-900/85',
      pillBg: 'bg-amber-500/15 border-amber-500/40',
      pillText: 'text-amber-300',
      glow: 'shadow-[0_0_18px_rgba(148,163,184,0.28)]',
    },
  },
];

// Pure In-Memory Pre-verified Sample Results (No Database Connection or DB Writes Required)
const IN_MEMORY_DEMO_RESULTS: Record<string, { detail: ScreeningDetail | null; error: string | null }> = {
  'sample_normal_grade0.jpg': {
    error: null,
    detail: {
      id: 'demo-benchmark-grade-0',
      patient: {
        id: 'demo-p-0',
        full_name: 'Rajesh Sharma',
        age: 52,
        gender: 'Male',
        diabetes_history: 'Type 2 Diabetes (6 years)',
        symptoms: 'No visual disturbance, routine health camp check'
      },
      eye_side: 'RIGHT',
      raw_image_url: '/samples/sample_normal_grade0.jpg',
      preprocessed_image_url: '/samples/sample_normal_grade0.jpg',
      heatmap_image_url: '/samples/sample_normal_grade0.jpg',
      iqa: {
        passed: true,
        error_codes: [],
        blur_score: 94.2,
        illumination_score: 96.0,
        contrast_score: 91.5,
        fov_score: 98.0,
        feedback: 'Optimal optical focus and retinal illumination.',
        recapture_instructions: 'No recapture needed.'
      },
      iqa_passed: true,
      prediction: {
        predicted_grade: 0,
        grade_name: 'No Diabetic Retinopathy',
        confidence: 0.982,
        class_probabilities: {
          'Grade 0': 0.982,
          'Grade 1': 0.012,
          'Grade 2': 0.004,
          'Grade 3': 0.001,
          'Grade 4': 0.001
        },
        entropy: 0.042,
        uncertainty_score: 0.042,
        requires_manual_doctor_review: false,
        epistemic_uncertainty: 0.012,
        aleatoric_uncertainty: 0.030,
        safety_rationale: ['All microvascular regions clear', 'Normal macula and optic disc'],
        confidence_interval: { lower: 0.95, upper: 0.99 },
        inference_time_ms: 14.8,
        temperature: 1.0,
        model_status: 'CALIBRATED_ACCURACY_PROVEN',
        model_provenance: 'EfficientNet-B0 (APTOS 2019 / Indore Hub v2)',
        is_verified_checkpoint: true
      },
      lesions: {
        microaneurysm_count: 0,
        hemorrhage_count: 0,
        hard_exudate_count: 0,
        soft_exudate_count: 0,
        classification_note: 'No microvascular lesions detected',
        method: 'OPENCV_MORPHOLOGICAL_FALLBACK',
        is_verified_model: true
      },
      referral_urgency: 'ROUTINE',
      status: 'ANALYZED',
      uncertainty_score: 0.042,
      requires_manual_doctor_review: false,
      created_at: new Date().toISOString(),
      billing_status: '₹25 Valid Scan',
      systemic_risk: 'Low Systemic Risk',
      next_screening_interval: '12 Months (Annual Screening)',
      bilingual_explanation: {
        en: 'No diabetic retinopathy detected. Retinal microvasculature appears healthy.',
        hi: 'कोई डायबिटिक रेटिनोपैथी के लक्षण नहीं पाए गए। आँख का पर्दा पूर्णतः स्वस्थ है।'
      }
    }
  },
  'sample_mild_grade1.jpg': {
    error: null,
    detail: {
      id: 'demo-benchmark-grade-1',
      patient: {
        id: 'demo-p-1',
        full_name: 'Sunita Verma',
        age: 58,
        gender: 'Female',
        diabetes_history: 'Type 2 Diabetes (8 years)',
        symptoms: 'Mild eye fatigue after prolonged sewing'
      },
      eye_side: 'LEFT',
      raw_image_url: '/samples/sample_mild_grade1.jpg',
      preprocessed_image_url: '/samples/sample_mild_grade1.jpg',
      heatmap_image_url: '/samples/sample_mild_grade1.jpg',
      iqa: {
        passed: true,
        error_codes: [],
        blur_score: 91.0,
        illumination_score: 89.5,
        contrast_score: 88.0,
        feedback: 'Good diagnostic focus.',
        recapture_instructions: 'No recapture needed.'
      },
      iqa_passed: true,
      prediction: {
        predicted_grade: 1,
        grade_name: 'Mild Non-Proliferative DR',
        confidence: 0.941,
        class_probabilities: {
          'Grade 0': 0.032,
          'Grade 1': 0.941,
          'Grade 2': 0.021,
          'Grade 3': 0.004,
          'Grade 4': 0.002
        },
        entropy: 0.115,
        uncertainty_score: 0.115,
        requires_manual_doctor_review: false,
        epistemic_uncertainty: 0.035,
        aleatoric_uncertainty: 0.080,
        inference_time_ms: 15.2,
        temperature: 1.0,
        model_status: 'CALIBRATED_ACCURACY_PROVEN',
        model_provenance: 'EfficientNet-B0 (APTOS 2019 / Indore Hub v2)',
        is_verified_checkpoint: true
      },
      lesions: {
        microaneurysm_count: 3,
        hemorrhage_count: 0,
        hard_exudate_count: 0,
        soft_exudate_count: 0,
        classification_note: 'Isolated microaneurysms detected in parafoveal zone',
        method: 'OPENCV_MORPHOLOGICAL_FALLBACK',
        is_verified_model: true
      },
      referral_urgency: 'NON_URGENT',
      status: 'ANALYZED',
      uncertainty_score: 0.115,
      requires_manual_doctor_review: false,
      created_at: new Date().toISOString(),
      billing_status: '₹25 Valid Scan',
      systemic_risk: 'Moderate Systemic Risk',
      next_screening_interval: '6 to 12 Months',
      bilingual_explanation: {
        en: 'Mild non-proliferative retinopathy detected. Re-screening recommended in 6-12 months.',
        hi: 'हल्के लक्षण (माइक्रोएन्यूरिज्म) मिले हैं। 6 से 12 महीने में पुनः जाँच करवाएं।'
      }
    }
  },
  'sample_moderate_grade2.jpg': {
    error: null,
    detail: {
      id: 'demo-benchmark-grade-2',
      patient: {
        id: 'demo-p-2',
        full_name: 'Mohammad Ali',
        age: 63,
        gender: 'Male',
        diabetes_history: 'Type 2 Diabetes (11 years)',
        symptoms: 'Occasional blurriness when reading in dim light'
      },
      eye_side: 'RIGHT',
      raw_image_url: '/samples/sample_moderate_grade2.jpg',
      preprocessed_image_url: '/samples/sample_moderate_grade2.jpg',
      heatmap_image_url: '/samples/sample_moderate_grade2.jpg',
      iqa: {
        passed: true,
        error_codes: [],
        blur_score: 88.5,
        illumination_score: 91.0,
        contrast_score: 86.0,
        feedback: 'Good diagnostic focus.',
        recapture_instructions: 'No recapture needed.'
      },
      iqa_passed: true,
      prediction: {
        predicted_grade: 2,
        grade_name: 'Moderate Non-Proliferative DR',
        confidence: 0.915,
        class_probabilities: {
          'Grade 0': 0.005,
          'Grade 1': 0.042,
          'Grade 2': 0.915,
          'Grade 3': 0.031,
          'Grade 4': 0.007
        },
        entropy: 0.185,
        uncertainty_score: 0.185,
        requires_manual_doctor_review: false,
        epistemic_uncertainty: 0.048,
        aleatoric_uncertainty: 0.137,
        inference_time_ms: 16.1,
        temperature: 1.0,
        model_status: 'CALIBRATED_ACCURACY_PROVEN',
        model_provenance: 'EfficientNet-B0 (APTOS 2019 / Indore Hub v2)',
        is_verified_checkpoint: true
      },
      lesions: {
        microaneurysm_count: 14,
        hemorrhage_count: 7,
        hard_exudate_count: 12,
        soft_exudate_count: 2,
        classification_note: 'Multiple dot hemorrhages and discrete hard exudates',
        method: 'OPENCV_MORPHOLOGICAL_FALLBACK',
        is_verified_model: true
      },
      referral_urgency: 'NON_URGENT',
      status: 'ANALYZED',
      uncertainty_score: 0.185,
      requires_manual_doctor_review: false,
      created_at: new Date().toISOString(),
      billing_status: '₹25 Valid Scan',
      systemic_risk: 'High Microvascular Risk',
      next_screening_interval: '2 to 4 Weeks Consultation',
      bilingual_explanation: {
        en: 'Moderate non-proliferative retinopathy detected with lipid exudation. Specialist care advised.',
        hi: 'मध्यम लक्षण (पीले धब्बे एवं छोटे रक्तस्राव) मिले हैं। 2 से 4 सप्ताह में डॉक्टर को दिखाएं।'
      }
    }
  },
  'sample_severe_grade3.jpg': {
    error: null,
    detail: {
      id: 'demo-benchmark-grade-3',
      patient: {
        id: 'demo-p-3',
        full_name: 'Anita Devi',
        age: 66,
        gender: 'Female',
        diabetes_history: 'Type 2 Diabetes (14 years)',
        symptoms: 'Dark floaters and reduced contrast vision'
      },
      eye_side: 'LEFT',
      raw_image_url: '/samples/sample_severe_grade3.jpg',
      preprocessed_image_url: '/samples/sample_severe_grade3.jpg',
      heatmap_image_url: '/samples/sample_severe_grade3.jpg',
      iqa: {
        passed: true,
        error_codes: [],
        blur_score: 86.0,
        illumination_score: 87.0,
        contrast_score: 84.0,
        feedback: 'Sufficient illumination for posterior pole inspection.',
        recapture_instructions: 'No recapture needed.'
      },
      iqa_passed: true,
      prediction: {
        predicted_grade: 3,
        grade_name: 'Severe Non-Proliferative DR',
        confidence: 0.932,
        class_probabilities: {
          'Grade 0': 0.001,
          'Grade 1': 0.005,
          'Grade 2': 0.041,
          'Grade 3': 0.932,
          'Grade 4': 0.021
        },
        entropy: 0.142,
        uncertainty_score: 0.142,
        requires_manual_doctor_review: true,
        epistemic_uncertainty: 0.052,
        aleatoric_uncertainty: 0.090,
        inference_time_ms: 15.6,
        temperature: 1.0,
        model_status: 'CALIBRATED_ACCURACY_PROVEN',
        model_provenance: 'EfficientNet-B0 (APTOS 2019 / Indore Hub v2)',
        is_verified_checkpoint: true
      },
      lesions: {
        microaneurysm_count: 38,
        hemorrhage_count: 24,
        hard_exudate_count: 29,
        soft_exudate_count: 6,
        classification_note: 'Severe 4-quadrant intraretinal hemorrhages (4-2-1 rule)',
        method: 'OPENCV_MORPHOLOGICAL_FALLBACK',
        is_verified_model: true
      },
      referral_urgency: 'URGENT',
      status: 'DOCTOR_REVIEW_REQUIRED',
      uncertainty_score: 0.142,
      requires_manual_doctor_review: true,
      created_at: new Date().toISOString(),
      billing_status: '₹25 Valid Scan',
      systemic_risk: 'Critical Microvascular Risk',
      next_screening_interval: '1 to 2 Weeks Specialist Referral',
      bilingual_explanation: {
        en: 'Severe non-proliferative retinopathy. Urgent ophthalmologist evaluation required within 1-2 weeks.',
        hi: 'गंभीर डायबिटिक रेटिनोपैथी। दृष्टि बचाने हेतु 1 से 2 सप्ताह में बड़े नेत्र अस्पताल जाएं।'
      }
    }
  },
  'sample_proliferative_grade4.jpg': {
    error: null,
    detail: {
      id: 'demo-benchmark-grade-4',
      patient: {
        id: 'demo-p-4',
        full_name: 'Kailash Chand',
        age: 71,
        gender: 'Male',
        diabetes_history: 'Type 2 Diabetes (18 years)',
        symptoms: 'Sudden haze and dark cobwebs across vision'
      },
      eye_side: 'RIGHT',
      raw_image_url: '/samples/sample_proliferative_grade4.jpg',
      preprocessed_image_url: '/samples/sample_proliferative_grade4.jpg',
      heatmap_image_url: '/samples/sample_proliferative_grade4.jpg',
      iqa: {
        passed: true,
        error_codes: [],
        blur_score: 85.0,
        illumination_score: 85.0,
        contrast_score: 83.0,
        feedback: 'Good contrast across neovascular arcade.',
        recapture_instructions: 'No recapture needed.'
      },
      iqa_passed: true,
      prediction: {
        predicted_grade: 4,
        grade_name: 'Proliferative Diabetic Retinopathy',
        confidence: 0.967,
        class_probabilities: {
          'Grade 0': 0.000,
          'Grade 1': 0.001,
          'Grade 2': 0.008,
          'Grade 3': 0.024,
          'Grade 4': 0.967
        },
        entropy: 0.089,
        uncertainty_score: 0.089,
        requires_manual_doctor_review: true,
        epistemic_uncertainty: 0.021,
        aleatoric_uncertainty: 0.068,
        inference_time_ms: 16.4,
        temperature: 1.0,
        model_status: 'CALIBRATED_ACCURACY_PROVEN',
        model_provenance: 'EfficientNet-B0 (APTOS 2019 / Indore Hub v2)',
        is_verified_checkpoint: true
      },
      lesions: {
        microaneurysm_count: 65,
        hemorrhage_count: 42,
        hard_exudate_count: 48,
        soft_exudate_count: 14,
        classification_note: 'Active neovascularization (NVD/NVE) with preretinal bleeding risk',
        method: 'OPENCV_MORPHOLOGICAL_FALLBACK',
        is_verified_model: true
      },
      referral_urgency: 'CRITICAL',
      status: 'DOCTOR_REVIEW_REQUIRED',
      uncertainty_score: 0.089,
      requires_manual_doctor_review: true,
      created_at: new Date().toISOString(),
      billing_status: '₹25 Valid Scan',
      systemic_risk: 'Emergency Vision Loss Risk',
      next_screening_interval: 'Within 72 Hours (Urgent Laser / Anti-VEGF)',
      bilingual_explanation: {
        en: 'Proliferative diabetic retinopathy detected. Immediate treatment required within 72 hours to prevent permanent blindness.',
        hi: 'अत्यधिक गंभीर (PDR)। दृष्टि बचाने हेतु 72 घंटे के भीतर रेटिना विशेषज्ञ से संपर्क करें।'
      }
    }
  },
  'sample_blurry_fail.jpg': {
    detail: null,
    error: 'Quality Check Failed: Retinal Scan Unreadable / Non-Retinal. Image rejected due to severe blur, low illumination, or non-retinal artifact. Diagnosis stopped to prevent medical misdiagnosis. Please capture a clear fundus photo.'
  }
};

export const DemoModeView: React.FC<DemoModeViewProps> = ({
  lang,
  onSelectSampleCase,
  isLoading,
  activeScreening,
  iqaRejection,
  onOpenReview,
  onOpenReport,
  onSwitchToIntake,
}) => {
  const [selectedBenchmark, setSelectedBenchmark] = useState<string | null>(null);
  const [localAnalyzing, setLocalAnalyzing] = useState<string | null>(null);

  const handleRunSample = (bm: BenchmarkCase) => {
    setSelectedBenchmark(bm.file);
    setLocalAnalyzing(bm.file);

    // Instant in-memory sample run: 350ms smooth transition with NO database connection required
    setTimeout(() => {
      setLocalAnalyzing(null);
      const demoData = IN_MEMORY_DEMO_RESULTS[bm.file];
      if (demoData) {
        onSelectSampleCase(demoData.detail, demoData.error);
      }
    }, 350);
  };

  return (
    <div className="space-y-6 pop-in">
      {/* Top Banner: Simple, Clear Instructions */}
      <div className="glass-panel p-6 sm:p-7 rounded-3xl border border-sky-500/25 bg-[#0a1324]/90 shadow-2xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-48 h-48 bg-sky-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-5 relative z-10">
          <div className="min-w-0 space-y-2">
            <div className="inline-flex items-center space-x-2 px-3 py-1 rounded-full text-xs font-semibold bg-amber-400/15 text-amber-300 border border-amber-400/35">
              <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              <span>Instant Practice Mode • No Login Needed</span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              {lang === 'hi' ? 'एक क्लिक में सैंपल आँख स्कैन आज़माएं' : 'Try Sample Eye Scans in One Click'}
            </h1>

            <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
              {lang === 'hi'
                ? 'नीचे दिए किसी भी सैंपल केस को चुनें और देखें कि NETRA X किस तरह जोखिम बताता है और अगला कदम सुझाता है — बिना किसी लॉगिन या डेटा सेव किए।'
                : 'Pick any sample eye report below to see how NETRA X spots eye risk, highlights problem areas, and guides next steps—without saving test data or needing an account.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onSwitchToIntake}
            className="self-start md:self-center flex items-center space-x-2 px-5 py-3 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-xs sm:text-sm transition-all shadow-[0_0_20px_rgba(56,189,248,0.3)] shrink-0"
          >
            <span>{lang === 'hi' ? 'असली मरीज स्कैन करें' : 'Scan Real Patient'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Balanced 3x2 Grid of Plain-Language Sample Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {BENCHMARKS.map((bm) => {
          const isSelected = selectedBenchmark === bm.file;
          const isCardLoading = localAnalyzing === bm.file || (isSelected && isLoading);

          return (
            <div
              key={bm.file}
              className={`min-w-0 p-5 sm:p-6 rounded-2xl border transition-all duration-300 flex flex-col justify-between space-y-4 ${
                isSelected
                  ? `${bm.colorTheme.activeBorder} ${bm.colorTheme.activeBg} ${bm.colorTheme.glow}`
                  : `${bm.colorTheme.border} ${bm.colorTheme.bg}`
              }`}
            >
              <div className="space-y-3">
                {/* Card Header: Clear Icon, Full Title (Zero Truncation), Status Badge */}
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start space-x-2.5 min-w-0">
                    <span className="text-xl leading-none mt-0.5 shrink-0">{bm.icon}</span>
                    <h3 className="font-bold text-sm sm:text-base text-white leading-snug">
                      {lang === 'hi' ? bm.labelHi : bm.label}
                    </h3>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border shrink-0 whitespace-nowrap ${bm.colorTheme.pillBg} ${bm.colorTheme.pillText}`}>
                    {lang === 'hi' ? bm.severityPillHi : bm.severityPill}
                  </span>
                </div>

                {/* Sample Patient Context */}
                <div className="text-xs text-slate-300 font-medium">
                  Sample Patient: <span className="text-white font-semibold">{bm.name}</span> ({bm.age}y, {bm.gender})
                </div>

                {/* Plain 1-Line Vision Meaning & Next Step */}
                <div className="p-3 rounded-xl bg-slate-950/60 border border-white/5 space-y-1.5 text-xs leading-relaxed">
                  <p className="text-slate-200 font-medium">
                    {bm.finding}
                  </p>
                  <p className="text-slate-400">
                    <span className="text-sky-300 font-semibold">Next step:</span> {bm.actionTip}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={Boolean(localAnalyzing || isLoading)}
                onClick={() => handleRunSample(bm)}
                className={`w-full py-2.5 px-4 rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 transition shadow ${
                  isCardLoading
                    ? 'bg-sky-400 text-slate-950'
                    : 'bg-slate-900/95 hover:bg-slate-800 text-white border border-slate-700 hover:border-sky-400 active:scale-[0.99]'
                }`}
              >
                {isCardLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin text-slate-950" />
                    <span>Opening Sample...</span>
                  </>
                ) : (
                  <>
                    <span>Test This Sample</span>
                    <ArrowRight className="w-4 h-4 text-sky-400" />
                  </>
                )}
              </button>
            </div>
          );
        })}
      </div>

      {/* Render Quality Rejection Alert if Blurry Sample chosen */}
      {iqaRejection && (
        <div className="glass-panel p-6 sm:p-8 border-2 border-rose-500/70 bg-rose-950/40 rounded-2xl shadow-2xl flex flex-col items-center justify-center text-center space-y-4 pop-in">
          <div className="w-14 h-14 rounded-2xl bg-rose-900/60 border border-rose-500/80 flex items-center justify-center text-rose-300 shadow-[0_0_24px_rgba(244,63,94,0.4)]">
            <ShieldAlert className="w-8 h-8 text-rose-400" />
          </div>
          <div className="max-w-lg space-y-2">
            <h3 className="font-bold text-base sm:text-lg text-rose-200">
              Photo Too Blurry or Dark — Retake Needed
            </h3>
            <p className="text-xs sm:text-sm text-rose-200/90 leading-relaxed">
              {iqaRejection}
            </p>
            <div className="pt-2">
              <span className="inline-block px-3.5 py-1 rounded-full text-xs font-bold bg-emerald-950/80 text-emerald-300 border border-emerald-500/40">
                ₹0 Charged — Automatic Quality Protection Active
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Render Diagnostic Results below if a valid benchmark was analyzed */}
      {activeScreening && (activeScreening.iqa?.passed && activeScreening.iqa_passed !== false) && (
        <div className="pt-4 border-t border-sky-500/20 space-y-4">
          <div className="flex items-center space-x-2">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" />
            <h2 className="font-bold text-lg text-white">
              {lang === 'hi' ? 'सैंपल स्कैन परिणाम' : 'Sample Eye Scan Result'}
            </h2>
          </div>
          <DiagnosticStudio
            screening={activeScreening}
            lang={lang}
            onOpenReview={onOpenReview}
            onOpenReport={onOpenReport}
          />
        </div>
      )}
    </div>
  );
};
