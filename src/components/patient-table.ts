import type { MMTDoseStatus, PatientRecord, PatientType, SortField } from '../types';
import { formatDisplayDate, getDaysDifference } from '../utils/date';
import { escapeHtml } from '../utils/escape';
import { doseStatusOn, latestUrine, missedDays, nextReview, urineDue, MISSED_DOSE_ALERT_DAYS } from '../utils/mmt';
import { openCardDropdownMenu } from './record-card';

/**
 * Compact, spreadsheet-like patient lists for the Records tab.
 * One short row per patient; tapping a row opens its details in place.
 * Which rows are open is kept by the caller (`expanded`), so it survives re-renders.
 */

export interface ArvRowActions {
  onView: () => void;
  onEdit: () => void;
  onMessage: () => void;
  onDelete: () => void;
  onToggleActive: (makeActive: boolean) => void;
  onChangeCategory: (newCategory: PatientType) => void;
}

export interface MmtRowActions {
  onView: () => void;
  onMessage: () => void;
  onQuickDose: (status: 'Dispensed' | 'Missed') => void;
}

/** "14/11" from "2026-11-14" (year left out to keep rows short). */
export function shortDate(iso?: string): string {
  const full = formatDisplayDate(iso);
  return full ? full.slice(0, 5) : '';
}

/** Short relative label: "overdue 3d", "today", "tomorrow", "in 4d", "in 3w", "in 2mo". */
export function relativeShort(iso: string): { text: string; overdue: boolean; soon: boolean } {
  const d = getDaysDifference(iso);
  if (d < 0) return { text: `overdue ${-d}d`, overdue: true, soon: false };
  if (d === 0) return { text: 'today', overdue: false, soon: true };
  if (d === 1) return { text: 'tomorrow', overdue: false, soon: true };
  if (d <= 7) return { text: `in ${d}d`, overdue: false, soon: true };
  if (d <= 28) return { text: `in ${Math.round(d / 7)}w`, overdue: false, soon: false };
  return { text: `in ${Math.round(d / 30)}mo`, overdue: false, soon: false };
}

const CHEVRON = '<svg class="pt-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

interface Column { label: string; sorts?: [SortField, SortField] }

function header(columns: Column[], sort: SortField | null, onSort?: (next: SortField) => void): HTMLElement {
  const head = document.createElement('div');
  head.className = 'pt-head';
  head.setAttribute('role', 'row');
  head.innerHTML = columns.map((c, i) => {
    if (!c.sorts || !onSort) return `<span class="pt-th" role="columnheader">${c.label}</span>`;
    const active = sort === c.sorts[0] ? 'ascending' : sort === c.sorts[1] ? 'descending' : 'none';
    const arrow = active === 'ascending' ? ' ↑' : active === 'descending' ? ' ↓' : '';
    return `<button type="button" class="pt-th pt-sort ${active !== 'none' ? 'is-active' : ''}" role="columnheader" aria-sort="${active}" data-col="${i}">${c.label}${arrow}</button>`;
  }).join('') + '<span class="pt-th" aria-hidden="true"></span>';
  head.querySelectorAll<HTMLButtonElement>('.pt-sort').forEach(btn => {
    btn.addEventListener('click', () => {
      const col = columns[Number(btn.dataset.col)];
      if (!col.sorts || !onSort) return;
      onSort(sort === col.sorts[0] ? col.sorts[1] : col.sorts[0]);
    });
  });
  return head;
}

/** Wires one row: tap or Enter/Space toggles the details below it. */
function makeRow(id: string, cellsHtml: string, detail: HTMLElement, expanded: Set<string>, extraClass = ''): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'pt-item';
  const row = document.createElement('div');
  const open = expanded.has(id);
  row.className = `pt-row ${extraClass}`;
  row.setAttribute('role', 'button');
  row.setAttribute('tabindex', '0');
  row.setAttribute('aria-expanded', String(open));
  row.innerHTML = cellsHtml + CHEVRON;
  detail.className = 'pt-detail';
  detail.hidden = !open;
  const toggle = () => {
    const nowOpen = detail.hidden;
    detail.hidden = !nowOpen;
    row.setAttribute('aria-expanded', String(nowOpen));
    if (nowOpen) expanded.add(id); else expanded.delete(id);
  };
  row.addEventListener('click', toggle);
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  });
  wrap.append(row, detail);
  return wrap;
}

function phoneLink(phone?: string): string {
  if (!phone) return '<span class="pt-muted">No phone</span>';
  const tel = phone.replace(/[^\d+]/g, '');
  return `<a class="pt-link" href="tel:${escapeHtml(tel)}">${escapeHtml(phone)}</a>`;
}

