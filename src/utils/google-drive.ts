import type {
  GoogleDriveBackupStatus,
  GoogleDriveBackupFile,
  PatientRecord
} from '../types';
import { encryptJSON } from './crypto';
import { ensureBackupPassphrase, openBackupPayload } from './backup-passphrase';
import { CURRENT_SCHEMA_VERSION } from './export-import';
import { buildPatientSheetCSV } from './patient-sheet';
import { getLocalTodayISO } from './date';

export const GDRIVE_FOLDER_ID = '1KSu4II21PraMavPwi6q2Y3ZUdPnedMVS';
export const GDRIVE_FOLDER_URL = `https://drive.google.com/drive/folders/${GDRIVE_FOLDER_ID}`;
export const GDRIVE_CLIENT_ID_KEY = 'arv_kkbk_gdrive_client_id';
export const GDRIVE_TOKEN_KEY = 'arv_kkbk_gdrive_access_token';
export const GDRIVE_TOKEN_EXP_KEY = 'arv_kkbk_gdrive_token_exp';
export const GDRIVE_LAST_BACKUP_KEY = 'arv_kkbk_gdrive_last_backup_time';
export const GDRIVE_LAST_FILE_KEY = 'arv_kkbk_gdrive_last_backup_file';
const GDRIVE_BACKUP_PENDING_KEY = 'arv_kkbk_gdrive_backup_pending';
/** Patient Google Sheet: off unless turned on in Settings, because the sheet is not encrypted. */
const GDRIVE_SHEET_ENABLED_KEY = 'arv_kkbk_gdrive_sheet_enabled';
const GDRIVE_SHEET_ID_KEY = 'arv_kkbk_gdrive_sheet_id';
export const PATIENT_SHEET_NAME = 'ARV KKBK patient list';

export type SheetSyncResult = 'off' | 'updated' | 'created' | 'failed';

export class GoogleDriveBackupService {
  private status: GoogleDriveBackupStatus = 'Not Connected';
  private isBackingUp = false;
  private autoBackupTimer: any = null;
  private onStatusChangeCallback: ((status: GoogleDriveBackupStatus, lastTime?: string, lastError?: string) => void) | null = null;
  private lastError = '';

  constructor() {
    this.checkInitialConnection();
  }

  public setStatusListener(callback: (status: GoogleDriveBackupStatus, lastTime?: string, lastError?: string) => void): void {
    this.onStatusChangeCallback = callback;
    this.notifyStatus();
  }

  private notifyStatus(): void {
    if (this.onStatusChangeCallback) {
      this.onStatusChangeCallback(this.status, this.getLastBackupTime(), this.lastError);
    }
  }

  public getStatus(): GoogleDriveBackupStatus {
    return this.status;
  }

  public getClientId(): string {
    try {
      return localStorage.getItem(GDRIVE_CLIENT_ID_KEY) || '';
    } catch {
      return '';
    }
  }

  public setClientId(clientId: string): void {
    try {
      localStorage.setItem(GDRIVE_CLIENT_ID_KEY, clientId.trim());
      this.checkInitialConnection();
    } catch {}
  }

  public getLastBackupTime(): string {
    try {
      return localStorage.getItem(GDRIVE_LAST_BACKUP_KEY) || '';
    } catch {
      return '';
    }
  }

  public getLastBackupFile(): string {
    try {
      return localStorage.getItem(GDRIVE_LAST_FILE_KEY) || '';
    } catch {
      return '';
    }
  }

  private getAccessToken(): string | null {
    try {
      const token = sessionStorage.getItem(GDRIVE_TOKEN_KEY);
      const exp = Number(sessionStorage.getItem(GDRIVE_TOKEN_EXP_KEY) || '0');
      if (token && exp > Date.now()) {
        return token;
      }
    } catch {}
    return null;
  }

  private saveAccessToken(token: string, expiresInSeconds: number): void {
    try {
      const exp = Date.now() + (expiresInSeconds - 60) * 1000;
      sessionStorage.setItem(GDRIVE_TOKEN_KEY, token);
      sessionStorage.setItem(GDRIVE_TOKEN_EXP_KEY, String(exp));
      this.status = 'Connected';
      this.lastError = '';
      this.notifyStatus();
    } catch {}
  }

  public disconnect(): void {
    try {
      sessionStorage.removeItem(GDRIVE_TOKEN_KEY);
      sessionStorage.removeItem(GDRIVE_TOKEN_EXP_KEY);
      this.status = 'Not Connected';
      this.notifyStatus();
    } catch {}
  }

  private checkInitialConnection(): void {
    const token = this.getAccessToken();
    if (token) {
      this.status = 'Connected';
    } else {
      this.status = 'Not Connected';
    }
    this.notifyStatus();
  }

