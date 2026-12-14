// @vitest-environment jsdom
// The Today screen: what it shows, and that every button does its job.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderTodayView } from '../src/components/today-view';
import { planToday } from '../src/utils/today';
import type { TodayFilter } from '../src/utils/today';
import { mmt, rec } from './helpers';

afterEach(() => { document.body.innerHTML = ''; });

const TODAY = '2026-12-15'; // a Tuesday
const apt = (patientId: string, tcaDate: string) =>
  ({ id: `${patientId}-apt`, patientId, tcaDate, status: 'Scheduled', bloodInvestigations: [], createdAt: '', updatedAt: '' }) as any;

const arv = (id: string, tca: string, over = {}) =>
  rec({ id, name: `ARV ${id}`, icNumber: `90010${id.length}-01-123${id.length}`, nextTca: tca, appointments: [apt(id, tca)], bloodInvestigations: ['VL', 'CD4'], ...over });
const mmtPerson = (id: string, profile = {}) =>
  rec({ id, name: `MMT ${id}`, icNumber: id, programs: ['MMT'], mmt: mmt({ startDate: '2026-12-01', currentDoseMg: 60, ...profile }) });

const sample = [
  arv('a', TODAY),
  arv('late', '2026-12-11'),
  mmtPerson('dose'),
  mmtPerson('missed', { doseLog: [{ date: '2026-12-09', status: 'Dispensed' }] })
];

function setup(opts: { records?: any[]; filter?: TodayFilter; pinOn?: boolean; backup?: any; search?: (q: string) => any[] } = {}) {
  const records = opts.records ?? sample;
  const filter = opts.filter ?? 'all';
  const handlers = {
    onFilter: vi.fn(), onOpenBlood: vi.fn(), onAttended: vi.fn(), onDna: vi.fn(), onMessage: vi.fn(),
    onDose: vi.fn(), onOpen: vi.fn(), onLock: vi.fn(), onBackup: vi.fn(), search: vi.fn(opts.search ?? (() => []))
  };
  const plan = planToday(records, TODAY, filter);
  const el = renderTodayView({
    plan, today: TODAY, filter,
    backup: opts.backup ?? { text: 'Backed up 2 days ago', level: 'ok' },
    pinOn: opts.pinOn ?? true,
    handlers
  });
  document.body.appendChild(el);
  return { el, handlers, plan };
}

const sectionTitles = (el: HTMLElement) => [...el.querySelectorAll('.td-sec')].map(s => s.firstElementChild!.textContent);
const btn = (scope: Element, label: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === label)!;

describe('header', () => {
  it('shows the date, backup status and lock state', () => {
    const { el } = setup();
    expect(el.querySelector('.td-title')!.textContent).toBe('Today');
    expect(el.querySelector('.td-date')!.textContent).toBe('Tuesday 15 December');
    const status = el.querySelector('.td-status')!;
    expect(status.textContent).toBe('Backed up 2 days ago · PIN lock on');
    expect(status.querySelector('.is-ok')).not.toBeNull();
  });

  it('warns when the backup is old, offers a Back up link, and says when the PIN is off', () => {
    const { el, handlers } = setup({ backup: { text: 'Backed up 14 days ago', level: 'warn' }, pinOn: false });
    expect(el.querySelector('.td-status .is-warn')).not.toBeNull();
    expect(el.querySelector('.td-status')!.textContent).toContain('PIN lock off');
    expect(el.querySelector('.td-lock')).toBeNull(); // nothing to lock
    el.querySelector<HTMLButtonElement>('.td-status-btn')!.click();
    expect(handlers.onBackup).toHaveBeenCalledTimes(1);
  });

  it('has no Back up link while the backup is recent', () => {
    expect(setup().el.querySelector('.td-status-btn')).toBeNull();
  });

  it('the lock button locks the app', () => {
    const { el, handlers } = setup();
    el.querySelector<HTMLButtonElement>('.td-lock')!.click();
    expect(handlers.onLock).toHaveBeenCalledTimes(1);
  });
});