function chips(record: PatientRecord, max = 3): string {
  const invs = record.bloodInvestigations || [];
  if (invs.length === 0) return '<span class="pt-muted">None</span>';
  const shown = invs.slice(0, max).map(inv => `<span class="pt-chip">${escapeHtml(inv)}</span>`).join('');
  return shown + (invs.length > max ? `<span class="pt-chip pt-chip-more">+${invs.length - max}</span>` : '');
}

function bloodNote(record: PatientRecord): { text: string; cls: string } {
  switch (record.currentBloodStatus) {
    case 'Attended': return { text: 'collected', cls: 'is-ok' };
    case 'DNA': return { text: 'DNA', cls: 'is-warn' };
    case 'Rescheduled': return { text: 'rescheduled', cls: '' };
    case 'Cancelled': return { text: 'cancelled', cls: '' };
  }
  if (record.bloodInvestigationDate && getDaysDifference(record.bloodInvestigationDate) < 0) return { text: 'overdue', cls: 'is-bad' };
  return { text: '', cls: '' };
}

// ------------------------------------------------------------------ ARV

export function createArvTable(
  records: PatientRecord[],
  opts: { sort: SortField; onSort: (next: SortField) => void; expanded: Set<string>; actions: (r: PatientRecord) => ArvRowActions }
): HTMLElement {
  const table = document.createElement('div');
  table.className = 'patient-table';
  table.setAttribute('role', 'table');
  table.setAttribute('aria-label', 'Patients');
  table.appendChild(header([
    { label: 'Patient', sorts: ['name_asc', 'name_desc'] },
    { label: 'Next TCA / blood', sorts: ['tca_asc', 'tca_desc'] },
    { label: 'Blood tests', sorts: ['investigations_asc', 'investigations_asc'] }
  ], opts.sort, opts.onSort));

  for (const r of records) {
    const a = opts.actions(r);
    const inactive = r.isActive === false;
    const tca = r.nextTca ? relativeShort(r.nextTca) : null;
    const blood = bloodNote(r);

    const cells = `
      <div class="pt-cell pt-name-cell">
        <div class="pt-name">${escapeHtml(r.name)}</div>
        <div class="pt-sub">${inactive ? 'Deactivated' : (r.patientType === 'New' ? 'New' : 'Existing')}</div>
      </div>
      <div class="pt-cell">
        ${tca
          ? `<div class="pt-date ${tca.overdue ? 'is-bad' : tca.soon ? 'is-soon' : ''}">${shortDate(r.nextTca)} <span class="pt-rel">${tca.text}</span></div>`
          : '<div class="pt-muted">No TCA</div>'}
        ${r.bloodInvestigationDate
          ? `<div class="pt-sub">Blood ${shortDate(r.bloodInvestigationDate)}${blood.text ? ` <span class="pt-note ${blood.cls}">${blood.text}</span>` : ''}</div>`
          : ''}
      </div>
      <div class="pt-cell pt-chips">${chips(r)}</div>`;

    const detail = document.createElement('div');
    const others = r.bloodInvestigations?.includes('Other') && r.bloodOther ? ` (Other: ${escapeHtml(r.bloodOther)})` : '';
    detail.innerHTML = `
      <dl class="pt-facts">
        <div><dt>IC</dt><dd>${escapeHtml(r.icNumber)}</dd></div>
        <div><dt>Phone</dt><dd>${phoneLink(r.phone)}</dd></div>
        <div><dt>Next TCA</dt><dd>${r.nextTca ? `${formatDisplayDate(r.nextTca)}` : 'Not scheduled'}</dd></div>
        <div><dt>Blood</dt><dd>${r.bloodInvestigationDate ? formatDisplayDate(r.bloodInvestigationDate) : 'Not scheduled'}${blood.text ? ` · ${blood.text}` : ''}</dd></div>
        <div class="pt-wide"><dt>Blood tests</dt><dd>${(r.bloodInvestigations || []).map(escapeHtml).join(', ') || 'None'}${others}</dd></div>
        ${r.plan ? `<div class="pt-wide"><dt>Plan</dt><dd class="pt-plan">${escapeHtml(r.plan)}</dd></div>` : ''}
      </dl>
      <div class="pt-actions">
        <button type="button" class="btn-secondary" data-act="view">Open profile</button>
        <button type="button" class="btn-secondary" data-act="edit">Edit</button>
        <button type="button" class="btn-secondary" data-act="message">Message</button>
        <button type="button" class="btn-secondary pt-more" data-act="more" aria-label="More actions" aria-haspopup="true">More</button>
      </div>`;
    detail.querySelector('[data-act="view"]')!.addEventListener('click', a.onView);
    detail.querySelector('[data-act="edit"]')!.addEventListener('click', a.onEdit);
    detail.querySelector('[data-act="message"]')!.addEventListener('click', a.onMessage);
    const more = detail.querySelector('[data-act="more"]') as HTMLElement;
    more.addEventListener('click', () => openCardDropdownMenu(more, r, a));

    table.appendChild(makeRow(r.id, cells, detail, opts.expanded, inactive ? 'is-inactive' : ''));
  }
  return table;
}

