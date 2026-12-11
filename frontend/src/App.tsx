import React, { useState, useEffect, useRef } from 'react';
import { Header, NavigationTab } from './components/Header';
import { HomeView } from './components/HomeView';
import { PatientIntake, ActivePatientState } from './components/PatientIntake';
import { DoctorPortal } from './components/DoctorPortal';
import { FollowUpList } from './components/FollowUpList';
import { ReportModal } from './components/ReportModal';
import { AuthModal } from './components/AuthModal';
import { ScreeningDetail, UserProfile } from './types';
import { getStoredUser, getCurrentUserProfile, clearAuthSession, isDoctorUser, subscribeServerStatus, warmUpClinicServer } from './services/api';
import { AlertTriangle, LogIn, Lock, Loader2 } from 'lucide-react';

const initialPatientState: ActivePatientState = {
  patientId: undefined,
  patientCode: undefined,
  visitId: undefined,
  name: '',
  age: 0,
  gender: 'Male',
  eyeSide: 'RIGHT',
  phone: '',
  email: '',
  addressOrVillage: '',
  diabetesYears: null,
  bloodSugar: '',
  bloodPressure: '',
  hasHypertension: false,
  priorEyeTreatment: '',
  historyItems: [],
  historyNote: '',
  symptomsItems: [],
  symptomsNote: '',
  combinedHistory: '',
};

const VALID_TABS: NavigationTab[] = [
  'info',
  'home',
  'intake',
  'review',
  'followups',
  'doctor-portal',
  'studio',
];

function getInitialDoctorUser(): UserProfile | null {
  const user = getStoredUser();
  if (user && isDoctorUser(user)) {
    return user;
  }
  if (user) {
    clearAuthSession();
  }
  return null;
}

const ACTIVE_PATIENT_STORAGE_KEY = 'netrax_active_patient_v1';

function readStoredActivePatient(): ActivePatientState {
  try {
    const raw = sessionStorage.getItem(ACTIVE_PATIENT_STORAGE_KEY);
    return raw ? { ...initialPatientState, ...JSON.parse(raw) } : initialPatientState;
  } catch {
    return initialPatientState;
  }
}