describe('the day\'s lists', () => {
  it('shows TCA today, MMT doses and follow-up, with counts', () => {
    const { el } = setup();
    // Follow-up: the overdue TCA, the MMT patient who last had a dose on 9 Dec, and the one who has had none since starting on 1 Dec.
    expect(sectionTitles(el)).toEqual(['TCA today · 1', 'MMT doses to log · 2', 'Needs follow-up · 3']);
  });

  it('TCA rows: Attended, DNA and Message act on that patient', () => {
    const { el, handlers, plan } = setup();
    const row = el.querySelector('.td-section .td-row')!;
    expect(row.textContent).toContain('ARV a');
    expect(row.textContent).toContain('TCA today · VL, CD4');
    btn(row, 'Attended').click();
    expect(handlers.onAttended).toHaveBeenCalledWith(plan.tcaToday[0]);
    btn(row, 'DNA').click();
    expect(handlers.onDna).toHaveBeenCalledWith(plan.tcaToday[0]);
    btn(row, 'Message').click();
    expect(handlers.onMessage).toHaveBeenCalledWith(plan.tcaToday[0].record);
  });

  it('dose rows: Dispensed and Missed log the dose; Open shows the MMT profile', () => {
    const { el, handlers, plan } = setup();
    const row = [...el.querySelectorAll('.td-row')].find(r => r.textContent!.includes('60 mg · daily'))!;
    btn(row, 'Dispensed').click();
    expect(handlers.onDose).toHaveBeenLastCalledWith(plan.doses[0], 'Dispensed');
    btn(row, 'Missed').click();
    expect(handlers.onDose).toHaveBeenLastCalledWith(plan.doses[0], 'Missed');
    btn(row, 'Open').click();
    expect(handlers.onOpen).toHaveBeenLastCalledWith(plan.doses[0].record, 'MMT');
  });

  it('follow-up rows: the reason is shown, Message and Open work', () => {
    const { el, handlers, plan } = setup();
    const late = [...el.querySelectorAll('.td-row')].find(r => r.textContent!.includes('TCA overdue 4 days'))!;
    expect(late.querySelector('.td-sub')!.classList.contains('is-warn')).toBe(true);
    btn(late, 'Open').click();
    expect(handlers.onOpen).toHaveBeenLastCalledWith(plan.followUp.find(r => r.record.id === 'late')!.record, 'ARV');
    btn(late, 'Message').click();
    expect(handlers.onMessage).toHaveBeenLastCalledWith(plan.followUp.find(r => r.record.id === 'late')!.record);
  });

  it('tapping a name opens that profile', () => {
    const { el, handlers, plan } = setup();
    el.querySelector<HTMLButtonElement>('.td-section .td-name')!.click();
    expect(handlers.onOpen).toHaveBeenCalledWith(plan.tcaToday[0].record, 'ARV');
  });

  it('escapes names', () => {
    const { el } = setup({ records: [arv('x', TODAY, { name: '<img src=x onerror=alert(1)>' })] });
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('.td-name')!.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('says so when there is nothing to do', () => {
    const { el } = setup({ records: [arv('later', '2027-03-01')] });
    expect(el.querySelector('.td-empty h3')!.textContent).toBe('Nothing to do today');
    expect(el.querySelectorAll('.td-section')).toHaveLength(0);
  });
});

describe('program filter', () => {
  it('marks the current one and switches when another is tapped', () => {
    const { el, handlers } = setup({ filter: 'ARV' });
    const active = el.querySelector('.td-filter .is-active')!;
    expect(active.textContent).toBe('ARV');
    btn(el.querySelector('.td-filter')!, 'MMT').click();
    expect(handlers.onFilter).toHaveBeenCalledWith('MMT');
    active.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(handlers.onFilter).toHaveBeenCalledTimes(1); // tapping the current one does nothing
  });

  it('ARV hides the MMT lists', () => {
    const { el } = setup({ filter: 'ARV' });
    expect(sectionTitles(el)).toEqual(['TCA today · 1', 'Needs follow-up · 1']);
  });
});

describe('blood day', () => {
  const group = [arv('p1', '2027-01-19'), arv('p2', '2027-01-21', { bloodInvestigations: ['VL', 'CD4', 'FBC'] })];

  it('a blood day today is a card that opens the Blood tab', () => {
    const { el, handlers } = setup({ records: group });
    const card = el.querySelector<HTMLButtonElement>('.td-blood')!;
    expect(card.textContent).toContain('Blood day today');
    expect(card.textContent).toContain('2 patients · VL 2 · CD4 2');
    card.click();
    expect(handlers.onOpenBlood).toHaveBeenCalledTimes(1);
    expect(el.querySelector('.td-next')).toBeNull();
  });

  it('a later blood day is a quiet line', () => {
    const plan = planToday(group, '2026-12-14');
    const el = renderTodayView({ plan, today: '2026-12-14', filter: 'all', backup: { text: 'x', level: 'ok' }, pinOn: false, handlers: setup().handlers });
    document.body.appendChild(el);
    const next = el.querySelector<HTMLButtonElement>('.td-next')!;
    expect(next.textContent).toContain('Next blood day Tue 15 Dec · tomorrow · 2 patients · VL 2 · CD4 2');
    expect(el.querySelector('.td-blood')).toBeNull();
  });
});

describe('search', () => {
  const found = [arv('a', TODAY), mmtPerson('dose')];

  it('finds patients as you type, without redrawing the box', () => {
    const { el, handlers } = setup({ search: () => found });
    const input = el.querySelector<HTMLInputElement>('#today-search')!;
    input.value = 'ar';
    input.dispatchEvent(new Event('input'));
    expect(handlers.search).toHaveBeenCalledWith('ar');
    expect(el.querySelector<HTMLElement>('#today-body')!.hidden).toBe(true);
    expect(el.querySelector<HTMLElement>('#today-results')!.hidden).toBe(false);
    expect(el.querySelector('#today-search')).toBe(input); // the same box, so it keeps focus

    const results = [...el.querySelectorAll<HTMLButtonElement>('.td-result')];
    expect(results.map(r => r.querySelector('strong')!.textContent)).toEqual(['ARV a', 'MMT dose']);
    expect(results[0].textContent).toContain('TCA 15/12');
    expect(results[1].textContent).toContain('60 mg');
    results[0].click();
    expect(handlers.onOpen).toHaveBeenLastCalledWith(found[0], 'ARV');
    results[1].click();
    expect(handlers.onOpen).toHaveBeenLastCalledWith(found[1], 'MMT');
  });

  it('clearing the box brings the day\'s lists back', () => {
    const { el } = setup({ search: () => found });
    const input = el.querySelector<HTMLInputElement>('#today-search')!;
    input.value = 'ar';
    input.dispatchEvent(new Event('input'));
    input.value = '';
    input.dispatchEvent(new Event('input'));
    expect(el.querySelector<HTMLElement>('#today-body')!.hidden).toBe(false);
    expect(el.querySelector<HTMLElement>('#today-results')!.hidden).toBe(true);
  });

  it('says when nothing matches, and caps a long list', () => {
    const none = setup({ search: () => [] });
    const input = none.el.querySelector<HTMLInputElement>('#today-search')!;
    input.value = 'zzz';
    input.dispatchEvent(new Event('input'));
    expect(none.el.querySelector('#today-results')!.textContent).toContain('No matching patient');

    document.body.innerHTML = '';
    const many = Array.from({ length: 12 }, (_, i) => arv(`m${i}`, '2027-02-01'));
    const big = setup({ search: () => many });
    const box = big.el.querySelector<HTMLInputElement>('#today-search')!;
    box.value = 'm';
    box.dispatchEvent(new Event('input'));
    expect(big.el.querySelectorAll('.td-result')).toHaveLength(8);
    expect(big.el.querySelector('.td-more')!.textContent).toBe('Showing 8 of 12. Keep typing to narrow it down.');
  });
});
