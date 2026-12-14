import type { PatientRecord } from '../types';
import type { BackupStatus, TodayBloodDay, TodayFilter, TodayPlan, TodayRow } from '../utils/today';
import { formatLongDate } from '../utils/today';
import { formatBloodDay } from '../utils/blood-days';
import { formatDisplayDate } from '../utils/date';
import { escapeHtml } from '../utils/escape';
import { inProgram, programsOf } from '../utils/mmt';

export interface TodayHandlers {
  onFilter: (filter: TodayFilter) => void;
  onOpenBlood: () => void;
  onAttended: (row: TodayRow) => void;
  onDna: (row: TodayRow) => void;
  onMessage: (record: PatientRecord) => void;
  onDose: (row: TodayRow, status: 'Dispensed' | 'Missed') => void;
  onOpen: (record: PatientRecord, profile: 'ARV' | 'MMT') => void;
  onLock: () => void;
  /** Open the backup settings. */
  onBackup: () => void;
  /** Patients matching what was typed in the search box. */
  search: (query: string) => PatientRecord[];
}

export interface TodayOptions {
  plan: TodayPlan;
  today: string;
  filter: TodayFilter;
  backup: BackupStatus;
  pinOn: boolean;
  handlers: TodayHandlers;
}

/** How many search matches are listed. */
const MAX_RESULTS = 8;

const FILTERS: Array<{ id: TodayFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'ARV', label: 'ARV' },
  { id: 'MMT', label: 'MMT' }
];

const SEARCH_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M21 21l-4.3-4.3"></path></svg>';
const LOCK_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"></rect><path d="M8 11V7a4 4 0 0 1 8 0v4"></path></svg>';
const CHEVRON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"></path></svg>';

type Action = { label: string; primary?: boolean; run: () => void };

function sampleText(day: TodayBloodDay): string {
  const n = `${day.patients} ${day.patients === 1 ? 'patient' : 'patients'}`;
  const tests = ['VL', 'CD4'].filter(t => day.counts[t]).map(t => `${t} ${day.counts[t]}`);
  return [n, ...tests].join(' · ');
}

function rowEl(row: TodayRow, handlers: TodayHandlers, actions: Action[], warn = false): HTMLElement {
  const el = document.createElement('div');
  el.className = 'td-row';
  el.innerHTML = `
    <div class="td-top">
      <button type="button" class="td-name" data-open>${escapeHtml(row.record.name)}</button>
      <span class="pt-chip">${escapeHtml(row.tag)}</span>
    </div>
    <div class="td-sub ${warn ? 'is-warn' : ''}">${escapeHtml(row.sub)}</div>
    <div class="td-actions"></div>`;
  el.querySelector('[data-open]')!.addEventListener('click', () => handlers.onOpen(row.record, row.profile));
  const bar = el.querySelector('.td-actions') as HTMLElement;
  for (const a of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = a.primary ? 'btn-primary' : 'btn-secondary';
    b.textContent = a.label;
    b.addEventListener('click', a.run);
    bar.appendChild(b);
  }
  return el;
}

function section(title: string, hint: string, rows: HTMLElement[]): HTMLElement {
  const el = document.createElement('section');
  el.className = 'td-section';
  el.innerHTML = `<h3 class="td-sec"><span>${escapeHtml(title)} · ${rows.length}</span><span>${escapeHtml(hint)}</span></h3><div class="td-card"></div>`;
  const card = el.querySelector('.td-card') as HTMLElement;
  rows.forEach(r => card.appendChild(r));
  return el;
}

function resultSub(r: PatientRecord): string {
  const ic = (r.icNumber || '').replace(/\D/g, '').slice(-4);
  const parts: string[] = [];
  if (ic) parts.push(`IC ••••${ic}`);
  if (inProgram(r, 'ARV')) parts.push(r.nextTca ? `TCA ${formatDisplayDate(r.nextTca).slice(0, 5)}` : 'No TCA');
  if (inProgram(r, 'MMT') && r.mmt) parts.push(r.mmt.currentDoseMg !== undefined ? `${r.mmt.currentDoseMg} mg` : 'MMT');
  return parts.join(' · ');
}

/**
 * The Today screen: the day's jobs for ARV and MMT together, with the actions on
 * each row, and one search box that finds any patient.
 */