// ------------------------------------------------------------------ MMT

function doseText(status: MMTDoseStatus | null): { text: string; cls: string } {
  if (status === 'Dispensed') return { text: 'Dispensed', cls: 'is-ok' };
  if (status === 'Take-home') return { text: 'Take-home', cls: 'is-ok' };
  if (status === 'Missed') return { text: 'Missed', cls: 'is-warn' };
  return { text: 'Not yet', cls: '' };
}

export function createMmtTable(
  records: PatientRecord[],
  opts: { today: string; expanded: Set<string>; actions: (r: PatientRecord) => MmtRowActions }
): HTMLElement {
  const table = document.createElement('div');
  table.className = 'patient-table';
  table.setAttribute('role', 'table');
  table.setAttribute('aria-label', 'MMT patients');
  table.appendChild(header([{ label: 'Patient' }, { label: 'Today' }, { label: 'Next review' }], null));

  for (const r of records) {
    const mmt = r.mmt!;
    const a = opts.actions(r);
    const inactive = r.isActive === false;
    const status = doseStatusOn(mmt, opts.today);
    const dose = doseText(status);
    const missed = missedDays(mmt, opts.today);
    const review = nextReview(mmt);
    const rel = review ? relativeShort(review.date) : null;
    const urine = latestUrine(mmt);

    const cells = `
      <div class="pt-cell pt-name-cell">
        <div class="pt-name">${escapeHtml(r.name)}</div>
        <div class="pt-sub">${inactive ? 'Deactivated' : `${mmt.currentDoseMg !== undefined ? `${escapeHtml(mmt.currentDoseMg)} mg` : 'Dose not set'} · ${mmt.dispensing === 'Daily' ? 'daily' : 'take-home'}`}</div>
      </div>
      <div class="pt-cell">
        <div class="pt-note ${dose.cls}">${inactive ? '—' : dose.text}</div>
        ${!inactive && missed > 0 ? `<div class="pt-sub ${missed >= MISSED_DOSE_ALERT_DAYS ? 'is-bad' : 'is-warn'}">${missed} ${missed === 1 ? 'day' : 'days'} missed</div>` : ''}
      </div>
      <div class="pt-cell">
        ${review && rel
          ? `<div class="pt-date ${rel.overdue ? 'is-bad' : rel.soon ? 'is-soon' : ''}">${shortDate(review.date)} <span class="pt-rel">${rel.text}</span></div>`
          : '<div class="pt-muted">None</div>'}
        ${!inactive && urineDue(mmt, opts.today) ? '<div class="pt-sub is-warn">urine due</div>' : ''}
      </div>`;

    const canQuick = !inactive && status === null;
    const detail = document.createElement('div');
    detail.innerHTML = `
      <dl class="pt-facts">
        <div><dt>IC</dt><dd>${escapeHtml(r.icNumber)}</dd></div>
        <div><dt>Phone</dt><dd>${phoneLink(r.phone)}</dd></div>
        <div><dt>Last urine</dt><dd>${urine ? `${formatDisplayDate(urine.date)} · ${escapeHtml(urine.result)}` : 'None yet'}</dd></div>
        <div><dt>Next review</dt><dd>${review ? formatDisplayDate(review.date) : 'None'}</dd></div>
      </dl>
      <div class="pt-actions">
        ${canQuick ? `<button type="button" class="btn-primary" data-dose="Dispensed">Dispensed</button>
        <button type="button" class="btn-secondary" data-dose="Missed">Missed</button>` : ''}
        <button type="button" class="btn-secondary" data-act="view">Open profile</button>
        <button type="button" class="btn-secondary" data-act="message">Message</button>
      </div>`;
    detail.querySelector('[data-act="view"]')!.addEventListener('click', a.onView);
    detail.querySelector('[data-act="message"]')!.addEventListener('click', a.onMessage);
    detail.querySelectorAll<HTMLButtonElement>('[data-dose]').forEach(btn => {
      btn.addEventListener('click', () => a.onQuickDose(btn.dataset.dose as 'Dispensed' | 'Missed'));
    });

    table.appendChild(makeRow(r.id, cells, detail, opts.expanded, inactive ? 'is-inactive' : ''));
  }
  return table;
}
