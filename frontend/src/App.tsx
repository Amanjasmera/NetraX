import React, { useState, useEffect, useRef } from 'react';
import { Header, NavigationTab } from './components/Header';
import { HomeView } from './components/HomeView';
import { PatientIntake, ActivePatientState } from './components/PatientIntake';
import { DoctorPortal } from './components/DoctorPortal';
import { FollowUpList } from './components/FollowUpList';
import { ReportModal } from './components/ReportModal';
import { AuthModal } from './components/AuthModal';
import { ScreeningDetail, UserProfile } from './types';
import { getStoredUser, clearAuthSession } from './services/api';
import { AlertTriangle, LogIn, Lock } from 'lucide-react';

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

export default function App() {
  // Authentication & RBAC User State
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => getStoredUser());
  const [authRolePref, setAuthRolePref] = useState<'user' | 'doctor'>('user');
  const [authNoticeMessage, setAuthNoticeMessage] = useState<string | null>(null);

  const [doctorPendingCount, setDoctorPendingCount] = useState<number | null>(null);

  // Default active tab based on role and URL parameters (preserves Info/Home when logged out)
  const [activeTab, setActiveTab] = useState<NavigationTab>(() => {
    const params = new URLSearchParams(window.location.search);
    const rawTab = params.get('tab');
    const tabParam = (rawTab === 'doctor-portal' ? 'review' : rawTab === 'studio' ? 'intake' : rawTab) as NavigationTab | null;
    const user = getStoredUser();

    if (user) {
      const userIsDoctor = ['doctor', 'clinician', 'admin'].includes((user.role || '').toLowerCase());
      if (tabParam && VALID_TABS.includes(tabParam)) {
        return tabParam;
      }
      return userIsDoctor ? 'review' : 'intake';
    }

    if (tabParam === 'info') return 'info';
    return 'home';
  });

  // Active patient demographics & report modal state
  const [activePatient, setActivePatient] = useState<ActivePatientState>(initialPatientState);
  const [activeScreening, setActiveScreening] = useState<ScreeningDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const infoIframeRef = useRef<HTMLIFrameElement | null>(null);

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
    const nextIsDoctor = ['doctor', 'clinician', 'admin'].includes((user.role || '').toLowerCase());
    const targetTab: NavigationTab = nextIsDoctor ? 'review' : 'intake';
    setActiveTab(targetTab);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', targetTab);
    window.history.replaceState({}, '', url.toString());
  };

  const handleLogout = () => {
    clearAuthSession();
    setCurrentUser(null);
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
        setAuthRolePref(data.role === 'doctor' ? 'doctor' : 'user');
        setAuthNoticeMessage(null);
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
    const user = getStoredUser();

    if (authParam === 'login' && !user) {
      setAuthRolePref('user');
      setAuthNoticeMessage(null);
      setIsAuthOpen(true);
    }

    if (!user && tabParam && ['intake', 'studio', 'review', 'doctor-portal', 'followups'].includes(tabParam)) {
      setActiveTab('home');
      setAuthRolePref(tabParam === 'review' || tabParam === 'doctor-portal' ? 'doctor' : 'user');
      setAuthNoticeMessage('Please sign in with clinic credentials to access the diagnostic workspace.');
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

    // Preserve untouched Info / Home landing routes cleanly
    if (normalizedTab === 'info' || normalizedTab === 'home') {
      setActiveTab(normalizedTab);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', normalizedTab);
      window.history.replaceState({}, '', url.toString());
      return;
    }

    // Clinic Workspace Guard: require login for Intake, Doctor Cabin & Follow-Up List
    if (!currentUser) {
      setAuthRolePref(normalizedTab === 'review' ? 'doctor' : 'user');
      setAuthNoticeMessage('Please sign in to access the NETRA X Retina Clinic workspace.');
      setIsAuthOpen(true);
      return;
    }

    setActiveTab(normalizedTab);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', normalizedTab);
    window.history.replaceState({}, '', url.toString());
  };

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#04070d] text-[#eaf3ff] flex flex-col font-sans selection:bg-[#35b6ff] selection:text-[#04070d]">
      {/* Persistent Navigation Bar */}
      <Header
        activeTab={activeTab}
        onTabChange={handleTabChange}
        currentUser={currentUser}
        doctorPendingCount={doctorPendingCount}
        onOpenAuth={() => {
          setAuthRolePref('user');
          setAuthNoticeMessage(null);
          setIsAuthOpen(true);
        }}
        onLogout={handleLogout}
      />

      {/* VIEW: FULL-SCREEN INTERACTIVE EYE & CLINICAL GUIDE (INFO - UNTOUCHED) */}
      {activeTab === 'info' ? (
        <div className="fixed inset-0 w-full h-[100dvh] bg-[#04070d] overflow-hidden z-10">
          <iframe
            ref={infoIframeRef}
            src="/prototype.html?embed=1"
            title="NETRA X Interactive Eye Explorer"
            onLoad={() => syncIframeAuth(currentUser)}
            className="w-full h-full border-0 block"
          />
        </div>
      ) : (
        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 pt-20 sm:pt-24 pb-24 lg:pb-10">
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

          {/* Guest Barrier if unauthenticated user reaches clinical route */}
          {!currentUser && !['home', 'info'].includes(activeTab) && (
            <div className="min-h-[480px] flex items-center justify-center p-4">
              <div className="max-w-md w-full p-8 rounded-3xl bg-[#0F172A] border border-sky-500/30 text-center shadow-2xl space-y-5">
                <div className="w-16 h-16 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-400 mx-auto flex items-center justify-center">
                  <Lock className="w-8 h-8" />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-white font-heading">Clinic Sign-In Required</h2>
                  <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                    Sign in with a Clinic Reception/Technician or Ophthalmologist account to access patient registration, retinal screening, Doctor Cabin reviews, and follow-up tracking.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setAuthRolePref('user');
                    setAuthNoticeMessage('Please sign in to access clinical workflows.');
                    setIsAuthOpen(true);
                  }}
                  className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-xs transition flex items-center justify-center space-x-1.5"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Clinic Sign In</span>
                </button>
              </div>
            </div>
          )}

          {/* HOME / LANDING PAGE (UNTOUCHED) */}
          {activeTab === 'home' && (
            <HomeView
              currentUser={currentUser}
              onNavigateTab={(t) => handleTabChange(t === 'demo' ? 'intake' : (t as NavigationTab))}
              onOpenAuthWithRole={(role) => {
                setAuthRolePref(role);
                setAuthNoticeMessage(null);
                setIsAuthOpen(true);
              }}
            />
          )}

          {/* TAB 1: RECEPTION / TECHNICIAN DESK */}
          {currentUser && (activeTab === 'intake' || activeTab === 'studio') && (
            <PatientIntake
              initialPatient={activePatient}
              onSaveAndProceed={(updated) => setActivePatient(updated)}
              onVisitSubmitted={(results, updated) => {
                setActivePatient(updated);
                if (results.length > 0) setActiveScreening(results[0]);
              }}
              onGoToDoctorCabin={() => handleTabChange('review')}
            />
          )}

          {/* TAB 2: DOCTOR CABIN DASHBOARD */}
          {currentUser && (activeTab === 'review' || activeTab === 'doctor-portal') && (
            <DoctorPortal
              onPendingCountChange={(count) => setDoctorPendingCount(count)}
              onNavigateHome={() => handleTabChange('intake')}
              onOpenLoginModal={() => {
                setAuthRolePref('doctor');
                setAuthNoticeMessage('Sign in with an Ophthalmologist account to open Doctor Cabin.');
                setIsAuthOpen(true);
              }}
            />
          )}

          {/* TAB 3: FOLLOW-UP REMINDER LIST */}
          {currentUser && activeTab === 'followups' && <FollowUpList />}
        </main>
      )}

      {/* Clinical PDF Report Modal */}
      {isReportOpen && activeScreening && (
        <ReportModal
          screening={activeScreening}
          lang="en"
          onClose={() => setIsReportOpen(false)}
        />
      )}

      {/* Role-Based Authentication & Registration Modal */}
      <AuthModal
        isOpen={isAuthOpen}
        onClose={() => {
          setIsAuthOpen(false);
          setAuthNoticeMessage(null);
        }}
        onAuthSuccess={handleAuthSuccess}
        initialRole={authRolePref}
        noticeMessage={authNoticeMessage || undefined}
      />
    </div>
  );
}
