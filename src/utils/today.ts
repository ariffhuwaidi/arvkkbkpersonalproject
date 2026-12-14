import type { PatientRecord } from '../types';
import { daysBetween, doseStatusOn, followUpReasons, inProgram, missedDays, programsOf } from './mmt';
import { DEFAULT_BLOOD_SETTINGS, planBloodDays, WEEKDAY_NAMES } from './blood-days';
import type { BloodDayOverrides, BloodDaySettings } from './blood-days';

/**
 * What the Today screen shows: the day's jobs, for ARV and MMT together.
 * Pure logic. It reads patient records and decides; it changes nothing.
 */

export type TodayFilter = 'all' | 'ARV' | 'MMT';

export interface TodayRow {
  record: PatientRecord;
  /** "ARV", "MMT" or "ARV + MMT". */
  tag: string;
  /** One quiet line under the name. */
  sub: string;
  /** Which profile a tap on the name opens. */
  profile: 'ARV' | 'MMT';
  /** TCA rows: the appointment to mark attended or DNA. */
  appointmentId?: string;
  /** Follow-up rows: the reasons, as words. */
  reasons?: string[];
}

export interface TodayBloodDay {
  date: string;
  patients: number;
  counts: Record<string, number>;
  /** Days until it; 0 for today. */
  inDays: number;
}

export interface TodayPlan {
  /** A planned blood day that falls today. */
  bloodToday?: TodayBloodDay;
  /** The next planned blood day after today, when none is today. */
  bloodNext?: TodayBloodDay;
  tcaToday: TodayRow[];
  doses: TodayRow[];
  followUp: TodayRow[];
}

const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "Tuesday 15 December". */
export function formatLongDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAY_NAMES[dow]} ${d} ${MONTH_LONG[m - 1]}`;
}

/** The ticked tests as a short phrase: "VL, CD4, FBC +2". */
export function testsLabel(record: PatientRecord, max = 3): string {
  const tests = record.bloodInvestigations || [];
  if (tests.length === 0) return '';
  const shown = tests.slice(0, max).join(', ');
  return tests.length > max ? `${shown} +${tests.length - max}` : shown;
}

export interface BackupStatus {
  text: string;
  /** "ok" up to a week old, "warn" after that or when never backed up (the same limit as the reminder banner). */
  level: 'ok' | 'warn';
}

export function backupStatus(lastIso: string, now: number = Date.now()): BackupStatus {
  const last = Date.parse(lastIso || '');
  if (!lastIso || Number.isNaN(last)) return { text: 'Never backed up', level: 'warn' };
  const hours = Math.max(0, Math.floor((now - last) / 3600000));
  const days = Math.floor(hours / 24);
  const text = hours < 1 ? 'Backed up just now'
    : hours < 24 ? `Backed up ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
    : days === 1 ? 'Backed up yesterday'
    : `Backed up ${days} days ago`;
  return { text, level: days <= 7 ? 'ok' : 'warn' };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const live = (r: PatientRecord) => !r.deletedAt && !r.purged && r.isActive !== false;
const tagFor = (r: PatientRecord) => programsOf(r).join(' + ');

function scheduledAppointments(r: PatientRecord) {
  return (r.appointments || []).filter(a => a.status === 'Scheduled');
}

/**
 * Works out the Today lists.
 * - TCA today: active ARV patients with a scheduled TCA today.
 * - Doses: active MMT patients on daily dispensing with nothing logged or covered today.
 * - Follow-up: ARV TCAs already overdue, and MMT patients with enough missed doses or an overdue
 *   review. One row per person, with every reason.
 * - Blood day: a planned blood day today (or the next one), from the Blood days rules.
 */
export function planToday(
  records: PatientRecord[],
  today: string,
  filter: TodayFilter = 'all',
  bloodSettings: BloodDaySettings = DEFAULT_BLOOD_SETTINGS,
  bloodOverrides: BloodDayOverrides = {}
): TodayPlan {
  const wantArv = filter !== 'MMT';
  const wantMmt = filter !== 'ARV';
  const people = records.filter(live);

  const tcaToday: TodayRow[] = [];
  const doses: TodayRow[] = [];
  const followUps = new Map<string, { row: TodayRow; severity: number }>();

  const addFollowUp = (r: PatientRecord, reason: string, severity: number, profile: 'ARV' | 'MMT') => {
    const have = followUps.get(r.id);
    if (have) {
      have.row.reasons!.push(reason);
      have.severity = Math.max(have.severity, severity);
      if (profile === 'MMT') have.row.profile = 'MMT';
    } else {
      followUps.set(r.id, { row: { record: r, tag: tagFor(r), sub: '', profile, reasons: [reason] }, severity });
    }
  };

  for (const r of people) {
    if (wantArv && inProgram(r, 'ARV')) {
      const tests = testsLabel(r);
      const due = scheduledAppointments(r).find(a => a.tcaDate === today);
      if (due) {
        tcaToday.push({ record: r, tag: tagFor(r), sub: `TCA today${tests ? ` · ${tests}` : ''}`, profile: 'ARV', appointmentId: due.id });
      }
      const overdue = scheduledAppointments(r)
        .filter(a => a.tcaDate < today)
        .sort((a, b) => a.tcaDate.localeCompare(b.tcaDate))[0];
      if (overdue) {
        const days = daysBetween(overdue.tcaDate, today);
        addFollowUp(r, `TCA overdue ${plural(days, 'day', 'days')}`, days, 'ARV');
      }
    }

    if (wantMmt && inProgram(r, 'MMT') && r.mmt) {
      if (r.mmt.dispensing === 'Daily' && doseStatusOn(r.mmt, today) === null) {
        const dose = r.mmt.currentDoseMg !== undefined ? `${r.mmt.currentDoseMg} mg` : 'Dose not set';
        doses.push({ record: r, tag: tagFor(r), sub: `${dose} · daily`, profile: 'MMT' });
      }
      for (const reason of followUpReasons(r, today)) {
        if (reason === 'missed') {
          const days = missedDays(r.mmt, today);
          addFollowUp(r, `${plural(days, 'day', 'days')} missed`, days, 'MMT');
        } else {
          addFollowUp(r, 'review overdue', 1, 'MMT');
        }
      }
    }
  }

  const byName = (a: TodayRow, b: TodayRow) => a.record.name.localeCompare(b.record.name);
  tcaToday.sort(byName);
  doses.sort(byName);
  const followUp = [...followUps.values()]
    .sort((a, b) => b.severity - a.severity || byName(a.row, b.row))
    .map(({ row }) => ({ ...row, sub: row.reasons!.join(' · ') }));

  const plan: TodayPlan = { tcaToday, doses, followUp };

  if (wantArv) {
    const groups = planBloodDays(records, today, bloodSettings, bloodOverrides).groups;
    const asDay = (g: typeof groups[number]): TodayBloodDay => ({ date: g.date, patients: g.patients.length, counts: g.counts, inDays: daysBetween(today, g.date) });
    const todays = groups.find(g => g.date === today);
    if (todays) plan.bloodToday = asDay(todays);
    else {
      const next = groups.find(g => g.date > today);
      if (next) plan.bloodNext = asDay(next);
    }
  }
  return plan;
}
