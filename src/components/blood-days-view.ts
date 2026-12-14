import { BLOOD_INVESTIGATION_OPTIONS } from '../types';
import type { PatientRecord } from '../types';
import type { AttentionPatient, BloodDayGroup, BloodDaySettings, BloodPlan, PlannedPatient } from '../utils/blood-days';
import { WEEKDAY_NAMES, formatBloodDay, formatDayMonth } from '../utils/blood-days';
import { escapeHtml } from '../utils/escape';

/** Where each sample goes, from the clinic's lab routing. */
const LAB: Record<string, string> = { VL: 'HSB', CD4: 'KK Taman Intan' };

export interface BloodDaysHandlers {
  onSettingsChange: (settings: BloodDaySettings) => void;
  /** Put every patient in the group on the group's blood day. */
  onApplyGroup: (group: BloodDayGroup) => void;
  onMessageGroup: (group: BloodDayGroup) => void;
  /** Move the whole day to another date, or back to the suggested one (null). */
  onChangeDay: (group: BloodDayGroup, iso: string | null) => void;
  onMovePatient: (patient: PlannedPatient, iso: string) => void;
  onSetDate: (patient: AttentionPatient, iso: string) => void;
  onOpenPatient: (record: PatientRecord) => void;
}

export interface BloodDaysOptions {
  plan: BloodPlan;
  settings: BloodDaySettings;
  today: string;
  /** Which cards (by suggested day) and panels ('rules') are open; kept by the caller across re-renders. */
  expanded: Set<string>;
  handlers: BloodDaysHandlers;
}

/**
 * A date field built the way every other form in the app builds one: wrapped in
 * .date-input-container with .form-date-input. That pair stops iPhone Safari from
 * sizing the native date control wider than its box.
 */
function dateField(attrs: string): string {
  return `<div class="date-input-container">
    <input type="date" class="form-input form-date-input" ${attrs} />
    <svg class="date-picker-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>
  </div>`;
}

const CHEVRON ='<svg class="bd-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';

