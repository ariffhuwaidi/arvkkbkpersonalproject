import type { PatientRecord } from '../types';
import { addDays, inProgram } from './mmt';

/**
 * Blood days: plans which day each patient should have blood taken, so patients
 * whose TCAs are close together come on the same day.
 *
 * The rules, all adjustable in the Blood tab:
 * - Blood is taken on a usual weekday (default Tuesday).
 * - VL and CD4 must be taken at least 5 weeks (35 days) before the TCA, so the
 *   results are back in time. Other tests need at least 7 days.
 * - Each patient's latest allowed date is TCA minus that gap. The suggested blood
 *   day is the last usual weekday on or before it, so patients whose latest
 *   allowed dates fall in the same week share a blood day.
 *
 * Nothing here changes patient data; it only works out the plan.
 */

export const BLOOD_SETTINGS_KEY = 'arv_kkbk_blood_day_settings';
export const BLOOD_OVERRIDES_KEY = 'arv_kkbk_blood_day_overrides';

export interface BloodDaySettings {
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number;
  /** Minimum days between blood taking and the TCA when VL or CD4 is ticked. */
  vlCd4Days: number;
  /** Minimum days for other tests. */
  otherDays: number;
}

export const DEFAULT_BLOOD_SETTINGS: BloodDaySettings = { weekday: 2, vlCd4Days: 35, otherDays: 7 };

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

/** Cleans a settings object from storage or the form: out-of-range values fall back to the defaults. */
export function normalizeBloodSettings(raw: unknown): BloodDaySettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    weekday: clampInt(o.weekday, 0, 6, DEFAULT_BLOOD_SETTINGS.weekday),
    vlCd4Days: clampInt(o.vlCd4Days, 1, 120, DEFAULT_BLOOD_SETTINGS.vlCd4Days),
    otherDays: clampInt(o.otherDays, 0, 120, DEFAULT_BLOOD_SETTINGS.otherDays)
  };
}

export function loadBloodSettings(): BloodDaySettings {
  try {
    const raw = localStorage.getItem(BLOOD_SETTINGS_KEY);
    return normalizeBloodSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_BLOOD_SETTINGS };
  }
}

export function saveBloodSettings(settings: BloodDaySettings): void {
  try { localStorage.setItem(BLOOD_SETTINGS_KEY, JSON.stringify(normalizeBloodSettings(settings))); } catch { /* ignore */ }
}

/** A blood day the clinic moved from its suggested date, e.g. a public holiday: suggested date -> chosen date. */
export type BloodDayOverrides = Record<string, string>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function loadBloodOverrides(today: string): BloodDayOverrides {
  try {
    const parsed = JSON.parse(localStorage.getItem(BLOOD_OVERRIDES_KEY) || '{}') as Record<string, unknown>;
    const keep: BloodDayOverrides = {};
    for (const [from, to] of Object.entries(parsed)) {
      // Dates long past are dropped so the list does not grow forever.
      if (ISO.test(from) && typeof to === 'string' && ISO.test(to) && from >= addDays(today, -14)) keep[from] = to;
    }
    return keep;
  } catch {
    return {};
  }
}

/** Remembers a moved blood day (or forgets it when `to` is null). */
export function saveBloodOverride(from: string, to: string | null, today: string): void {
  const all = loadBloodOverrides(today);
  if (to) all[from] = to; else delete all[from];
  try { localStorage.setItem(BLOOD_OVERRIDES_KEY, JSON.stringify(all)); } catch { /* ignore */ }
}