  /**
   * Authorizes Google Drive access via Google Identity Services (GIS) token client.
   */
  public async authorize(customClientId?: string): Promise<boolean> {
    const clientId = customClientId || this.getClientId();
    if (!clientId) {
      this.lastError = 'OAuth Client ID not configured. Please enter your Google OAuth 2.0 Web Client ID in Settings.';
      this.status = 'Not Connected';
      this.notifyStatus();
      return false;
    }

    if (customClientId) {
      this.setClientId(customClientId);
    }

    return new Promise((resolve) => {
      // Check if Google Identity Services script is loaded
      const win = window as any;
      if (win.google && win.google.accounts && win.google.accounts.oauth2) {
        try {
          const client = win.google.accounts.oauth2.initTokenClient({
            client_id: clientId,
            scope: 'https://www.googleapis.com/auth/drive.file',
            callback: (response: any) => {
              if (response.error) {
                this.lastError = response.error_description || response.error;
                this.status = 'Not Connected';
                this.notifyStatus();
                resolve(false);
                return;
              }
              if (response.access_token) {
                this.saveAccessToken(response.access_token, Number(response.expires_in) || 3600);
                resolve(true);
              } else {
                resolve(false);
              }
            }
          });
          client.requestAccessToken({ prompt: 'consent' });
        } catch (err: any) {
          this.lastError = err.message || 'Google OAuth initialization failed';
          this.status = 'Not Connected';
          this.notifyStatus();
          resolve(false);
        }
      } else {
        // Fallback: standard OAuth 2.0 token popup
        const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(window.location.origin + window.location.pathname)}&response_type=token&scope=${encodeURIComponent('https://www.googleapis.com/auth/drive.file')}&include_granted_scopes=true&prompt=consent`;

        const width = 500;
        const height = 600;
        const left = window.screenX + (window.outerWidth - width) / 2;
        const top = window.screenY + (window.outerHeight - height) / 2;
        const popup = window.open(authUrl, 'GoogleAuth', `width=${width},height=${height},left=${left},top=${top}`);

        if (!popup) {
          this.lastError = 'Popup blocked by browser. Please allow popups for Google sign-in.';
          this.status = 'Not Connected';
          this.notifyStatus();
          resolve(false);
          return;
        }

        const pollTimer = window.setInterval(() => {
          try {
            if (popup.closed) {
              window.clearInterval(pollTimer);
              resolve(this.status === 'Connected');
              return;
            }
            if (popup.location && popup.location.hash) {
              const hash = popup.location.hash.substring(1);
              const params = new URLSearchParams(hash);
              const token = params.get('access_token');
              const exp = Number(params.get('expires_in')) || 3600;
              if (token) {
                this.saveAccessToken(token, exp);
                popup.close();
                window.clearInterval(pollTimer);
                resolve(true);
              }
            }
          } catch {
            // Cross-origin access expected before redirect
          }
        }, 500);
      }
    });
  }

  /**
   * Generates formatted backup filename: arv-kkbk-backup-YYYY-MM-DD-HH-mm.json
   */
  public generateBackupFilename(encrypted = false): string {
    const now = new Date();
    const YYYY = now.getFullYear();
    const MM = String(now.getMonth() + 1).padStart(2, '0');
    const DD = String(now.getDate()).padStart(2, '0');
    const HH = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `arv-kkbk-backup-${YYYY}-${MM}-${DD}-${HH}-${mm}${encrypted ? '.enc' : ''}.json`;
  }

  /**
   * Uploads a complete backup JSON to the designated Google Drive folder.
   */
  public async uploadBackup(records: PatientRecord[]): Promise<boolean> {
    if (this.isBackingUp) return false;

    const token = this.getAccessToken();
    if (!token) {
      this.status = 'Not Connected';
      this.notifyStatus();
      return false;
    }

    if (!navigator.onLine) {
      this.status = 'Backup Failed';
      this.lastError = 'Device is currently offline. Will retry when connection returns.';
      this.notifyStatus();
      return false;
    }

    // Drive backups are always encrypted. Ask for the passphrase before the
    // upload starts, so the status is not stuck on "Backing Up".
    const passphrase = await ensureBackupPassphrase();
    if (!passphrase) {
      this.status = 'Backup Failed';
      this.lastError = 'Backup passphrase needed. Open Settings, Google Drive, then Backup Now.';
      this.notifyStatus();
      return false;
    }

    if (this.isBackingUp) return false;
    this.isBackingUp = true;
    this.status = 'Backing Up';
    this.notifyStatus();

    const filename = this.generateBackupFilename(true);
    const backupPayload = {
      app: 'ARV_KKBK',
      schemaVersion: CURRENT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      clinic: 'Klinik Kesihatan Bandar Kulim',
      programs: ['ARV', 'MMT'],
      destinationFolderId: GDRIVE_FOLDER_ID,
      patientCount: records.filter(r => !r.deletedAt).length,
      records
    };

    let fileBody: string;
    try {
      fileBody = JSON.stringify(await encryptJSON(backupPayload, passphrase));
    } catch (err: any) {
      this.isBackingUp = false;
      this.status = 'Backup Failed';
      this.lastError = `Could not encrypt the backup: ${err.message || 'error'}`;
      this.notifyStatus();
      return false;
    }

    const boundary = '-------arvkkbkboundary' + Date.now();
    const delimiter = `\r\n--${boundary}\r\n`;
    const closeDelimiter = `\r\n--${boundary}--`;

    const metadata = {
      name: filename,
      mimeType: 'application/json',
      parents: [GDRIVE_FOLDER_ID]
    };

    const multipartRequestBody =
      delimiter +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) +
      delimiter +
      'Content-Type: application/json\r\n\r\n' +
      fileBody +
      closeDelimiter;

    try {
      const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body: multipartRequestBody
      });

      if (!response.ok) {
        const errorBody = await response.json().catch(() => ({}));
        const errMessage = errorBody.error?.message || `HTTP ${response.status} ${response.statusText}`;
        if (response.status === 401) {
          this.disconnect();
          this.lastError = 'Google Drive session expired. Please reconnect.';
        } else {
          this.lastError = `Google Drive upload error: ${errMessage}`;
        }
        this.status = 'Backup Failed';
        this.notifyStatus();
        return false;
      }

      const result = await response.json();
      if (result && result.id) {
        const nowIso = new Date().toISOString();
        try {
          localStorage.setItem(GDRIVE_LAST_BACKUP_KEY, nowIso);
          localStorage.setItem(GDRIVE_LAST_FILE_KEY, filename);
        } catch {}

        // The backup is safe in Drive; the sheet is a convenience on top and never fails the backup.
        const sheet = await this.syncPatientSheet(records);
        this.status = 'Backup Successful';
        this.lastError = sheet === 'failed' ? 'Backup saved, but the patient sheet could not be updated. It will try again at the next backup.' : '';
        this.notifyStatus();
        return true;
      }

      this.status = 'Backup Failed';
      this.lastError = 'Incomplete response from Google Drive.';
      this.notifyStatus();
      return false;
    } catch (err: any) {
      this.status = 'Backup Failed';
      this.lastError = err.message || 'Network error during Google Drive upload';
      this.notifyStatus();
      return false;
    } finally {
      this.isBackingUp = false;
    }
  }

  // ------------------------------------------------------------ Patient Google Sheet

  public isPatientSheetEnabled(): boolean {
    try { return localStorage.getItem(GDRIVE_SHEET_ENABLED_KEY) === '1'; } catch { return false; }
  }

  /** Turning it off stops updates; the sheet already in Drive stays until you delete it there. */
  public setPatientSheetEnabled(enabled: boolean): void {
    try {
      if (enabled) localStorage.setItem(GDRIVE_SHEET_ENABLED_KEY, '1');
      else localStorage.removeItem(GDRIVE_SHEET_ENABLED_KEY);
    } catch { /* ignore */ }
  }

  public getPatientSheetUrl(): string {
    let id = '';
    try { id = localStorage.getItem(GDRIVE_SHEET_ID_KEY) || ''; } catch { /* ignore */ }
    return id ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit` : '';
  }

  /**
   * Writes the patient list into one Google Sheet in the backup folder: creates
   * it the first time, then replaces its contents. Drive turns the uploaded CSV
   * into a Sheet, so this needs no permission beyond the existing drive.file
   * access. If the sheet was deleted in Drive, a new one is made.
   */
  public async syncPatientSheet(records: PatientRecord[]): Promise<SheetSyncResult> {
    if (!this.isPatientSheetEnabled()) return 'off';
    const token = this.getAccessToken();
    if (!token) return 'failed';

    const csv = buildPatientSheetCSV(records, getLocalTodayISO());
    let sheetId = '';
    try { sheetId = localStorage.getItem(GDRIVE_SHEET_ID_KEY) || ''; } catch { /* ignore */ }

    try {
      if (sheetId) {
        const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(sheetId)}?uploadType=media`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/csv; charset=UTF-8' },
          body: csv
        });
        if (res.ok) return 'updated';
        if (res.status !== 404) return 'failed';
        // Deleted or no longer ours: make a new one below.
      }

      const boundary = '-------arvkkbksheet' + Date.now();
      const metadata = {
        name: PATIENT_SHEET_NAME,
        mimeType: 'application/vnd.google-apps.spreadsheet',
        parents: [GDRIVE_FOLDER_ID]
      };
      const body =
        `\r\n--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}` +
        `\r\n--${boundary}\r\nContent-Type: text/csv; charset=UTF-8\r\n\r\n${csv}` +
        `\r\n--${boundary}--`;
      const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
        body
      });
      if (!res.ok) return 'failed';
      const created = await res.json();
      if (!created?.id) return 'failed';
      try { localStorage.setItem(GDRIVE_SHEET_ID_KEY, created.id); } catch { /* ignore */ }
      return 'created';
    } catch {
      return 'failed';
    }
  }

  /**
   * Schedules an automatic debounced backup (3 seconds after data changes).
   */
  public scheduleAutoBackup(getRecords: () => Promise<PatientRecord[]>): void {
    if (this.status !== 'Connected' && this.status !== 'Backup Successful') return;

    if (this.autoBackupTimer) {
      clearTimeout(this.autoBackupTimer);
    }

    this.autoBackupTimer = setTimeout(async () => {
      this.autoBackupTimer = null;
      try {
        const records = await getRecords();
        await this.uploadBackup(records);
      } catch (err) {
        console.warn('Auto-backup execution warning:', err);
      }
    }, 3000);
  }

  /**
   * Before the page reloads (on lock), remembers that a backup was waiting or
   * running, so it can run again after unlock instead of being lost.
   */
  public rememberPendingBackup(): void {
    if (!this.autoBackupTimer && !this.isBackingUp) return;
    try { localStorage.setItem(GDRIVE_BACKUP_PENDING_KEY, '1'); } catch { /* ignore */ }
  }

  /** Runs a backup that was interrupted by a lock. */
  public resumePendingBackup(getRecords: () => Promise<PatientRecord[]>): void {
    let pending = false;
    try {
      pending = localStorage.getItem(GDRIVE_BACKUP_PENDING_KEY) === '1';
      localStorage.removeItem(GDRIVE_BACKUP_PENDING_KEY);
    } catch { /* ignore */ }
    if (pending) this.scheduleAutoBackup(getRecords);
  }

  /**
   * Lists available backup JSON files in the designated Google Drive folder.
   */
  public async listBackups(): Promise<GoogleDriveBackupFile[]> {
    const token = this.getAccessToken();
    if (!token) return [];

    try {
      const q = encodeURIComponent(`'${GDRIVE_FOLDER_ID}' in parents and trashed=false and name contains 'arv-kkbk-backup'`);
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,createdTime,size)&orderBy=createdTime+desc&pageSize=20`;

      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }
      });

