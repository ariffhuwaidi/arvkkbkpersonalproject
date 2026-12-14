// @vitest-environment jsdom
// The compact patient list and the Message Generator's patient picker.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createArvTable, createMmtTable, relativeShort, shortDate } from '../src/components/patient-table';
import { MessageGenerator, patientDatesFor } from '../src/components/message-generator';
import { toWhatsAppNumber } from '../src/utils/phone';
import { getLocalTodayISO } from '../src/utils/date';
import { addDays } from '../src/utils/mmt';
import { mmt, rec } from './helpers';
import type { SortField } from '../src/types';

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

const today = getLocalTodayISO();
const arvActions = () => ({ onView: vi.fn(), onEdit: vi.fn(), onMessage: vi.fn(), onDelete: vi.fn(), onToggleActive: vi.fn(), onChangeCategory: vi.fn() });

describe('dates in the list', () => {
  it('shows day and month only, and a short relative label', () => {
    expect(shortDate('2026-11-14')).toBe('14/11');
    expect(relativeShort(addDays(today, -3))).toMatchObject({ text: 'overdue 3d', overdue: true });
    expect(relativeShort(today).text).toBe('today');
    expect(relativeShort(addDays(today, 4))).toMatchObject({ text: 'in 4d', soon: true });
    expect(relativeShort(addDays(today, 21)).text).toBe('in 3w');
  });
});

describe('ARV patient list', () => {
  const people = [
    rec({ id: 'a', name: 'Alpha', patientType: 'New', nextTca: addDays(today, -2), bloodInvestigationDate: addDays(today, -5), bloodInvestigations: ['VL', 'CD4', 'FBC', 'LFT', 'Other'], bloodOther: 'TSH', phone: '012-345 6789', plan: 'Repeat VL' }),
    rec({ id: 'b', name: '<b>Beta</b>', icNumber: '2', nextTca: undefined, bloodInvestigations: [] })
  ];

  it('shows one short row per patient with three columns', () => {
    const el = createArvTable(people, { sort: 'tca_asc', onSort: () => {}, expanded: new Set(), actions: arvActions });
    const headers = [...el.querySelectorAll('.pt-head .pt-th')].map(h => h.textContent!.replace(/[↑↓]/g, '').trim()).filter(Boolean);
    expect(headers).toEqual(['Patient', 'TCA', 'Blood tests']);
    const rows = el.querySelectorAll('.pt-row');
    expect(rows).toHaveLength(2);
    const first = rows[0].textContent!;
    expect(first).toContain('Alpha');
    expect(first).toContain('New');
    expect(first).toContain('overdue 2d');
    expect(rows[0].querySelector('.pt-date.is-bad')).not.toBeNull();
    expect([...rows[0].querySelectorAll('.pt-chip')].map(c => c.textContent)).toEqual(['VL', 'CD4', 'FBC', '+2']);
    expect(rows[1].textContent).toContain('No TCA');
    expect(rows[1].querySelector('b')).toBeNull(); // name is escaped
  });

  it('tapping a row opens its details, tapping again closes them', () => {
    const expanded = new Set<string>();
    const el = createArvTable(people, { sort: 'tca_asc', onSort: () => {}, expanded, actions: arvActions });
    document.body.appendChild(el);
    const row = el.querySelector<HTMLElement>('.pt-row')!;
    const detail = row.nextElementSibling as HTMLElement;
    expect(detail.hidden).toBe(true);
    row.click();
    expect(detail.hidden).toBe(false);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(expanded.has('a')).toBe(true);
    expect(detail.textContent).toContain('Repeat VL');
    expect(detail.textContent).toContain('Other: TSH');
    expect(detail.querySelector('a[href="tel:0123456789"]')).not.toBeNull();
    row.click();
    expect(detail.hidden).toBe(true);
    expect(expanded.has('a')).toBe(false);
  });

  it('remembers opened rows across re-renders', () => {
    const el = createArvTable(people, { sort: 'tca_asc', onSort: () => {}, expanded: new Set(['a']), actions: arvActions });
    expect((el.querySelector('.pt-row')!.nextElementSibling as HTMLElement).hidden).toBe(false);
  });

  it('row buttons run their actions, and More opens the full menu', () => {
    const acts = arvActions();
    const el = createArvTable([people[0]], { sort: 'tca_asc', onSort: () => {}, expanded: new Set(['a']), actions: () => acts });
    document.body.appendChild(el);
    el.querySelector<HTMLButtonElement>('[data-act="message"]')!.click();
    expect(acts.onMessage).toHaveBeenCalled();
    el.querySelector<HTMLButtonElement>('[data-act="more"]')!.click();
    const items = [...document.querySelectorAll('.ios-menu-item')].map(i => i.textContent!.trim());
    expect(items).toEqual(['View Profile', 'Edit Patient', 'Change Category', 'Deactivate Patient', 'Delete Patient']);
  });

  it('column headers sort, and tapping again flips the order', () => {
    const onSort = vi.fn();
    const el = createArvTable(people, { sort: 'tca_asc', onSort, expanded: new Set(), actions: arvActions });
    const [nameHead, tcaHead] = el.querySelectorAll<HTMLButtonElement>('.pt-sort');
    expect(tcaHead.getAttribute('aria-sort')).toBe('ascending');
    tcaHead.click();
    expect(onSort).toHaveBeenLastCalledWith('tca_desc');
    nameHead.click();
    expect(onSort).toHaveBeenLastCalledWith('name_asc');
  });

  it('every sortable column goes both ways: up, then down, then back up', () => {
    // Redraws the table like the app does after each tap.
    let sort: SortField = 'tca_asc';
    const taps: SortField[] = [];
    const draw = () => createArvTable(people, { sort, onSort: (next) => { sort = next; taps.push(next); }, expanded: new Set(), actions: arvActions });
    const headFor = (el: HTMLElement, label: string) => [...el.querySelectorAll<HTMLButtonElement>('.pt-sort')].find(b => b.textContent!.startsWith(label))!;

    for (const [label, up, down] of [['Patient', 'name_asc', 'name_desc'], ['TCA', 'tca_asc', 'tca_desc'], ['Blood tests', 'investigations_asc', 'investigations_desc']] as const) {
      taps.length = 0;
      sort = 'plan_asc'; // something else, so the first tap goes to "up"
      headFor(draw(), label).click();
      expect(sort).toBe(up);
      expect(headFor(draw(), label).getAttribute('aria-sort')).toBe('ascending');
      headFor(draw(), label).click();
      expect(sort).toBe(down);
      expect(headFor(draw(), label).getAttribute('aria-sort')).toBe('descending');
      expect(headFor(draw(), label).textContent).toContain('↓');
      headFor(draw(), label).click();
      expect(sort).toBe(up);
      expect(new Set(taps).size).toBe(2); // not stuck on one direction
    }
  });
});

