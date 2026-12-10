import React, { useState } from 'react';
import {
  User,
  Calendar,
  Users,
  Eye,
  Phone,
  Mail,
  ArrowRight,
  Check,
  Sparkles,
  Search,
  MapPin,
  Activity,
  Droplets,
  HeartPulse,
  Loader2,
  CheckCircle2,
  X,
} from 'lucide-react';
import { Language, translations } from '../utils/language';
import { Patient } from '../types';
import {
  searchPatientsByPhone,
  createPatientRecord,
  updatePatientRecord,
} from '../services/api';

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

interface PatientIntakeProps {
  lang: Language;
  initialPatient: ActivePatientState;
  onSaveAndProceed: (patient: ActivePatientState) => void;
  onSwitchToDemo: () => void;
}

const HISTORY_OPTIONS = [
  { id: 'diabetes', labelEn: 'Diabetes (Type 1 or 2)', labelHi: 'डायबिटीज (शुगर)' },
  { id: 'hypertension', labelEn: 'High Blood Pressure', labelHi: 'उच्च रक्तचाप (बीपी)' },
  { id: 'prior_surgery', labelEn: 'Previous Eye Surgery / Laser', labelHi: 'पिछली आँख सर्जरी / लेजर' },
  { id: 'cataract', labelEn: 'Cataract Diagnosed', labelHi: 'मोतियाबिंद' },
  { id: 'none', labelEn: 'No Known Medical History', labelHi: 'कोई बीमारी नहीं' },
];

const SYMPTOM_OPTIONS = [
  { id: 'blurred_vision', labelEn: 'Blurred Vision', labelHi: 'धुंधला दिखना' },
  { id: 'floaters', labelEn: 'Floaters / Black Spots', labelHi: 'काले धब्बे' },
  { id: 'eye_pain', labelEn: 'Eye Pain or Strain', labelHi: 'आँख में दर्द / खिंचाव' },
  { id: 'night_vision', labelEn: 'Difficulty in Low Light', labelHi: 'कम रोशनी में कम दिखना' },
  { id: 'routine_checkup', labelEn: 'No Current Symptoms (Routine Checkup)', labelHi: 'नियमित जांच (कोई दिक्कत नहीं)' },
];

