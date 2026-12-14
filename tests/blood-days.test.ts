// @vitest-environment jsdom
// Blood days: the planning rules (Tuesday, 5 weeks for VL and CD4), and setting a patient's blood date.
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_BLOOD_SETTINGS, bloodCollectedForNextVisit, formatBloodDay, latestWeekdayOnOrBefore, loadBloodOverrides,
  loadBloodSettings, normalizeBloodSettings, planBloodDays, saveBloodOverride, saveBloodSettings
} from '../src/utils/blood-days';
import { IndexedDBStorage } from '../src/storage/indexeddb-storage';
import { mmt, rec } from './helpers';

const TODAY = '2026-12-14'; // a Monday

const patient = (id: string, tca: string, tests: string[] = ['VL', 'CD4'], over = {}) =>
  rec({ id, name: `Patient ${id}`, icNumber: id, nextTca: tca, bloodInvestigations: tests, ...over });

describe('weekday helpers', () => {
  it('finds the last Tuesday on or before a date, and formats it', () => {
    expect(latestWeekdayOnOrBefore('2027-01-12', 2)).toBe('2027-01-12'); // already a Tuesday
    expect(latestWeekdayOnOrBefore('2027-01-18', 2)).toBe('2027-01-12'); // Monday
    expect(latestWeekdayOnOrBefore('2027-01-19', 2)).toBe('2027-01-19');
    expect(latestWeekdayOnOrBefore('2027-01-14', 1)).toBe('2027-01-11'); // Mondays
    expect(formatBloodDay('2027-01-12')).toBe('Tue 12 Jan');
  });
});

describe('settings', () => {
  beforeEach(() => localStorage.clear());

  it('default to Tuesday, 5 weeks for VL and CD4, 7 days for other tests', () => {
    expect(DEFAULT_BLOOD_SETTINGS).toEqual({ weekday: 2, vlCd4Days: 35, otherDays: 7 });
    expect(loadBloodSettings()).toEqual(DEFAULT_BLOOD_SETTINGS);
  });

  it('are saved, and bad values fall back to the defaults', () => {
    saveBloodSettings({ weekday: 4, vlCd4Days: 42, otherDays: 10 });
    expect(loadBloodSettings()).toEqual({ weekday: 4, vlCd4Days: 42, otherDays: 10 });
    expect(normalizeBloodSettings({ weekday: 9, vlCd4Days: 'x', otherDays: -3 })).toEqual(DEFAULT_BLOOD_SETTINGS);
    localStorage.setItem('arv_kkbk_blood_day_settings', 'not json');
    expect(loadBloodSettings()).toEqual(DEFAULT_BLOOD_SETTINGS);
  });

  it('remember a moved blood day, and forget old ones', () => {
    saveBloodOverride('2027-01-12', '2027-01-13', TODAY);
    expect(loadBloodOverrides(TODAY)).toEqual({ '2027-01-12': '2027-01-13' });
    saveBloodOverride('2027-01-12', null, TODAY);
    expect(loadBloodOverrides(TODAY)).toEqual({});
    saveBloodOverride('2026-10-06', '2026-10-07', '2026-10-01');
    expect(loadBloodOverrides(TODAY)).toEqual({}); // months old: dropped
  });
});

describe('grouping patients by TCA week', () => {
  // TCA minus 35 days, then back to the Tuesday: TCAs Tue 16 Feb to Mon 22 Feb all land on Tue 12 Jan.
  it('puts TCAs within a week on the same Tuesday, 5 weeks earlier', () => {
    const plan = planBloodDays([
      patient('a', '2027-02-16'), patient('b', '2027-02-18'), patient('c', '2027-02-22'), patient('d', '2027-02-23')
    ], TODAY);
    expect(plan.groups.map(g => [g.date, g.patients.map(p => p.record.id)])).toEqual([
      ['2027-01-12', ['a', 'b', 'c']],
      ['2027-01-19', ['d']]
    ]);
    expect(plan.groups[0]).toMatchObject({ firstTca: '2027-02-16', lastTca: '2027-02-22', onUsualWeekday: true });
  });

  it('never puts blood less than 5 weeks before the TCA for VL or CD4', () => {
    const plan = planBloodDays([patient('a', '2027-02-16'), patient('b', '2027-02-22'), patient('c', '2027-02-23')], TODAY);
    for (const g of plan.groups) {
      for (const p of g.patients) {
        const days = (Date.parse(p.tca) - Date.parse(g.date)) / 86400000;
        expect(days).toBeGreaterThanOrEqual(35);
      }
    }
  });

  it('uses the shorter 7 day gap when no VL or CD4 is ticked', () => {
    const plan = planBloodDays([patient('a', '2027-02-16', ['FBC', 'LFT'])], TODAY);
    expect(plan.groups[0].date).toBe('2027-02-09'); // 7 days before, a Tuesday
    expect(plan.groups[0].patients[0]).toMatchObject({ strict: false, gapDays: 7 });
  });

  it('counts VL and CD4 together if either is ticked, and counts samples to pack', () => {
    const plan = planBloodDays([
      patient('a', '2027-02-16', ['VL', 'CD4', 'FBC']),
      patient('b', '2027-02-17', ['CD4']),
      patient('c', '2027-02-18', ['VL'])
    ], TODAY);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].counts).toEqual({ VL: 2, CD4: 2, FBC: 1 });
  });

  it('follows a different usual day and gap', () => {
    const plan = planBloodDays([patient('a', '2027-02-16')], TODAY, { weekday: 4, vlCd4Days: 42, otherDays: 7 });
    expect(plan.groups[0].date).toBe('2026-12-31'); // 42 days before is Tue 5 Jan; the last Thursday on or before it is 31 Dec
  });
});

