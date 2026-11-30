import React, { useState } from 'react';
import {
  Eye,
  Activity,
  Stethoscope,
  Sparkles,
  UserCheck,
  ShieldCheck,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  User as UserIcon,
  LogIn,
  Scan,
} from 'lucide-react';
import { UserProfile } from '../types';

interface HomeViewProps {
  currentUser?: UserProfile | null;
  onNavigateTab: (tab: 'info' | 'demo' | 'intake' | 'studio' | 'review' | 'doctor-portal') => void;
  onOpenAuthWithRole: (role: 'user' | 'doctor') => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  currentUser,
  onNavigateTab,
  onOpenAuthWithRole,
}) => {
  const isDoctor = currentUser?.role?.toLowerCase() === 'doctor';
  const [activeHotspot, setActiveHotspot] = useState<'disc' | 'vessels' | 'macula' | null>(null);

  return (
    <div className="w-full space-y-12 sm:space-y-16 py-2 sm:py-4 animate-fade-in">
      {/* =========================================================================
          SECTION 1: HOSPITAL-GRADE CLINICAL HERO (Fits cleanly above the fold)
          ========================================================================= */}
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0a1324] via-[#0d172a] to-[#08101f] border border-sky-500/20 p-6 sm:p-8 lg:p-10 shadow-2xl">
        {/* Subtle clinical background accents */}
        <div className="absolute -top-12 right-1/4 w-80 h-80 bg-sky-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-12 left-8 w-72 h-72 bg-teal-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center relative z-10">
          {/* Left Column: Clear Clinical Copy & Action Buttons */}
          <div className="lg:col-span-7 min-w-0 space-y-5 text-left">
            <div className="inline-flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-sky-500/10 border border-sky-500/30 text-sky-300 text-xs font-semibold shadow-sm">
              <Sparkles className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>AI-Powered Eye Screening for Diabetic Retinopathy</span>
            </div>

            <h1 className="text-3xl sm:text-4xl lg:text-[44px] font-bold text-white tracking-tight leading-[1.14]">
              Early Eye Screening.{' '}
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-sky-400 via-cyan-300 to-teal-300">
                Sight Saved.
              </span>
            </h1>

            <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-xl">
              Upload a simple retinal photo to get an instant 5-stage risk score, highlighted problem areas, and fast review from a certified eye specialist.
            </p>

            {/* Clear Key Highlights */}
            <div className="flex flex-wrap gap-2.5 pt-0.5">
              <span className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-sky-950/60 text-sky-200 border border-sky-500/30 flex items-center space-x-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
                <span>5-Stage Risk Grade</span>
              </span>
              <span className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-cyan-950/60 text-cyan-200 border border-cyan-500/30 flex items-center space-x-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 shrink-0" />
                <span>Highlighted Retina Areas</span>
              </span>
              <span className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-teal-950/60 text-teal-200 border border-teal-500/30 flex items-center space-x-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-teal-400 shrink-0" />
                <span>Doctor-Verified Report</span>
              </span>
            </div>

            {/* Primary & Secondary Action Buttons */}
            <div className="pt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigateTab('demo')}
                className="px-6 py-3 rounded-2xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-sm transition-all shadow-[0_0_22px_rgba(251,191,36,0.35)] hover:shadow-[0_0_28px_rgba(251,191,36,0.55)] active:scale-95 flex items-center space-x-2"
              >
                <Sparkles className="w-4 h-4 text-slate-950 shrink-0" />
                <span>Try Instant Demo (No Login)</span>
                <ArrowRight className="w-4 h-4 text-slate-950 shrink-0" />
              </button>

              <button
                type="button"
                onClick={() => onNavigateTab('info')}
                className="px-5 py-3 rounded-2xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-sky-200 hover:text-white font-bold text-sm transition-all flex items-center space-x-2"
                title="Explore Interactive 3D Eye Guide"
              >
                <Eye className="w-4 h-4 text-[#35b6ff] shrink-0" />
                <span>Explore Interactive 3D Eye</span>
              </button>

              {currentUser && (
                <button
                  type="button"
                  onClick={() => onNavigateTab(isDoctor ? 'review' : 'intake')}
                  className="px-5 py-3 rounded-2xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-white font-semibold text-sm transition-all flex items-center space-x-1.5"
                >
                  <span>Go to {isDoctor ? 'Doctor Portal' : 'Patient Intake'}</span>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              )}
            </div>
          </div>

          {/* Right Column: Interactive Retinal Graphic (Contained inside card) */}
          <div className="lg:col-span-5 min-w-0 flex flex-col items-center justify-center">
            <div className="relative w-60 h-60 sm:w-72 sm:h-72 max-w-full rounded-full p-2 bg-gradient-to-tr from-sky-500/20 via-cyan-500/10 to-teal-500/20 border border-sky-500/30 shadow-[0_0_40px_rgba(56,189,248,0.2)] flex items-center justify-center">
              {/* Outer Radar Ring */}
              <div className="absolute inset-0 rounded-full border border-dashed border-sky-400/40 animate-[spin_20s_linear_infinite]" />
              {/* Concentric Rings */}
              <div className="absolute inset-4 rounded-full border border-sky-500/20 animate-pulse" />
              <div className="absolute inset-8 rounded-full border border-cyan-500/20" />

              {/* Retinal Fundus Core Display */}
              <div className="relative w-44 h-44 sm:w-56 sm:h-56 rounded-full overflow-hidden bg-gradient-to-br from-[#4a0808] via-[#781717] to-[#1a0202] shadow-inner flex items-center justify-center border-2 border-amber-500/30">
                <svg className="absolute inset-0 w-full h-full opacity-70 pointer-events-none" viewBox="0 0 200 200">
                  <circle cx="100" cy="100" r="95" fill="none" stroke="rgba(255,100,50,0.15)" strokeWidth="1" />
                  <path d="M65,95 Q80,70 120,50 T180,40" fill="none" stroke="#e11d48" strokeWidth="2.5" strokeLinecap="round" />
                  <path d="M65,95 Q90,90 140,90 T185,95" fill="none" stroke="#be123c" strokeWidth="2.2" strokeLinecap="round" />
                  <path d="M65,95 Q80,120 125,145 T175,165" fill="none" stroke="#e11d48" strokeWidth="2.4" strokeLinecap="round" />
                  <path d="M65,95 Q50,70 30,55 T15,45" fill="none" stroke="#be123c" strokeWidth="1.8" strokeLinecap="round" />
                  <path d="M65,95 Q50,115 35,140 T20,160" fill="none" stroke="#e11d48" strokeWidth="1.8" strokeLinecap="round" />
                  <path d="M110,55 Q130,40 150,35" fill="none" stroke="#fda4af" strokeWidth="1" strokeDasharray="3 2" />
                  <path d="M120,140 Q145,150 160,160" fill="none" stroke="#fda4af" strokeWidth="1" strokeDasharray="3 2" />
                </svg>

                {/* Scanning Line */}
                <div className="absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_15px_#22d3ee] animate-[bounce_3s_ease-in-out_infinite] opacity-80 pointer-events-none" />

                {/* Hotspot 1: Optic Nerve Disc */}
                <button
                  type="button"
                  onMouseEnter={() => setActiveHotspot('disc')}
                  onMouseLeave={() => setActiveHotspot(null)}
                  onClick={() => setActiveHotspot(activeHotspot === 'disc' ? null : 'disc')}
                  className="absolute top-[42%] left-[28%] w-8 h-8 rounded-full bg-amber-200/90 shadow-[0_0_18px_#fde047] border border-amber-300 flex items-center justify-center transition-transform hover:scale-125 focus:outline-none"
                  title="Optic Nerve Disc"
                >
                  <span className="w-2.5 h-2.5 rounded-full bg-amber-600 animate-ping" />
                </button>

                {/* Hotspot 2: Blood Vessels */}
                <button
                  type="button"
                  onMouseEnter={() => setActiveHotspot('vessels')}
                  onMouseLeave={() => setActiveHotspot(null)}
                  onClick={() => setActiveHotspot(activeHotspot === 'vessels' ? null : 'vessels')}
                  className="absolute top-[26%] right-[32%] w-5 h-5 rounded-full bg-rose-500/85 shadow-[0_0_12px_#f43f5e] border border-rose-300 flex items-center justify-center transition-transform hover:scale-125 focus:outline-none"
                  title="Retinal Blood Vessels"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-white" />
                </button>

                {/* Hotspot 3: Central Vision Area */}
                <button
                  type="button"
                  onMouseEnter={() => setActiveHotspot('macula')}
                  onMouseLeave={() => setActiveHotspot(null)}
                  onClick={() => setActiveHotspot(activeHotspot === 'macula' ? null : 'macula')}
                  className="absolute top-[52%] right-[30%] w-6 h-6 rounded-full bg-amber-500/45 border border-amber-400/80 shadow-[0_0_10px_#f59e0b] flex items-center justify-center transition-transform hover:scale-125 focus:outline-none"
                  title="Central Vision Area (Macula)"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-300" />
                </button>

                {/* Crosshairs */}
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="w-20 h-20 border border-cyan-400/30 rounded-full" />
                  <div className="absolute w-full h-[1px] bg-cyan-400/20" />
                  <div className="absolute h-full w-[1px] bg-cyan-400/20" />
                </div>
              </div>

              {/* Clean Contained Telemetry Pill */}
              <div className="absolute -bottom-3 max-w-[95%] bg-slate-900/95 border border-sky-500/40 px-3 py-1.5 rounded-full shadow-lg text-[11px] font-medium text-sky-200 flex items-center space-x-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                <span className="truncate">
                  {activeHotspot === 'disc' && 'Optic Disc: Healthy nerve margin'}
                  {activeHotspot === 'vessels' && 'Blood Vessels: Checked for tiny leaks'}
                  {activeHotspot === 'macula' && 'Central Vision: Protected macula zone'}
                  {!activeHotspot && 'AI Eye Check Ready • Hover landmarks'}
                </span>
              </div>
            </div>

            <p className="text-[11px] text-slate-400 mt-5 text-center flex items-center justify-center space-x-1.5">
              <Scan className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span>Interactive retina map • Hover spots to inspect</span>
            </p>
          </div>
        </div>
      </section>

      {/* =========================================================================
          SECTION 2: CHOOSE YOUR PORTAL TO CONTINUE (2-Column Balanced Grid)
          ========================================================================= */}
      <section id="portal-selection" className="space-y-6">
        <div className="text-center space-y-1.5">
          <p className="text-xs font-bold uppercase tracking-widest text-teal-400">
            Role-Based Workspaces
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Choose Your Portal to Continue
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Card 1: Patients & Health Workers */}
          <div className="min-w-0 p-6 sm:p-8 rounded-3xl bg-gradient-to-b from-[#0F172A] to-[#0b1222] border border-sky-500/30 shadow-xl space-y-5 hover:border-sky-400/50 transition-all flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="w-11 h-11 rounded-2xl bg-sky-500/20 border border-sky-400/30 text-sky-400 flex items-center justify-center shrink-0">
                  <UserIcon className="w-5 h-5" />
                </div>
                <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-sky-500/10 text-sky-300 border border-sky-500/20">
                  Health Camp & Intake
                </span>
              </div>

              <div>
                <h3 className="text-xl font-bold text-white tracking-tight">
                  For Patients & Health Workers
                </h3>
                <p className="text-xs sm:text-sm text-slate-300 mt-2 leading-relaxed">
                  Register patients at clinics or camps, upload eye photos, view clear AI screening results, and receive doctor-verified advice.
                </p>
              </div>

              <div className="space-y-2.5 text-xs sm:text-sm text-slate-300 pt-1">
                <div className="flex items-center space-x-2.5">
                  <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Easy-to-read scan results with plain next steps</span>
                </div>
                <div className="flex items-center space-x-2.5">
                  <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>One-click request for eye specialist review</span>
                </div>
                <div className="flex items-center space-x-2.5">
                  <CheckCircle2 className="w-4 h-4 text-sky-400 shrink-0" />
                  <span>Downloadable bilingual report in English & Hindi</span>
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-white/5">
              {currentUser && !isDoctor ? (
                <button
                  type="button"
                  onClick={() => onNavigateTab('intake')}
                  className="w-full py-3.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-sm transition-all shadow-lg shadow-sky-500/20 flex items-center justify-center space-x-2"
                >
                  <UserCheck className="w-4 h-4" />
                  <span>Enter Patient Intake Workspace</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenAuthWithRole('user')}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-extrabold text-sm transition-all shadow-lg shadow-sky-500/25 flex items-center justify-center space-x-2"
                >
                  <LogIn className="w-4 h-4" />
                  <span>User Login / Register</span>
                </button>
              )}
            </div>
          </div>

          {/* Card 2: Doctors & Specialists */}
          <div className="min-w-0 p-6 sm:p-8 rounded-3xl bg-gradient-to-b from-[#0F172A] to-[#09151f] border border-teal-500/30 shadow-xl space-y-5 hover:border-teal-400/50 transition-all flex flex-col justify-between">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="w-11 h-11 rounded-2xl bg-teal-500/20 border border-teal-400/30 text-teal-400 flex items-center justify-center shrink-0">
                  <Stethoscope className="w-5 h-5" />
                </div>
                <span className="px-3 py-1 rounded-full text-[11px] font-semibold bg-teal-500/10 text-teal-300 border border-teal-500/20">
                  Clinician Portal
                </span>
              </div>

              <div>
                <h3 className="text-xl font-bold text-white tracking-tight">
                  For Doctors & Specialists
                </h3>
                <p className="text-xs sm:text-sm text-slate-300 mt-2 leading-relaxed">
                  Review incoming eye scans with zoom & pan tools, confirm or adjust AI risk grades, sign off reports, and contact patients directly.
                </p>
              </div>

              <div className="space-y-2.5 text-xs sm:text-sm text-slate-300 pt-1">
                <div className="flex items-center space-x-2.5">
                  <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
                  <span>Priority review queue with high-risk alerts</span>
                </div>
                <div className="flex items-center space-x-2.5">
                  <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
                  <span>Confirm or adjust AI grade with quick notes</span>
                </div>
                <div className="flex items-center space-x-2.5">
                  <ShieldCheck className="w-4 h-4 text-teal-400 shrink-0" />
                  <span>Connect clinic camera & contact patients via Call/WhatsApp</span>
                </div>
              </div>
            </div>

            <div className="pt-5 border-t border-white/5">
              {currentUser && isDoctor ? (
                <button
                  type="button"
                  onClick={() => onNavigateTab('review')}
                  className="w-full py-3.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-sm transition-all shadow-lg shadow-teal-500/20 flex items-center justify-center space-x-2"
                >
                  <Stethoscope className="w-4 h-4" />
                  <span>Enter Doctor Portal Workspace</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenAuthWithRole('doctor')}
                  className="w-full py-3.5 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-500 hover:from-teal-400 hover:to-emerald-400 text-slate-950 font-extrabold text-sm transition-all shadow-lg shadow-teal-500/25 flex items-center justify-center space-x-2"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Doctor Login / Register</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          SECTION 3: 3-STEP VISUAL CLINICAL PATHWAY (Simple, Jargon-Free Cards)
          ========================================================================= */}
      <section className="space-y-6">
        <div className="text-center space-y-1.5">
          <p className="text-xs font-bold uppercase tracking-widest text-sky-400">
            How NETRA X Works
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
            3-Step Visual Clinical Pathway
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* Step 1 */}
          <div className="min-w-0 p-6 rounded-3xl bg-[#0F172A]/90 border border-white/10 shadow-xl space-y-4 hover:border-sky-500/40 transition-all group">
            <div className="flex items-center justify-between">
              <div className="w-11 h-11 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-400 flex items-center justify-center group-hover:scale-105 transition-transform">
                <Eye className="w-5 h-5" />
              </div>
              <span className="font-mono text-2xl font-bold text-slate-700 group-hover:text-sky-400/50 transition-colors">
                01
              </span>
            </div>
            <div>
              <h3 className="text-base font-bold text-white mb-1.5">
                1. Scan Eye
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Take or upload a clear retinal photo. An instant quality check verifies sharpness and brightness before analysis begins.
              </p>
            </div>
            <div className="pt-2 flex items-center space-x-1.5 text-xs text-sky-400 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Automatic Blur & Lighting Check</span>
            </div>
          </div>

          {/* Step 2 */}
          <div className="min-w-0 p-6 rounded-3xl bg-[#0F172A]/90 border border-white/10 shadow-xl space-y-4 hover:border-cyan-500/40 transition-all group">
            <div className="flex items-center justify-between">
              <div className="w-11 h-11 rounded-2xl bg-cyan-500/10 border border-cyan-500/20 text-cyan-400 flex items-center justify-center group-hover:scale-105 transition-transform">
                <Activity className="w-5 h-5" />
              </div>
              <span className="font-mono text-2xl font-bold text-slate-700 group-hover:text-cyan-400/50 transition-colors">
                02
              </span>
            </div>
            <div>
              <h3 className="text-base font-bold text-white mb-1.5">
                2. AI Analysis & Heatmap
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Our AI assigns a clear 0–4 risk grade and places an easy-to-see color heatmap over any blood vessel spots or leaks.
              </p>
            </div>
            <div className="pt-2 flex items-center space-x-1.5 text-xs text-cyan-400 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>5-Stage Risk Grade & Visual Map</span>
            </div>
          </div>

          {/* Step 3 */}
          <div className="min-w-0 p-6 rounded-3xl bg-[#0F172A]/90 border border-white/10 shadow-xl space-y-4 hover:border-teal-500/40 transition-all group">
            <div className="flex items-center justify-between">
              <div className="w-11 h-11 rounded-2xl bg-teal-500/10 border border-teal-500/20 text-teal-400 flex items-center justify-center group-hover:scale-105 transition-transform">
                <Stethoscope className="w-5 h-5" />
              </div>
              <span className="font-mono text-2xl font-bold text-slate-700 group-hover:text-teal-400/50 transition-colors">
                03
              </span>
            </div>
            <div>
              <h3 className="text-base font-bold text-white mb-1.5">
                3. Doctor Review
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                An eye specialist inspects the scan, confirms or updates the risk grade, signs off the report, and shares follow-up instructions.
              </p>
            </div>
            <div className="pt-2 flex items-center space-x-1.5 text-xs text-teal-400 font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>Verified Sign-Off & Patient Follow-Up</span>
            </div>
          </div>
        </div>
      </section>

      {/* Clean Centered Bottom Note */}
      <div className="p-4 rounded-2xl bg-slate-900/60 border border-white/5 text-center text-xs text-slate-400">
        Demo Mode is 100% open and requires zero login or registration. Patient records and doctor reviews are protected by role-based access control.
      </div>
    </div>
  );
};
