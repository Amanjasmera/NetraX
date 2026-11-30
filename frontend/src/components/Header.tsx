import React, { useEffect, useState } from 'react';
import {
  Eye,
  Activity,
  Stethoscope,
  Sparkles,
  UserCheck,
  Home,
  LogOut,
  LogIn,
  User as UserIcon,
  Camera,
} from 'lucide-react';
import { UserProfile } from '../types';

export type NavigationTab =
  | 'info'
  | 'home'
  | 'demo'
  | 'intake'
  | 'studio'
  | 'review'
  | 'doctor-portal'
  | 'machine-capture';
export type DoctorSectionTab = 'queue' | 'machine-capture';

interface HeaderProps {
  activeTab: NavigationTab;
  onTabChange: (tab: NavigationTab) => void;
  currentUser?: UserProfile | null;
  doctorTab?: DoctorSectionTab;
  onDoctorTabChange?: (section: DoctorSectionTab) => void;
  doctorPendingCount?: number | null;
  onOpenAuth?: () => void;
  onLogout?: () => void;
}

const NAV_ITEMS: { id: NavigationTab; label: string; title: string }[] = [
  { id: 'info', label: 'Info', title: 'Interactive 3D Eye & Clinical Guide' },
  { id: 'home', label: 'Home', title: 'Return to NETRA X Home' },
  { id: 'demo', label: 'Demo Mode', title: 'Explore Benchmark Samples' },
  { id: 'intake', label: 'Patient Intake', title: 'Register Patient Demographics & Symptoms' },
  { id: 'studio', label: 'Eye Scan', title: 'Upload Retinal Image & Run AI Scan' },
  { id: 'review', label: 'Doctor Review', title: 'Clinician Review Queue & Sign-Offs' },
];

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onTabChange,
  currentUser,
  doctorTab = 'queue',
  onOpenAuth,
  onLogout,
}) => {
  const isDoctor = ['doctor', 'clinician', 'admin'].includes((currentUser?.role || '').toLowerCase());
  const isRegularUser = Boolean(currentUser && !isDoctor);
  const [liveCount, setLiveCount] = useState(1327);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setLiveCount((prev) => prev + 1 + Math.floor(Math.random() * 2));
    }, 3500);
    return () => window.clearInterval(timer);
  }, []);

  const isNavItemActive = (itemId: NavigationTab) => {
    if (itemId === 'machine-capture') {
      return (
        activeTab === 'machine-capture' ||
        (activeTab === 'doctor-portal' && doctorTab === 'machine-capture')
      );
    }
    if (itemId === 'review') {
      if (activeTab === 'review') return true;
      if (activeTab === 'doctor-portal') return doctorTab !== 'machine-capture';
      return false;
    }
    return activeTab === itemId;
  };

  const visibleNavItems = isDoctor
    ? [
        ...NAV_ITEMS,
        {
          id: 'machine-capture' as NavigationTab,
          label: 'Machine Capture',
          title: 'Direct Fundus Camera & Live Machine Capture Studio',
        },
      ]
    : NAV_ITEMS;

  return (
    <>
      {/* Single Persistent Top Navigation Bar across every view */}
      <header className="fixed top-0 left-0 right-0 z-50 bg-gradient-to-b from-[#04070d]/95 via-[#04070d]/85 to-transparent backdrop-blur-md">
        <div className="w-full max-w-[1440px] mx-auto px-3 sm:px-5 xl:px-6 py-2.5 flex items-center justify-between gap-2 xl:gap-3">
          {/* Left: NETRA X Brand & Tagline */}
          <button
            type="button"
            onClick={() => onTabChange('info')}
            className="text-left shrink-0 bg-transparent border-0 p-0 cursor-pointer select-none group"
            title="NETRA X • Explore. Learn. See Better."
          >
            <div className="font-heading font-bold text-base xl:text-lg tracking-[0.18em] xl:tracking-[0.22em] text-[#eaf3ff] leading-tight">
              NETRA<span className="text-[#35b6ff] drop-shadow-[0_0_16px_#35b6ff]">X</span>
            </div>
            <small className="block text-[9.5px] xl:text-[10px] font-sans tracking-[0.08em] text-[#9ab0c9] mt-0.5 font-medium whitespace-nowrap">
              Explore. Learn. See Better.
            </small>
          </button>

          {/* Center: Unified Navigation Pill Bar (adds Machine Capture strictly for Doctors) */}
          <nav
            aria-label="Primary Navigation"
            className="hidden lg:flex items-center gap-0.5 p-1 rounded-full border border-[rgba(70,170,255,0.32)] bg-[rgba(8,18,34,0.88)] backdrop-blur-md shadow-[0_0_24px_rgba(4,7,13,0.65)] whitespace-nowrap"
          >
            {visibleNavItems.map((item) => {
              const active = isNavItemActive(item.id);
              const displayLabel =
                item.id === 'review' && isRegularUser ? 'My Screenings' : item.label;
              const displayTitle =
                item.id === 'review' && isRegularUser
                  ? 'View Your Submitted Eye Scans & Doctor Updates'
                  : item.title;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  title={displayTitle}
                  className={`px-2 xl:px-3 py-1.5 rounded-full text-[11px] xl:text-[12px] transition-all duration-200 whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#35b6ff] text-[#03121f] font-bold shadow-[0_0_16px_rgba(53,182,255,0.45)]'
                      : 'text-[#9ab0c9] hover:text-[#eaf3ff] hover:bg-white/10 font-medium'
                  }`}
                >
                  {displayLabel}
                </button>
              );
            })}
          </nav>

          {/* Right: Live Status Counter (2xl+) + User/Doctor Profile & Auth Controls */}
          <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
            <div className="hidden 2xl:flex items-center gap-1.5 text-[11px] text-[#9ab0c9] px-2.5 py-1 rounded-full border border-[rgba(70,170,255,0.2)] bg-[rgba(8,18,34,0.75)]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#3dff9a] shadow-[0_0_8px_#3dff9a] animate-pulse shrink-0" />
              <span>Live screenings today</span>
              <b className="text-[#eaf3ff] font-bold tabular-nums">
                {liveCount.toLocaleString('en-US')}
              </b>
            </div>

            {currentUser ? (
              <div className="flex items-center gap-1.5 bg-[rgba(8,18,34,0.92)] border border-[rgba(70,170,255,0.32)] rounded-full py-1 pl-1.5 pr-2 shadow-lg shrink-0">
                {isDoctor ? (
                  <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 shrink-0">
                    <Stethoscope className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span>Doctor</span>
                  </span>
                ) : (
                  <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-sky-500/20 text-sky-300 border border-sky-400/40 shrink-0">
                    <UserIcon className="w-3 h-3 text-sky-400 shrink-0" />
                    <span>User</span>
                  </span>
                )}

                <span className="text-[11.5px] xl:text-xs font-semibold text-white hidden sm:inline whitespace-nowrap sm:max-w-[220px] xl:max-w-[260px] truncate">
                  {currentUser.full_name}
                </span>

                <button
                  type="button"
                  onClick={onLogout}
                  className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold text-rose-300 hover:text-white bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/30 transition-colors shrink-0"
                  title="Logout / Sign Out"
                >
                  <LogOut className="w-3 h-3 shrink-0" />
                  <span className="hidden sm:inline">Logout</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gradient-to-r from-[#38bdf8] to-[#06b6d4] hover:from-[#7dd3fc] hover:to-[#22d3ee] text-[#04070d] text-xs font-extrabold transition-all shadow-[0_0_16px_rgba(56,189,248,0.35)] active:scale-95 shrink-0"
                title="Sign In or Register for NETRA X"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Login / Sign Up</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Floating Bottom Dock (Screen < 1024px) */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-3 inset-x-3 z-50 bg-[#081222]/95 backdrop-blur-xl border border-[rgba(70,170,255,0.35)] rounded-2xl shadow-[0_4px_30px_rgba(0,0,0,0.8)] p-1.5 flex items-center justify-around overflow-x-auto gap-0.5 text-[10px] font-semibold text-[#9ab0c9] whitespace-nowrap"
      >
        <button
          type="button"
          onClick={() => onTabChange('info')}
          className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
            activeTab === 'info' ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
          }`}
        >
          <Eye className="w-4 h-4 mb-0.5" />
          <span>Info</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('home')}
          className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
            activeTab === 'home' ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
          }`}
        >
          <Home className="w-4 h-4 mb-0.5" />
          <span>Home</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('demo')}
          className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
            activeTab === 'demo' ? 'text-amber-400 font-bold bg-amber-400/15' : 'hover:text-white'
          }`}
        >
          <Sparkles className="w-4 h-4 mb-0.5" />
          <span>Demo</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('intake')}
          className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
            activeTab === 'intake' ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
          }`}
        >
          <UserCheck className="w-4 h-4 mb-0.5" />
          <span>Intake</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('studio')}
          className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
            activeTab === 'studio' ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
          }`}
        >
          <Activity className="w-4 h-4 mb-0.5" />
          <span>Scan</span>
        </button>
        <button
          type="button"
          onClick={() => onTabChange('review')}
          className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
            isNavItemActive('review') ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
          }`}
        >
          <Stethoscope className="w-4 h-4 mb-0.5" />
          <span>{isRegularUser ? 'My Scans' : 'Review'}</span>
        </button>
        {isDoctor && (
          <button
            type="button"
            onClick={() => onTabChange('machine-capture')}
            className={`flex flex-col items-center py-1.5 px-2 rounded-xl transition-all shrink-0 ${
              isNavItemActive('machine-capture')
                ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15'
                : 'hover:text-white'
            }`}
          >
            <Camera className="w-4 h-4 mb-0.5" />
            <span>Capture</span>
          </button>
        )}
      </nav>
    </>
  );
};