describe('who is left out', () => {
  it('skips patients who do not need a blood day, and counts why', () => {
    const plan = planBloodDays([
      patient('ok', '2027-02-16'),
      patient('inactive', '2027-02-16', ['VL'], { isActive: false }),
      patient('notca', undefined as unknown as string),
      patient('past', '2026-12-01'),
      patient('notests', '2027-02-16', []),
      patient('gone', '2027-02-16', ['VL'], { deletedAt: '2026-12-01T00:00:00.000Z' }),
      patient('mmtonly', '2027-02-16', ['VL'], { programs: ['MMT'], mmt: mmt() })
    ], TODAY);
    expect(plan.groups.flatMap(g => g.patients.map(p => p.record.id))).toEqual(['ok']);
    expect(plan.skipped).toEqual({ no_tca: 1, overdue_tca: 1, no_tests: 1, collected: 0, inactive: 1 });
  });

  it('skips a patient whose blood was already taken since the last visit', () => {
    const done = patient('done', '2027-02-16', ['VL'], {
      appointments: [{ id: 'x', patientId: 'done', tcaDate: '2026-11-01', status: 'Attended', bloodInvestigations: [], createdAt: '', updatedAt: '' }],
      bloodCollections: [{ id: 'b', patientId: 'done', scheduledDate: '2026-11-10', actualCollectionDate: '2026-11-10', status: 'Attended', bloodInvestigations: ['VL'], createdAt: '', updatedAt: '' }]
    });
    const oldBlood = patient('old', '2027-02-16', ['VL'], {
      appointments: [{ id: 'y', patientId: 'old', tcaDate: '2026-11-01', status: 'Attended', bloodInvestigations: [], createdAt: '', updatedAt: '' }],
      bloodCollections: [{ id: 'b2', patientId: 'old', scheduledDate: '2026-09-20', actualCollectionDate: '2026-09-20', status: 'Attended', bloodInvestigations: ['VL'], createdAt: '', updatedAt: '' }]
    });
    expect(bloodCollectedForNextVisit(done, TODAY)).toBe(true);
    expect(bloodCollectedForNextVisit(oldBlood, TODAY)).toBe(false); // taken before the last visit: needs new blood
    const plan = planBloodDays([done, oldBlood], TODAY);
    expect(plan.skipped.collected).toBe(1);
    expect(plan.groups[0].patients.map(p => p.record.id)).toEqual(['old']);
  });
});

describe('needs attention', () => {
  it('flags a TCA that is too close for the 5 week rule', () => {
    const plan = planBloodDays([patient('late', '2027-01-05')], TODAY); // blood would have been due 1 Dec
    expect(plan.groups).toEqual([]);
    expect(plan.attention[0]).toMatchObject({ reason: 'too_late', latestOk: '2026-12-01' });
  });

  it('flags a patient when no usual weekday is left before their deadline', () => {
    const plan = planBloodDays([patient('x', '2027-01-22')], '2026-12-16'); // deadline Fri 18 Dec, last Tuesday was 15 Dec
    expect(plan.attention[0]).toMatchObject({ reason: 'no_usual_day', latestOk: '2026-12-18' });
  });

  it('does not flag a TCA that still has time', () => {
    expect(planBloodDays([patient('fine', '2027-02-16')], TODAY).attention).toEqual([]);
  });
});