describe('MMT patient list', () => {
  it("shows today's dose, missed days and next review, with quick dose buttons", () => {
    const p = rec({ id: 'm', name: 'Mira', programs: ['MMT'], mmt: mmt({ startDate: addDays(today, -10), currentDoseMg: 60, doseLog: [{ date: addDays(today, -4), status: 'Dispensed' }], reviews: [{ id: 'r', date: addDays(today, 3), status: 'Scheduled', createdAt: '', updatedAt: '' }] }) });
    const onQuickDose = vi.fn();
    const el = createMmtTable([p], { today, expanded: new Set(['m']), actions: () => ({ onView: vi.fn(), onMessage: vi.fn(), onQuickDose }) });
    const row = el.querySelector('.pt-row')!.textContent!;
    expect(row).toContain('60 mg');
    expect(row).toContain('Not yet');
    expect(row).toContain('3 days missed');
    expect(row).toContain('in 3d');
    el.querySelector<HTMLButtonElement>('[data-dose="Dispensed"]')!.click();
    expect(onQuickDose).toHaveBeenCalledWith('Dispensed');
  });
});

describe('WhatsApp numbers', () => {
  it('turns Malaysian numbers into the format WhatsApp links need', () => {
    expect(toWhatsAppNumber('012-345 6789')).toBe('60123456789');
    expect(toWhatsAppNumber('011-1234 5678')).toBe('601112345678');
    expect(toWhatsAppNumber('+60 12-345 6789')).toBe('60123456789');
    expect(toWhatsAppNumber('0060123456789')).toBe('60123456789');
    expect(toWhatsAppNumber('6012 3456789')).toBe('60123456789');
    expect(toWhatsAppNumber('12345')).toBe('');
    expect(toWhatsAppNumber(undefined)).toBe('');
  });
});