function dayOfWeek(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The last date on or before `iso` that falls on `weekday`. */
export function latestWeekdayOnOrBefore(iso: string, weekday: number): string {
  const back = (dayOfWeek(iso) - weekday + 7) % 7;
  return addDays(iso, -back);
}

/** "Tue 12 Jan". */
export function formatBloodDay(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${WEEKDAY_SHORT[dayOfWeek(iso)]} ${d} ${MONTH_SHORT[m - 1]}`;
}

/** "9 Feb" */
export function formatDayMonth(iso: string): string {
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTH_SHORT[m - 1]}`;
}

export function testsNeedLabWait(record: PatientRecord): boolean {
  const tests = record.bloodInvestigations || [];
  return tests.includes('VL') || tests.includes('CD4');
}

/**
 * True when blood was already taken since the patient's last attended visit, so
 * the next visit has its results and no new blood day is needed.
 */
export function bloodCollectedForNextVisit(record: PatientRecord, today: string): boolean {
  const lastVisit = (record.appointments || [])
    .filter(a => a.status === 'Attended' && a.tcaDate <= today)
    .map(a => a.tcaDate)
    .sort()
    .pop() || '';
  return (record.bloodCollections || []).some(b => b.status === 'Attended' && (b.actualCollectionDate || b.scheduledDate) > lastVisit);
}

export interface PlannedPatient {
  record: PatientRecord;
  tca: string;
  /** VL or CD4 is ticked, so the longer gap applies. */
  strict: boolean;
  gapDays: number;
  /** Last date blood may be taken: TCA minus the gap. */
  latestOk: string;
  /** The patient's scheduled blood date today, if any. */
  currentBloodDate?: string;
}

export interface BloodDayGroup {
  /** The blood day (the suggested date, or the one the clinic moved it to). */
  date: string;
  /** The date the planner suggested; the key a moved day is remembered by. */
  suggested: string;
  patients: PlannedPatient[];
  firstTca: string;
  lastTca: string;
  /** The latest this day can be moved to without breaking anyone's gap. */
  latestMove: string;
  /** Samples to pack: how many patients have each test ticked. */
  counts: Record<string, number>;
  /** Everyone's scheduled blood date already equals `date`. */
  allSet: boolean;
  /** How many patients' blood dates would change if the day were applied. */
  toSet: number;
  onUsualWeekday: boolean;
}

export type AttentionReason = 'too_late' | 'no_usual_day';

export interface AttentionPatient extends PlannedPatient {
  reason: AttentionReason;
}

export type SkipReason = 'no_tca' | 'overdue_tca' | 'no_tests' | 'collected' | 'inactive';

export interface BloodPlan {
  groups: BloodDayGroup[];
  attention: AttentionPatient[];
  skipped: Record<SkipReason, number>;
}

function currentScheduledBloodDate(record: PatientRecord): string | undefined {
  if (!record.bloodInvestigationDate) return undefined;
  const status = record.currentBloodStatus;
  return !status || status === 'Scheduled' ? record.bloodInvestigationDate : undefined;
}

function countTests(patients: PlannedPatient[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of patients) {
    for (const t of p.record.bloodInvestigations || []) counts[t] = (counts[t] || 0) + 1;
  }
  return counts;
}

/**
 * Works out the blood days for the ARV patients in `records`.
 *
 * - Skipped (and counted): inactive, no next TCA, TCA already past, no tests ticked,
 *   or blood already taken since the last visit.
 * - Patients whose latest allowed date is already gone, or has no usual weekday left
 *   before it, go to `attention` so a date can be picked by hand.
 * - A patient whose scheduled blood date equals another group's day, and is still
 *   allowed for them, joins that group: this is how a patient is moved.
 * - `overrides` moves a whole group to a different date (never later than anyone's limit).
 */
export function planBloodDays(
  records: PatientRecord[],
  today: string,
  settings: BloodDaySettings = DEFAULT_BLOOD_SETTINGS,
  overrides: BloodDayOverrides = {}
): BloodPlan {
  const skipped: Record<SkipReason, number> = { no_tca: 0, overdue_tca: 0, no_tests: 0, collected: 0, inactive: 0 };
  const attention: AttentionPatient[] = [];
  const bySuggested = new Map<string, PlannedPatient[]>();

  for (const record of records) {
    if (record.deletedAt || record.purged || !inProgram(record, 'ARV')) continue;
    if (record.isActive === false) { skipped.inactive++; continue; }
    if (!record.nextTca) { skipped.no_tca++; continue; }
    if (record.nextTca < today) { skipped.overdue_tca++; continue; }
    if (!record.bloodInvestigations || record.bloodInvestigations.length === 0) { skipped.no_tests++; continue; }
    if (bloodCollectedForNextVisit(record, today)) { skipped.collected++; continue; }

    const strict = testsNeedLabWait(record);
    const gapDays = strict ? settings.vlCd4Days : settings.otherDays;
    const planned: PlannedPatient = {
      record,
      tca: record.nextTca,
      strict,
      gapDays,
      latestOk: addDays(record.nextTca, -gapDays),
      currentBloodDate: currentScheduledBloodDate(record)
    };

    if (planned.latestOk < today) { attention.push({ ...planned, reason: 'too_late' }); continue; }
    const suggested = latestWeekdayOnOrBefore(planned.latestOk, settings.weekday);
    if (suggested < today) { attention.push({ ...planned, reason: 'no_usual_day' }); continue; }
    const list = bySuggested.get(suggested) || [];
    list.push(planned);
    bySuggested.set(suggested, list);
  }

  // 1. One group per suggested day, moved if the clinic moved it and that is still allowed.
  type Draft = { suggested: string; date: string; patients: PlannedPatient[] };
  const dayToDraft = new Map<string, Draft>();
  for (const [suggested, patients] of [...bySuggested].sort((a, b) => a[0].localeCompare(b[0]))) {
    const limit = patients.reduce((min, p) => (p.latestOk < min ? p.latestOk : min), patients[0].latestOk);
    const moved = overrides[suggested];
    const date = moved && moved >= today && moved <= limit ? moved : suggested;
    const same = dayToDraft.get(date);
    if (same) same.patients.push(...patients); // two groups landed on one date: one card
    else dayToDraft.set(date, { suggested, date, patients: [...patients] });
  }
  const drafts = [...dayToDraft.values()];

  // 2. A patient already booked on another group's day (and allowed to be) joins it.
  for (const draft of drafts) {
    for (const p of [...draft.patients]) {
      const booked = p.currentBloodDate;
      if (!booked || booked === draft.date) continue;
      const target = dayToDraft.get(booked);
      if (!target || target === draft) continue;
      if (booked >= today && booked <= p.latestOk) {
        draft.patients.splice(draft.patients.indexOf(p), 1);
        target.patients.push(p);
      }
    }
  }

  const groups: BloodDayGroup[] = drafts
    .filter(d => d.patients.length > 0)
    .map(d => {
      const patients = [...d.patients].sort((a, b) => a.tca.localeCompare(b.tca) || a.record.name.localeCompare(b.record.name));
      const tcas = patients.map(p => p.tca).sort();
      const toSet = patients.filter(p => p.currentBloodDate !== d.date).length;
      return {
        date: d.date,
        suggested: d.suggested,
        patients,
        firstTca: tcas[0],
        lastTca: tcas[tcas.length - 1],
        latestMove: patients.reduce((min, p) => (p.latestOk < min ? p.latestOk : min), patients[0].latestOk),
        counts: countTests(patients),
        allSet: toSet === 0,
        toSet,
        onUsualWeekday: dayOfWeek(d.date) === settings.weekday
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  attention.sort((a, b) => a.tca.localeCompare(b.tca) || a.record.name.localeCompare(b.record.name));
  return { groups, attention, skipped };
}
