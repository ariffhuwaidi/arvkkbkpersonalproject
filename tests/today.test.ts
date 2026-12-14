// What the Today screen lists, and the small helpers it uses.
import { describe, expect, it } from 'vitest';
import { backupStatus, formatLongDate, planToday, testsLabel } from '../src/utils/today';
import { mmt, rec } from './helpers';

const TODAY = '2026-12-15'; // a Tuesday

const apt = (patientId: string, tcaDate: string, status = 'Scheduled') =>
  ({ id: `${patientId}-${tcaDate}`, patientId, tcaDate, status, bloodInvestigations: [], createdAt: '', updatedAt: '' }) as any;

const arv = (id: string, tca: string | undefined, over = {}) =>
  rec({ id, name: `ARV ${id}`, icNumber: id, nextTca: tca, appointments: tca ? [apt(id, tca)] : [], bloodInvestigations: ['VL', 'CD4'], ...over });

const mmtPerson = (id: string, profile: Record<string, unknown> = {}, over = {}) =>
  rec({ id, name: `MMT ${id}`, icNumber: id, programs: ['MMT'], mmt: mmt({ startDate: '2026-12-01', currentDoseMg: 60, ...profile }), ...over });

describe('helpers', () => {
  it('writes the date out in full', () => {
    expect(formatLongDate('2026-12-15')).toBe('Tuesday 15 December');
    expect(formatLongDate('2027-01-01')).toBe('Friday 1 January');
  });

  it('shortens a long list of tests', () => {
    expect(testsLabel(rec({ bloodInvestigations: ['VL', 'CD4'] }))).toBe('VL, CD4');
    expect(testsLabel(rec({ bloodInvestigations: ['VL', 'CD4', 'FBC', 'LFT', 'AST'] }))).toBe('VL, CD4, FBC +2');
    expect(testsLabel(rec({ bloodInvestigations: [] }))).toBe('');
  });

  it('says how old the last backup is, and warns after a week', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(backupStatus('', now)).toEqual({ text: 'Never backed up', level: 'warn' });
    expect(backupStatus('2026-12-15T11:40:00Z', now)).toEqual({ text: 'Backed up just now', level: 'ok' });
    expect(backupStatus('2026-12-15T09:00:00Z', now).text).toBe('Backed up 3 hours ago');
    expect(backupStatus('2026-12-14T09:00:00Z', now).text).toBe('Backed up yesterday');
    expect(backupStatus('2026-12-13T09:00:00Z', now)).toEqual({ text: 'Backed up 2 days ago', level: 'ok' });
    expect(backupStatus('2026-12-01T09:00:00Z', now)).toEqual({ text: 'Backed up 14 days ago', level: 'warn' });
    expect(backupStatus('not a date', now).level).toBe('warn');
  });
});

describe('TCA today', () => {
  it('lists active ARV patients with a TCA today, with their tests', () => {
    const plan = planToday([
      arv('b', TODAY, { bloodInvestigations: ['VL', 'FBS', 'FLP', 'LFT'] }),
      arv('a', TODAY),
      arv('later', '2026-12-17'),
      arv('inactive', TODAY, { isActive: false }),
      arv('gone', TODAY, { deletedAt: '2026-12-01T00:00:00.000Z' }),
      mmtPerson('m')
    ], TODAY);
    expect(plan.tcaToday.map(r => r.record.id)).toEqual(['a', 'b']); // by name
    expect(plan.tcaToday[0]).toMatchObject({ tag: 'ARV', sub: 'TCA today · VL, CD4', profile: 'ARV', appointmentId: `a-${TODAY}` });
    expect(plan.tcaToday[1].sub).toBe('TCA today · VL, FBS, FLP +1');
  });

  it('does not list a TCA that was already recorded', () => {
    const done = arv('done', TODAY, { appointments: [apt('done', TODAY, 'Attended')] });
    expect(planToday([done], TODAY).tcaToday).toEqual([]);
  });
});

describe('MMT doses', () => {
  it('lists daily patients with no dose logged or covered today', () => {
    const plan = planToday([
      mmtPerson('open'),
      mmtPerson('logged', { doseLog: [{ date: TODAY, status: 'Dispensed' }] }),
      mmtPerson('takehome', { takeHomes: [{ id: 't', startDate: '2026-12-14', days: 3 }] }),
      mmtPerson('weekly', { dispensing: 'Take-home' }),
      mmtPerson('nodose', { currentDoseMg: undefined }),
      mmtPerson('off', {}, { isActive: false })
    ], TODAY);
    expect(plan.doses.map(r => r.record.id)).toEqual(['nodose', 'open']);
    expect(plan.doses.find(r => r.record.id === 'open')).toMatchObject({ tag: 'MMT', sub: '60 mg · daily', profile: 'MMT' });
    expect(plan.doses.find(r => r.record.id === 'nodose')!.sub).toBe('Dose not set · daily');
  });
});