describe('Message Generator patient picker', () => {
  const people = [
    rec({ id: 'a', name: 'Ahmad Demo', icNumber: '900101-01-1234', phone: '012-345 6789', nextTca: '2026-12-20', bloodInvestigationDate: '2026-11-20', appointments: [{ id: 'x', patientId: 'a', tcaDate: '2026-10-01', status: 'DNA', bloodInvestigations: [], createdAt: '', updatedAt: '' }] }),
    rec({ id: 'b', name: 'Siti Demo', icNumber: '800202-02-5678', phone: undefined })
  ];

  it('picks the right date for each message type', () => {
    expect(patientDatesFor(people[0], 'blood_collection')).toEqual({ scheduledDate: '2026-11-20' });
    expect(patientDatesFor(people[0], 'tca_reminder')).toEqual({ scheduledDate: '2026-12-20' });
    expect(patientDatesFor(people[0], 'tca_reschedule')).toEqual({ oldDate: '2026-12-20' });
    expect(patientDatesFor(people[0], 'missed_appointment')).toEqual({ scheduledDate: '2026-10-01' });
  });

  it('search finds patients by name or IC and fills name, phone and date', () => {
    const gen = new MessageGenerator();
    gen.setPatientSource(() => people);
    const el = gen.getElement();
    document.body.appendChild(el);
    const search = el.querySelector<HTMLInputElement>('#msg-patient-search')!;

    search.value = '1234';
    search.dispatchEvent(new Event('input'));
    expect([...el.querySelectorAll('.msg-patient-name')].map(n => n.textContent)).toEqual(['Ahmad Demo']);

    search.value = 'demo';
    search.dispatchEvent(new Event('input'));
    expect(el.querySelectorAll('.msg-patient-option')).toHaveLength(2);
    el.querySelector<HTMLButtonElement>('.msg-patient-option')!.click();

    expect(el.querySelector<HTMLInputElement>('#msg-inp-name')!.value).toBe('Ahmad Demo');
    expect(el.querySelector<HTMLInputElement>('#msg-inp-phone')!.value).toBe('012-345 6789');
    expect(el.querySelector<HTMLInputElement>('#msg-inp-date')!.value).toBe('2026-11-20'); // blood collection is the default type
    expect(el.querySelector<HTMLTextAreaElement>('#msg-preview-text')!.value).toContain('Ahmad Demo');
    expect(el.querySelector<HTMLTextAreaElement>('#msg-preview-text')!.value).toContain('20/11/2026');
    expect(el.querySelector('#msg-wa-target')!.textContent).toContain('012-345 6789');

    const select = el.querySelector<HTMLSelectElement>('#msg-select-template')!;
    select.value = 'tca_reminder';
    select.dispatchEvent(new Event('change'));
    expect(el.querySelector<HTMLInputElement>('#msg-inp-date')!.value).toBe('2026-12-20');
  });

  it('Open WhatsApp goes straight to the chosen patient', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const gen = new MessageGenerator();
    gen.setPatientSource(() => people);
    document.body.appendChild(gen.getElement());
    gen.selectPatient(people[0]);
    gen.getElement().querySelector<HTMLButtonElement>('#btn-msg-whatsapp')!.click();
    expect(open.mock.calls[0][0]).toMatch(/^https:\/\/wa\.me\/60123456789\?text=/);
  });

  it('a patient without a phone still fills the name, and says WhatsApp will ask', () => {
    const gen = new MessageGenerator();
    document.body.appendChild(gen.getElement());
    gen.selectPatient(people[1]);
    expect(gen.getElement().querySelector('#msg-picked')!.textContent).toContain('no phone');
    expect(gen.getElement().querySelector('#msg-wa-target')!.textContent).toMatch(/WhatsApp will ask/);
  });
});
