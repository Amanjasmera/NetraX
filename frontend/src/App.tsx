import React, { useState, useEffect, useRef } from 'react';
import { Header, NavigationTab, DoctorSectionTab } from './components/Header';
import { HomeView } from './components/HomeView';
import { PatientIntake, ActivePatientState } from './components/PatientIntake';
import { DemoModeView } from './components/DemoModeView';
import { ImageUploader } from './components/ImageUploader';
import { DiagnosticStudio } from './components/DiagnosticStudio';
import { PatientHistoryTable } from './components/PatientHistoryTable';
import { DoctorReviewModal } from './components/DoctorReviewModal';
import { ReportModal } from './components/ReportModal';
import { AuthModal } from './components/AuthModal';
import { DoctorPortal } from './components/DoctorPortal';
import { Language } from './utils/language';
import { ScreeningDetail, ScreeningListItem, UserProfile } from './types';
import { uploadAndAnalyzeScreening, listScreenings, getScreeningDetail, getStoredUser, getAuthToken, clearAuthSession } from './services/api';
import { FileText, PlusCircle, AlertTriangle, Eye, ShieldAlert, LogIn, Lock } from 'lucide-react';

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

export default function App() {
  const [lang, setLang] = useState<Language>('en');

  // Authentication & RBAC User State
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => getStoredUser());
  const [authRolePref, setAuthRolePref] = useState<'user' | 'doctor'>('user');
  const [authNoticeMessage, setAuthNoticeMessage] = useState<string | null>(null);

  const isDoctor = ['doctor', 'clinician', 'admin'].includes((currentUser?.role || '').toLowerCase());
  const [doctorTab, setDoctorTab] = useState<DoctorSectionTab>(() =>
    new URLSearchParams(window.location.search).get('tab') === 'machine-capture'
      ? 'machine-capture'
      : 'queue'
  );
  const [doctorPendingCount, setDoctorPendingCount] = useState<number | null>(null);

  // Default active tab based on role and URL parameters
  const [activeTab, setActiveTab] = useState<NavigationTab>(() => {
    const params = new URLSearchParams(window.location.search);
    const tabParam = params.get('tab') as NavigationTab | null;
    const user = getStoredUser();

    if (user) {
      const userIsDoctor = ['doctor', 'clinician', 'admin'].includes((user.role || '').toLowerCase());
      if (
        tabParam &&
        ['info', 'home', 'demo', 'intake', 'studio', 'review', 'doctor-portal', 'machine-capture'].includes(
          tabParam
        )
      ) {
        if (!userIsDoctor && (tabParam === 'doctor-portal' || tabParam === 'machine-capture')) {
          return 'intake';
        }
        return tabParam === 'doctor-portal' ? 'review' : tabParam;
      }
      return userIsDoctor ? 'review' : 'intake';
    }

    // Guest / Unauthenticated: Default to 'home', or 'info'/'demo' if explicitly requested
    if (tabParam === 'info') {
      return 'info';
    }
    if (tabParam === 'demo') {
      return 'demo';
    }
    return 'home';
  });

  // Active patient demographics & symptoms from Intake
  const [activePatient, setActivePatient] = useState<ActivePatientState>(initialPatientState);

  // Screening inference state
  const [activeScreening, setActiveScreening] = useState<ScreeningDetail | null>(null);
  const [screeningsList, setScreeningsList] = useState<ScreeningListItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [iqaRejection, setIqaRejection] = useState<string | null>(null);

  // Modals & Studio Upload Drawer
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  const [isReportOpen, setIsReportOpen] = useState(false);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [showStudioUploader, setShowStudioUploader] = useState(false);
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
    setScreeningsList([]);
    setActiveScreening(null);
    setCurrentUser(user);
    setAuthNoticeMessage(null);
    const nextIsDoctor = ['doctor', 'clinician', 'admin'].includes((user.role || '').toLowerCase());
    setDoctorTab('queue');
    if (nextIsDoctor) {
      setActiveTab('review');
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'review');
      window.history.replaceState({}, '', url.toString());
    } else {
      setDoctorPendingCount(null);
      setActiveTab('intake');
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'intake');
      window.history.replaceState({}, '', url.toString());
    }
    loadInitialData();
  };

  const handleLogout = () => {
    clearAuthSession();
    setCurrentUser(null);
    setScreeningsList([]);
    setActiveScreening(null);
    setActivePatient(initialPatientState);
    setShowStudioUploader(false);
    setDoctorTab('queue');
    setDoctorPendingCount(null);
    setAuthNoticeMessage(null);
    setActiveTab('home');
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'home');
    window.history.replaceState({}, '', url.toString());
  };

  // Fetch screening list strictly when authenticated (backend scopes to user's own uploads)
  const loadInitialData = async () => {
    if (!getStoredUser() || !getAuthToken()) {
      setScreeningsList([]);
      return;
    }
    try {
      const res = await listScreenings(1, 50);
      setScreeningsList(res.items);
    } catch (e) {
      console.warn('Initial screenings load notice:', e);
    }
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
        handleTabChange(data.tab as NavigationTab);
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
    const tabParam = params.get('tab') as NavigationTab | null;
    const authParam = params.get('auth');
    const user = getStoredUser();

    if (user) {
      loadInitialData();
    } else {
      setScreeningsList([]);
    }

    if (authParam === 'login' && !user) {
      setAuthRolePref('user');
      setAuthNoticeMessage(null);
      setIsAuthOpen(true);
    }

    const userIsDoctor = Boolean(
      user && ['doctor', 'clinician', 'admin'].includes((user.role || '').toLowerCase())
    );

    if (!user) {
      // If unauthenticated visitor tries to access any protected tab via URL
      if (
        tabParam &&
        ['intake', 'studio', 'review', 'doctor-portal', 'machine-capture'].includes(tabParam)
      ) {
        setActiveTab('home');
        setAuthRolePref(
          tabParam === 'doctor-portal' || tabParam === 'machine-capture' ? 'doctor' : 'user'
        );
        setAuthNoticeMessage('Please log in to access this feature.');
        setIsAuthOpen(true);
        const url = new URL(window.location.href);
        url.searchParams.set('tab', 'home');
        window.history.replaceState({}, '', url.toString());
      }
    } else if (!userIsDoctor && (tabParam === 'doctor-portal' || tabParam === 'machine-capture')) {
      // Non-doctor user trying to access doctor-only routes
      setActiveTab('intake');
      setError('Access Denied: Machine Capture and Doctor Review are restricted to certified clinicians.');
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'intake');
      window.history.replaceState({}, '', url.toString());
    } else if (userIsDoctor && tabParam === 'machine-capture') {
      setDoctorTab('machine-capture');
      setActiveTab('machine-capture');
    } else if (userIsDoctor && (!tabParam || tabParam === 'doctor-portal')) {
      setDoctorTab('queue');
      setActiveTab('review');
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'review');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const handleTabChange = (tab: NavigationTab) => {
    setError(null);

    // 1. Public Access: 'info', 'home' and 'demo' are open to everyone (including logged-in Doctors)
    if (tab === 'info' || tab === 'home' || tab === 'demo') {
      setActiveTab(tab);
      const url = new URL(window.location.href);
      url.searchParams.set('tab', tab);
      window.history.replaceState({}, '', url.toString());
      return;
    }

    // 2. Strict Login Gate: 'intake', 'studio', 'review', 'doctor-portal', and 'machine-capture' require login
    if (!currentUser) {
      setAuthRolePref(tab === 'doctor-portal' || tab === 'machine-capture' ? 'doctor' : 'user');
      setAuthNoticeMessage('Please log in to access this feature.');
      setIsAuthOpen(true);
      return;
    }

    // 3. Doctor-Only Gate: strictly requires doctor/clinician/admin role for Doctor Portal & Machine Capture
    if (tab === 'doctor-portal' || tab === 'machine-capture') {
      if (!isDoctor) {
        setError(
          'Access Denied: Machine Capture and the Doctor Portal are restricted exclusively to certified ophthalmologists.'
        );
        return;
      }
      if (tab === 'machine-capture') {
        setDoctorTab('machine-capture');
        setActiveTab('machine-capture');
        const url = new URL(window.location.href);
        url.searchParams.set('tab', 'machine-capture');
        window.history.replaceState({}, '', url.toString());
        return;
      }
      setDoctorTab('queue');
      setActiveTab('review');
      const url = new URL(window.location.href);
      url.searchParams.set('tab', 'review');
      window.history.replaceState({}, '', url.toString());
      return;
    }

    if (tab === 'review') {
      if (isDoctor) {
        setDoctorTab('queue');
      } else {
        loadInitialData();
      }
    }

    setActiveTab(tab);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tab);
    window.history.replaceState({}, '', url.toString());
  };

  // In-Memory Benchmark Case Selection (Pure In-Memory, No DB writes required)
  const handleSelectDemoCase = (detail: ScreeningDetail | null, iqaError: string | null) => {
    if (iqaError) {
      setActiveScreening(null);
      setIqaRejection(iqaError);
    } else {
      setActiveScreening(detail);
      setIqaRejection(null);
    }
    setError(null);
  };

  const handleAnalyze = async (formData: FormData) => {
    if (!currentUser) {
      setAuthRolePref('user');
      setAuthNoticeMessage("Please log in to access this feature.");
      setIsAuthOpen(true);
      return;
    }

    setIsLoading(true);
    setError(null);
    setIqaRejection(null);
    try {
      const result = await uploadAndAnalyzeScreening(formData);
      setActiveScreening(result);
      setIqaRejection(null);
      setActivePatient((prev) => ({
        ...prev,
        patientId: typeof result.patient?.id === 'number' ? result.patient.id : prev.patientId,
        patientCode: result.patient?.patient_code || prev.patientCode,
        visitId: result.visit_id ?? prev.visitId,
      }));

      if (activeTab === 'intake') {
        setActiveTab('studio');
      }
      setShowStudioUploader(false);

      const res = await listScreenings(1, 50);
      setScreeningsList(res.items);
    } catch (err: any) {
      setActiveScreening(null);
      const msg = err.message || '';
      if (
        msg.includes('verification failed') ||
        msg.includes('QUALITY_CHECK_FAILED') ||
        msg.includes('BLUR') ||
        msg.includes('NON_RETINAL') ||
        msg.includes('Quality Check') ||
        msg.includes('400') ||
        msg.includes('failed')
      ) {
        setIqaRejection(
          "Quality Check Failed: Retinal Scan Unreadable / Non-Retinal. Image rejected due to severe blur, low illumination, or non-retinal artifact. Diagnosis stopped to prevent medical misdiagnosis. Please capture a clear fundus photo."
        );
      } else {
        setError(msg || 'Screening analysis failed');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleSelectScreening = async (id: string) => {
    try {
      setError(null);
      setIqaRejection(null);
      const detail = await getScreeningDetail(id);
      setActiveScreening(detail);
      setActiveTab('studio');
    } catch (e: any) {
      setError(e.message || 'Failed to load screening detail');
    }
  };

  const handleReviewSuccess = (updated: ScreeningDetail) => {
    setActiveScreening(updated);
    listScreenings(1, 50).then((res) => setScreeningsList(res.items));
  };

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-[#04070d] text-[#eaf3ff] flex flex-col font-sans selection:bg-[#35b6ff] selection:text-[#04070d]">
      {/* Single Unified Navigation Bar rendered identically across every view */}
      <Header
        activeTab={activeTab}
        onTabChange={handleTabChange}
        currentUser={currentUser}
        doctorTab={doctorTab}
        onDoctorTabChange={(section) => {
          if (isDoctor) {
            setDoctorTab(section);
          }
        }}
        doctorPendingCount={doctorPendingCount}
        onOpenAuth={() => {
          setAuthRolePref('user');
          setAuthNoticeMessage(null);
          setIsAuthOpen(true);
        }}
        onLogout={handleLogout}
      />

      {/* VIEW: FULL-SCREEN EDGE-TO-EDGE INTERACTIVE EYE & CLINICAL GUIDE (INFO) */}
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
      /* Main Content Area for Standard React Views */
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

        {/* Guest Lock Screen Barrier if guest somehow lands on protected tabs */}
        {!currentUser && !['home', 'demo', 'info'].includes(activeTab) && (
          <div className="min-h-[500px] flex items-center justify-center p-4">
            <div className="max-w-md w-full p-8 rounded-3xl bg-[#0F172A] border border-sky-500/30 text-center shadow-2xl space-y-5 animate-fade-in">
              <div className="w-16 h-16 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-400 mx-auto flex items-center justify-center">
                <Lock className="w-8 h-8" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-white font-heading">Sign In Required</h2>
                <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                  Patient Intake, Live Scanning, and Doctor Reviews are protected features. Please sign in to access clinical workflows, or explore Demo Mode freely without an account.
                </p>
              </div>
              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuthRolePref('user');
                    setAuthNoticeMessage("Please log in to access this feature.");
                    setIsAuthOpen(true);
                  }}
                  className="flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-xs transition-all shadow-lg shadow-sky-500/20 flex items-center justify-center space-x-1.5"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Sign In / Register</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleTabChange('demo')}
                  className="flex-1 py-3 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-medium text-xs transition-colors"
                >
                  Explore Demo Mode
                </button>
              </div>
            </div>
          </div>
        )}

        {/* VIEW 0: CLUTTER-FREE HOME / LANDING PAGE (Public) */}
        {activeTab === 'home' && (
          <HomeView
            currentUser={currentUser}
            onNavigateTab={handleTabChange}
            onOpenAuthWithRole={(role) => {
              setAuthRolePref(role);
              setAuthNoticeMessage(null);
              setIsAuthOpen(true);
            }}
          />
        )}

        {/* VIEW 1: DEDICATED DEMO MODE (Public, 100% In-Memory, No DB Required) */}
        {activeTab === 'demo' && (
          <DemoModeView
            lang={lang}
            onSelectSampleCase={handleSelectDemoCase}
            isLoading={isLoading}
            activeScreening={activeScreening}
            iqaRejection={iqaRejection}
            onOpenReview={() => {
              if (!currentUser) {
                setAuthRolePref('user');
                setAuthNoticeMessage("Please log in to access this feature.");
                setIsAuthOpen(true);
              } else {
                setIsReviewOpen(true);
              }
            }}
            onOpenReport={() => setIsReportOpen(true)}
            onSwitchToIntake={() => handleTabChange('intake')}
          />
        )}

        {/* VIEW 2: PATIENT INTAKE (Step 1 Entry for Real Patients - Logged In Users & Doctors) */}
        {currentUser && activeTab === 'intake' && (
          <PatientIntake
            lang={lang}
            initialPatient={activePatient}
            onSaveAndProceed={(patient) => {
              setActivePatient(patient);
              setActiveTab('studio');
            }}
            onSwitchToDemo={() => handleTabChange('demo')}
          />
        )}

        {/* VIEW 3: EYE SCAN & UNIFIED RESULT WORKSPACE */}
        {currentUser && activeTab === 'studio' && (
          <div className="space-y-6 pop-in">
            {isLoading ? (
              <div className="min-h-[420px] glass-panel p-8 sm:p-12 rounded-2xl shadow-xl flex flex-col items-center justify-center text-center space-y-5 border border-sky-500/30 bg-[#0a1324]/90 pop-in">
                <div className="relative w-24 h-24 flex items-center justify-center">
                  <div className="absolute inset-0 rounded-full border-2 border-dashed border-sky-400 animate-radar-sweep" />
                  <div className="w-14 h-14 rounded-full bg-slate-900 border-2 border-sky-400 flex items-center justify-center text-sky-300">
                    <Eye className="w-7 h-7 text-sky-400 animate-pulse" />
                  </div>
                </div>
                <div className="space-y-1.5 max-w-sm">
                  <h3 className="font-bold text-base text-white">
                    Analyzing Eye Scan...
                  </h3>
                  <p className="text-xs text-sky-300 font-medium animate-pulse">
                    Checking image quality, risk grade, and highlighted retinal areas
                  </p>
                </div>
              </div>
            ) : activeScreening || iqaRejection ? (
              <div className="space-y-5">
                {/* Compact New Scan Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#0a1324]/80 border border-white/10">
                  <div className="text-xs text-slate-300">
                    Showing scan result for <span className="font-bold text-white">{activeScreening?.patient?.full_name || activePatient.name || 'Patient'}</span>
                  </div>
                  <div className="flex items-center space-x-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveTab('intake')}
                      className="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs font-semibold text-slate-300 hover:text-white transition"
                    >
                      Edit Patient Info
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextEye: 'RIGHT' | 'LEFT' =
                          (activeScreening?.eye_side || activePatient.eyeSide) === 'RIGHT' ? 'LEFT' : 'RIGHT';
                        setActivePatient((prev) => ({
                          ...prev,
                          patientId:
                            typeof activeScreening?.patient?.id === 'number'
                              ? activeScreening.patient.id
                              : prev.patientId,
                          patientCode: activeScreening?.patient?.patient_code || prev.patientCode,
                          visitId: activeScreening?.visit_id ?? prev.visitId,
                          eyeSide: nextEye,
                        }));
                        setShowStudioUploader(true);
                      }}
                      className="px-3.5 py-1.5 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 border border-teal-400/40 text-xs font-bold text-teal-300 transition"
                    >
                      Scan {(activeScreening?.eye_side || activePatient.eyeSide) === 'RIGHT' ? 'Left Eye (OS)' : 'Right Eye (OD)'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowStudioUploader((v) => !v)}
                      className="px-3.5 py-1.5 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/40 text-xs font-bold text-sky-300 transition"
                    >
                      {showStudioUploader ? 'Hide Photo Upload' : 'Scan Another Photo'}
                    </button>
                  </div>
                </div>

                {showStudioUploader && (
                  <div className="max-w-xl">
                    <ImageUploader
                      lang={lang}
                      patient={activePatient}
                      onAnalyze={handleAnalyze}
                      isLoading={isLoading}
                      onEditPatient={() => setActiveTab('intake')}
                      onEyeSideChange={(side) => setActivePatient((prev) => ({ ...prev, eyeSide: side }))}
                    />
                  </div>
                )}

                {iqaRejection ? (
                  <div className="min-h-[360px] glass-panel p-8 border-2 border-rose-500/60 bg-rose-950/35 rounded-2xl shadow-xl flex flex-col items-center justify-center text-center space-y-4 pop-in">
                    <div className="w-14 h-14 rounded-2xl bg-rose-900/60 border border-rose-500/70 flex items-center justify-center text-rose-300">
                      <ShieldAlert className="w-8 h-8 text-rose-400" />
                    </div>
                    <div className="max-w-md space-y-2">
                      <h3 className="font-bold text-base sm:text-lg text-rose-200">
                        Photo Too Blurry or Dark — Retake Needed
                      </h3>
                      <p className="text-xs sm:text-sm text-rose-200/90 leading-relaxed">
                        {iqaRejection}
                      </p>
                      <div className="pt-2 flex flex-wrap justify-center gap-3">
                        <button
                          type="button"
                          onClick={() => setShowStudioUploader(true)}
                          className="px-4 py-1.5 rounded-full bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-bold transition"
                        >
                          Upload Clearer Photo
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  activeScreening && (
                    <DiagnosticStudio
                      screening={activeScreening}
                      lang={lang}
                      userRole={currentUser?.role}
                      onOpenReview={() => setIsReviewOpen(true)}
                      onOpenReport={() => setIsReportOpen(true)}
                      onUpdateScreening={(updated) => {
                        setActiveScreening(updated);
                        listScreenings(1, 50).then((res) => setScreeningsList(res.items));
                      }}
                      onRetakeScan={(failedEyeSide) => {
                        const normalized = String(failedEyeSide || '').toUpperCase();
                        const nextSide: 'RIGHT' | 'LEFT' =
                          normalized === 'LEFT' || normalized === 'OS' || normalized.includes('LEFT')
                            ? 'LEFT'
                            : normalized === 'RIGHT' || normalized === 'OD' || normalized.includes('RIGHT')
                            ? 'RIGHT'
                            : activePatient.eyeSide;
                        setActivePatient((prev) => ({
                          ...prev,
                          patientId:
                            typeof activeScreening.patient?.id === 'number'
                              ? activeScreening.patient.id
                              : prev.patientId,
                          patientCode: activeScreening.patient?.patient_code || prev.patientCode,
                          visitId: activeScreening.visit_id ?? prev.visitId,
                          eyeSide: nextSide,
                        }));
                        setActiveScreening(null);
                        setIqaRejection(null);
                        setShowStudioUploader(true);
                      }}
                    />
                  )
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-5 min-w-0">
                  <ImageUploader
                    lang={lang}
                    patient={activePatient}
                    onAnalyze={handleAnalyze}
                    isLoading={isLoading}
                    onEditPatient={() => setActiveTab('intake')}
                    onEyeSideChange={(side) => setActivePatient((prev) => ({ ...prev, eyeSide: side }))}
                  />
                </div>

                <div className="lg:col-span-7 min-w-0 min-h-[420px] glass-panel p-8 sm:p-10 rounded-2xl shadow-xl flex flex-col items-center justify-center text-center text-slate-400 space-y-4 border border-sky-500/20 bg-[#0a1324]/80">
                  <div className="w-16 h-16 rounded-2xl bg-slate-900 border border-sky-500/30 flex items-center justify-center text-sky-400">
                    <Eye className="w-8 h-8" />
                  </div>
                  <div className="max-w-md space-y-2">
                    <h3 className="font-bold text-lg text-white">
                      Ready for Eye Scan
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                      Upload a clear retinal photo on the left for {activePatient.name || 'this patient'} ({activePatient.eyeSide === 'RIGHT' ? 'Right Eye' : 'Left Eye'}) to see the risk grade, highlighted spots, and doctor review options here.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* VIEW 4: DOCTOR REVIEW / MACHINE CAPTURE / MY SCREENINGS */}
        {currentUser &&
          (activeTab === 'review' ||
            activeTab === 'doctor-portal' ||
            activeTab === 'machine-capture') && (
          isDoctor ? (
            <DoctorPortal
              activeSection={activeTab === 'machine-capture' ? 'machine-capture' : doctorTab}
              onSectionChange={(section) =>
                handleTabChange(section === 'machine-capture' ? 'machine-capture' : 'review')
              }
              onPendingCountChange={(count) => setDoctorPendingCount(count)}
              onNavigateHome={() => handleTabChange('home')}
              onOpenLoginModal={() => {
                setAuthRolePref('doctor');
                setAuthNoticeMessage(null);
                setIsAuthOpen(true);
              }}
            />
          ) : (
            <div className="space-y-6 pop-in">
              <div className="glass-panel p-5 sm:p-6 shadow-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-[rgba(70,170,255,0.2)]">
                <div className="flex items-center space-x-3.5 min-w-0">
                  <div className="w-11 h-11 rounded-2xl bg-[#35b6ff]/20 text-[#35b6ff] flex items-center justify-center border border-[#35b6ff]/40 shadow-[0_0_16px_rgba(53,182,255,0.25)] shrink-0">
                    <FileText className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <h1 className="font-heading font-black text-lg sm:text-xl text-white">
                      My Submitted Screenings
                    </h1>
                    <p className="text-xs text-[#9ab0c9] mt-0.5">
                      View the eye scans you submitted, track doctor verification status, and download reports.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <span className="px-3 py-1.5 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                    {screeningsList.length} {screeningsList.length === 1 ? 'Submission' : 'Submissions'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleTabChange('intake')}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#38bdf8] to-[#06b6d4] hover:from-[#7dd3fc] hover:to-[#22d3ee] text-[#04070d] font-bold text-xs transition shadow-md"
                  >
                    <PlusCircle className="w-4 h-4 shrink-0" />
                    <span>New Checkup</span>
                  </button>
                </div>
              </div>

              <PatientHistoryTable
                screenings={screeningsList}
                lang={lang}
                isUserView={true}
                currentUserName={currentUser.full_name}
                onStartNewCheckup={() => handleTabChange('intake')}
                onGoToScan={() => handleTabChange('studio')}
                onSelectScreening={(id) => {
                  handleSelectScreening(id);
                }}
              />
            </div>
          )
        )}

      </main>
      )}

      {/* Doctor Review Modal */}
      {isReviewOpen && activeScreening && (
        <DoctorReviewModal
          screening={activeScreening}
          lang={lang}
          onClose={() => setIsReviewOpen(false)}
          onSuccess={handleReviewSuccess}
        />
      )}

      {/* Clinical PDF Report Modal */}
      {isReportOpen && activeScreening && (
        <ReportModal
          screening={activeScreening}
          lang={lang}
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