      if (!response.ok) {
        throw new Error(`Failed to list files: ${response.statusText}`);
      }

      const data = await response.json();
      return Array.isArray(data.files) ? data.files : [];
    } catch (err: any) {
      console.error('List backups failed:', err);
      return [];
    }
  }

  /**
   * Downloads a backup file from Google Drive.
   */
  public async downloadBackup(fileId: string): Promise<any> {
    const token = this.getAccessToken();
    if (!token) throw new Error('Not connected to Google Drive');

    const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });

    if (!response.ok) {
      throw new Error(`Failed to download backup: ${response.statusText}`);
    }

    return await response.json();
  }

  /**
   * Downloads a backup and returns its records, decrypting if needed.
   * Returns null if the person cancels the passphrase prompt.
   */
  public async downloadBackupRecords(fileId: string): Promise<{ records: PatientRecord[]; exportedAt?: string } | null> {
    const raw = await this.downloadBackup(fileId);
    const opened = await openBackupPayload(raw);
    if (!opened.ok) {
      if (opened.cancelled) return null;
      throw new Error(opened.error);
    }
    const payload = opened.payload as { records?: unknown; exportedAt?: string } | unknown[];
    const records = Array.isArray(payload) ? payload : (Array.isArray((payload as any)?.records) ? (payload as any).records : null);
    if (!records) throw new Error('Invalid backup file: no records found');
    return { records: records as PatientRecord[], exportedAt: Array.isArray(payload) ? undefined : (payload as any).exportedAt };
  }

  /** Time of the newest backup in the Drive folder, or null if none or not connected. */
  public async getNewestBackup(): Promise<GoogleDriveBackupFile | null> {
    const files = await this.listBackups();
    return files.length > 0 ? files[0] : null;
  }
}

export const googleDriveService = new GoogleDriveBackupService();
export const googleDriveBackupService = googleDriveService;