describe('changing a day, and moving a patient', () => {
  const people = () => [patient('a', '2027-02-16'), patient('b', '2027-02-23')]; // Jan 12 and Jan 19

  it('a whole day can be moved earlier or to a nearby date, but never past anyone\'s limit', () => {
    const moved = planBloodDays(people(), TODAY, DEFAULT_BLOOD_SETTINGS, { '2027-01-12': '2027-01-08' });
    expect(moved.groups.map(g => g.date)).toEqual(['2027-01-08', '2027-01-19']);
    expect(moved.groups[0].suggested).toBe('2027-01-12');
    expect(moved.groups[0].onUsualWeekday).toBe(false);

    const tooLate = planBloodDays(people(), TODAY, DEFAULT_BLOOD_SETTINGS, { '2027-01-12': '2027-01-14' }); // limit is 12 Jan
    expect(tooLate.groups[0].date).toBe('2027-01-12');
    const inPast = planBloodDays(people(), TODAY, DEFAULT_BLOOD_SETTINGS, { '2027-01-12': '2026-12-01' });
    expect(inPast.groups[0].date).toBe('2027-01-12');
  });

  it('two days moved onto one date become one group', () => {
    const plan = planBloodDays(people(), TODAY, DEFAULT_BLOOD_SETTINGS, { '2027-01-19': '2027-01-12' });
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0].patients.map(p => p.record.id)).toEqual(['a', 'b']);
  });

  it('a patient booked on an earlier group\'s day joins it; a later day is not allowed', () => {
    const ppl = people();
    ppl[1] = patient('b', '2027-02-23', ['VL', 'CD4'], { bloodInvestigationDate: '2027-01-12', currentBloodStatus: 'Scheduled' });
    const joined = planBloodDays(ppl, TODAY);
    expect(joined.groups).toHaveLength(1);
    expect(joined.groups[0].patients.map(p => p.record.id)).toEqual(['a', 'b']);

    const later = [patient('a', '2027-02-16', ['VL'], { bloodInvestigationDate: '2027-01-19', currentBloodStatus: 'Scheduled' }), patient('b', '2027-02-23')];
    const stays = planBloodDays(later, TODAY);
    expect(stays.groups.map(g => g.date)).toEqual(['2027-01-12', '2027-01-19']); // 19 Jan is too late for a, so a stays on 12 Jan
  });

  it('reports who still needs their blood date set', () => {
    const ppl = [
      patient('set', '2027-02-16', ['VL'], { bloodInvestigationDate: '2027-01-12', currentBloodStatus: 'Scheduled' }),
      patient('other', '2027-02-17', ['VL'], { bloodInvestigationDate: '2027-01-14', currentBloodStatus: 'Scheduled' })
    ];
    const g = planBloodDays(ppl, TODAY).groups[0];
    expect(g.toSet).toBe(1);
    expect(g.allSet).toBe(false);
    ppl[1] = patient('other', '2027-02-17', ['VL'], { bloodInvestigationDate: '2027-01-12', currentBloodStatus: 'Scheduled' });
    expect(planBloodDays(ppl, TODAY).groups[0]).toMatchObject({ toSet: 0, allSet: true });
  });
});

describe('setting a patient\'s blood date', () => {
  const day = '2027-01-12';

  it('moves the scheduled blood collection and the next TCA appointment, keeping a note', async () => {
    const s = new IndexedDBStorage();
    const p = await s.save({ id: 'p1', name: 'Demo', icNumber: '1', patientType: 'Existing', nextTca: '2027-02-16', bloodInvestigationDate: '2027-01-16', bloodInvestigations: ['VL', 'CD4'] } as any);
    const out = await s.setBloodDate(p.id, day);
    const after = (await s.get('p1'))!;
    expect(out.bloodInvestigationDate).toBe(day);
    expect(after.bloodCollections).toHaveLength(1);
    expect(after.bloodCollections![0]).toMatchObject({ scheduledDate: day, status: 'Scheduled', bloodInvestigations: ['VL', 'CD4'] });
    expect(after.bloodCollections![0].notes).toContain('16/01/2027');
    expect(after.appointments![0].bloodInvestigationDate).toBe(day);
    expect(after.nextTca).toBe('2027-02-16');
  });

  it('creates a blood collection when the patient has none, with their tests', async () => {
    const s = new IndexedDBStorage();
    await s.save({ id: 'p2', name: 'Demo 2', icNumber: '2', patientType: 'Existing', nextTca: '2027-02-16', bloodInvestigations: ['CD4', 'FBC'] } as any);
    await s.setBloodDate('p2', day);
    const after = (await s.get('p2'))!;
    expect(after.bloodCollections).toHaveLength(1);
    expect(after.bloodCollections![0]).toMatchObject({ scheduledDate: day, bloodInvestigations: ['CD4', 'FBC'] });
  });

  it('does nothing when the date is already right, and never touches past collections', async () => {
    const s = new IndexedDBStorage();
    const p = await s.save({ id: 'p3', name: 'Demo 3', icNumber: '3', patientType: 'Existing', nextTca: '2027-02-16', bloodInvestigationDate: day, bloodInvestigations: ['VL'] } as any);
    const stamp = (await s.get('p3'))!.updatedAt;
    await s.setBloodDate('p3', day);
    expect((await s.get('p3'))!.updatedAt).toBe(stamp);
    await s.updateBloodCollectionStatus(p.id, p.bloodCollections![0].id, 'Attended', '2027-01-12', '09:00');
    await s.setBloodDate('p3', '2027-04-06');
    const collections = (await s.get('p3'))!.bloodCollections!;
    expect(collections.map(c => [c.scheduledDate, c.status])).toEqual([[day, 'Attended'], ['2027-04-06', 'Scheduled']]);
  });
});
