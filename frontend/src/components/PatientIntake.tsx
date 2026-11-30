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
} from 'lucide-react';
import { Language, translations } from '../utils/language';

export interface ActivePatientState {
  name: string;
  age: number;
  gender: string;
  eyeSide: 'RIGHT' | 'LEFT';
  phone?: string;
  email?: string;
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

  const [name, setName] = useState(initialPatient.name || '');
  const [age, setAge] = useState(initialPatient.age > 0 ? String(initialPatient.age) : '');
  const [gender, setGender] = useState(initialPatient.gender || 'Male');
  const [eyeSide, setEyeSide] = useState<'RIGHT' | 'LEFT'>(initialPatient.eyeSide || 'RIGHT');
  const [phone, setPhone] = useState(initialPatient.phone || '');
  const [email, setEmail] = useState(initialPatient.email || '');

  const [historyItems, setHistoryItems] = useState<string[]>(initialPatient.historyItems || []);
  const [historyNote, setHistoryNote] = useState(initialPatient.historyNote || '');

  const [symptomsItems, setSymptomsItems] = useState<string[]>(initialPatient.symptomsItems || []);
  const [symptomsNote, setSymptomsNote] = useState(initialPatient.symptomsNote || '');

  const toggleHistoryItem = (itemLabel: string) => {
    if (itemLabel.includes('No Known') || itemLabel.includes('कोई बीमारी नहीं')) {
      setHistoryItems(historyItems.includes(itemLabel) ? [] : [itemLabel]);
      return;
    }
    const filtered = historyItems.filter((i) => !i.includes('No Known') && !i.includes('कोई बीमारी नहीं'));
    if (filtered.includes(itemLabel)) {
      setHistoryItems(filtered.filter((i) => i !== itemLabel));
    } else {
      setHistoryItems([...filtered, itemLabel]);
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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const parsedAge = Math.min(120, Math.max(1, parseInt(age, 10) || 45));
    const historyBase = historyItems.length > 0 ? historyItems.join(', ') : 'Not specified';
    const historyPart = historyNote.trim() ? `${historyBase} (${historyNote.trim()})` : historyBase;
    const symptomBase = symptomsItems.length > 0 ? symptomsItems.join(', ') : 'None reported';
    const symptomPart = symptomsNote.trim() ? `${symptomBase} (${symptomsNote.trim()})` : symptomBase;
    const combinedHistory = `${historyPart} • Symptoms: ${symptomPart}`;

    const updated: ActivePatientState = {
      name: name.trim(),
      age: parsedAge,
      gender,
      eyeSide,
      phone: phone.trim(),
      email: email.trim(),
      historyItems,
      historyNote: historyNote.trim(),
      symptomsItems,
      symptomsNote: symptomsNote.trim(),
      combinedHistory,
    };

    onSaveAndProceed(updated);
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

            <div>
              <label htmlFor="history-note" className="block text-xs font-medium text-slate-400 mb-1.5">
                {lang === 'hi' ? 'अतिरिक्त जानकारी या दवाएं (वैकल्पिक)' : 'Additional Notes or Medications (Optional)'}
              </label>
              <input
                id="history-note"
                type="text"
                value={historyNote}
                onChange={(e) => setHistoryNote(e.target.value)}
                placeholder="e.g. Diabetes for 7 years, taking metformin"
                className="w-full px-4 py-2.5 min-h-[42px] bg-slate-950/80 border border-slate-800 focus:border-amber-400 rounded-xl text-xs sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-400/20 transition"
              />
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
        <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-5 rounded-2xl bg-[#0a1324]/90 border border-sky-500/20">
          <p className="text-xs text-slate-400 leading-relaxed">
            {lang === 'hi'
              ? 'अगला कदम: आँख की फोटो अपलोड कर एआई जाँच प्राप्त करें।'
              : 'Next: Upload or capture the eye photo for an instant AI screening.'}
          </p>

          <button
            type="submit"
            className="px-6 py-3 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 hover:from-sky-400 hover:to-cyan-400 text-slate-950 font-bold text-sm transition-all shadow-[0_0_20px_rgba(56,189,248,0.28)] active:scale-[0.99] flex items-center justify-center space-x-2 shrink-0"
          >
            <span>{lang === 'hi' ? 'सहेजें और स्कैन पर जाएं' : 'Save & Continue to Eye Scan'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </form>
    </div>
  );
};
