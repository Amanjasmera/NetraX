import React, { useEffect, useRef, useState } from 'react';
import {
  User,
  Calendar,
  Phone,
  Search,
  Droplets,
  HeartPulse,
  Loader2,
  CheckCircle2,
  X,
  Eye,
  Upload,
  AlertTriangle,
  RotateCcw,
  Send,
  PlusCircle,
  ShieldCheck,
} from 'lucide-react';
import { Language } from '../utils/language';
import { IqaResult, Patient, PatientVisitSummary, ScreeningDetail } from '../types';
import {
  searchPatientsByPhone,
  createPatientRecord,
  updatePatientRecord,
  uploadAndAnalyzeScreening,
} from '../services/api';
import { runClientFundusIqa } from '../utils/clientIqa';
import {
  COUNTRY_CODES,
  sanitizeCountryCode,
  splitPhoneIntoCountryAndLocal,
  validateClinicPhone,
} from '../utils/phoneUtils';

export const RECEPTION_DRAFT_STORAGE_KEY = 'netrax_reception_draft_v1';

interface SubmittedVisitBanner {
  visitId?: number | null;
  visitNumber: number;
  patientName: string;
  patientCode: string;
  eyeLabels: string[];
}

interface ReceptionDraftState {
  patientId?: number;
  patientCode: string;
  name: string;
  age: string;
  gender: string;
  countryCode: string;
  customCountryCode: string;
  phone: string;
  diabetesYears: string;
  bloodSugar: string;
  bloodPressure: string;
  priorEyeTreatment: string;
  phoneQuery: string;
  loadedVisitInfo: { count: number; lastDate?: string | null } | null;
  loadedPatientVisits: PatientVisitSummary[];
  submittedSummary: SubmittedVisitBanner | null;
}