export function gapLabel(days: number): string {
  if (days % 7 === 0) return `${days / 7} ${days === 7 ? 'week' : 'weeks'}`;
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

function sampleLine(counts: Record<string, number>): string {
  const order = BLOOD_INVESTIGATION_OPTIONS as readonly string[];
  return Object.keys(counts)
    .sort((a, b) => order.indexOf(a) - order.indexOf(b))
    .map(k => `${escapeHtml(k)} ${counts[k]}${LAB[k] ? ` (to ${LAB[k]})` : ''}`)
    .join(' · ');
}

function testChips(record: PatientRecord): string {
  return (record.bloodInvestigations || []).map(t => `<span class="pt-chip">${escapeHtml(t)}</span>`).join('');
}

function bloodNow(p: PlannedPatient, day: string): { text: string; cls: string } {
  if (p.currentBloodDate === day) return { text: 'blood date set', cls: 'is-ok' };
  if (!p.currentBloodDate) return { text: 'no blood date yet', cls: '' };
  return { text: `blood now ${formatDayMonth(p.currentBloodDate)}`, cls: p.currentBloodDate > p.latestOk ? 'is-bad' : '' };
}

function skippedLine(skipped: BloodPlan['skipped']): string {
  const parts: string[] = [];
  if (skipped.collected) parts.push(`${skipped.collected} already collected`);
  if (skipped.no_tests) parts.push(`${skipped.no_tests} with no tests ticked`);
  if (skipped.no_tca) parts.push(`${skipped.no_tca} with no TCA`);
  if (skipped.overdue_tca) parts.push(`${skipped.overdue_tca} with an overdue TCA`);
  if (skipped.inactive) parts.push(`${skipped.inactive} deactivated`);
  return parts.length ? `Not planned: ${parts.join(', ')}.` : '';
}

function rulesPanel(o: BloodDaysOptions): HTMLElement {
  const { settings } = o;
  const det = document.createElement('details');
  det.className = 'bd-rules';
  det.open = o.expanded.has('rules');
  det.innerHTML = `
    <summary>Rules</summary>
    <div class="bd-rules-grid">
      <label class="bd-field"><span>Usual blood day</span>
        <select class="form-input" data-rule="weekday">
          ${WEEKDAY_NAMES.map((n, i) => `<option value="${i}" ${i === settings.weekday ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </label>
      <label class="bd-field"><span>VL and CD4: at least (weeks before TCA)</span>
        <input class="form-input" type="number" inputmode="numeric" min="1" max="17" step="1" value="${Math.round(settings.vlCd4Days / 7)}" data-rule="vlCd4Weeks" />
      </label>
      <label class="bd-field"><span>Other tests: at least (days before TCA)</span>
        <input class="form-input" type="number" inputmode="numeric" min="0" max="120" step="1" value="${settings.otherDays}" data-rule="otherDays" />
      </label>
    </div>
    <p class="bd-note">VL and CD4 need time for the lab results, so they get the longer gap.</p>`;
  det.addEventListener('toggle', () => { if (det.open) o.expanded.add('rules'); else o.expanded.delete('rules'); });
  det.querySelectorAll<HTMLElement>('[data-rule]').forEach(el => {
    el.addEventListener('change', () => {
      const get = (rule: string) => (det.querySelector(`[data-rule="${rule}"]`) as HTMLInputElement).value;
      o.handlers.onSettingsChange({
        weekday: Number(get('weekday')),
        vlCd4Days: Math.round(Number(get('vlCd4Weeks'))) * 7,
        otherDays: Math.round(Number(get('otherDays')))
      });
    });
  });
  return det;
}

function groupCard(g: BloodDayGroup, o: BloodDaysOptions): HTMLElement {
  const { handlers, today } = o;
  const open = o.expanded.has(g.suggested);
  const card = document.createElement('section');
  card.className = `bd-card ${open ? 'is-open' : ''}`;
  card.dataset.day = g.date;

  const n = g.patients.length;
  const range = g.firstTca === g.lastTca ? formatDayMonth(g.firstTca) : `${formatDayMonth(g.firstTca)} to ${formatDayMonth(g.lastTca)}`;
  const status = g.allSet
    ? '<span class="bd-pill is-ok">All set</span>'
    : `<span class="bd-pill is-warn">${g.toSet} to set</span>`;
  const headChips = ['VL', 'CD4'].filter(k => g.counts[k]).map(k => `<span class="pt-chip">${k} ${g.counts[k]}</span>`).join('');

  card.innerHTML = `
    <button type="button" class="bd-head" aria-expanded="${open}">
      <span class="bd-main">
        <span class="bd-date">${escapeHtml(formatBloodDay(g.date))}${g.onUsualWeekday ? '' : ' <span class="bd-tag">other day</span>'}</span>
        <span class="bd-sub">TCAs ${escapeHtml(range)} · ${n} ${n === 1 ? 'patient' : 'patients'}</span>
      </span>
      <span class="bd-side">${status}<span class="bd-chips">${headChips}</span></span>
      ${CHEVRON}
    </button>
    <div class="bd-body" ${open ? '' : 'hidden'}>
      <p class="bd-samples"><strong>Samples:</strong> ${sampleLine(g.counts) || 'none'}</p>
      <ul class="bd-patients"></ul>
      <div class="bd-actions">
        <button type="button" class="btn-primary" data-act="apply">${g.allSet ? 'All set' : `Set blood date for ${g.toSet === n ? 'all' : g.toSet} (${formatDayMonth(g.date)})`}</button>
        <button type="button" class="btn-secondary" data-act="message">Message all</button>
        <button type="button" class="btn-secondary" data-act="change">Change day</button>
      </div>
      <div class="bd-change" hidden>
        <div class="bd-field"><label for="bd-day-${g.suggested}">New blood day (latest ${escapeHtml(formatBloodDay(g.latestMove))})</label>
          ${dateField(`id="bd-day-${g.suggested}" min="${today}" max="${g.latestMove}" value="${g.date}"`)}
        </div>
        <div class="bd-actions">
          <button type="button" class="btn-primary" data-act="save-day">Save day</button>
          ${g.date !== g.suggested ? `<button type="button" class="btn-secondary" data-act="reset-day">Back to ${escapeHtml(formatBloodDay(g.suggested))}</button>` : ''}
        </div>
        <p class="bd-error" role="alert" aria-live="assertive"></p>
      </div>
    </div>`;

  // Rows
  const list = card.querySelector('.bd-patients') as HTMLElement;
  const others = o.plan.groups.filter(other => other !== g);
  for (const p of g.patients) {
    const li = document.createElement('li');
    li.className = 'bd-patient';
    const now = bloodNow(p, g.date);
    const targets = others.filter(t => t.date >= today && t.date <= p.latestOk);
    li.innerHTML = `
      <div class="bd-pmain">
        <button type="button" class="bd-name" data-act="open">${escapeHtml(p.record.name)}</button>
        <div class="bd-psub">TCA ${escapeHtml(formatDayMonth(p.tca))} · <span class="${now.cls}">${now.text}</span></div>
        <div class="bd-ptests">${testChips(p.record)}</div>
      </div>
      ${targets.length ? `<select class="form-input bd-move" aria-label="Move ${escapeHtml(p.record.name)} to another blood day">
        <option value="">Move…</option>
        ${targets.map(t => `<option value="${t.date}">${escapeHtml(formatBloodDay(t.date))}</option>`).join('')}
      </select>` : ''}`;
    li.querySelector('[data-act="open"]')!.addEventListener('click', () => handlers.onOpenPatient(p.record));
    li.querySelector<HTMLSelectElement>('.bd-move')?.addEventListener('change', (e) => {
      const value = (e.target as HTMLSelectElement).value;
      if (value) handlers.onMovePatient(p, value);
    });
    list.appendChild(li);
  }

  // Open / close
  const head = card.querySelector('.bd-head') as HTMLButtonElement;
  const body = card.querySelector('.bd-body') as HTMLElement;
  head.addEventListener('click', () => {
    const nowOpen = body.hidden;
    body.hidden = !nowOpen;
    head.setAttribute('aria-expanded', String(nowOpen));
    card.classList.toggle('is-open', nowOpen);
    if (nowOpen) o.expanded.add(g.suggested); else o.expanded.delete(g.suggested);
  });

  // Actions
  const applyBtn = card.querySelector('[data-act="apply"]') as HTMLButtonElement;
  applyBtn.addEventListener('click', () => { if (!g.allSet) handlers.onApplyGroup(g); });
  card.querySelector('[data-act="message"]')!.addEventListener('click', () => handlers.onMessageGroup(g));

  const change = card.querySelector('.bd-change') as HTMLElement;
  const error = change.querySelector('.bd-error') as HTMLElement;
  const dayInput = change.querySelector('input') as HTMLInputElement;
  card.querySelector('[data-act="change"]')!.addEventListener('click', () => { change.hidden = !change.hidden; error.textContent = ''; });
  change.querySelector('[data-act="save-day"]')!.addEventListener('click', () => {
    const value = dayInput.value;
    if (!value) { error.textContent = 'Pick a date.'; return; }
    if (value < today) { error.textContent = 'That date has passed.'; return; }
    if (value > g.latestMove) { error.textContent = `Too late for everyone's TCA. The latest allowed is ${formatBloodDay(g.latestMove)}.`; return; }
    error.textContent = '';
    handlers.onChangeDay(g, value);
  });
  change.querySelector('[data-act="reset-day"]')?.addEventListener('click', () => handlers.onChangeDay(g, null));

  return card;
}

