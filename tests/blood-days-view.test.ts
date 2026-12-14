// @vitest-environment jsdom
// The Blood tab screen and the "Message all" queue.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderBloodDaysView } from '../src/components/blood-days-view';
import { MessageGenerator } from '../src/components/message-generator';
import { DEFAULT_BLOOD_SETTINGS, planBloodDays } from '../src/utils/blood-days';
import { rec } from './helpers';

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

const TODAY = '2026-12-14';
const person = (id: string, tca: string, tests = ['VL', 'CD4'], over = {}) =>
  rec({ id, name: `Patient ${id}`, icNumber: id, phone: '012-345 6789', nextTca: tca, bloodInvestigations: tests, ...over });

function setup(records = [person('a', '2027-02-16'), person('b', '2027-02-23', ['CD4', 'FBC'])], overrides = {}, expanded = new Set<string>(), extra: Partial<Record<string, unknown>> = {}) {
  const handlers = {
    onSettingsChange: vi.fn(), onApplyGroup: vi.fn(), onMessageGroup: vi.fn(), onChangeDay: vi.fn(),
    onMovePatient: vi.fn(), onSetDate: vi.fn(), onOpenPatient: vi.fn(), ...extra
  };
  const plan = planBloodDays(records, TODAY, DEFAULT_BLOOD_SETTINGS, overrides);
  const el = renderBloodDaysView({ plan, settings: DEFAULT_BLOOD_SETTINGS, today: TODAY, expanded, handlers });
  document.body.appendChild(el);
  return { el, handlers, plan, expanded };
}