function readReceptionDraft(): Partial<ReceptionDraftState> {
  try {
    const raw = sessionStorage.getItem(RECEPTION_DRAFT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export interface ActivePatientState {
  patientId?: number;
  patientCode?: string;
  visitId?: number;
  name: string;
  age: number;
  gender: string;
  eyeSide: 'RIGHT' | 'LEFT';
  phone?: string;
  email?: string;
  addressOrVillage?: string;
  diabetesYears?: number | null;
  bloodSugar?: string;
  bloodPressure?: string;
  hasHypertension?: boolean;
  priorEyeTreatment?: string;
  historyItems: string[];
  historyNote: string;
  symptomsItems: string[];
  symptomsNote: string;
  combinedHistory: string;
}

interface EyeUploadSlot {
  file: File | null;
  previewUrl: string | null;
  checking: boolean;
  iqa: IqaResult | null;
  checkError: string | null;
}

const emptyEyeSlot = (): EyeUploadSlot => ({
  file: null,
  previewUrl: null,
  checking: false,
  iqa: null,
  checkError: null,
});

const QUALITY_CAUSE_LABELS: Record<string, { badge: string; title: string; detail: string }> = {
  RETAKE_BLUR: {
    badge: 'Blurry',
    title: 'Image is Blurry — Retake Required',
    detail: 'Retinal vessels lack sharp focus. Clean lens, stabilize chin rest, and refocus before re-capturing.',
  },
  RETAKE_DARK: {
    badge: 'Too Dark',
    title: 'Too Dark / Underexposed — Retake Required',
    detail: 'Insufficient retinal illumination. Dim room lights, widen alignment, and increase flash brightness.',
  },
  RETAKE_GLARE: {
    badge: 'Glare',
    title: 'Overexposed / Glare — Retake Required',
    detail: 'Flash reflection or cornea glare washed out macular detail. Adjust camera angle and lower flash gain.',
  },
};

interface PatientIntakeProps {
  lang?: Language;
  initialPatient: ActivePatientState;
  onSaveAndProceed?: (patient: ActivePatientState) => void;
  onVisitSubmitted?: (results: ScreeningDetail[], patient: ActivePatientState) => void;
  onGoToDoctorCabin?: () => void;
}

export const PatientIntake: React.FC<PatientIntakeProps> = ({
  initialPatient,
  onSaveAndProceed,
  onVisitSubmitted,
}) => {
  const initialDraft = useRef<Partial<ReceptionDraftState>>(readReceptionDraft()).current;

  // Returning-patient instant lookup state
  const [phoneQuery, setPhoneQuery] = useState(initialDraft.phoneQuery || '');
  const [searchingPhone, setSearchingPhone] = useState(false);
  const [phoneMatches, setPhoneMatches] = useState<Patient[] | null>(null);
  const [phoneSearchError, setPhoneSearchError] = useState<string | null>(null);
  const [loadedVisitInfo, setLoadedVisitInfo] = useState<{ count: number; lastDate?: string | null } | null>(
    initialDraft.loadedVisitInfo ?? null
  );
  const [loadedPatientVisits, setLoadedPatientVisits] = useState<PatientVisitSummary[]>(
    Array.isArray(initialDraft.loadedPatientVisits) ? initialDraft.loadedPatientVisits : []
  );
  const searchMountedRef = useRef(false);

  // Patient registration state (restored seamlessly from sessionStorage draft)
  const [patientId, setPatientId] = useState<number | undefined>(
    initialDraft.patientId ?? initialPatient.patientId
  );
  const [patientCode, setPatientCode] = useState<string>(
    initialDraft.patientCode ?? initialPatient.patientCode ?? ''
  );
  const [name, setName] = useState(initialDraft.name ?? initialPatient.name ?? '');
  const [age, setAge] = useState(
    initialDraft.age ?? (initialPatient.age > 0 ? String(initialPatient.age) : '')
  );
  const [gender, setGender] = useState(initialDraft.gender ?? initialPatient.gender ?? 'Male');
  const initialPhoneSplit = splitPhoneIntoCountryAndLocal(
    initialDraft.phone ?? initialPatient.phone ?? ''
  );
  const initialCountryKnown = COUNTRY_CODES.some(
    (c) => c.code !== 'CUSTOM' && c.code === (initialDraft.countryCode || initialPhoneSplit.countryCode)
  );
  const [countryCode, setCountryCode] = useState<string>(
    initialDraft.countryCode
      ? initialDraft.countryCode
      : initialCountryKnown
      ? initialPhoneSplit.countryCode
      : 'CUSTOM'
  );
  const [customCountryCode, setCustomCountryCode] = useState<string>(
    initialDraft.customCountryCode ??
      (!initialCountryKnown ? initialPhoneSplit.countryCode : '+91')
  );
  const [phone, setPhone] = useState<string>(initialPhoneSplit.localNumber);
  const [phoneTouched, setPhoneTouched] = useState<boolean>(false);
  const [diabetesYears, setDiabetesYears] = useState(
    initialDraft.diabetesYears ??
      (initialPatient.diabetesYears !== null && initialPatient.diabetesYears !== undefined
        ? String(initialPatient.diabetesYears)
        : '')
  );
  const [bloodSugar, setBloodSugar] = useState(initialDraft.bloodSugar ?? initialPatient.bloodSugar ?? '');
  const [bloodPressure, setBloodPressure] = useState(
    initialDraft.bloodPressure ?? initialPatient.bloodPressure ?? ''
  );
  const [priorEyeTreatment, setPriorEyeTreatment] = useState(
    initialDraft.priorEyeTreatment ?? initialPatient.priorEyeTreatment ?? ''
  );

  // Dual OD / OS scan slots + live quality gate
  const [odSlot, setOdSlot] = useState<EyeUploadSlot>(emptyEyeSlot);
  const [osSlot, setOsSlot] = useState<EyeUploadSlot>(emptyEyeSlot);
  const odInputRef = useRef<HTMLInputElement>(null);
  const osInputRef = useRef<HTMLInputElement>(null);

  // Submission & reception confirmation banner state (no AI diagnosis or PDF on Reception Desk)
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedSummary, setSubmittedSummary] = useState<SubmittedVisitBanner | null>(
    initialDraft.submittedSummary ?? null
  );

  // Persist draft across tab switches & browser refreshes
  useEffect(() => {
    try {
      const payload: ReceptionDraftState = {
        patientId,
        patientCode,
        name,
        age,
        gender,
        countryCode,
        customCountryCode,
        phone,
        diabetesYears,
        bloodSugar,
        bloodPressure,
        priorEyeTreatment,
        phoneQuery,
        loadedVisitInfo,
        loadedPatientVisits,
        submittedSummary,
      };
      sessionStorage.setItem(RECEPTION_DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore sessionStorage quota issues
    }
  }, [
    patientId,
    patientCode,
    name,
    age,
    gender,
    countryCode,
    customCountryCode,
    phone,
    diabetesYears,
    bloodSugar,
    bloodPressure,
    priorEyeTreatment,
    phoneQuery,
    loadedVisitInfo,
    loadedPatientVisits,
    submittedSummary,
  ]);

  const handlePhoneLookup = async (overrideQuery?: string) => {
    const q = (overrideQuery !== undefined ? overrideQuery : phoneQuery).trim();
    if (!q) {
      setPhoneMatches(null);
      setPhoneSearchError(null);
      return;
    }
    setSearchingPhone(true);
    setPhoneSearchError(null);
    try {
      const results = await searchPatientsByPhone(q);
      setPhoneMatches(results);
    } catch (err: any) {
      setPhoneSearchError(err?.message || 'Unable to search patient directory');
      setPhoneMatches(null);
    } finally {
      setSearchingPhone(false);
    }
  };

  // Auto-lookup returning patients as reception types >= 3 characters
  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return;
    }
    const q = phoneQuery.trim();
    if (!q) {
      setPhoneMatches(null);
      setPhoneSearchError(null);
      return;
    }
    if (q.length < 3) return;
    const timer = window.setTimeout(() => {
      handlePhoneLookup(q);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [phoneQuery]);

  const applyRepeatPatient = (p: Patient) => {
    const resolvedId = typeof p.id === 'number' ? p.id : Number(p.id) || undefined;
    const resolvedCode = p.patient_code || '';
    const resolvedName = p.full_name || '';
    const resolvedAge = p.age ? String(p.age) : '';
    const resolvedGender = p.gender || 'Male';
    const resolvedPhone = p.phone || '';
    const splitPhone = splitPhoneIntoCountryAndLocal(resolvedPhone);
    const knownCc = COUNTRY_CODES.some(
      (c) => c.code !== 'CUSTOM' && c.code === splitPhone.countryCode
    );
    const resolvedYears =
      p.diabetes_duration_years !== null && p.diabetes_duration_years !== undefined
        ? String(p.diabetes_duration_years)
        : p.diabetes_years !== null && p.diabetes_years !== undefined
        ? String(p.diabetes_years)
        : '';
    const resolvedSugar = p.blood_sugar_mg_dl || p.blood_sugar || '';
    const resolvedBp = p.blood_pressure || '';
    const resolvedTx = p.prior_treatment || p.prior_eye_treatment || '';
    const priorVisits = Array.isArray(p.visits) ? p.visits : [];
    const visitCount = p.visit_count ?? priorVisits.length;

    setPatientId(resolvedId);
    setPatientCode(resolvedCode);
    setName(resolvedName);
    setAge(resolvedAge);
    setGender(resolvedGender);
    setCountryCode(knownCc ? splitPhone.countryCode : 'CUSTOM');
    setCustomCountryCode(splitPhone.countryCode);
    setPhone(splitPhone.localNumber);
    setPhoneTouched(false);
    setDiabetesYears(resolvedYears);
    setBloodSugar(resolvedSugar);
    setBloodPressure(resolvedBp);
    setPriorEyeTreatment(resolvedTx);
    setLoadedVisitInfo({
      count: visitCount,
      lastDate: p.latest_visit_date || (priorVisits[0]?.visit_date ?? null),
    });
    setLoadedPatientVisits(priorVisits);
    setPhoneMatches(null);
    setSubmitError(null);
    setSubmittedSummary(null);

    onSaveAndProceed?.({
      ...initialPatient,
      patientId: resolvedId,
      patientCode: resolvedCode || undefined,
      name: resolvedName,
      age: Number(resolvedAge) || 0,
      gender: resolvedGender,
      phone: resolvedPhone,
      diabetesYears: resolvedYears !== '' ? Number(resolvedYears) : null,
      bloodSugar: resolvedSugar,
      bloodPressure: resolvedBp,
      priorEyeTreatment: resolvedTx,
    });
  };

  const clearPatientForm = () => {
    setPatientId(undefined);
    setPatientCode('');
    setName('');
    setAge('');
    setGender('Male');
    setCountryCode('+91');
    setCustomCountryCode('+91');
    setPhone('');
    setPhoneTouched(false);
    setDiabetesYears('');
    setBloodSugar('');
    setBloodPressure('');
    setPriorEyeTreatment('');
    setLoadedVisitInfo(null);
    setLoadedPatientVisits([]);
    setPhoneQuery('');
    setPhoneMatches(null);
    setSubmitError(null);
    resetEyeSlot('OD');
    resetEyeSlot('OS');
    setSubmittedSummary(null);
    try {
      sessionStorage.removeItem(RECEPTION_DRAFT_STORAGE_KEY);
    } catch {
      // Ignore storage error
    }
  };

  const resetEyeSlot = (side: 'OD' | 'OS') => {
    const setter = side === 'OD' ? setOdSlot : setOsSlot;
    setter((prev) => {
      if (prev.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return emptyEyeSlot();
    });
    const ref = side === 'OD' ? odInputRef : osInputRef;
    if (ref.current) ref.current.value = '';
  };

  const handleSelectEyeFile = async (side: 'OD' | 'OS', file: File) => {
    const setter = side === 'OD' ? setOdSlot : setOsSlot;
    const objectUrl = URL.createObjectURL(file);
    setSubmittedSummary(null);
    setSubmitError(null);
    setter((prev) => {
      if (prev.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return {
        file,
        previewUrl: objectUrl,
        checking: true,
        iqa: null,
        checkError: null,
      };
    });

    try {
      const iqaRes = await runClientFundusIqa(file);
      setter((prev) => ({
        ...prev,
        checking: false,
        iqa: iqaRes,
      }));
    } catch (err: any) {
      setter((prev) => ({
        ...prev,
        checking: false,
        checkError: err?.message || 'Quality check failed.',
      }));
    }
  };

  const getSlotStatus = (slot: EyeUploadSlot): 'empty' | 'checking' | 'pass' | 'retake' | 'error' => {
    if (!slot.file) return 'empty';
    if (slot.checking) return 'checking';
    if (slot.checkError) return 'error';
    if (!slot.iqa) return 'error';
    const rawStatus = (slot.iqa.status || (slot.iqa.passed ? 'PASS' : 'RETAKE_BLUR')).toUpperCase();
    return rawStatus === 'PASS' && slot.iqa.passed ? 'pass' : 'retake';
  };

  const odState = getSlotStatus(odSlot);
  const osState = getSlotStatus(osSlot);
  const hasAnyPassEye = odState === 'pass' || osState === 'pass';
  const hasBlockedRetakeEye = odState === 'retake' || osState === 'retake' || odState === 'error' || osState === 'error';
  const isCheckingAnyEye = odState === 'checking' || osState === 'checking';

  const effectiveCountryCode =
    countryCode === 'CUSTOM' ? sanitizeCountryCode(customCountryCode) : countryCode;
  const phoneValidation = validateClinicPhone(phone, effectiveCountryCode);
  const showPhoneError = Boolean((phoneTouched || phone.trim().length > 0) && !phoneValidation.valid);

  const canSubmitVisit =
    Boolean(name.trim()) &&
    Boolean(age.trim()) &&
    phoneValidation.valid &&
    hasAnyPassEye &&
    !hasBlockedRetakeEye &&
    !isCheckingAnyEye &&
    !submitting;

  const handleSubmitVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!name.trim() || !phone.trim() || !age.trim()) {
      setPhoneTouched(true);
      setSubmitError('Full Name, Age, and Phone Number are required before pushing scans.');
      return;
    }
    if (!phoneValidation.valid) {
      setPhoneTouched(true);
      setSubmitError(phoneValidation.error || 'Enter a valid 10-digit mobile number.');
      return;
    }
    if (hasBlockedRetakeEye) {
      setSubmitError('One or more fundus photos failed the quality gate. Please retake or clear failed photos first.');
      return;
    }
    if (!hasAnyPassEye) {
      setSubmitError('Please upload at least one clear fundus photo (OD or OS) that passes the quality gate.');
      return;
    }

    const parsedAge = Math.min(125, Math.max(0, parseInt(age, 10) || 45));
    const parsedDiabetesYears =
      diabetesYears.trim() !== '' && !Number.isNaN(Number(diabetesYears))
        ? Number(diabetesYears)
        : null;

    setSubmitting(true);
    try {
      const e164Phone = phoneValidation.e164;
      const patientPayload = {
        patient_code: !patientId && patientCode.trim() ? patientCode.trim() : undefined,
        full_name: name.trim(),
        age: parsedAge,
        gender,
        phone: e164Phone,
        diabetes_years: parsedDiabetesYears,
        blood_sugar: bloodSugar.trim() || null,
        blood_pressure: bloodPressure.trim() || null,
        prior_eye_treatment: priorEyeTreatment.trim() || null,
      };

      const savedPatient = patientId
        ? await updatePatientRecord(patientId, patientPayload)
        : await createPatientRecord(patientPayload);

      const resolvedPatientId =
        typeof savedPatient.id === 'number' ? savedPatient.id : Number(savedPatient.id);
      const resolvedPatientCode = savedPatient.patient_code || patientCode.trim() || undefined;
      setPatientId(resolvedPatientId);
      if (resolvedPatientCode) setPatientCode(resolvedPatientCode);

      let sharedVisitId: number | undefined;
      const results: ScreeningDetail[] = [];

      const eyesToUpload: { side: 'RIGHT' | 'LEFT'; file: File }[] = [];
      if (odState === 'pass' && odSlot.file) eyesToUpload.push({ side: 'RIGHT', file: odSlot.file });
      if (osState === 'pass' && osSlot.file) eyesToUpload.push({ side: 'LEFT', file: osSlot.file });

      const totalEyes = eyesToUpload.length;
      for (let idx = 0; idx < totalEyes; idx++) {
        const eyeItem = eyesToUpload[idx];
        const eyeLabel = eyeItem.side === 'RIGHT' ? 'Right Eye (OD)' : 'Left Eye (OS)';
        setSubmitProgress(`Analyzing ${eyeLabel} (${idx + 1}/${totalEyes})...`);
        const fd = new FormData();
        fd.append('file', eyeItem.file);
        fd.append('patient_name', savedPatient.full_name);
        fd.append('age', String(savedPatient.age));
        fd.append('gender', savedPatient.gender);
        fd.append('eye_side', eyeItem.side);
        fd.append('patient_phone', savedPatient.phone || e164Phone);
        fd.append('patient_id', String(resolvedPatientId));
        if (sharedVisitId !== undefined) {
          fd.append('visit_id', String(sharedVisitId));
        }
        if (parsedDiabetesYears !== null) {
          fd.append('diabetes_years', String(parsedDiabetesYears));
        }
        if (bloodSugar.trim()) fd.append('blood_sugar', bloodSugar.trim());
        if (bloodPressure.trim()) fd.append('blood_pressure', bloodPressure.trim());
        if (priorEyeTreatment.trim()) fd.append('prior_eye_treatment', priorEyeTreatment.trim());
        fd.append('diabetes_history', savedPatient.diabetes_history || 'Type 2 Diabetes');

        const scanResult = await uploadAndAnalyzeScreening(fd);
        if (scanResult.visit_id && sharedVisitId === undefined) {
          sharedVisitId = scanResult.visit_id;
        }
        results.push(scanResult);
      }

      const nextState: ActivePatientState = {
        ...initialPatient,
        patientId: resolvedPatientId,
        patientCode: resolvedPatientCode,
        visitId: sharedVisitId,
        name: savedPatient.full_name,
        age: savedPatient.age,
        gender: savedPatient.gender,
        phone: savedPatient.phone || e164Phone,
        diabetesYears: savedPatient.diabetes_years ?? parsedDiabetesYears,
        bloodSugar: savedPatient.blood_sugar || bloodSugar.trim(),
        bloodPressure: savedPatient.blood_pressure || bloodPressure.trim(),
        priorEyeTreatment: savedPatient.prior_eye_treatment || priorEyeTreatment.trim(),
      };

      const nextVisitNumber = (loadedVisitInfo?.count ?? 0) + 1;
      const eyeLabels = results.map((r) => {
        const up = String(r.eye_side || '').toUpperCase();
        return up.includes('LEFT') || up.includes('OS') ? 'OS' : 'OD';
      });
      setSubmittedSummary({
        visitId: sharedVisitId ?? results[0]?.visit_id ?? null,
        visitNumber: nextVisitNumber,
        patientName: savedPatient.full_name,
        patientCode: resolvedPatientCode || `NX-${resolvedPatientId}`,
        eyeLabels,
      });
      setLoadedVisitInfo({
        count: nextVisitNumber,
        lastDate: new Date().toISOString(),
      });
      onSaveAndProceed?.(nextState);
      onVisitSubmitted?.(results, nextState);
    } catch (err: any) {
      setSubmitError(err?.message || 'Failed to register visit and run AI diagnostic screening.');
    } finally {
      setSubmitProgress(null);
      setSubmitting(false);
    }
  };

  const renderEyeDropzone = (
    side: 'OD' | 'OS',
    label: string,
    slot: EyeUploadSlot,
    slotStatus: 'empty' | 'checking' | 'pass' | 'retake' | 'error',
    inputRef: React.RefObject<HTMLInputElement>
  ) => {
    const rawStatus = (slot.iqa?.status || (slot.iqa?.passed ? 'PASS' : 'RETAKE_BLUR')).toUpperCase();
    const causeMeta = QUALITY_CAUSE_LABELS[rawStatus] || {
      badge: rawStatus,
      title: 'Quality Check Failed — Retake Required',
      detail: slot.iqa?.reason || slot.iqa?.recapture_instructions || 'Please recapture a clear, well-lit retinal photo.',
    };

    return (
      <div
        className={`rounded-2xl border p-4 space-y-3 transition-all ${
          slotStatus === 'retake' || slotStatus === 'error'
            ? 'bg-rose-950/25 border-rose-500/60'
            : slotStatus === 'pass'
            ? 'bg-emerald-950/20 border-emerald-500/50'
            : 'bg-slate-950/60 border-white/10'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center space-x-2">
            <Eye className="w-4 h-4 text-sky-400 shrink-0" />
            <span className="text-xs sm:text-sm font-bold text-white">{label}</span>
          </div>

          {slotStatus === 'pass' && slot.iqa && (
            <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>PASS ({Math.round((slot.iqa.score ?? 1) * 100)}%)</span>
            </span>
          )}
          {slotStatus === 'retake' && (
            <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/45">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>{causeMeta.badge}</span>
            </span>
          )}
          {slotStatus === 'checking' && (
            <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/35">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Checking IQA...</span>
            </span>
          )}
        </div>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleSelectEyeFile(side, f);
          }}
        />

        {!slot.previewUrl ? (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f) handleSelectEyeFile(side, f);
            }}
            onClick={() => inputRef.current?.click()}
            className="h-44 rounded-xl border-2 border-dashed border-sky-500/30 hover:border-sky-400 bg-slate-900/60 hover:bg-slate-900 cursor-pointer flex flex-col items-center justify-center text-center p-4 space-y-2 transition"
          >
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-300">
              <Upload className="w-5 h-5" />
            </div>
            <p className="text-xs font-semibold text-white">Drop or select {label} fundus photo</p>
            <p className="text-[11px] text-slate-400">Instant image quality check runs automatically</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="relative h-44 rounded-xl overflow-hidden bg-slate-950 border border-white/10 flex items-center justify-center">
              <img
                src={slot.previewUrl}
                alt={`${label} preview`}
                className="w-full h-full object-contain"
              />
              <button
                type="button"
                onClick={() => resetEyeSlot(side)}
                className="absolute top-2 right-2 p-1.5 rounded-lg bg-slate-950/85 hover:bg-slate-900 text-slate-300 hover:text-white border border-white/15 transition"
                title={`Remove ${label} photo`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {slotStatus === 'retake' && (
              <div className="p-3 rounded-xl bg-rose-950/65 border border-rose-500/60 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold text-rose-200">{causeMeta.title}</p>
                    <p className="text-[11px] text-rose-200/90 mt-0.5 leading-relaxed">
                      {slot.iqa?.reason || causeMeta.detail}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    resetEyeSlot(side);
                    setTimeout(() => inputRef.current?.click(), 20);
                  }}
                  className="w-full py-2 px-3 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-bold text-xs flex items-center justify-center space-x-1.5 transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Retake Image ({causeMeta.badge})</span>
                </button>
              </div>
            )}

            {slotStatus === 'error' && (
              <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/50 text-xs text-rose-200 flex items-center justify-between gap-2">
                <span>{slot.checkError || 'Unable to verify image quality.'}</span>
                <button
                  type="button"
                  onClick={() => resetEyeSlot(side)}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/25 text-rose-100 font-semibold"
                >
                  Clear
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 pop-in">
      {/* Compact Workspace Header */}
      <div className="p-5 rounded-2xl border border-sky-500/20 bg-[#0b1324] shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center space-x-2">
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30">
              Reception Desk
            </span>
            {patientCode && (
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-teal-500/15 text-teal-300 border border-teal-500/35">
                {patientCode}
              </span>
            )}
          </div>
          <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
            Patient Intake, Quality-Gated OD/OS Capture &amp; Queue Dispatch
          </h1>
          <p className="text-xs text-slate-400">
            Search returning patients by phone/ID or register a new visit. Only clear OD/OS fundus scans passing the OpenCV Quality Gate reach the Doctor Cabin.
          </p>
        </div>

        {/* Instant Returning Patient Lookup */}
        <div className="flex flex-col sm:flex-row gap-2 shrink-0 w-full lg:w-auto lg:min-w-[400px]">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              id="repeat-patient-phone-search"
              type="text"
              value={phoneQuery}
              onChange={(e) => setPhoneQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handlePhoneLookup();
                }
              }}
              placeholder="Lookup by Phone Number or Patient ID..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-teal-400 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => handlePhoneLookup()}
            disabled={searchingPhone}
            className="px-4 py-2 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs flex items-center justify-center space-x-1.5 transition disabled:opacity-50"
          >
            {searchingPhone ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
            <span>Find Patient</span>
          </button>
          {(patientId || name || phone) && (
            <button
              type="button"
              onClick={clearPatientForm}
              className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs font-semibold text-slate-300 hover:text-white transition"
            >
              New Patient
            </button>
          )}
        </div>
      </div>

      {/* Returning Patient Search Results Drawer */}
      {(phoneSearchError || phoneMatches !== null || loadedVisitInfo) && (
        <div className="p-4 rounded-2xl bg-[#0b1324] border border-teal-500/30 space-y-2.5">
          {phoneSearchError && <p className="text-xs text-rose-300">{phoneSearchError}</p>}

          {loadedVisitInfo && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-teal-200">
                <div className="flex items-center flex-wrap gap-2">
                  <CheckCircle2 className="w-4 h-4 text-teal-400 shrink-0" />
                  <span>
                    Loaded existing profile <b className="font-mono">{patientCode}</b> ({name})
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-teal-500/20 border border-teal-400/45 text-teal-200 text-[11px] font-bold">
                    Previous Visits ({loadedVisitInfo.count})
                  </span>
                  {loadedVisitInfo.lastDate && (
                    <span className="text-[11px] text-slate-400">
                      Latest: {new Date(loadedVisitInfo.lastDate).toLocaleDateString()}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={clearPatientForm}
                  className="text-xs text-slate-400 hover:text-white underline"
                >
                  Reset Form
                </button>
              </div>

              {loadedPatientVisits.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 pt-1">
                  {loadedPatientVisits.slice(0, 3).map((v) => (
                    <div
                      key={v.visit_id}
                      className="p-2.5 rounded-xl bg-slate-950/75 border border-white/10 text-[11px] text-slate-300 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-sky-300">
                          Visit #{v.visit_number}
                        </span>
                        <span className="text-slate-400">
                          {new Date(v.visit_date).toLocaleDateString()}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {v.scans.map((sc) => (
                          <span
                            key={sc.scan_id}
                            className="px-2 py-0.5 rounded bg-slate-900 border border-white/10 font-mono text-[10px] text-slate-200"
                          >
                            {sc.eye_side}: G{sc.verified_grade}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {phoneMatches !== null && (
            phoneMatches.length === 0 ? (
              <p className="text-xs text-slate-400">
                No returning patient matched &ldquo;{phoneQuery}&rdquo;. Register them below as a new clinic patient.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {phoneMatches.map((m) => (
                  <button
                    key={String(m.id)}
                    type="button"
                    onClick={() => applyRepeatPatient(m)}
                    className="p-3 rounded-xl bg-slate-950/80 hover:bg-slate-900 border border-teal-500/30 hover:border-teal-400 text-left transition flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center space-x-1.5 flex-wrap">
                        <span className="text-[11px] font-mono font-bold text-teal-300">
                          {m.patient_code || `ID-${m.id}`}
                        </span>
                        <span className="text-xs font-bold text-white truncate">{m.full_name}</span>
                      </div>
                      <p className="text-[11px] text-slate-400 truncate">
                        {m.age}y • {m.gender} • {m.phone || 'No phone'}
                      </p>
                      <span className="inline-block px-2 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/30 text-[10px] font-semibold text-sky-300">
                        Previous Visits ({m.visit_count ?? m.visits?.length ?? 0})
                      </span>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-teal-500/15 text-teal-300 text-[11px] font-semibold shrink-0">
                      Load
                    </span>
                  </button>
                ))}
              </div>
            )
          )}
        </div>
      )}

      {/* Main Two-Column Clinical Registration + OD/OS Capture Workspace */}
      <form onSubmit={handleSubmitVisit} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column (5 Cols): Patient Demographics & Vitals */}
        <div className="lg:col-span-5 min-w-0 p-5 rounded-2xl bg-[#0b1324] border border-white/10 shadow-xl space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-white/10">
            <h2 className="text-sm font-bold text-white flex items-center space-x-2">
              <User className="w-4 h-4 text-sky-400" />
              <span>1. Patient Profile &amp; Systemic Vitals</span>
            </h2>
            {patientId && (
              <span className="text-[11px] text-teal-300 font-semibold">Updating Existing Profile</span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor="patient-code-input" className="block text-xs font-medium text-slate-300 mb-1">
                Unique Patient ID
              </label>
              <input
                id="patient-code-input"
                type="text"
                value={patientCode}
                onChange={(e) => setPatientCode(e.target.value)}
                disabled={Boolean(patientId)}
                placeholder="Auto: NX-2026-XXXX"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs font-mono text-white placeholder-slate-500 disabled:opacity-70 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="patient-phone" className="block text-xs font-medium text-slate-300 mb-1">
                Phone Number <span className="text-rose-400">*</span>
              </label>
              <div className="flex items-stretch gap-1.5">
                <select
                  aria-label="Country Code"
                  value={countryCode}
                  onChange={(e) => {
                    const next = e.target.value;
                    setCountryCode(next);
                    if (next !== 'CUSTOM') setCustomCountryCode(next);
                  }}
                  className="px-2 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-[11px] font-mono text-white focus:outline-none shrink-0"
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
                {countryCode === 'CUSTOM' && (
                  <input
                    type="text"
                    aria-label="Custom Country Code"
                    value={customCountryCode}
                    onChange={(e) => setCustomCountryCode(e.target.value)}
                    placeholder="+91"
                    className="w-16 px-2 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs font-mono text-white focus:outline-none shrink-0"
                  />
                )}
                <div className="relative flex-1 min-w-0">
                  <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="patient-phone"
                    type="tel"
                    inputMode="numeric"
                    required
                    value={phone}
                    onBlur={() => setPhoneTouched(true)}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={effectiveCountryCode === '+91' ? '9876543210' : 'Mobile number'}
                    className={`w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border text-xs font-mono text-white placeholder-slate-500 focus:outline-none ${
                      showPhoneError
                        ? 'border-rose-500/70 focus:border-rose-400'
                        : 'border-white/15 focus:border-sky-400'
                    }`}
                  />
                </div>
              </div>
              {showPhoneError && (
                <p className="mt-1 text-[11px] font-medium text-rose-400">
                  {phoneValidation.error}
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="patient-full-name" className="block text-xs font-medium text-slate-300 mb-1">
                Full Name <span className="text-rose-400">*</span>
              </label>
              <input
                id="patient-full-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ramesh Kumar Patel"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="patient-age" className="block text-xs font-medium text-slate-300 mb-1">
                Age (Years) <span className="text-rose-400">*</span>
              </label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="patient-age"
                  type="number"
                  required
                  min={1}
                  max={125}
                  value={age}
                  onChange={(e) => setAge(e.target.value)}
                  placeholder="e.g. 54"
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white placeholder-slate-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label htmlFor="patient-gender" className="block text-xs font-medium text-slate-300 mb-1">
                Gender <span className="text-rose-400">*</span>
              </label>
              <select
                id="patient-gender"
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white focus:outline-none"
              >
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
            </div>

            <div>
              <label htmlFor="diabetes-years" className="block text-xs font-medium text-slate-300 mb-1">
                Diabetes Duration (Years)
              </label>
              <input
                id="diabetes-years"
                type="number"
                step="0.5"
                min={0}
                max={80}
                value={diabetesYears}
                onChange={(e) => setDiabetesYears(e.target.value)}
                placeholder="e.g. 8"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-amber-400 text-xs text-white placeholder-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="blood-sugar" className="block text-xs font-medium text-slate-300 mb-1 flex items-center space-x-1">
                <Droplets className="w-3.5 h-3.5 text-amber-400" />
                <span>Blood Sugar (mg/dL)</span>
              </label>
              <input
                id="blood-sugar"
                type="text"
                value={bloodSugar}
                onChange={(e) => setBloodSugar(e.target.value)}
                placeholder="e.g. 185 mg/dL"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-amber-400 text-xs text-white placeholder-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="blood-pressure" className="block text-xs font-medium text-slate-300 mb-1 flex items-center space-x-1">
                <HeartPulse className="w-3.5 h-3.5 text-amber-400" />
                <span>Blood Pressure</span>
              </label>
              <input
                id="blood-pressure"
                type="text"
                value={bloodPressure}
                onChange={(e) => setBloodPressure(e.target.value)}
                placeholder="e.g. 130/85 mmHg"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-amber-400 text-xs text-white placeholder-slate-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="prior-treatment" className="block text-xs font-medium text-slate-300 mb-1">
                Prior Eye Treatment
              </label>
              <input
                id="prior-treatment"
                type="text"
                value={priorEyeTreatment}
                onChange={(e) => setPriorEyeTreatment(e.target.value)}
                placeholder="e.g. Laser 2024 or None"
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-white/15 focus:border-sky-400 text-xs text-white placeholder-slate-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Right Column (7 Cols): Separate OD / OS Fundus Upload + Quality Gate */}
        <div className="lg:col-span-7 min-w-0 p-5 rounded-2xl bg-[#0b1324] border border-white/10 shadow-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/10">
            <h2 className="text-sm font-bold text-white flex items-center space-x-2">
              <Eye className="w-4 h-4 text-teal-400" />
              <span>2. Fundus Image Capture (OD / OS) &amp; Automated Quality Gate</span>
            </h2>
            <span className="text-[11px] text-slate-400">Upload one or both eyes</span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {renderEyeDropzone('OD', 'Right Eye (OD)', odSlot, odState, odInputRef)}
            {renderEyeDropzone('OS', 'Left Eye (OS)', osSlot, osState, osInputRef)}
          </div>

          {submitError && (
            <div className="p-3 rounded-xl bg-rose-950/60 border border-rose-500/50 text-xs text-rose-200 flex items-center space-x-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-white/10">
            <div className="text-xs text-slate-400">
              {hasBlockedRetakeEye ? (
                <span className="text-rose-300 font-semibold">
                  Submission blocked: retake or clear the flagged image above before submitting.
                </span>
              ) : isCheckingAnyEye ? (
                <span className="text-sky-300">Running instant sharpness &amp; exposure checks...</span>
              ) : hasAnyPassEye ? (
                <span className="text-emerald-300 font-medium">
                  Quality gate passed ({odState === 'pass' && osState === 'pass' ? 'OD + OS ready' : odState === 'pass' ? 'OD ready' : 'OS ready'}). Ready for Doctor Cabin queue.
                </span>
              ) : (
                <span>Select at least one fundus photograph to trigger quality validation.</span>
              )}
            </div>

            <button
              type="submit"
              disabled={!canSubmitVisit}
              className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-teal-400 hover:from-sky-400 hover:to-teal-300 text-slate-950 font-bold text-xs sm:text-sm flex items-center justify-center space-x-2 shadow-lg transition disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              <span>{submitting ? (submitProgress || 'Analyzing & Pushing to Queue...') : 'Submit Visit to Doctor Queue'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Minimalist Reception Queue Dispatch Confirmation (Zero AI Diagnosis / PDF Before Doctor Sign-Off) */}
      {submittedSummary && (
        <div className="p-5 rounded-2xl bg-[#0b1324] border border-emerald-500/40 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/35 text-emerald-400 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-white">
                Visit #{submittedSummary.visitNumber} Sent to Doctor Cabin Queue
              </h3>
              <p className="text-xs text-slate-300 mt-0.5">
                Patient: <span className="text-white font-semibold">{submittedSummary.patientName}</span>{' '}
                (<span className="font-mono text-teal-300">{submittedSummary.patientCode}</span>) •{' '}
                {submittedSummary.eyeLabels.length >= 2
                  ? 'OD & OS scans'
                  : `${submittedSummary.eyeLabels[0] || 'Retinal'} scan`}{' '}
                queued for clinician review
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={clearPatientForm}
            className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-sky-500 to-teal-400 hover:from-sky-400 hover:to-teal-300 text-slate-950 text-xs sm:text-sm font-bold inline-flex items-center justify-center space-x-1.5 shadow-lg transition shrink-0"
          >
            <PlusCircle className="w-4 h-4" />
            <span>+ Register Next Patient</span>
          </button>
        </div>
      )}
    </div>
  );
};
