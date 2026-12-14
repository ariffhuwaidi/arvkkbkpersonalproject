import type { PatientRecord } from '../types';
import { daysBetween, doseStatusOn, latestUrine, missedDays, nextReview, programsOf } from './mmt';

/**
 * The patient list as CSV, for the optional Google Sheet that is refreshed after
 * each Drive backup. Unlike the backup this sheet is NOT encrypted, so it holds
 * only what a working list needs: the IC number is cut to its last 4 digits,
 * and deleted patients and appointment history are left out.
 *
 * Google Sheets reads the CSV when it is uploaded, so values are written to be
 * read back exactly: dates as YYYY-MM-DD (never confused with MM/DD), phone
 * numbers and IC digits so leading zeros survive, and anything that would start
 * a formula is defused.
 */

export const PATIENT_SHEET_COLUMNS = [
  'Program', 'Name', 'IC (last 4)', 'Phone', 'Type', 'Active',
  'Next TCA', 'TCA status', 'Blood date', 'Blood status', 'Blood tests', 'Plan',
  'MMT dose (mg)', 'MMT today', 'MMT missed days', 'Next MMT review', 'Last urine test'
] as const;

/** Makes a value safe as one CSV cell that Google Sheets will keep as typed. */
export function csvCell(value: unknown): string {
  let text = value === undefined || value === null ? '' : String(value);
  text = text.replace(/\r\n?/g, '\n');
  // A leading = + - @ (or tab/CR) would be run as a formula when Sheets imports it.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** "0123456789" would lose its leading 0 in Sheets; "012-3456789" stays text. */
export function sheetPhone(phone?: string): string {
  const raw = (phone || '').trim();
  if (!raw) return '';
  if (/^\d+$/.test(raw) && raw.length > 3) return `${raw.slice(0, 3)}-${raw.slice(3)}`;
  return raw;
}

/** Last 4 IC digits, shown as "…1234" so Sheets keeps it as text. */
export function sheetIcTail(ic?: string): string {
  const digits = (ic || '').replace(/\D/g, '');
  return digits ? `…${digits.slice(-4)}` : '';
}

function tcaStatus(iso: string | undefined, today: string): string {
  if (!iso) return '';
  const d = daysBetween(today, iso);
  if (d < 0) return `Overdue ${-d}d`;
  if (d === 0) return 'Today';
  return `In ${d}d`;
}

function bloodStatus(r: PatientRecord, today: string): string {
  if (r.currentBloodStatus && r.currentBloodStatus !== 'Scheduled') {
    return r.currentBloodStatus === 'Attended' ? 'Collected' : r.currentBloodStatus;
  }
  if (r.bloodInvestigationDate) return r.bloodInvestigationDate < today ? 'Overdue' : 'Scheduled';
  return '';
}

/** One row per live patient, earliest next TCA (or MMT review) first. */
export function buildPatientSheetRows(records: PatientRecord[], today: string): string[][] {
  const live = records.filter(r => !r.deletedAt);
  const nextDate = (r: PatientRecord) => r.nextTca || (r.mmt ? nextReview(r.mmt)?.date : '') || '9999-12-31';
  live.sort((a, b) => nextDate(a).localeCompare(nextDate(b)) || a.name.localeCompare(b.name));

  return live.map(r => {
    const mmt = r.mmt && programsOf(r).includes('MMT') ? r.mmt : undefined;
    const tests = (r.bloodInvestigations || [])
      .map(t => (t === 'Other' && r.bloodOther ? `Other: ${r.bloodOther}` : t))
      .join(', ');
    const urine = mmt ? latestUrine(mmt) : null;
    const status = mmt ? doseStatusOn(mmt, today) : null;
    return [
      programsOf(r).join(' + '),
      r.name,
      sheetIcTail(r.icNumber),
      sheetPhone(r.phone),
      r.patientType === 'New' ? 'New' : 'Existing',
      r.isActive === false ? 'No' : 'Yes',
      r.nextTca || '',
      tcaStatus(r.nextTca, today),
      r.bloodInvestigationDate || '',
      bloodStatus(r, today),
      tests,
      r.plan || '',
      mmt?.currentDoseMg !== undefined ? String(mmt.currentDoseMg) : '',
      mmt ? (status ?? 'Not yet') : '',
      mmt ? String(missedDays(mmt, today)) : '',
      mmt ? nextReview(mmt)?.date || '' : '',
      urine ? `${urine.date} ${urine.result}` : ''
    ];
  });
}

export function buildPatientSheetCSV(records: PatientRecord[], today: string): string {
  const rows = [Array.from(PATIENT_SHEET_COLUMNS), ...buildPatientSheetRows(records, today)];
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