export default function App() {
  // Strictly Doctor-Only Authentication State
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => getInitialDoctorUser());
  const [authNoticeMessage, setAuthNoticeMessage] = useState<string | null>(null);
  const [pendingTab, setPendingTab] = useState<NavigationTab | null>(null);
  const [doctorPendingCount, setDoctorPendingCount] = useState<number | null>(null);
  const [serverStatusMessage, setServerStatusMessage] = useState<string | null>(null);
  const [clinicRefreshToken, setClinicRefreshToken] = useState<number>(0);

  useEffect(() => subscribeServerStatus(setServerStatusMessage), []);

  // Silent Render / backend DB warm-up probe on initial app mount
  useEffect(() => {
    void warmUpClinicServer();
  }, []);

  const [activeTab, setActiveTab] = useState<NavigationTab>(() => {
    const params = new URLSearchParams(window.location.search);
    const rawTab = params.get('tab');
    const tabParam = (
      rawTab === 'doctor-portal' ? 'review' : rawTab === 'studio' ? 'intake' : rawTab
    ) as NavigationTab | null;
    const doctorUser = getInitialDoctorUser();

    if (doctorUser) {
      if (tabParam && VALID_TABS.includes(tabParam)) {
        return tabParam;
      }
      return 'review';
    }

    if (tabParam === 'info') return 'info';
    return 'home';
  });

  // Active patient demographics & report modal state (synced to sessionStorage across tabs)
  const [activePatient, setActivePatient] = useState<ActivePatientState>(() =>
    readStoredActivePatient()
  );
  const [activeScreening, setActiveScreening] = useState<ScreeningDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const infoIframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(ACTIVE_PATIENT_STORAGE_KEY, JSON.stringify(activePatient));
    } catch {
      // Ignore storage failures
    }
  }, [activePatient]);

  const isDoctorAuthenticated = Boolean(currentUser && isDoctorUser(currentUser));

  // Keep doctor profile & digital signature synced with PostgreSQL after page reloads
  useEffect(() => {
    if (!isDoctorAuthenticated) return;
    getCurrentUserProfile()
      .then((fresh) => {
        if (fresh && isDoctorUser(fresh)) {
          setCurrentUser(fresh);
          try {
            localStorage.setItem('netra_user', JSON.stringify(fresh));
          } catch {
            // Ignore storage issues
          }
        }
      })
      .catch(() => {});
  }, [isDoctorAuthenticated]);

  const syncIframeAuth = (user: UserProfile | null) => {
    try {
      infoIframeRef.current?.contentWindow?.postMessage(
        { type: 'NETRAX_AUTH_STATE', user },
        window.location.origin
      );
    } catch {
      // Ignore cross-origin frame sync errors
    }
  };

  const handleAuthSuccess = (user: UserProfile, _token: string) => {
    setActiveScreening(null);
    setCurrentUser(user);
    setAuthNoticeMessage(null);
    const targetTab: NavigationTab = pendingTab || 'review';
    setPendingTab(null);
    setActiveTab(targetTab);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', targetTab);
    window.history.replaceState({}, '', url.toString());
  };

  const handleLogout = () => {
    clearAuthSession();
    try {
      sessionStorage.removeItem(ACTIVE_PATIENT_STORAGE_KEY);
      sessionStorage.removeItem('netrax_reception_draft_v1');
    } catch {
      // Ignore storage error
    }
    setCurrentUser(null);
    setPendingTab(null);
    setActiveScreening(null);
    setActivePatient(initialPatientState);
    setDoctorPendingCount(null);
    setAuthNoticeMessage(null);
    setActiveTab('home');
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'home');
    window.history.replaceState({}, '', url.toString());
  };

  useEffect(() => {
    syncIframeAuth(currentUser);
  }, [currentUser, activeTab]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'NETRAX_NAV' && data.tab) {
        const mappedTab = data.tab === 'demo' ? 'intake' : (data.tab as NavigationTab);
        handleTabChange(mappedTab);
      } else if (data.type === 'NETRAX_AUTH_OPEN') {
        setAuthNoticeMessage('Sign in with Doctor credentials to access the clinic workspace.');
        setIsAuthOpen(true);
      } else if (data.type === 'NETRAX_LOGOUT') {
        handleLogout();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const rawTab = params.get('tab');
    const tabParam = rawTab as NavigationTab | null;
    const authParam = params.get('auth');
    const doctorUser = getInitialDoctorUser();

    if (authParam === 'login' && !doctorUser) {
      setAuthNoticeMessage(null);
      setIsAuthOpen(true);
    }

    if (!doctorUser && tabParam && ['intake', 'studio', 'review', 'doctor-portal', 'followups'].includes(tabParam)) {
      const normalized =
        tabParam === 'doctor-portal' ? 'review' : tabParam === 'studio' ? 'intake' : tabParam;
      setPendingTab(normalized);
      setActiveTab('home');
      setAuthNoticeMessage('Doctor Login required to open Reception Desk, Doctor Cabin, or Follow-Ups.');
      setIsAuthOpen(true);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'home');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const handleTabChange = (tab: NavigationTab) => {
    setError(null);
    const normalizedTab: NavigationTab =
      tab === 'doctor-portal' ? 'review' : tab === 'studio' ? 'intake' : tab;

    // Keep public Info / Home landing routes accessible without login
    if (normalizedTab === 'info' || normalizedTab === 'home') {
      setPendingTab(null);
      setActiveTab(normalizedTab);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', normalizedTab);
      window.history.replaceState({}, '', url.toString());
      return;
    }

    // Protect all clinical tabs (Reception Desk, Doctor Cabin, Follow-Ups)
    if (!isDoctorAuthenticated) {
      setPendingTab(normalizedTab);
      setAuthNoticeMessage('Doctor Login required to access clinic workflows.');
      setIsAuthOpen(true);
      return;
    }

    setActiveTab(normalizedTab);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', normalizedTab);
    window.history.replaceState({}, '', url.toString());
  };

  const isInfoActive = activeTab === 'info';
  const isHomeActive = activeTab === 'home';
  const isIntakeActive = activeTab === 'intake' || activeTab === 'studio';
  const isDoctorCabinView = activeTab === 'review' || activeTab === 'doctor-portal';
  const isFollowUpsActive = activeTab === 'followups';

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#04070d] text-[#eaf3ff] flex flex-col font-sans selection:bg-[#35b6ff] selection:text-[#04070d]">
      {/* Identical Sticky Top Navigation Bar Across Every Page */}
      <Header
        activeTab={activeTab}
        onTabChange={handleTabChange}
        currentUser={currentUser}
        doctorPendingCount={doctorPendingCount}
        onOpenAuth={() => {
          setAuthNoticeMessage(null);
          setIsAuthOpen(true);
        }}
        onLogout={handleLogout}
      />

      {/* VIEW: INTERACTIVE 3D EYE & CLINICAL GUIDE (INFO - UNTOUCHED, KEPT MOUNTED VIA CSS HIDDEN) */}
      <div
        className={
          isInfoActive
            ? 'fixed inset-0 w-full h-[100dvh] bg-[#04070d] overflow-hidden z-10'
            : 'hidden'
        }
      >
        <iframe
          ref={infoIframeRef}
          src="/prototype.html?embed=1"
          title="NETRA X Interactive Eye Explorer"
          onLoad={() => syncIframeAuth(currentUser)}
          className="w-full h-full border-0 block"
        />
      </div>

      <main
        className={
          isInfoActive
            ? 'hidden'
            : `flex-1 w-full mx-auto pb-24 lg:pb-10 ${
                isDoctorCabinView
                  ? 'max-w-full px-0 pt-0'
                  : 'max-w-[1440px] px-4 sm:px-6 pt-5 sm:pt-6'
              }`
        }
      >
        {/* Global Error Notification */}
        {error && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-950/70 border border-rose-500/50 text-rose-200 text-xs flex items-center justify-between shadow-xl">
            <div className="flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="px-3 py-1 rounded-xl bg-rose-900/50 hover:bg-rose-900 text-white font-bold transition"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Doctor-Only Guard for Unauthenticated Clinical Routes */}
        {!isDoctorAuthenticated && !['home', 'info'].includes(activeTab) && (
          <div className="min-h-[480px] flex items-center justify-center p-4">
            <div className="max-w-md w-full p-8 rounded-3xl bg-[#0F172A] border border-teal-500/30 text-center shadow-2xl space-y-5">
              <div className="w-16 h-16 rounded-2xl bg-teal-500/10 border border-teal-500/20 text-teal-400 mx-auto flex items-center justify-center">
                <Lock className="w-8 h-8" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-white font-heading">Doctor Login Required</h2>
                <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                  Sign in with authorized Doctor credentials to access Reception Desk intake, Doctor Cabin diagnostic reviews, and Follow-Up reminders.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setAuthNoticeMessage('Doctor Login required to access clinic workflows.');
                  setIsAuthOpen(true);
                }}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-teal-500 hover:from-sky-400 hover:to-teal-400 text-slate-950 font-bold text-xs transition flex items-center justify-center space-x-1.5"
              >
                <LogIn className="w-4 h-4" />
                <span>Doctor Login</span>
              </button>
            </div>
          </div>
        )}

        {/* HOME / LANDING PAGE (UNTOUCHED) */}
        <div className={isHomeActive ? 'block' : 'hidden'}>
          <HomeView
            currentUser={currentUser}
            onNavigateTab={(t) => handleTabChange(t === 'demo' ? 'intake' : (t as NavigationTab))}
            onOpenAuthWithRole={() => {
              setAuthNoticeMessage('Sign in with Doctor credentials to open the clinic workspace.');
              setIsAuthOpen(true);
            }}
          />
        </div>

        {/* PERSISTENT CLINIC WORKSPACES (KEPT MOUNTED VIA CSS HIDDEN SO TAB SWITCHES PRESERVE STATE) */}
        {isDoctorAuthenticated && (
          <>
            <div className={isIntakeActive ? 'block' : 'hidden'}>
              <PatientIntake
                initialPatient={activePatient}
                onSaveAndProceed={(updated) => setActivePatient(updated)}
                onVisitSubmitted={(results, updated) => {
                  setActivePatient(updated);
                  if (results.length > 0) setActiveScreening(results[0]);
                  setClinicRefreshToken((n) => n + 1);
                }}
                onGoToDoctorCabin={() => handleTabChange('review')}
              />
            </div>

            <div className={isDoctorCabinView ? 'block' : 'hidden'}>
              <DoctorPortal
                isActive={isDoctorCabinView}
                refreshTrigger={clinicRefreshToken}
                currentUserProp={currentUser}
                onUserUpdated={(updated) => setCurrentUser(updated)}
                onPendingCountChange={(count) => setDoctorPendingCount(count)}
                onNavigateHome={() => handleTabChange('intake')}
                onOpenLoginModal={() => {
                  setAuthNoticeMessage('Sign in with Doctor credentials to open Doctor Cabin.');
                  setIsAuthOpen(true);
                }}
              />
            </div>

            <div className={isFollowUpsActive ? 'block' : 'hidden'}>
              <FollowUpList
                isActive={isFollowUpsActive}
                refreshTrigger={clinicRefreshToken}
              />
            </div>
          </>
        )}
      </main>

      {/* Clinical PDF Report Modal */}
      {isReportOpen && activeScreening && (
        <ReportModal
          screening={activeScreening}
          lang="en"
          onClose={() => setIsReportOpen(false)}
        />
      )}

      {/* Doctor-Only Authentication Modal */}
      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => {
          setIsAuthOpen(false);
          setAuthNoticeMessage(null);
        }}
        onAuthSuccess={handleAuthSuccess}
        noticeMessage={authNoticeMessage || undefined}
      />

      {/* Calm Cold-Start Wake Indicator */}
      {serverStatusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-5 right-5 z-50 px-4 py-2.5 rounded-full bg-[#0b1324]/95 border border-sky-400/40 text-sky-200 text-xs font-medium shadow-2xl backdrop-blur-md flex items-center space-x-2"
        >
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400 shrink-0" />
          <span>{serverStatusMessage}</span>
        </div>
      )}
    </div>
  );
}
