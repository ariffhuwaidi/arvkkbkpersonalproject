// @vitest-environment jsdom
// The optional patient Google Sheet: what goes in it, and how it is sent to Drive.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPatientSheetCSV, buildPatientSheetRows, csvCell, PATIENT_SHEET_COLUMNS, sheetIcTail, sheetPhone } from '../src/utils/patient-sheet';
import { GoogleDriveBackupService, GDRIVE_TOKEN_KEY, GDRIVE_TOKEN_EXP_KEY, GDRIVE_FOLDER_ID } from '../src/utils/google-drive';
import { mmt, rec } from './helpers';

const today = '2026-12-14';

describe('what goes in the sheet', () => {
  const people = [
    rec({ id: 'a', name: 'Later Patient', icNumber: '900101-01-1234', phone: '0123456789', nextTca: '2027-01-10', bloodInvestigationDate: '2026-12-01', bloodInvestigations: ['VL', 'Other'], bloodOther: 'TSH', plan: 'Repeat VL' }),
    rec({ id: 'b', name: 'Soon Patient', icNumber: '800202-02-0042', phone: '019-000 0002', nextTca: '2026-12-10', patientType: 'New', currentBloodStatus: 'Attended', bloodInvestigationDate: '2026-11-30' }),
    rec({ id: 'c', name: 'Gone Patient', icNumber: '3', deletedAt: '2026-12-01T00:00:00.000Z' }),
    rec({ id: 'd', name: 'Mmt Patient', icNumber: '4', programs: ['MMT'], mmt: mmt({ startDate: '2026-12-01', currentDoseMg: 60, doseLog: [{ date: '2026-12-10', status: 'Dispensed' }], reviews: [{ id: 'r', date: '2026-12-20', status: 'Scheduled', createdAt: '', updatedAt: '' }], urineTests: [{ id: 'u', date: '2026-12-05', result: 'Negative' }] }) })
  ];

  it('has one row per live patient, soonest appointment first', () => {
    const rows = buildPatientSheetRows(people, today);
    expect(rows.map(r => r[1])).toEqual(['Soon Patient', 'Mmt Patient', 'Later Patient']);
  });

  it('keeps only the last 4 IC digits and leaves deleted patients out', () => {
    const csv = buildPatientSheetCSV(people, today);
    expect(csv).not.toContain('900101');
    expect(csv).toContain('…1234');
    expect(csv).not.toContain('Gone Patient');
  });

  it('fills ARV and MMT columns', () => {
    const rows = buildPatientSheetRows(people, today);
    const col = (name: string) => PATIENT_SHEET_COLUMNS.indexOf(name as any);
    const soon = rows[0], mmtRow = rows[1], later = rows[2];
    expect(soon[col('TCA status')]).toBe('Overdue 4d');
    expect(soon[col('Blood status')]).toBe('Collected');
    expect(soon[col('Type')]).toBe('New');
    expect(later[col('Next TCA')]).toBe('2027-01-10');
    expect(later[col('Blood status')]).toBe('Overdue');
    expect(later[col('Blood tests')]).toBe('VL, Other: TSH');
    expect(later[col('Plan')]).toBe('Repeat VL');
    expect(mmtRow[col('Program')]).toBe('MMT');
    expect(mmtRow[col('MMT dose (mg)')]).toBe('60');
    expect(mmtRow[col('MMT today')]).toBe('Not yet');
    expect(mmtRow[col('MMT missed days')]).toBe('3');
    expect(mmtRow[col('Next MMT review')]).toBe('2026-12-20');
    expect(mmtRow[col('Last urine test')]).toBe('2026-12-05 Negative');
  });

  it('writes values Google Sheets keeps exactly as typed', () => {
    expect(sheetPhone('0123456789')).toBe('012-3456789'); // leading 0 kept
    expect(sheetPhone('012-345 6789')).toBe('012-345 6789');
    expect(sheetIcTail('800202-02-0042')).toBe('…0042');
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`); // formula defused
    expect(csvCell('+601')).toBe("'+601");
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell(undefined)).toBe('');
  });

  it('starts with the header row', () => {
    expect(buildPatientSheetCSV([], today).split('\r\n')[0]).toBe(PATIENT_SHEET_COLUMNS.join(','));
  });
});

describe('sending the sheet to Drive', () => {
  let service: GoogleDriveBackupService;
  let fetchMock: ReturnType<typeof vi.fn>;
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.setItem(GDRIVE_TOKEN_KEY, 'test-token');
    sessionStorage.setItem(GDRIVE_TOKEN_EXP_KEY, String(Date.now() + 3600_000));
    service = new GoogleDriveBackupService();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

  it('does nothing while turned off (the default)', async () => {
    expect(service.isPatientSheetEnabled()).toBe(false);
    expect(await service.syncPatientSheet([rec()])).toBe('off');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates the sheet in the backup folder the first time', async () => {
    service.setPatientSheetEnabled(true);
    fetchMock.mockResolvedValueOnce(ok({ id: 'sheet123' }));
    expect(await service.syncPatientSheet([rec({ name: 'Demo' })])).toBe('created');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('/upload/drive/v3/files?uploadType=multipart');
    expect(init.method).toBe('POST');
    expect(init.body).toContain('"mimeType":"application/vnd.google-apps.spreadsheet"');
    expect(init.body).toContain(GDRIVE_FOLDER_ID);
    expect(init.body).toContain('Demo');
    expect(service.getPatientSheetUrl()).toBe('https://docs.google.com/spreadsheets/d/sheet123/edit');
  });

  it('replaces the same sheet after that', async () => {
    service.setPatientSheetEnabled(true);
    fetchMock.mockResolvedValueOnce(ok({ id: 'sheet123' }));
    await service.syncPatientSheet([rec()]);
    fetchMock.mockResolvedValueOnce(ok({}));
    expect(await service.syncPatientSheet([rec({ name: 'Updated' })])).toBe('updated');
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://www.googleapis.com/upload/drive/v3/files/sheet123?uploadType=media');
    expect(init.method).toBe('PATCH');
    expect(init.body).toContain('Updated');
  });

  it('makes a new sheet if the old one was deleted in Drive', async () => {
    service.setPatientSheetEnabled(true);
    fetchMock.mockResolvedValueOnce(ok({ id: 'old' }));
    await service.syncPatientSheet([rec()]);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) });
    fetchMock.mockResolvedValueOnce(ok({ id: 'new' }));
    expect(await service.syncPatientSheet([rec()])).toBe('created');
    expect(service.getPatientSheetUrl()).toContain('/d/new/');
  });

  it('reports a failure instead of throwing', async () => {
    service.setPatientSheetEnabled(true);
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    expect(await service.syncPatientSheet([rec()])).toBe('failed');
  });
});