export function renderTodayView(o: TodayOptions): HTMLElement {
  const { plan, handlers } = o;
  const root = document.createElement('div');
  root.className = 'today';

  const lockBtn = o.pinOn
    ? `<button type="button" class="td-lock" aria-label="Lock the app now">${LOCK_ICON}</button>`
    : '';
  root.innerHTML = `
    <div class="td-head">
      <div>
        <h2 class="td-title">Today</h2>
        <p class="td-date">${escapeHtml(formatLongDate(o.today))}</p>
      </div>
      ${lockBtn}
    </div>
    <p class="td-status" role="status"><span class="td-dot is-${o.backup.level}"></span><span>${escapeHtml(o.backup.text)} · PIN lock ${o.pinOn ? 'on' : 'off'}</span>${o.backup.level === 'warn' ? '<button type="button" class="td-status-btn">Back up</button>' : ''}</p>
    <label class="td-search">${SEARCH_ICON}<input type="search" id="today-search" placeholder="Search any patient" aria-label="Search any patient" autocomplete="off" /></label>
    <div id="today-results" class="td-results" hidden></div>
    <div id="today-body" class="td-body"></div>`;

  root.querySelector('.td-lock')?.addEventListener('click', handlers.onLock);
  root.querySelector('.td-status-btn')?.addEventListener('click', handlers.onBackup);

  // ---- the day's lists
  const body = root.querySelector('#today-body') as HTMLElement;

  const filter = document.createElement('div');
  filter.className = 'segmented-control td-filter';
  filter.setAttribute('role', 'group');
  filter.setAttribute('aria-label', 'Show');
  filter.innerHTML = FILTERS.map(f => `<button type="button" class="segment-btn ${f.id === o.filter ? 'is-active' : ''}" aria-pressed="${f.id === o.filter}" data-filter="${f.id}">${f.label}</button>`).join('');
  filter.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('[data-filter]') as HTMLElement | null;
    if (btn && btn.dataset.filter !== o.filter) handlers.onFilter(btn.dataset.filter as TodayFilter);
  });
  body.appendChild(filter);

  if (plan.bloodToday) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'td-blood';
    card.innerHTML = `<span><strong>Blood day today</strong><span>${escapeHtml(sampleText(plan.bloodToday))}</span></span><span class="td-blood-open">Open</span>`;
    card.addEventListener('click', handlers.onOpenBlood);
    body.appendChild(card);
  } else if (plan.bloodNext) {
    const next = document.createElement('button');
    next.type = 'button';
    next.className = 'td-next';
    const when = plan.bloodNext.inDays === 1 ? 'tomorrow' : `in ${plan.bloodNext.inDays} days`;
    next.innerHTML = `<span>Next blood day <strong>${escapeHtml(formatBloodDay(plan.bloodNext.date))}</strong> · ${when} · ${escapeHtml(sampleText(plan.bloodNext))}</span>${CHEVRON}`;
    next.addEventListener('click', handlers.onOpenBlood);
    body.appendChild(next);
  }

  if (plan.tcaToday.length) {
    body.appendChild(section('TCA today', 'Tap to finish', plan.tcaToday.map(row => rowEl(row, handlers, [
      { label: 'Attended', primary: true, run: () => handlers.onAttended(row) },
      { label: 'DNA', run: () => handlers.onDna(row) },
      { label: 'Message', run: () => handlers.onMessage(row.record) }
    ]))));
  }
  if (plan.doses.length) {
    body.appendChild(section('MMT doses to log', '', plan.doses.map(row => rowEl(row, handlers, [
      { label: 'Dispensed', primary: true, run: () => handlers.onDose(row, 'Dispensed') },
      { label: 'Missed', run: () => handlers.onDose(row, 'Missed') },
      { label: 'Open', run: () => handlers.onOpen(row.record, 'MMT') }
    ]))));
  }
  if (plan.followUp.length) {
    body.appendChild(section('Needs follow-up', '', plan.followUp.map(row => rowEl(row, handlers, [
      { label: 'Message', primary: true, run: () => handlers.onMessage(row.record) },
      { label: 'Open', run: () => handlers.onOpen(row.record, row.profile) }
    ], true))));
  }

  if (!plan.tcaToday.length && !plan.doses.length && !plan.followUp.length) {
    const empty = document.createElement('div');
    empty.className = 'td-empty';
    empty.innerHTML = `<h3>Nothing to do today</h3><p>No TCAs, doses or follow-ups are due${o.filter === 'all' ? '' : ` for ${o.filter}`}.</p>`;
    body.appendChild(empty);
  }

  // ---- search: updates the results in place, so the box keeps focus while typing
  const input = root.querySelector('#today-search') as HTMLInputElement;
  const results = root.querySelector('#today-results') as HTMLElement;
  input.addEventListener('input', () => {
    const q = input.value.trim();
    body.hidden = q !== '';
    results.hidden = q === '';
    results.innerHTML = '';
    if (!q) return;
    const found = handlers.search(q);
    if (found.length === 0) {
      results.innerHTML = '<div class="td-empty"><p>No matching patient.</p></div>';
      return;
    }
    const card = document.createElement('div');
    card.className = 'td-card';
    for (const r of found.slice(0, MAX_RESULTS)) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'td-result';
      item.innerHTML = `<span><strong>${escapeHtml(r.name)}</strong><span>${escapeHtml(resultSub(r))}</span></span><span class="pt-chip">${escapeHtml(programsOf(r).join(' + '))}</span>`;
      item.addEventListener('click', () => handlers.onOpen(r, inProgram(r, 'ARV') ? 'ARV' : 'MMT'));
      card.appendChild(item);
    }
    results.appendChild(card);
    if (found.length > MAX_RESULTS) {
      const more = document.createElement('p');
      more.className = 'td-more';
      more.textContent = `Showing ${MAX_RESULTS} of ${found.length}. Keep typing to narrow it down.`;
      results.appendChild(more);
    }
  });

  return root;
}
