import React, { useState } from 'react';
import { Search, Eye, Download, FileText, CheckCircle2, Clock, AlertTriangle, PlusCircle } from 'lucide-react';
import { ScreeningListItem } from '../types';
import { Language, translations } from '../utils/language';
import { SeverityBadge, UrgencyBadge } from './SeverityBadge';
import { resolveAssetUrl, formatEyeSideLabel } from '../services/api';

interface PatientHistoryTableProps {
  screenings: ScreeningListItem[];
  lang: Language;
  onSelectScreening: (id: string) => void;
  isUserView?: boolean;
  currentUserName?: string;
  onStartNewCheckup?: () => void;
  onGoToScan?: () => void;
}

export const PatientHistoryTable: React.FC<PatientHistoryTableProps> = ({
  screenings,
  lang,
  onSelectScreening,
  isUserView = false,
  currentUserName,
  onStartNewCheckup,
  onGoToScan,
}) => {
  const t = translations[lang];
  const [searchTerm, setSearchTerm] = useState('');
  const [filterUrgency, setFilterUrgency] = useState<string>('ALL');
  const [filterGrade, setFilterGrade] = useState<string>('ALL');

  const filtered = screenings.filter((item) => {
    const matchName = (item.patient_name || '').toLowerCase().includes(searchTerm.toLowerCase());
    const matchUrgency = filterUrgency === 'ALL' || item.referral_urgency === filterUrgency;
    const effectiveGrade = item.confirmed_grade !== null && item.confirmed_grade !== undefined
      ? item.confirmed_grade
      : (item.predicted_grade ?? 0);
    const matchGrade = filterGrade === 'ALL' || effectiveGrade.toString() === filterGrade;
    return matchName && matchUrgency && matchGrade;
  });

  const resetFilters = () => {
    setSearchTerm('');
    setFilterUrgency('ALL');
    setFilterGrade('ALL');
  };

  return (
    <div className="glass-panel shadow-2xl overflow-hidden pop-in">
      {/* Search and Filters Header */}
      <div className="p-5 border-b border-[rgba(70,170,255,0.15)] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-[#04070d]/60">
        <div>
          <h2 className="font-heading font-bold text-lg text-white flex items-center space-x-2">
            <FileText className="w-5 h-5 text-[#35b6ff]" />
            <span>{isUserView ? 'My Submitted Screenings' : t.navHistory}</span>
          </h2>
          <p className="text-xs text-[#9ab0c9] mt-0.5">
            {isUserView
              ? `Showing only retinal eye scans submitted by ${currentUserName || 'your account'}`
              : 'Clinical screening records & ophthalmology referrals'}
          </p>
        </div>

        {screenings.length > 0 && (
          <div className="flex items-center space-x-2 w-full sm:w-auto flex-wrap gap-y-2">
            {/* Search Input */}
            <div className="relative flex-1 sm:w-56">
              <Search className="w-4 h-4 text-[#9ab0c9] absolute left-3 top-3" />
              <input
                type="text"
                placeholder="Search patient name..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-[#081222] border border-[rgba(70,170,255,0.25)] rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-[#35b6ff] transition-all"
              />
            </div>

            {/* Grade Filter Dropdown */}
            <select
              value={filterGrade}
              onChange={(e) => setFilterGrade(e.target.value)}
              className="px-3 py-2 bg-[#081222] border border-[rgba(70,170,255,0.25)] rounded-xl text-xs text-slate-300 focus:outline-none focus:border-[#35b6ff] transition-all"
            >
              <option value="ALL">All Risk Stages</option>
              <option value="0">Stage 0: Healthy</option>
              <option value="1">Stage 1: Early</option>
              <option value="2">Stage 2: Moderate</option>
              <option value="3">Stage 3: Severe</option>
              <option value="4">Stage 4: Urgent</option>
            </select>

            {/* Filter Dropdown */}
            <select
              value={filterUrgency}
              onChange={(e) => setFilterUrgency(e.target.value)}
              className="px-3 py-2 bg-[#081222] border border-[rgba(70,170,255,0.25)] rounded-xl text-xs text-slate-300 focus:outline-none focus:border-[#35b6ff] transition-all"
            >
              <option value="ALL">All Urgency Levels</option>
              <option value="ROUTINE">Routine</option>
              <option value="NON_URGENT">Follow-Up</option>
              <option value="URGENT">Urgent</option>
              <option value="CRITICAL">Immediate</option>
              <option value="RETAKE">Retake Needed</option>
            </select>
          </div>
        )}
      </div>

      {/* Empty State when account has zero submissions */}
      {screenings.length === 0 ? (
        <div className="p-10 sm:p-14 flex flex-col items-center justify-center text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-[#35b6ff]/15 border border-[#35b6ff]/35 text-[#35b6ff] flex items-center justify-center">
            <Eye className="w-7 h-7" />
          </div>
          <div className="max-w-md space-y-1.5">
            <h3 className="font-bold text-base sm:text-lg text-white">
              {isUserView ? 'No Submitted Screenings Yet' : 'No Screening Records Found'}
            </h3>
            <p className="text-xs sm:text-sm text-[#9ab0c9] leading-relaxed">
              {isUserView
                ? "You haven't uploaded any retinal eye scans under your account yet. Start a new patient checkup to run an AI scan and send it to a doctor for review."
                : 'No clinical screenings have been recorded yet.'}
            </p>
          </div>
          {(onStartNewCheckup || onGoToScan) && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {onStartNewCheckup && (
                <button
                  type="button"
                  onClick={onStartNewCheckup}
                  className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#38bdf8] to-[#06b6d4] hover:from-[#7dd3fc] hover:to-[#22d3ee] text-[#04070d] font-bold text-xs sm:text-sm transition shadow-lg shadow-sky-500/20"
                >
                  <PlusCircle className="w-4 h-4 shrink-0" />
                  <span>Start New Checkup</span>
                </button>
              )}
              {onGoToScan && (
                <button
                  type="button"
                  onClick={onGoToScan}
                  className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-[#081222] hover:bg-slate-800 border border-[rgba(70,170,255,0.3)] text-slate-200 hover:text-white font-semibold text-xs sm:text-sm transition"
                >
                  <Eye className="w-4 h-4 text-[#35b6ff] shrink-0" />
                  <span>Go to Eye Scan</span>
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Table */
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#04070d]/90 text-[#9ab0c9] font-bold border-b border-[rgba(70,170,255,0.15)] uppercase tracking-wider text-[11px]">
              <tr>
                <th className="px-5 py-4">Patient Details</th>
                <th className="px-4 py-4">Eye Evaluated</th>
                <th className="px-4 py-4">Risk Stage</th>
                <th className="px-4 py-4">Urgency</th>
                <th className="px-4 py-4">Doctor Status</th>
                <th className="px-4 py-4">Submitted Date</th>
                <th className="px-5 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(70,170,255,0.1)]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-[#9ab0c9] space-y-3">
                    <div>No submitted screenings match your current filters.</div>
                    <button
                      type="button"
                      onClick={resetFilters}
                      className="px-3.5 py-1.5 rounded-xl bg-[#081222] hover:bg-slate-800 border border-[rgba(70,170,255,0.3)] text-[#35b6ff] text-xs font-semibold transition"
                    >
                      Reset Filters
                    </button>
                  </td>
                </tr>
              ) : (
                filtered.map((s) => {
                  const effectiveGrade = s.confirmed_grade !== null && s.confirmed_grade !== undefined
                    ? s.confirmed_grade
                    : (s.predicted_grade ?? 0);

                  return (
                    <tr
                      key={s.id}
                      className="hover:bg-[#35b6ff]/5 transition-colors cursor-pointer group"
                      onClick={() => onSelectScreening(s.id)}
                    >
                      <td className="px-5 py-4 font-medium text-white">
                        <div className="flex items-center space-x-2">
                          <span className="font-bold text-sm text-slate-100 group-hover:text-[#35b6ff] transition-colors">
                            {s.patient_name}
                          </span>
                          <span className="text-[11px] text-[#9ab0c9]">
                            ({s.age}y / {s.gender})
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                          ID: {s.id.slice(0, 14)}
                        </div>
                      </td>

                      <td className="px-4 py-4 text-slate-300 font-medium">
                        <span className="px-2.5 py-1 rounded-full bg-[#04070d] border border-[rgba(70,170,255,0.2)] text-[11px] text-[#35b6ff] font-bold">
                          {formatEyeSideLabel(s.eye_side, lang)}
                        </span>
                      </td>

                      <td className="px-4 py-4">
                        <SeverityBadge grade={effectiveGrade} gradeName={s.grade_name} size="sm" />
                        <div className="flex items-center space-x-1.5 text-[10px] text-[#9ab0c9] mt-1.5 font-mono">
                          <span>{Math.round((s.confidence ?? 0) * 100)}% Conf</span>
                        </div>
                      </td>

                      <td className="px-4 py-4">
                        <UrgencyBadge urgency={s.referral_urgency} />
                      </td>

                      <td className="px-4 py-4">
                        {(s.status === 'Doctor Verified' || s.status === 'REVIEWED' || s.review_status === 'REVIEWED' || s.review_status === 'URGENT_FOLLOWUP') ? (
                          <span className="inline-flex items-center space-x-1 text-[#3dff9a] text-[11px] font-bold bg-[#3dff9a]/10 px-2.5 py-1 rounded-lg border border-[#3dff9a]/30">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Doctor Verified</span>
                          </span>
                        ) : (s.review_status === 'PENDING_REVIEW' || s.review_requested) ? (
                          <span className="inline-flex items-center space-x-1 text-amber-300 text-[11px] font-bold bg-amber-500/15 px-2.5 py-1 rounded-lg border border-amber-500/35">
                            <Clock className="w-3.5 h-3.5 text-amber-300" />
                            <span>Sent for Review</span>
                          </span>
                        ) : s.requires_manual_doctor_review ? (
                          <span className="inline-flex items-center space-x-1 text-[#ff8a3d] text-[11px] font-bold bg-[#ff8a3d]/15 px-2.5 py-1 rounded-lg border border-[#ff8a3d]/40">
                            <AlertTriangle className="w-3.5 h-3.5 text-[#ff8a3d]" />
                            <span>Review Advised</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center space-x-1 text-slate-300 text-[11px] font-semibold bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-700">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            <span>Ready for Review</span>
                          </span>
                        )}
                      </td>

                      <td className="px-4 py-4 text-[#9ab0c9] font-mono text-[11px]">
                        {new Date(s.created_at).toLocaleDateString()}
                      </td>

                      <td className="px-5 py-4 text-right space-x-2" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => onSelectScreening(s.id)}
                          className="px-3 py-1.5 rounded-xl bg-[#081222] hover:bg-[#35b6ff]/20 text-slate-200 hover:text-white border border-[rgba(70,170,255,0.3)] text-xs font-bold transition shadow"
                          title="View Scan Result"
                        >
                          <Eye className="w-3.5 h-3.5 inline mr-1 text-[#35b6ff]" />
                          <span>View</span>
                        </button>

                        <a
                          href={resolveAssetUrl(`/api/v1/screenings/${s.id}/report.pdf`)}
                          download
                          className="px-3 py-1.5 rounded-xl bg-[#35b6ff]/15 hover:bg-[#35b6ff]/30 text-[#35b6ff] border border-[#35b6ff]/40 text-xs font-bold transition inline-block"
                          title="Download PDF Report"
                        >
                          <Download className="w-3.5 h-3.5 inline mr-1" />
                          <span>PDF</span>
                        </a>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