function attentionCard(o: BloodDaysOptions): HTMLElement | null {
  const list = o.plan.attention;
  if (list.length === 0) return null;
  const card = document.createElement('section');
  card.className = 'bd-card bd-attention';
  card.innerHTML = `
    <div class="bd-attention-head">
      <div class="bd-date">Needs attention · ${list.length}</div>
      <p class="bd-note">The TCA is too close for the blood-taking rule, or no ${escapeHtml(WEEKDAY_NAMES[o.settings.weekday])} is left before the deadline. Pick a date yourself; results may come back late.</p>
    </div>
    <ul class="bd-patients"></ul>`;
  const ul = card.querySelector('.bd-patients') as HTMLElement;
  for (const p of list) {
    const li = document.createElement('li');
    li.className = 'bd-patient bd-patient-stack';
    li.innerHTML = `
      <div class="bd-pmain">
        <button type="button" class="bd-name" data-act="open">${escapeHtml(p.record.name)}</button>
        <div class="bd-psub">TCA ${escapeHtml(formatDayMonth(p.tca))} · needed by ${escapeHtml(formatDayMonth(p.latestOk))} (${escapeHtml(gapLabel(p.gapDays))} before)</div>
        <div class="bd-ptests">${testChips(p.record)}</div>
      </div>
      <div class="bd-setdate">
        ${dateField(`min="${o.today}" value="${p.currentBloodDate && p.currentBloodDate >= o.today ? p.currentBloodDate : ''}" aria-label="Blood date for ${escapeHtml(p.record.name)}"`)}
        <button type="button" class="btn-secondary" data-act="set">Set</button>
      </div>
      <p class="bd-error" role="alert" aria-live="assertive"></p>`;
    li.querySelector('[data-act="open"]')!.addEventListener('click', () => o.handlers.onOpenPatient(p.record));
    const input = li.querySelector('input') as HTMLInputElement;
    const error = li.querySelector('.bd-error') as HTMLElement;
    li.querySelector('[data-act="set"]')!.addEventListener('click', () => {
      if (!input.value) { error.textContent = 'Pick a date.'; return; }
      if (input.value < o.today) { error.textContent = 'That date has passed.'; return; }
      error.textContent = '';
      o.handlers.onSetDate(p, input.value);
    });
    ul.appendChild(li);
  }
  return card;
}