describe('Blood days screen', () => {
  it('shows the rules and one card per blood day', () => {
    const { el } = setup();
    expect(el.querySelector('.bd-sub')!.textContent).toContain('Tuesday');
    expect(el.querySelector('.bd-sub')!.textContent).toContain('at least 5 weeks before the TCA');
    const cards = [...el.querySelectorAll('.bd-card')];
    expect(cards.map(c => c.querySelector('.bd-date')!.textContent!.trim())).toEqual(['Tue 12 Jan', 'Tue 19 Jan']);
    const first = cards[0].querySelector('.bd-head')!.textContent!;
    expect(first).toContain('TCAs 16 Feb');
    expect(first).toContain('1 patient');
    expect(first).toContain('1 to set');
    expect([...cards[0].querySelectorAll('.bd-chips .pt-chip')].map(c => c.textContent)).toEqual(['VL 1', 'CD4 1']);
  });

  it('opens and closes a card, and remembers which are open', () => {
    const expanded = new Set<string>();
    const { el } = setup(undefined, {}, expanded);
    const card = el.querySelector('.bd-card')!;
    const body = card.querySelector('.bd-body') as HTMLElement;
    const head = card.querySelector('.bd-head') as HTMLElement;
    expect(body.hidden).toBe(true);
    head.click();
    expect(body.hidden).toBe(false);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(expanded.has('2027-01-12')).toBe(true);
    head.click();
    expect(body.hidden).toBe(true);
    expect(expanded.has('2027-01-12')).toBe(false);
  });

  it('lists the patients with their tests, and the samples to pack with where they go', () => {
    const { el } = setup(undefined, {}, new Set(['2027-01-19']));
    const card = el.querySelectorAll('.bd-card')[1];
    expect(card.querySelector('.bd-samples')!.textContent).toContain('CD4 1 (to KK Taman Intan)');
    expect(card.querySelector('.bd-samples')!.textContent).toContain('FBC 1');
    const row = card.querySelector('.bd-patient')!;
    expect(row.textContent).toContain('Patient b');
    expect(row.textContent).toContain('TCA 23 Feb');
    expect(row.textContent).toContain('no blood date yet');
  });

  it('Set blood date runs for the group, and is "All set" when nothing is left to do', () => {
    const { el, handlers, plan } = setup(undefined, {}, new Set(['2027-01-12']));
    const apply = el.querySelector<HTMLButtonElement>('[data-act="apply"]')!;
    expect(apply.textContent).toContain('Set blood date for all');
    apply.click();
    expect(handlers.onApplyGroup).toHaveBeenCalledWith(plan.groups[0]);

    document.body.innerHTML = '';
    const done = setup([person('a', '2027-02-16', ['VL'], { bloodInvestigationDate: '2027-01-12', currentBloodStatus: 'Scheduled' })]);
    const btn = done.el.querySelector<HTMLButtonElement>('[data-act="apply"]')!;
    expect(btn.textContent).toBe('All set');
    expect(done.el.querySelector('.bd-pill')!.textContent).toBe('All set');
    btn.click();
    expect(done.handlers.onApplyGroup).not.toHaveBeenCalled();
  });

  it('Message all and opening a patient call back', () => {
    const { el, handlers, plan } = setup(undefined, {}, new Set(['2027-01-12']));
    el.querySelector<HTMLButtonElement>('[data-act="message"]')!.click();
    expect(handlers.onMessageGroup).toHaveBeenCalledWith(plan.groups[0]);
    el.querySelector<HTMLButtonElement>('.bd-name')!.click();
    expect(handlers.onOpenPatient).toHaveBeenCalledWith(plan.groups[0].patients[0].record);
  });

  it('offers to move a patient only to a day that still meets their gap', () => {
    const { el, handlers } = setup(undefined, {}, new Set(['2027-01-12', '2027-01-19']));
    const [first, second] = [...el.querySelectorAll('.bd-card')];
    expect(first.querySelector('.bd-move')).toBeNull(); // Jan 19 is too late for patient a
    const move = second.querySelector<HTMLSelectElement>('.bd-move')!;
    expect([...move.options].map(o => o.value)).toEqual(['', '2027-01-12']);
    move.value = '2027-01-12';
    move.dispatchEvent(new Event('change'));
    expect(handlers.onMovePatient).toHaveBeenCalledTimes(1);
    expect(handlers.onMovePatient.mock.calls[0][0].record.id).toBe('b');
    expect(handlers.onMovePatient.mock.calls[0][1]).toBe('2027-01-12');
  });

  it('Change day accepts a date within everyone\'s limit and refuses a later one', () => {
    const { el, handlers, plan } = setup(undefined, {}, new Set(['2027-01-12']));
    el.querySelector<HTMLButtonElement>('[data-act="change"]')!.click();
    const change = el.querySelector('.bd-change') as HTMLElement;
    expect(change.hidden).toBe(false);
    const input = change.querySelector('input') as HTMLInputElement;
    expect(input.max).toBe('2027-01-12');
    expect(input.min).toBe(TODAY);

    input.value = '2027-01-14';
    el.querySelector<HTMLButtonElement>('[data-act="save-day"]')!.click();
    expect(change.querySelector('.bd-error')!.textContent).toContain('Too late');
    expect(handlers.onChangeDay).not.toHaveBeenCalled();

    input.value = '2027-01-08';
    el.querySelector<HTMLButtonElement>('[data-act="save-day"]')!.click();
    expect(handlers.onChangeDay).toHaveBeenCalledWith(plan.groups[0], '2027-01-08');
  });

  it('builds its date fields the way the rest of the app does, so iPhone Safari cannot overflow them', () => {
    const { el } = setup([person('a', '2027-02-16'), person('late', '2027-01-05')], {}, new Set(['2027-01-12']));
    const dates = [...el.querySelectorAll<HTMLInputElement>('input[type="date"]')];
    expect(dates).toHaveLength(2); // Change day, and the Needs attention row
    for (const input of dates) {
      expect(input.classList.contains('form-date-input')).toBe(true);
      expect(input.parentElement!.classList.contains('date-input-container')).toBe(true);
      expect(input.parentElement!.querySelector('.date-picker-icon')).not.toBeNull();
    }
    // The label points at its field, so tapping it focuses the date.
    const label = el.querySelector<HTMLLabelElement>('.bd-change label')!;
    expect(el.querySelector(`#${label.htmlFor}`)).toBe(dates[0]);
  });

  it('shows a moved day, with a way back to the suggested one', () => {
    const { el, handlers } = setup(undefined, { '2027-01-12': '2027-01-08' }, new Set(['2027-01-12']));
    const card = el.querySelector('.bd-card')!;
    expect(card.querySelector('.bd-date')!.textContent).toContain('Fri 8 Jan');
    expect(card.querySelector('.bd-tag')!.textContent).toBe('other day');
    el.querySelector<HTMLButtonElement>('[data-act="reset-day"]')!.click();
    expect(handlers.onChangeDay.mock.calls[0][1]).toBeNull();
  });

  it('lists patients the rules could not place, and asks for a date', () => {
    const { el, handlers } = setup([person('late', '2027-01-05')]);
    const card = el.querySelector('.bd-attention')!;
    expect(card.querySelector('.bd-date')!.textContent).toContain('Needs attention · 1');
    expect(card.textContent).toContain('needed by 1 Dec');
    card.querySelector<HTMLButtonElement>('[data-act="set"]')!.click();
    expect(card.querySelector('.bd-error')!.textContent).toBe('Pick a date.');
    const input = card.querySelector('input') as HTMLInputElement;
    input.value = '2026-12-01';
    card.querySelector<HTMLButtonElement>('[data-act="set"]')!.click();
    expect(card.querySelector('.bd-error')!.textContent).toContain('passed');
    input.value = '2026-12-22';
    card.querySelector<HTMLButtonElement>('[data-act="set"]')!.click();
    expect(handlers.onSetDate.mock.calls[0][1]).toBe('2026-12-22');
    expect(handlers.onSetDate.mock.calls[0][0].record.id).toBe('late');
  });

  it('changing a rule sends the new settings (weeks become days)', () => {
    const { el, handlers } = setup();
    const weeks = el.querySelector<HTMLInputElement>('[data-rule="vlCd4Weeks"]')!;
    expect(weeks.value).toBe('5');
    weeks.value = '6';
    weeks.dispatchEvent(new Event('change'));
    expect(handlers.onSettingsChange).toHaveBeenLastCalledWith({ weekday: 2, vlCd4Days: 42, otherDays: 7 });
    const day = el.querySelector<HTMLSelectElement>('[data-rule="weekday"]')!;
    day.value = '4';
    day.dispatchEvent(new Event('change'));
    // The form still holds the 6 weeks typed above (the real app redraws from the saved rules).
    expect(handlers.onSettingsChange).toHaveBeenLastCalledWith({ weekday: 4, vlCd4Days: 42, otherDays: 7 });
  });

  it('says so when there is nothing to plan, and escapes names', () => {
    const { el } = setup([]);
    expect(el.querySelector('.bd-empty')!.textContent).toContain('No blood days to plan');
    document.body.innerHTML = '';
    const risky = setup([person('x', '2027-02-16', ['VL'], { name: '<img src=x onerror=alert(1)>' })], {}, new Set(['2027-01-12']));
    expect(risky.el.querySelector('img')).toBeNull();
    expect(risky.el.querySelector('.bd-name')!.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  it('explains who was left out', () => {
    const { el } = setup([person('ok', '2027-02-16'), person('no', '2027-02-16', []), person('none', undefined as unknown as string)]);
    expect(el.querySelector('.bd-skipped')!.textContent).toBe('Not planned: 1 with no tests ticked, 1 with no TCA.');
  });
});

describe('Message all (group messages)', () => {
  const people = [person('a', '2027-02-16'), person('b', '2027-02-23', ['VL'], { phone: undefined })];

  it('steps through the patients with the blood day filled in, and finishes', () => {
    const gen = new MessageGenerator();
    document.body.appendChild(gen.getElement());
    const el = gen.getElement();
    gen.startQueue(people.map(r => ({ record: r, date: '2027-01-12' })));

    const banner = el.querySelector('#msg-queue') as HTMLElement;
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('1 of 2');
    expect(el.querySelector<HTMLSelectElement>('#msg-select-template')!.value).toBe('blood_collection');
    expect(el.querySelector<HTMLInputElement>('#msg-inp-name')!.value).toBe('Patient a');
    expect(el.querySelector<HTMLInputElement>('#msg-inp-date')!.value).toBe('2027-01-12');
    expect(el.querySelector<HTMLTextAreaElement>('#msg-preview-text')!.value).toContain('12/01/2027');

    const next = el.querySelector<HTMLButtonElement>('#btn-queue-next')!;
    expect(next.textContent).toBe('Next patient');
    next.click();
    expect(banner.textContent).toContain('2 of 2');
    expect(banner.textContent).toContain('no phone number');
    expect(el.querySelector<HTMLInputElement>('#msg-inp-name')!.value).toBe('Patient b');
    expect(el.querySelector<HTMLInputElement>('#msg-inp-date')!.value).toBe('2027-01-12');
    expect(next.textContent).toBe('Finish');
    next.click();
    expect(banner.hidden).toBe(true);
  });

  it('Stop and Reset end the group', () => {
    const gen = new MessageGenerator();
    document.body.appendChild(gen.getElement());
    const el = gen.getElement();
    const banner = el.querySelector('#msg-queue') as HTMLElement;
    gen.startQueue(people.map(r => ({ record: r, date: '2027-01-12' })));
    el.querySelector<HTMLButtonElement>('#btn-queue-stop')!.click();
    expect(banner.hidden).toBe(true);
    gen.startQueue(people.map(r => ({ record: r, date: '2027-01-12' })));
    el.querySelector<HTMLButtonElement>('#btn-msg-reset')!.click();
    expect(banner.hidden).toBe(true);
  });

  it('Open WhatsApp goes to the current patient', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const gen = new MessageGenerator();
    document.body.appendChild(gen.getElement());
    gen.startQueue(people.map(r => ({ record: r, date: '2027-01-12' })));
    gen.getElement().querySelector<HTMLButtonElement>('#btn-msg-whatsapp')!.click();
    expect(open.mock.calls[0][0]).toMatch(/^https:\/\/wa\.me\/60123456789\?text=/);
  });
});
