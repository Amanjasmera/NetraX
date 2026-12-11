import React, { useEffect, useRef, useState } from 'react';
import {
  CalendarClock,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Clock,
  FileText,
} from 'lucide-react';
import { FollowUpItem, FollowUpWindow } from '../types';
import { getFollowUps, updateVisitReminderStatus } from '../services/api';
import {
  FinalReportModal,
  FinalReportEditableScan,
  FinalReportVisitContext,
} from './FinalReportModal';
import { PatientContactActions } from './PatientContactActions';

const WINDOW_TABS: { key: FollowUpWindow; label: string }[] = [
  { key: 'all', label: 'All Scheduled' },
  { key: 'overdue', label: 'Overdue' },
  { key: '3m', label: 'Due within 3 Months' },
  { key: '6m', label: 'Due within 6 Months' },
];

interface FollowUpListProps {
  isActive?: boolean;
  refreshTrigger?: number;
}

export const FollowUpList: React.FC<FollowUpListProps> = ({
  isActive = true,
  refreshTrigger = 0,
}) => {
  const [windowFilter, setWindowFilter] = useState<FollowUpWindow>('all');
  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [reportModalVisit, setReportModalVisit] = useState<FinalReportVisitContext | null>(null);

  const openFinalReportForFollowUp = (item: FollowUpItem) => {
    const scans: FinalReportEditableScan[] = (item.scans || []).map((sc) => ({
      scan_id: sc.id,
      eye_side: sc.eye_side,
      quality_status: sc.quality_status,
      ai_icdr_grade: sc.ai_icdr_grade,
      predicted_grade: sc.predicted_grade,
      doctor_override_grade: sc.doctor_override_grade,
      doctor_notes: sc.doctor_notes,
      recommended_action: sc.recommended_action,
      verified_at: sc.verified_at,
    }));

    setReportModalVisit({
      visitId: item.visit_id,
      patientCode: item.patient_code,
      patientName: item.full_name,
      patientPhone: item.phone,
      patientEmail: item.patient_email,
      nextFollowupDate: item.next_followup_date,
      reportToken: item.report_token,
      scans,
    });
  };

  const loadFollowUps = async (win: FollowUpWindow = windowFilter) => {
    try {
      setLoading(true);
      setError(null);
      const data = await getFollowUps(win);
      setItems(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to load follow-up schedule.');
    } finally {
      setLoading(false);
    }
  };

  const refreshMountedRef = useRef(false);
  useEffect(() => {
    loadFollowUps(windowFilter);
  }, [windowFilter]);

  useEffect(() => {
    if (!refreshMountedRef.current) {
      refreshMountedRef.current = true;
      return;
    }
    if (isActive || refreshTrigger > 0) {
      loadFollowUps(windowFilter);
    }
  }, [isActive, refreshTrigger]);

  const handleToggleReminder = async (item: FollowUpItem, forceCalled?: boolean) => {
    try {
      setUpdatingId(item.visit_id);
      const nextCalled = forceCalled !== undefined ? forceCalled : !item.reminder_called;
      const res = await updateVisitReminderStatus(item.visit_id, nextCalled);
      setItems((prev) =>
        prev.map((row) =>
          row.visit_id === item.visit_id
            ? {
                ...row,
                reminder_called: res.reminder_called,
                reminded_at: res.reminded_at,
              }
            : row
        )
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to update reminder status.');
    } finally {
      setUpdatingId(null);
    }
  };

  const overdueCount = items.filter((i) => i.is_overdue).length;
  const calledCount = items.filter((i) => i.reminder_called).length;

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 pop-in">
      {/* Header Bar */}
      <div className="p-5 rounded-2xl bg-[#0b1324] border border-sky-500/20 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-400 flex items-center justify-center shrink-0">
            <CalendarClock className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Follow-Up Reminder List
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Track patients due for 3-month, 6-month, or overdue retinal re-screening and log reception reminder calls.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="px-3 py-1.5 rounded-xl bg-slate-900 border border-white/10 text-xs text-slate-300">
            Showing <b className="text-white">{items.length}</b> • Overdue{' '}
            <b className="text-rose-300">{overdueCount}</b> • Called{' '}
            <b className="text-emerald-300">{calledCount}</b>
          </span>
          <button
            type="button"
            onClick={() => loadFollowUps(windowFilter)}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-white/10 text-xs font-medium text-slate-200 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Filter Window Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {WINDOW_TABS.map((tab) => {
          const active = windowFilter === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setWindowFilter(tab.key)}
              className={`px-4 py-2 rounded-xl border text-xs font-semibold transition ${
                active
                  ? 'bg-sky-500 text-slate-950 border-sky-400 shadow-md shadow-sky-500/20'
                  : 'bg-[#0b1324] text-slate-300 border-white/10 hover:text-white hover:border-white/25'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-950/60 border border-rose-500/45 text-xs text-rose-200 flex items-center space-x-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Clinical Follow-Up Table */}
      <div className="rounded-2xl bg-[#0b1324] border border-white/10 shadow-xl overflow-hidden">
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-slate-400 text-xs space-y-2">
            <RefreshCw className="w-5 h-5 animate-spin text-sky-400" />
            <span>Loading follow-up schedule from PostgreSQL...</span>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 px-4 flex flex-col items-center justify-center text-center text-slate-400 space-y-2">
            <Clock className="w-8 h-8 text-slate-600" />
            <p className="text-sm font-semibold text-white">No follow-ups scheduled for this window</p>
            <p className="text-xs max-w-md text-slate-400">
              When doctors verify visits with a 3-month, 6-month, or custom follow-up date in the Doctor Cabin, patients appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950/85 border-b border-white/10 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="py-3.5 px-4 font-semibold">Patient ID</th>
                  <th className="py-3.5 px-4 font-semibold">Name</th>
                  <th className="py-3.5 px-4 font-semibold">Phone Number</th>
                  <th className="py-3.5 px-4 font-semibold">Last Verified Grade</th>
                  <th className="py-3.5 px-4 font-semibold">Recommended Action</th>
                  <th className="py-3.5 px-4 font-semibold">Due Follow-Up Date</th>
                  <th className="py-3.5 px-4 font-semibold text-right">Actions &amp; Final Report</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {items.map((item) => {
                  const grade = item.last_verified_grade;
                  const gradeBadgeCls =
                    grade === null || grade === undefined
                      ? 'bg-slate-800 text-slate-300 border-white/10'
                      : grade >= 3
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/45'
                      : grade === 2
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/45'
                      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';

                  return (
                    <tr
                      key={item.visit_id}
                      className="hover:bg-slate-900/60 transition-colors"
                    >
                      <td className="py-3.5 px-4 font-mono font-semibold text-teal-300 whitespace-nowrap">
                        {item.patient_code || `NX-PAT-${item.patient_id}`}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-white whitespace-nowrap">
                        {item.full_name}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {item.phone ? (
                          <PatientContactActions
                            mode="reminder"
                            variant="table-row"
                            phone={item.phone}
                            patientName={item.full_name}
                            patientCode={item.patient_code}
                            visitId={item.visit_id}
                            reportToken={item.report_token}
                            lastVerifiedGrade={item.last_verified_grade}
                            recommendedNextStep={item.recommended_action}
                            nextFollowupDate={item.next_followup_date}
                            reminderCalled={item.reminder_called}
                            onMarkReminded={() => handleToggleReminder(item, true)}
                          />
                        ) : (
                          <span className="text-slate-500">No phone</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${gradeBadgeCls}`}>
                          {grade !== null && grade !== undefined ? `Grade ${grade}` : 'Pending'}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-slate-200 max-w-[260px]">
                        {item.recommended_action || 'Routine follow-up check'}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center space-x-2">
                          <span className="font-mono text-white">{item.next_followup_date}</span>
                          {item.is_overdue && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/45">
                              Overdue
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          {(item.is_reviewed ||
                            item.visit_status === 'verified' ||
                            (item.scans || []).some((sc) => Boolean(sc.verified_at))) && (
                            <>
                              {item.phone && (
                                <PatientContactActions
                                  mode="diagnostic"
                                  variant="table-row"
                                  hideCallButton
                                  visitId={item.visit_id}
                                  patientName={item.full_name}
                                  patientCode={item.patient_code}
                                  phone={item.phone}
                                  reportToken={item.report_token}
                                  whatsAppLabel="Send PDF on WhatsApp"
                                  recommendedNextStep={item.recommended_action}
                                  nextFollowupDate={item.next_followup_date}
                                />
                              )}
                              <button
                                type="button"
                                onClick={() => openFinalReportForFollowUp(item)}
                                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/50 text-indigo-100 text-xs font-semibold transition"
                              >
                                <FileText className="w-3.5 h-3.5 text-indigo-300" />
                                <span>Final Report</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            disabled={updatingId === item.visit_id}
                            onClick={() => handleToggleReminder(item)}
                            className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition disabled:opacity-50 ${
                              item.reminder_called
                                ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 hover:bg-emerald-500/30'
                                : 'bg-slate-900 border-white/15 text-slate-300 hover:text-white hover:border-sky-400/50'
                            }`}
                          >
                            <CheckCircle2
                              className={`w-3.5 h-3.5 ${
                                item.reminder_called ? 'text-emerald-400' : 'text-slate-500'
                              }`}
                            />
                            <span>{item.reminder_called ? 'Called / Reminded' : 'Mark Reminded'}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {reportModalVisit && (
        <FinalReportModal
          visit={reportModalVisit}
          onClose={() => setReportModalVisit(null)}
          onReportSaved={() => loadFollowUps(windowFilter)}
        />
      )}
    </div>
  );
};