/** The Blood tab: patients grouped by blood day, with the rules that decide the groups. */
export function renderBloodDaysView(o: BloodDaysOptions): HTMLElement {
  const root = document.createElement('div');
  root.className = 'blood-days';

  const head = document.createElement('div');
  head.className = 'bd-intro';
  head.innerHTML = `
    <h2 class="bd-title">Blood days</h2>
    <p class="bd-sub">Usual day: ${escapeHtml(WEEKDAY_NAMES[o.settings.weekday])} · VL and CD4 at least ${escapeHtml(gapLabel(o.settings.vlCd4Days))} before the TCA · other tests at least ${escapeHtml(gapLabel(o.settings.otherDays))}</p>`;
  root.appendChild(head);
  root.appendChild(rulesPanel(o));

  const { groups } = o.plan;
  if (groups.length === 0 && o.plan.attention.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'bd-empty';
    empty.innerHTML = `<h3>No blood days to plan</h3><p>Patients need a next TCA and at least one blood test ticked. Those with blood already taken since their last visit are left out.</p>`;
    root.appendChild(empty);
  }

  for (const g of groups) root.appendChild(groupCard(g, o));
  const attention = attentionCard(o);
  if (attention) root.appendChild(attention);

  const skipped = skippedLine(o.plan.skipped);
  if (skipped) {
    const p = document.createElement('p');
    p.className = 'bd-note bd-skipped';
    p.textContent = skipped;
    root.appendChild(p);
  }
  return root;
}