export const PatientIntake: React.FC<PatientIntakeProps> = ({
  lang,
  initialPatient,
  onSaveAndProceed,
  onSwitchToDemo,
}) => {
  const t = translations[lang];

  const [patientId, setPatientId] = useState<number | undefined>(initialPatient.patientId);
  const [patientCode, setPatientCode] = useState<string | undefined>(initialPatient.patientCode);
  const [name, setName] = useState(initialPatient.name || '');
  const [age, setAge] = useState(initialPatient.age > 0 ? String(initialPatient.age) : '');
  const [gender, setGender] = useState(initialPatient.gender || 'Male');
  const [eyeSide, setEyeSide] = useState<'RIGHT' | 'LEFT'>(initialPatient.eyeSide || 'RIGHT');
  const [phone, setPhone] = useState(initialPatient.phone || '');
  const [email, setEmail] = useState(initialPatient.email || '');
  const [addressOrVillage, setAddressOrVillage] = useState(initialPatient.addressOrVillage || '');
  const [diabetesYears, setDiabetesYears] = useState(
    initialPatient.diabetesYears !== null && initialPatient.diabetesYears !== undefined
      ? String(initialPatient.diabetesYears)
      : ''
  );
  const [bloodSugar, setBloodSugar] = useState(initialPatient.bloodSugar || '');
  const [bloodPressure, setBloodPressure] = useState(initialPatient.bloodPressure || '');
  const [hasHypertension, setHasHypertension] = useState(Boolean(initialPatient.hasHypertension));
  const [priorEyeTreatment, setPriorEyeTreatment] = useState(initialPatient.priorEyeTreatment || '');

  const [historyItems, setHistoryItems] = useState<string[]>(initialPatient.historyItems || []);
  const [historyNote, setHistoryNote] = useState(initialPatient.historyNote || '');

  const [symptomsItems, setSymptomsItems] = useState<string[]>(initialPatient.symptomsItems || []);
  const [symptomsNote, setSymptomsNote] = useState(initialPatient.symptomsNote || '');

  // Phone search for repeat clinic patients
  const [phoneQuery, setPhoneQuery] = useState('');
  const [searchingPhone, setSearchingPhone] = useState(false);
  const [phoneMatches, setPhoneMatches] = useState<Patient[] | null>(null);
  const [phoneSearchError, setPhoneSearchError] = useState<string | null>(null);
  const [savingPatient, setSavingPatient] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handlePhoneLookup = async () => {
    const q = phoneQuery.trim();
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

  const applyRepeatPatient = (p: Patient) => {
    setPatientId(typeof p.id === 'number' ? p.id : Number(p.id) || undefined);
    setPatientCode(p.patient_code || undefined);
    setName(p.full_name || '');
    setAge(p.age ? String(p.age) : '');
    setGender(p.gender || 'Male');
    setPhone(p.phone || '');
    setEmail(p.email || '');
    setAddressOrVillage(p.address_or_village || '');
    setDiabetesYears(
      p.diabetes_years !== null && p.diabetes_years !== undefined ? String(p.diabetes_years) : ''
    );
    setBloodSugar(p.blood_sugar || '');
    setBloodPressure(p.blood_pressure || '');
    setHasHypertension(Boolean(p.has_hypertension));
    setPriorEyeTreatment(p.prior_eye_treatment || '');
    setHistoryNote(p.diabetes_history || '');
    setSymptomsNote(p.eye_symptoms || p.symptoms || '');
    setPhoneMatches(null);
    setSaveError(null);
  };

  const clearLoadedPatient = () => {
    setPatientId(undefined);
    setPatientCode(undefined);
    setName('');
    setAge('');
    setPhone('');
    setEmail('');
    setAddressOrVillage('');
    setDiabetesYears('');
    setBloodSugar('');
    setBloodPressure('');
    setHasHypertension(false);
    setPriorEyeTreatment('');
    setHistoryItems([]);
    setHistoryNote('');
    setSymptomsItems([]);
    setSymptomsNote('');
    setPhoneQuery('');
    setPhoneMatches(null);
    setSaveError(null);
  };

  const toggleHistoryItem = (itemLabel: string) => {
    if (itemLabel.includes('No Known') || itemLabel.includes('कोई बीमारी नहीं')) {
      setHistoryItems(historyItems.includes(itemLabel) ? [] : [itemLabel]);
      setHasHypertension(false);
      return;
    }
    const filtered = historyItems.filter((i) => !i.includes('No Known') && !i.includes('कोई बीमारी नहीं'));
    if (filtered.includes(itemLabel)) {
      const next = filtered.filter((i) => i !== itemLabel);
      setHistoryItems(next);
      if (itemLabel.includes('Blood Pressure') || itemLabel.includes('उच्च रक्तचाप')) {
        setHasHypertension(false);
      }
    } else {
      const next = [...filtered, itemLabel];
      setHistoryItems(next);
      if (itemLabel.includes('Blood Pressure') || itemLabel.includes('उच्च रक्तचाप')) {
        setHasHypertension(true);
      }
    }
  };

  const toggleSymptomItem = (itemLabel: string) => {
    if (itemLabel.includes('Routine') || itemLabel.includes('नियमित')) {
      setSymptomsItems(symptomsItems.includes(itemLabel) ? [] : [itemLabel]);
      return;
    }
    const filtered = symptomsItems.filter((i) => !i.includes('Routine') && !i.includes('नियमित'));
    if (filtered.includes(itemLabel)) {
      setSymptomsItems(filtered.filter((i) => i !== itemLabel));
    } else {
      setSymptomsItems([...filtered, itemLabel]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError(null);

    const parsedAge = Math.min(120, Math.max(1, parseInt(age, 10) || 45));
    const parsedDiabetesYears =
      diabetesYears.trim() !== '' && !Number.isNaN(Number(diabetesYears))
        ? Number(diabetesYears)
        : null;
    const historyBase = historyItems.length > 0 ? historyItems.join(', ') : 'Not specified';
    const historyPart = historyNote.trim() ? `${historyBase} (${historyNote.trim()})` : historyBase;
    const symptomBase = symptomsItems.length > 0 ? symptomsItems.join(', ') : 'None reported';
    const symptomPart = symptomsNote.trim() ? `${symptomBase} (${symptomsNote.trim()})` : symptomBase;
    const combinedHistory = `${historyPart} • Symptoms: ${symptomPart}`;

    const hasHypertensionSelected =
      hasHypertension ||
      historyItems.some((i) => i.includes('Blood Pressure') || i.includes('उच्च रक्तचाप'));

    setSavingPatient(true);
    try {
      const dbPayload = {
        full_name: name.trim(),
        age: parsedAge,
        gender,
        phone: phone.trim() || null,
        email: email.trim() || null,
        address_or_village: addressOrVillage.trim() || null,
        diabetes_years: parsedDiabetesYears,
        blood_sugar: bloodSugar.trim() || null,
        blood_pressure: bloodPressure.trim() || null,
        has_hypertension: hasHypertensionSelected,
        eye_symptoms: symptomPart,
        prior_eye_treatment: priorEyeTreatment.trim() || null,
        diabetes_history: historyPart,
      };

      const savedPatient = patientId
        ? await updatePatientRecord(patientId, dbPayload)
        : await createPatientRecord(dbPayload);

      const updated: ActivePatientState = {
        patientId: typeof savedPatient.id === 'number' ? savedPatient.id : Number(savedPatient.id),
        patientCode: savedPatient.patient_code || patientCode,
        visitId: undefined,
        name: savedPatient.full_name || name.trim(),
        age: savedPatient.age || parsedAge,
        gender: savedPatient.gender || gender,
        eyeSide,
        phone: savedPatient.phone || phone.trim(),
        email: savedPatient.email || email.trim(),
        addressOrVillage: savedPatient.address_or_village || addressOrVillage.trim(),
        diabetesYears: savedPatient.diabetes_years ?? parsedDiabetesYears,
        bloodSugar: savedPatient.blood_sugar || bloodSugar.trim(),
        bloodPressure: savedPatient.blood_pressure || bloodPressure.trim(),
        hasHypertension: Boolean(savedPatient.has_hypertension ?? hasHypertensionSelected),
        priorEyeTreatment: savedPatient.prior_eye_treatment || priorEyeTreatment.trim(),
        historyItems,
        historyNote: historyNote.trim(),
        symptomsItems,
        symptomsNote: symptomsNote.trim(),
        combinedHistory,
      };

      setPatientId(updated.patientId);
      setPatientCode(updated.patientCode);
      onSaveAndProceed(updated);
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save patient to PostgreSQL database.');
    } finally {
      setSavingPatient(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto w-full space-y-6 pop-in">
      {/* Header Banner */}
      <div className="glass-panel p-6 sm:p-7 rounded-2xl border border-sky-500/25 bg-[#0a1324]/90 shadow-2xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-48 h-48 bg-sky-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 relative z-10">
          <div className="min-w-0 space-y-1.5">
            <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30">
              {lang === 'hi' ? 'चरण 1 / 2 • मरीज़ पंजीकरण' : 'Step 1 of 2 • Patient Intake'}
            </span>
            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              {lang === 'hi' ? 'नया मरीज़ चेकअप' : 'New Patient Checkup'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
              {lang === 'hi'
                ? 'आँख का स्कैन शुरू करने से पहले मरीज़ का विवरण और स्वास्थ्य इतिहास दर्ज करें।'
                : 'Enter patient details and health history before starting the eye scan.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onSwitchToDemo}
            className="shrink-0 flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-slate-900/90 border border-sky-500/30 text-sky-300 hover:text-white hover:border-sky-400 text-xs font-bold transition shadow-sm self-start sm:self-center"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>{lang === 'hi' ? 'डेमो मोड खोलें' : 'Try Demo Mode'}</span>
          </button>
        </div>
      </div>

      {/* Main Intake Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Section 0: Repeat Patient Lookup by Phone */}
        <div className="glass-panel p-5 rounded-2xl border border-teal-500/25 bg-[#0a1324]/85 shadow-xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-bold text-sm text-white flex items-center space-x-2">
                <Search className="w-4 h-4 text-teal-400 shrink-0" />
                <span>{lang === 'hi' ? 'पुराने मरीज़ को मोबाइल नंबर से खोजें' : 'Repeat Patient Lookup (Phone Search)'}</span>
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {lang === 'hi'
                  ? 'यदि मरीज़ पहले आ चुके हैं, तो मोबाइल नंबर डालकर रिकॉर्ड लोड करें।'
                  : 'Returning patient? Enter phone number to retrieve existing PostgreSQL clinic record.'}
              </p>
            </div>
            {patientCode && (
              <div className="flex items-center space-x-2 px-3 py-1 rounded-full bg-teal-500/15 border border-teal-400/40 text-xs font-mono font-bold text-teal-300">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{patientCode}</span>
                <button
                  type="button"
                  onClick={clearLoadedPatient}
                  className="ml-1 text-slate-400 hover:text-white"
                  title="Switch to new patient"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              id="repeat-patient-phone-search"
              type="tel"
              value={phoneQuery}
              onChange={(e) => setPhoneQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handlePhoneLookup();
                }
              }}
              placeholder="Search by mobile digits (e.g. 9876543210)..."
              className="flex-1 px-4 py-2 min-h-[40px] bg-slate-950/80 border border-slate-700/80 focus:border-teal-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-teal-400/20"
            />
            <button
              type="button"
              onClick={handlePhoneLookup}
              disabled={searchingPhone}
              className="px-4 py-2 min-h-[40px] rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/40 text-teal-200 text-xs font-bold flex items-center justify-center space-x-1.5 transition disabled:opacity-50"
            >
              {searchingPhone ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              <span>{searchingPhone ? 'Searching...' : 'Find Patient'}</span>
            </button>
          </div>

          {phoneSearchError && (
            <p className="text-xs text-rose-400">{phoneSearchError}</p>
          )}

          {phoneMatches !== null && (
            <div className="space-y-2 pt-1">
              {phoneMatches.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No existing patient found for "{phoneQuery}". Fill the form below to register as a new patient.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2 max-h-44 overflow-y-auto">
                  {phoneMatches.map((match) => (
                    <button
                      key={String(match.id)}
                      type="button"
                      onClick={() => applyRepeatPatient(match)}
                      className="w-full text-left px-3.5 py-2.5 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-teal-500/30 hover:border-teal-400 transition flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center space-x-2 flex-wrap">
                          <span className="text-xs font-mono font-bold text-teal-300">{match.patient_code || `ID-${match.id}`}</span>
                          <span className="text-xs font-bold text-white truncate">{match.full_name}</span>
                          <span className="text-[11px] text-slate-400">
                            {match.age}y • {match.gender}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                          {match.phone || 'No phone'} {match.address_or_village ? `• ${match.address_or_village}` : ''}
                        </div>
                      </div>
                      <span className="shrink-0 px-2.5 py-1 rounded-lg bg-teal-500/15 text-teal-300 text-[11px] font-bold border border-teal-500/30">
                        Load Record
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Section 1: Patient Details */}
        <div className="glass-panel p-6 rounded-2xl border border-sky-500/20 bg-[#0a1324]/80 shadow-xl space-y-5">
          <div className="flex items-center space-x-3 pb-3.5 border-b border-white/10">
            <div className="w-7 h-7 rounded-lg bg-sky-500/20 text-sky-300 border border-sky-500/40 flex items-center justify-center font-bold text-xs shrink-0">
              1
            </div>
            <h2 className="font-bold text-base text-white tracking-tight">
              {lang === 'hi' ? '1. मरीज़ का विवरण' : '1. Patient Details'}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Full Name */}
            <div className="sm:col-span-2">
              <label htmlFor="patient-full-name" className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <User className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{lang === 'hi' ? 'मरीज़ का पूरा नाम' : 'Full Name'}</span>
                <span className="text-rose-400">*</span>
              </label>
              <input
                id="patient-full-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ramesh Kumar Patel"
                className="w-full px-4 py-2.5 min-h-[44px] bg-slate-950/80 border border-slate-700/80 focus:border-sky-400 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-400/25 transition-all"
              />
            </div>

            {/* Age */}
            <div>
              <label htmlFor="patient-age" className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Calendar className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{lang === 'hi' ? 'उम्र (वर्ष)' : 'Age (Years)'}</span>
                <span className="text-rose-400">*</span>
              </label>
              <input
                id="patient-age"
                type="number"
                required
                min={1}
                max={120}
                value={age}
                onChange={(e) => setAge(e.target.value)}
                placeholder="e.g. 54"
                className="w-full px-4 py-2.5 min-h-[44px] bg-slate-950/80 border border-slate-700/80 focus:border-sky-400 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-400/25 transition-all"
              />
            </div>

            {/* Gender */}
            <div>
              <label htmlFor="patient-gender" className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Users className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{lang === 'hi' ? 'लिंग' : 'Gender'}</span>
              </label>
              <select
                id="patient-gender"
                value={gender}
                onChange={(e) => setGender(e.target.value)}
                className="w-full px-4 py-2.5 min-h-[44px] bg-slate-950/80 border border-slate-700/80 focus:border-sky-400 rounded-xl text-sm text-white focus:outline-none focus:ring-2 focus:ring-sky-400/25 transition-all cursor-pointer"
              >
                <option value="Male">{t.male}</option>
                <option value="Female">{t.female}</option>
                <option value="Other">{t.other}</option>
              </select>
            </div>

            {/* Phone Number (Optional) */}
            <div>
              <label htmlFor="patient-phone" className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Phone className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{lang === 'hi' ? 'मोबाइल नंबर (वैकल्पिक)' : 'Phone Number (Optional)'}</span>
              </label>
              <input
                id="patient-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. +91 98XXXXXXXX"
                className="w-full px-4 py-2.5 min-h-[44px] bg-slate-950/80 border border-slate-700/80 focus:border-sky-400 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-400/25 transition-all"
              />
            </div>

            {/* Email Address (Optional) */}
            <div>
              <label htmlFor="patient-email" className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <Mail className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{lang === 'hi' ? 'ईमेल (वैकल्पिक)' : 'Email Address (Optional)'}</span>
              </label>
              <input
                id="patient-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="e.g. patient@example.com"
                className="w-full px-4 py-2.5 min-h-[44px] bg-slate-950/80 border border-slate-700/80 focus:border-sky-400 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-400/25 transition-all"
              />
            </div>

            {/* Village / Address */}
            <div className="sm:col-span-2">
              <label htmlFor="patient-village" className="block text-xs font-semibold text-slate-300 mb-1.5 flex items-center space-x-1.5">
                <MapPin className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                <span>{lang === 'hi' ? 'गाँव / शहर / पता (वैकल्पिक)' : 'Village / City / Address (Optional)'}</span>
              </label>
              <input
                id="patient-village"
                type="text"
                value={addressOrVillage}
                onChange={(e) => setAddressOrVillage(e.target.value)}
                placeholder="e.g. Wardha PHC, Village Sewagram, Maharashtra"
                className="w-full px-4 py-2.5 min-h-[44px] bg-slate-950/80 border border-slate-700/80 focus:border-sky-400 rounded-xl text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-400/25 transition-all"
              />
            </div>

            {/* Eye Side Selection */}
            <div className="sm:col-span-2 pt-1">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-300 flex items-center space-x-1.5">
                  <Eye className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  <span>{lang === 'hi' ? 'कौन सी आँख की जाँच करनी है?' : 'Eye to Scan'}</span>
                  <span className="text-rose-400">*</span>
                </span>
                <span className="text-[11px] text-slate-400">
                  {lang === 'hi' ? 'जाँची जाने वाली आँख चुनें' : 'Select the eye being photographed'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setEyeSide('RIGHT')}
                  title="Right Eye (Oculus Dexter / OD)"
                  className={`py-3 px-4 min-h-[46px] rounded-xl border text-xs sm:text-sm font-bold transition-all flex items-center justify-center space-x-2.5 ${
                    eyeSide === 'RIGHT'
                      ? 'bg-sky-500/20 border-sky-400 text-white ring-1 ring-sky-400 shadow-[0_0_14px_rgba(56,189,248,0.22)]'
                      : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                  }`}
                >
                  <span className={`w-2.5 h-2.5 rounded-full ${eyeSide === 'RIGHT' ? 'bg-sky-400' : 'bg-slate-600'}`} />
                  <span>{lang === 'hi' ? 'दाईं आँख' : 'Right Eye'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setEyeSide('LEFT')}
                  title="Left Eye (Oculus Sinister / OS)"
                  className={`py-3 px-4 min-h-[46px] rounded-xl border text-xs sm:text-sm font-bold transition-all flex items-center justify-center space-x-2.5 ${
                    eyeSide === 'LEFT'
                      ? 'bg-sky-500/20 border-sky-400 text-white ring-1 ring-sky-400 shadow-[0_0_14px_rgba(56,189,248,0.22)]'
                      : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                  }`}
                >
                  <span className={`w-2.5 h-2.5 rounded-full ${eyeSide === 'LEFT' ? 'bg-sky-400' : 'bg-slate-600'}`} />
                  <span>{lang === 'hi' ? 'बाईं आँख' : 'Left Eye'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Section 2: Health & Eye History */}
        <div className="glass-panel p-6 rounded-2xl border border-sky-500/20 bg-[#0a1324]/80 shadow-xl space-y-4">
          <div className="flex items-center space-x-3 pb-3.5 border-b border-white/10">
            <div className="w-7 h-7 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center justify-center font-bold text-xs shrink-0">
              2
            </div>
            <div>
              <h2 className="font-bold text-base text-white tracking-tight">
                {lang === 'hi' ? '2. स्वास्थ्य एवं आँख का इतिहास' : '2. Health & Eye History'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {lang === 'hi' ? 'पहले से मौजूद बीमारियाँ या आँख के इलाज चुनें (वैकल्पिक)' : 'Select any existing medical conditions or prior eye treatments (optional)'}
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {HISTORY_OPTIONS.map((opt) => {
                const isChecked = historyItems.some((i) => i.includes(opt.labelEn) || i.includes(opt.labelHi));
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => toggleHistoryItem(lang === 'hi' ? opt.labelHi : opt.labelEn)}
                    className={`min-h-[44px] px-3.5 py-2.5 rounded-xl border text-left text-xs sm:text-[13px] font-semibold transition-all flex items-center justify-between gap-2 ${
                      isChecked
                        ? 'bg-amber-500/15 border-amber-400 text-amber-100 ring-1 ring-amber-400/60'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                    }`}
                  >
                    <span>{lang === 'hi' ? opt.labelHi : opt.labelEn}</span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                        isChecked
                          ? 'bg-amber-400 border-amber-400 text-slate-950'
                          : 'border-slate-600 bg-slate-900'
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div>
                <label htmlFor="diabetes-years" className="block text-xs font-medium text-slate-400 mb-1.5 flex items-center space-x-1">
                  <Activity className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{lang === 'hi' ? 'डायबिटीज अवधि (वर्ष)' : 'Diabetes Duration (Years)'}</span>
                </label>
                <input
                  id="diabetes-years"
                  type="number"
                  min={0}
                  max={80}
                  step="0.5"
                  value={diabetesYears}
                  onChange={(e) => setDiabetesYears(e.target.value)}
                  placeholder="e.g. 8"
                  className="w-full px-3.5 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-amber-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/20 transition"
                />
              </div>

              <div>
                <label htmlFor="blood-sugar" className="block text-xs font-medium text-slate-400 mb-1.5 flex items-center space-x-1">
                  <Droplets className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{lang === 'hi' ? 'ब्लड शुगर / HbA1c' : 'Blood Sugar / HbA1c'}</span>
                </label>
                <input
                  id="blood-sugar"
                  type="text"
                  value={bloodSugar}
                  onChange={(e) => setBloodSugar(e.target.value)}
                  placeholder="e.g. 185 mg/dL or 8.2%"
                  className="w-full px-3.5 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-amber-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/20 transition"
                />
              </div>

              <div>
                <label htmlFor="blood-pressure" className="block text-xs font-medium text-slate-400 mb-1.5 flex items-center space-x-1">
                  <HeartPulse className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>{lang === 'hi' ? 'ब्लड प्रेशर (BP)' : 'Blood Pressure'}</span>
                </label>
                <input
                  id="blood-pressure"
                  type="text"
                  value={bloodPressure}
                  onChange={(e) => setBloodPressure(e.target.value)}
                  placeholder="e.g. 138/86 mmHg"
                  className="w-full px-3.5 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-amber-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/20 transition"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="prior-eye-treatment" className="block text-xs font-medium text-slate-400 mb-1.5">
                  {lang === 'hi' ? 'पिछला नेत्र उपचार (वैकल्पिक)' : 'Prior Eye Treatment / Laser / Injection'}
                </label>
                <input
                  id="prior-eye-treatment"
                  type="text"
                  value={priorEyeTreatment}
                  onChange={(e) => setPriorEyeTreatment(e.target.value)}
                  placeholder="e.g. Anti-VEGF 2024 or None"
                  className="w-full px-4 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-amber-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/20 transition"
                />
              </div>

              <div>
                <label htmlFor="history-note" className="block text-xs font-medium text-slate-400 mb-1.5">
                  {lang === 'hi' ? 'अतिरिक्त जानकारी या दवाएं (वैकल्पिक)' : 'Additional Notes or Medications (Optional)'}
                </label>
                <input
                  id="history-note"
                  type="text"
                  value={historyNote}
                  onChange={(e) => setHistoryNote(e.target.value)}
                  placeholder="e.g. Taking metformin + insulin"
                  className="w-full px-4 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-amber-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/20 transition"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Section 3: Current Symptoms */}
        <div className="glass-panel p-6 rounded-2xl border border-sky-500/20 bg-[#0a1324]/80 shadow-xl space-y-4">
          <div className="flex items-center space-x-3 pb-3.5 border-b border-white/10">
            <div className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center justify-center font-bold text-xs shrink-0">
              3
            </div>
            <div>
              <h2 className="font-bold text-base text-white tracking-tight">
                {lang === 'hi' ? '3. वर्तमान लक्षण' : '3. Current Symptoms'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {lang === 'hi' ? 'अभी दिखने वाली कोई आँख की समस्या चुनें (वैकल्पिक)' : 'Select any vision symptoms the patient is noticing (optional)'}
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {SYMPTOM_OPTIONS.map((opt) => {
                const isChecked = symptomsItems.some((i) => i.includes(opt.labelEn) || i.includes(opt.labelHi));
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => toggleSymptomItem(lang === 'hi' ? opt.labelHi : opt.labelEn)}
                    className={`min-h-[44px] px-3.5 py-2.5 rounded-xl border text-left text-xs sm:text-[13px] font-semibold transition-all flex items-center justify-between gap-2 ${
                      isChecked
                        ? 'bg-emerald-500/15 border-emerald-400 text-emerald-100 ring-1 ring-emerald-400/60'
                        : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                    }`}
                  >
                    <span>{lang === 'hi' ? opt.labelHi : opt.labelEn}</span>
                    <span
                      className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                        isChecked
                          ? 'bg-emerald-400 border-emerald-400 text-slate-950'
                          : 'border-slate-600 bg-slate-900'
                      }`}
                    >
                      {isChecked && <Check className="w-3 h-3 stroke-[3]" />}
                    </span>
                  </button>
                );
              })}
            </div>

            <div>
              <label htmlFor="symptoms-note" className="block text-xs font-medium text-slate-400 mb-1.5">
                {lang === 'hi' ? 'लक्षण कब से हैं या अन्य विवरण (वैकल्पिक)' : 'Symptom Duration or Notes (Optional)'}
              </label>
              <input
                id="symptoms-note"
                type="text"
                value={symptomsNote}
                onChange={(e) => setSymptomsNote(e.target.value)}
                placeholder="e.g. Mild blurriness for the last 2 months"
                className="w-full px-4 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-emerald-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-400/20 transition"
              />
            </div>
          </div>
        </div>

        {/* Clean Submit Bar */}
        {saveError && (
          <div className="px-4 py-3 rounded-xl bg-rose-950/60 border border-rose-500/50 text-xs text-rose-200">
            {saveError}
          </div>
        )}
        <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-5 rounded-2xl bg-[#0a1324]/90 border border-sky-500/20">
          <p className="text-xs text-slate-400 leading-relaxed">
            {lang === 'hi'
              ? 'अगला कदम: मरीज़ का रिकॉर्ड PostgreSQL में सहेजें और आँख की फोटो अपलोड करें।'
              : patientId
                ? `Updating ${patientCode || 'existing patient'} record in PostgreSQL, then continuing to Eye Scan.`
                : 'Next: Save patient record to PostgreSQL and upload the eye photo for AI screening.'}
          </p>

          <button
            type="submit"
            disabled={savingPatient}
            className="px-6 py-3 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-sm transition-all shadow-[0_0_20px_rgba(56,189,248,0.28)] active:scale-[0.99] flex items-center justify-center space-x-2 shrink-0 disabled:opacity-60"
          >
            {savingPatient ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            <span>
              {savingPatient
                ? 'Saving Patient...'
                : lang === 'hi'
                  ? 'सहेजें और स्कैन पर जाएं'
                  : 'Save & Continue to Eye Scan'}
            </span>
            {!savingPatient && <ArrowRight className="w-4 h-4" />}
          </button>
        </div>
      </form>
    </div>
  );
};
