import React from 'react';
import {
  Eye,
  Stethoscope,
  UserCheck,
  Home,
  LogOut,
  LogIn,
  User as UserIcon,
  CalendarClock,
} from 'lucide-react';
import { UserProfile } from '../types';

export type NavigationTab =
  | 'info'
  | 'home'
  | 'intake'
  | 'review'
  | 'followups'
  | 'doctor-portal'
  | 'studio';
export type DoctorSectionTab = 'queue';

interface HeaderProps {
  activeTab: NavigationTab;
  onTabChange: (tab: NavigationTab) => void;
  currentUser?: UserProfile | null;
  doctorPendingCount?: number | null;
  onOpenAuth?: () => void;
  onLogout?: () => void;
}

const CLINIC_NAV_ITEMS: { id: NavigationTab; label: string; title: string }[] = [
  {
    id: 'intake',
    label: 'Reception / Technician Desk',
    title: 'Patient Lookup, Registration & Dual OD/OS Scan Upload',
  },
  {
    id: 'review',
    label: 'Doctor Cabin Dashboard',
    title: 'Priority Live Patient Queue, Sync Viewer & Clinical Sign-Off',
  },
  {
    id: 'followups',
    label: 'Follow-Up Reminder List',
    title: 'Scheduled 3m / 6m / Overdue Patient Follow-Ups & Call Tracking',
  },
];

const PUBLIC_NAV_ITEMS: { id: NavigationTab; label: string; title: string }[] = [
  { id: 'info', label: 'Info', title: 'Interactive 3D Eye & Clinical Guide' },
  { id: 'home', label: 'Home', title: 'NETRA X Retina Clinic Overview' },
];

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  onTabChange,
  currentUser,
  doctorPendingCount,
  onOpenAuth,
  onLogout,
}) => {
  const isDoctor = ['doctor', 'clinician', 'admin'].includes((currentUser?.role || '').toLowerCase());
  const isClinicSession = Boolean(currentUser);

  const isNavItemActive = (itemId: NavigationTab) => {
    if (itemId === 'review') {
      return activeTab === 'review' || activeTab === 'doctor-portal';
    }
    if (itemId === 'intake') {
      return activeTab === 'intake' || activeTab === 'studio';
    }
    return activeTab === itemId;
  };

  const navItems = isClinicSession ? CLINIC_NAV_ITEMS : PUBLIC_NAV_ITEMS;

  return (
    <>
      {/* Persistent Top Navigation Bar */}
      <header className="fixed top-0 left-0 right-0 z-50 bg-gradient-to-b from-[#04070d]/95 via-[#04070d]/85 to-transparent backdrop-blur-md">
        <div className="w-full max-w-[1440px] mx-auto px-3 sm:px-5 xl:px-6 py-2.5 flex items-center justify-between gap-2 xl:gap-3">
          {/* Left: NETRA X Brand */}
          <button
            type="button"
            onClick={() => onTabChange('info')}
            className="text-left shrink-0 bg-transparent border-0 p-0 cursor-pointer select-none group"
            title="NETRA X Retina Clinic"
          >
            <div className="font-heading font-bold text-base xl:text-lg tracking-[0.18em] xl:tracking-[0.22em] text-[#eaf3ff] leading-tight">
              NETRA<span className="text-[#35b6ff] drop-shadow-[0_0_16px_#35b6ff]">X</span>
            </div>
            <small className="block text-[9.5px] xl:text-[10px] font-sans tracking-[0.08em] text-[#9ab0c9] mt-0.5 font-medium whitespace-nowrap">
              {isClinicSession ? 'Retina Clinic Diagnostic Suite' : 'Explore. Learn. See Better.'}
            </small>
          </button>

          {/* Center: Clean 3-Tab Clinical Navigation Bar (or Info/Home when signed out) */}
          <nav
            aria-label="Primary Navigation"
            className="hidden lg:flex items-center gap-1 p-1 rounded-full border border-[rgba(70,170,255,0.32)] bg-[rgba(8,18,34,0.88)] backdrop-blur-md shadow-[0_0_24px_rgba(4,7,13,0.65)] whitespace-nowrap"
          >
            {navItems.map((item) => {
              const active = isNavItemActive(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onTabChange(item.id)}
                  title={item.title}
                  className={`px-3 xl:px-4 py-1.5 rounded-full text-xs xl:text-[12.5px] transition-all duration-200 whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                    active
                      ? 'bg-[#35b6ff] text-[#03121f] font-bold shadow-[0_0_16px_rgba(53,182,255,0.45)]'
                      : 'text-[#9ab0c9] hover:text-[#eaf3ff] hover:bg-white/10 font-medium'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.id === 'review' && typeof doctorPendingCount === 'number' && doctorPendingCount > 0 && (
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-bold ${
                        active ? 'bg-[#03121f]/20 text-[#03121f]' : 'bg-amber-500/20 text-amber-300 border border-amber-400/40'
                      }`}
                    >
                      {doctorPendingCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right: Clinic Role Pill & Auth Controls */}
          <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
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
                    <span>Technician</span>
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
                title="Clinic Sign In"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Clinic Login</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Floating Bottom Dock (Screen < 1024px) */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-3 inset-x-3 z-50 bg-[#081222]/95 backdrop-blur-xl border border-[rgba(70,170,255,0.35)] rounded-2xl shadow-[0_4px_30px_rgba(0,0,0,0.8)] p-1.5 flex items-center justify-around overflow-x-auto gap-1 text-[10.5px] font-semibold text-[#9ab0c9] whitespace-nowrap"
      >
        {isClinicSession ? (
          <>
            <button
              type="button"
              onClick={() => onTabChange('intake')}
              className={`flex flex-col items-center py-1.5 px-3 rounded-xl transition-all shrink-0 ${
                isNavItemActive('intake') ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
              }`}
            >
              <UserCheck className="w-4 h-4 mb-0.5" />
              <span>Reception</span>
            </button>
            <button
              type="button"
              onClick={() => onTabChange('review')}
              className={`flex flex-col items-center py-1.5 px-3 rounded-xl transition-all shrink-0 ${
                isNavItemActive('review') ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
              }`}
            >
              <Stethoscope className="w-4 h-4 mb-0.5" />
              <span>Doctor Cabin</span>
            </button>
            <button
              type="button"
              onClick={() => onTabChange('followups')}
              className={`flex flex-col items-center py-1.5 px-3 rounded-xl transition-all shrink-0 ${
                isNavItemActive('followups') ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
              }`}
            >
              <CalendarClock className="w-4 h-4 mb-0.5" />
              <span>Follow-Ups</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onTabChange('info')}
              className={`flex flex-col items-center py-1.5 px-3 rounded-xl transition-all shrink-0 ${
                activeTab === 'info' ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
              }`}
            >
              <Eye className="w-4 h-4 mb-0.5" />
              <span>Info</span>
            </button>
            <button
              type="button"
              onClick={() => onTabChange('home')}
              className={`flex flex-col items-center py-1.5 px-3 rounded-xl transition-all shrink-0 ${
                activeTab === 'home' ? 'text-[#35b6ff] font-bold bg-[#35b6ff]/15' : 'hover:text-white'
              }`}
            >
              <Home className="w-4 h-4 mb-0.5" />
              <span>Home</span>
            </button>
          </>
        )}
      </nav>
    </>
  );
};