describe('needs follow-up', () => {
  const lastDose = (date: string) => ({ doseLog: [{ date, status: 'Dispensed' }] });

  it('lists overdue TCAs and MMT patients who missed doses or have an overdue review, worst first', () => {
    const plan = planToday([
      arv('late4', '2026-12-11'),
      arv('late1', '2026-12-14'),
      mmtPerson('missed5', lastDose('2026-12-09')),
      mmtPerson('fine', lastDose('2026-12-14')),
      mmtPerson('review', { ...lastDose('2026-12-14'), reviews: [{ id: 'r', date: '2026-12-10', status: 'Scheduled', createdAt: '', updatedAt: '' }] })
    ], TODAY);
    expect(plan.followUp.map(r => [r.record.id, r.sub])).toEqual([
      ['missed5', '5 days missed'],
      ['late4', 'TCA overdue 4 days'],
      ['late1', 'TCA overdue 1 day'],
      ['review', 'review overdue']
    ]);
  });

  it('shows a person in both programs once, with every reason', () => {
    const both = arv('both', '2026-12-12', { programs: ['ARV', 'MMT'], mmt: mmt({ startDate: '2026-12-01', currentDoseMg: 40, doseLog: [{ date: '2026-12-10', status: 'Dispensed' }] }) });
    const plan = planToday([both], TODAY);
    expect(plan.followUp).toHaveLength(1);
    expect(plan.followUp[0]).toMatchObject({ tag: 'ARV + MMT', profile: 'MMT' });
    expect(plan.followUp[0].reasons).toEqual(['TCA overdue 3 days', '4 days missed']);
    expect(plan.followUp[0].sub).toBe('TCA overdue 3 days · 4 days missed');
  });

  it('leaves out deactivated and deleted patients', () => {
    const plan = planToday([arv('off', '2026-12-01', { isActive: false }), arv('gone', '2026-12-01', { deletedAt: '2026-12-02T00:00:00.000Z' })], TODAY);
    expect(plan.followUp).toEqual([]);
  });
});

describe('program filter', () => {
  const people = [
    arv('a', TODAY), arv('late', '2026-12-10'),
    mmtPerson('m', { doseLog: [{ date: '2026-12-09', status: 'Dispensed' }] })
  ];

  it('ARV shows only ARV jobs', () => {
    const plan = planToday(people, TODAY, 'ARV');
    expect(plan.tcaToday.map(r => r.record.id)).toEqual(['a']);
    expect(plan.doses).toEqual([]);
    expect(plan.followUp.map(r => r.record.id)).toEqual(['late']);
  });

  it('MMT shows only MMT jobs and no blood day', () => {
    const plan = planToday(people, TODAY, 'MMT');
    expect(plan.tcaToday).toEqual([]);
    expect(plan.doses.map(r => r.record.id)).toEqual(['m']); // last dose 9 Dec, so today's is still open
    expect(plan.followUp.map(r => r.record.id)).toEqual(['m']);
    expect(plan.bloodToday).toBeUndefined();
    expect(plan.bloodNext).toBeUndefined();
  });

  it('All shows everything', () => {
    const plan = planToday(people, TODAY, 'all');
    expect(plan.tcaToday).toHaveLength(1);
    expect(plan.followUp.map(r => r.record.id).sort()).toEqual(['late', 'm']);
  });
});

describe('blood day', () => {
  // TCA 19 to 25 Jan all land on Tuesday 15 December (5 weeks before, then back to a Tuesday).
  const group = [
    arv('p1', '2027-01-19'), arv('p2', '2027-01-21', { bloodInvestigations: ['VL', 'CD4', 'FBC'] }), arv('p3', '2027-01-25', { bloodInvestigations: ['CD4'] })
  ];

  it('shows a blood day that falls today, with its sample counts', () => {
    const plan = planToday(group, TODAY);
    expect(plan.bloodToday).toEqual({ date: '2026-12-15', patients: 3, counts: { VL: 2, CD4: 3, FBC: 1 }, inDays: 0 });
    expect(plan.bloodNext).toBeUndefined();
  });

  it('otherwise shows the next one', () => {
    const plan = planToday(group, '2026-12-14');
    expect(plan.bloodToday).toBeUndefined();
    expect(plan.bloodNext).toMatchObject({ date: '2026-12-15', patients: 3, inDays: 1 });
  });

  it('follows a moved blood day', () => {
    const plan = planToday(group, '2026-12-14', 'all', undefined, { '2026-12-15': '2026-12-14' });
    expect(plan.bloodToday).toMatchObject({ date: '2026-12-14' });
  });

  it('has nothing when no blood day is planned', () => {
    const plan = planToday([arv('x', undefined)], TODAY);
    expect(plan.bloodToday).toBeUndefined();
    expect(plan.bloodNext).toBeUndefined();
  });
});
