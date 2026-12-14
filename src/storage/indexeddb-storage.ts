import type {
  PatientRecord,
  IRecordStorage,
  PatientType,
  TCAAppointment,
  BloodCollectionAppointment,
  BloodCollectionStatus,
  ProgramId
} from '../types';
import { planMerge, isExpiredTombstone, toTombstone } from '../utils/merge';
import { sanitizeMMT } from '../utils/mmt';

const DB_NAME = 'arv_kkbk_db';
const DB_VERSION = 5;
const STORE_NAME = 'records';

export class IndexedDBStorage implements IRecordStorage {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private getDB(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (event: IDBVersionChangeEvent) => {
          const db = (event.target as IDBOpenDBRequest).result;
          const oldVersion = event.oldVersion;

          let store: IDBObjectStore;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
            store.createIndex('icNumber', 'icNumber', { unique: false });
            store.createIndex('name', 'name', { unique: false });
            store.createIndex('nextTca', 'nextTca', { unique: false });
          } else {
            store = (event.target as IDBOpenDBRequest).transaction!.objectStore(STORE_NAME);
          }

          if (!store.indexNames.contains('patientType')) {
            store.createIndex('patientType', 'patientType', { unique: false });
          }
          if (!store.indexNames.contains('bloodInvestigationDate')) {
            store.createIndex('bloodInvestigationDate', 'bloodInvestigationDate', { unique: false });
          }

          // Safe migration across legacy versions
          const cursorRequest = store.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (cursor) {
              const val = cursor.value;
              let modified = false;

              // Migration for version < 2: patientType
              if (oldVersion < 2 && !val.patientType) {
                val.patientType = 'Existing';
                modified = true;
              }

              // Migration for version < 3: separate blood investigations and plan
              if (oldVersion < 3) {
                if (val.bloodInvestigationsPlan !== undefined && val.plan === undefined) {
                  val.plan = val.bloodInvestigationsPlan;
                  delete val.bloodInvestigationsPlan;
                  modified = true;
                }
                if (!Array.isArray(val.bloodInvestigations)) {
                  val.bloodInvestigations = [];
                  modified = true;
                }
              }

              // Migration for version < 4: separate appointment history and isActive status
              if (oldVersion < 4) {
                if (val.isActive === undefined) {
                  val.isActive = true;
                  modified = true;
                }
                if (!Array.isArray(val.appointments) || val.appointments.length === 0) {
                  val.appointments = [];
                  if (val.nextTca) {
                    val.appointments.push({
                      id: `apt_migrated_${val.id}`,
                      patientId: val.id,
                      tcaDate: val.nextTca,
                      status: 'Scheduled',
                      notes: 'Initial recorded appointment',
                      plan: val.plan,
                      bloodInvestigationDate: val.bloodInvestigationDate,
                      bloodInvestigations: val.bloodInvestigations || [],
                      bloodOther: val.bloodOther,
                      createdAt: val.createdAt || new Date().toISOString(),
                      updatedAt: val.updatedAt || new Date().toISOString()
                    });
                  }
                  modified = true;
                }
              }

              // Migration for version < 5: separate blood collections history
              if (oldVersion < 5) {
                if (!Array.isArray(val.bloodCollections)) {
                  val.bloodCollections = [];
                  if (val.bloodInvestigationDate) {
                    val.bloodCollections.push({
                      id: `bld_migrated_${val.id}`,
                      patientId: val.id,
                      scheduledDate: val.bloodInvestigationDate,
                      scheduledTime: 'Before 8.30 am',
                      status: 'Scheduled',
                      bloodInvestigations: val.bloodInvestigations || [],
                      bloodOther: val.bloodOther,
                      notes: 'Initial scheduled blood collection',
                      createdAt: val.createdAt || new Date().toISOString(),
                      updatedAt: val.updatedAt || new Date().toISOString()
                    });
                    val.currentBloodStatus = 'Scheduled';
                  }
                  modified = true;
                }
              }

              if (modified) {
                cursor.update(val);
              }
              cursor.continue();
            }
          };
        };

        request.onsuccess = () => {
          resolve(request.result);
        };

        request.onerror = () => {
          reject(request.error);
        };
      });
    }
    return this.dbPromise;
  }

  /** Live records only (not in Recently Deleted). */
  async list(): Promise<PatientRecord[]> {
    const all = await this.listAll();
    return all.filter(r => !r.deletedAt);
  }

  /** Records in Recently Deleted (restorable), newest deletion first. */
  async listDeleted(): Promise<PatientRecord[]> {
    const all = await this.listAll();
    return all
      .filter(r => !!r.deletedAt && !r.purged)
      .sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''));
  }

  /** Every record including deleted ones. Backups use this so deletes sync too. */
  async listAll(): Promise<PatientRecord[]> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.getAll();

      request.onsuccess = () => {
        const list = (request.result as any[]).map(r => this.normalizeRecord(r));
        resolve(list);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  }

  async get(id: string): Promise<PatientRecord | null> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(id);

      request.onsuccess = () => {
        if (!request.result) {
          resolve(null);
          return;
        }
        resolve(this.normalizeRecord(request.result));
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  }

  async save(record: Omit<PatientRecord, 'createdAt' | 'updatedAt'> & { createdAt?: string; updatedAt?: string }): Promise<PatientRecord> {
    const db = await this.getDB();
    const now = new Date().toISOString();

    const existing = record.id ? await this.get(record.id) : null;
    const investigations = Array.isArray(record.bloodInvestigations) ? record.bloodInvestigations : [];
    const isOtherTicked = investigations.includes('Other');
    const patientId = record.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `rec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

    // Manage TCA appointments
    let appointments: TCAAppointment[] = [];
    if (Array.isArray(record.appointments) && record.appointments.length > 0) {
      appointments = record.appointments;
    } else if (existing && Array.isArray(existing.appointments) && existing.appointments.length > 0) {
      appointments = [...existing.appointments];
      if (record.nextTca && record.nextTca.trim()) {
        const scheduledIndex = appointments.findIndex(a => a.status === 'Scheduled');
        if (scheduledIndex >= 0) {
          appointments[scheduledIndex] = {
            ...appointments[scheduledIndex],
            tcaDate: record.nextTca.trim(),
            bloodInvestigationDate: record.bloodInvestigationDate ? record.bloodInvestigationDate.trim() : undefined,
            bloodInvestigations: investigations,
            bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
            plan: record.plan ? record.plan.trim() : undefined,
            updatedAt: now
          };
        } else {
          appointments.push({
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `apt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            patientId,
            tcaDate: record.nextTca.trim(),
            status: 'Scheduled',
            bloodInvestigationDate: record.bloodInvestigationDate ? record.bloodInvestigationDate.trim() : undefined,
            bloodInvestigations: investigations,
            bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
            plan: record.plan ? record.plan.trim() : undefined,
            createdAt: now,
            updatedAt: now
          });
        }
      }
    } else if (record.nextTca && record.nextTca.trim()) {
      appointments = [{
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `apt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        patientId,
        tcaDate: record.nextTca.trim(),
        status: 'Scheduled',
        notes: 'Initial appointment',
        bloodInvestigationDate: record.bloodInvestigationDate ? record.bloodInvestigationDate.trim() : undefined,
        bloodInvestigations: investigations,
        bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
        plan: record.plan ? record.plan.trim() : undefined,
        createdAt: now,
        updatedAt: now
      }];
    }

    // Manage Blood Collection appointments
    let bloodCollections: BloodCollectionAppointment[] = [];
    if (Array.isArray(record.bloodCollections) && record.bloodCollections.length > 0) {
      bloodCollections = record.bloodCollections;
    } else if (existing && Array.isArray(existing.bloodCollections) && existing.bloodCollections.length > 0) {
      bloodCollections = [...existing.bloodCollections];
      if (record.bloodInvestigationDate && record.bloodInvestigationDate.trim()) {
        const scheduledBldIndex = bloodCollections.findIndex(b => b.status === 'Scheduled');
        if (scheduledBldIndex >= 0) {
          bloodCollections[scheduledBldIndex] = {
            ...bloodCollections[scheduledBldIndex],
            scheduledDate: record.bloodInvestigationDate.trim(),
            bloodInvestigations: investigations,
            bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
            updatedAt: now
          };
        } else {
          bloodCollections.push({
            id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `bld_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            patientId,
            scheduledDate: record.bloodInvestigationDate.trim(),
            scheduledTime: 'Before 8.30 am',
            status: 'Scheduled',
            bloodInvestigations: investigations,
            bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
            notes: 'Scheduled blood collection',
            createdAt: now,
            updatedAt: now
          });
        }
      }
    } else if (record.bloodInvestigationDate && record.bloodInvestigationDate.trim()) {
      bloodCollections = [{
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `bld_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        patientId,
        scheduledDate: record.bloodInvestigationDate.trim(),
        scheduledTime: 'Before 8.30 am',
        status: 'Scheduled',
        bloodInvestigations: investigations,
        bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
        notes: 'Initial blood collection',
        createdAt: now,
        updatedAt: now
      }];
    }

    const preRecord: any = {
      id: patientId,
      name: record.name.trim(),
      icNumber: record.icNumber.trim(),
      phone: record.phone ? record.phone.trim() : undefined,
      patientType: record.patientType || existing?.patientType || 'Existing',
      isActive: record.isActive !== undefined ? Boolean(record.isActive) : (existing?.isActive !== undefined ? existing.isActive : true),
      appointments,
      bloodCollections,
      nextTca: record.nextTca ? record.nextTca.trim() : undefined,
      bloodInvestigationDate: record.bloodInvestigationDate ? record.bloodInvestigationDate.trim() : undefined,
      currentBloodStatus: record.currentBloodStatus || existing?.currentBloodStatus,
      programs: record.programs && record.programs.length ? record.programs : (existing?.programs && existing.programs.length ? existing.programs : ['ARV']),
      mmt: record.mmt !== undefined ? record.mmt : existing?.mmt,
      deletedAt: record.deletedAt !== undefined ? record.deletedAt : existing?.deletedAt,
      bloodInvestigations: investigations,
      bloodOther: isOtherTicked && record.bloodOther ? record.bloodOther.trim() : undefined,
      plan: record.plan ? record.plan.trim() : undefined,
      createdAt: existing?.createdAt || record.createdAt || now,
      updatedAt: now
    };

    const finalRecord = this.normalizeRecord(preRecord);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const request = store.put(finalRecord);

      request.onsuccess = () => {
        resolve(finalRecord);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  }

  async delete(id: string): Promise<boolean> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const request = store.delete(id);

      request.onsuccess = () => {
        resolve(true);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  }

  async clear(): Promise<void> {
    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const request = store.clear();

      request.onsuccess = () => {
        resolve();
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  }

  /**
   * Merge: newest edit per patient wins and programs are combined (same rules
   * as Sync Now), so importing a one-program file never drops the other program.
   * Replace: erases the database and writes the file's records.
   */
  async bulkImport(records: PatientRecord[], mode: 'merge' | 'replace'): Promise<{ count: number }> {
    if (mode === 'merge') {
      const result = await this.mergeNewer(records);
      return { count: result.added + result.updated };
    }

    const db = await this.getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.clear();

      let count = 0;
      for (const raw of records) {
        const r = this.normalizeRecord(raw);
        const now = new Date().toISOString();
        const recordToSave: PatientRecord = {
          ...r,
          id: r.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `rec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
          createdAt: r.createdAt || now,
          updatedAt: now
        };

        store.put(recordToSave);
        count++;
      }

      tx.oncomplete = () => {
        resolve({ count });
      };
      tx.onerror = () => {
        reject(tx.error);
      };
    });
  }

  public normalizeRecord(raw: any): PatientRecord {
    const plan = raw.plan !== undefined ? raw.plan : (raw.bloodInvestigationsPlan || undefined);
    const investigations = Array.isArray(raw.bloodInvestigations) ? raw.bloodInvestigations : [];
    const isOther = investigations.includes('Other');
    const isActive = raw.isActive !== undefined ? Boolean(raw.isActive) : true;
    const patientId = raw.id;

    // Normalize TCA appointments
    let appointments: TCAAppointment[] = [];
    if (Array.isArray(raw.appointments) && raw.appointments.length > 0) {
      appointments = raw.appointments.map((apt: any) => {
        const aptInvs = Array.isArray(apt.bloodInvestigations) ? apt.bloodInvestigations : [];
        const isAptOther = aptInvs.includes('Other');
        return {
          id: apt.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `apt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
          patientId: apt.patientId || patientId,
          tcaDate: (apt.tcaDate || '').trim(),
          status: apt.status || 'Scheduled',
          notes: apt.notes ? apt.notes.trim() : undefined,
          plan: apt.plan ? apt.plan.trim() : undefined,
          bloodInvestigationDate: apt.bloodInvestigationDate ? apt.bloodInvestigationDate.trim() : undefined,
          bloodInvestigations: aptInvs,
          bloodOther: isAptOther && apt.bloodOther ? apt.bloodOther.trim() : undefined,
          rescheduledToAppointmentId: apt.rescheduledToAppointmentId,
          rescheduledFromAppointmentId: apt.rescheduledFromAppointmentId,
          attendedAt: apt.attendedAt,
          createdAt: apt.createdAt || raw.createdAt || new Date().toISOString(),
          updatedAt: apt.updatedAt || raw.updatedAt || new Date().toISOString()
        };
      });
    } else if (raw.nextTca && typeof raw.nextTca === 'string' && raw.nextTca.trim()) {
      appointments = [{
        id: `apt_migrated_${patientId}`,
        patientId,
        tcaDate: raw.nextTca.trim(),
        status: 'Scheduled',
        notes: 'Initial recorded appointment',
        plan: plan ? plan.trim() : undefined,
        bloodInvestigationDate: raw.bloodInvestigationDate ? raw.bloodInvestigationDate.trim() : undefined,
        bloodInvestigations: investigations,
        bloodOther: isOther && raw.bloodOther ? raw.bloodOther.trim() : undefined,
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: raw.updatedAt || new Date().toISOString()
      }];
    }

    // Normalize Blood Collection appointments
    let bloodCollections: BloodCollectionAppointment[] = [];
    if (Array.isArray(raw.bloodCollections) && raw.bloodCollections.length > 0) {
      bloodCollections = raw.bloodCollections.map((b: any) => {
        const bInvs = Array.isArray(b.bloodInvestigations) ? b.bloodInvestigations : investigations;
        const isBOther = bInvs.includes('Other');
        return {
          id: b.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `bld_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
          patientId: b.patientId || patientId,
          scheduledDate: (b.scheduledDate || '').trim(),
          scheduledTime: b.scheduledTime || 'Before 8.30 am',
          status: b.status || 'Scheduled',
          actualCollectionDate: b.actualCollectionDate,
          actualCollectionTime: b.actualCollectionTime,
          bloodInvestigations: bInvs,
          bloodOther: isBOther && b.bloodOther ? b.bloodOther.trim() : undefined,
          notes: b.notes ? b.notes.trim() : undefined,
          rescheduledReason: b.rescheduledReason ? b.rescheduledReason.trim() : undefined,
          rescheduledToId: b.rescheduledToId,
          rescheduledFromId: b.rescheduledFromId,
          createdAt: b.createdAt || raw.createdAt || new Date().toISOString(),
          updatedAt: b.updatedAt || raw.updatedAt || new Date().toISOString()
        };
      });
    } else if (raw.bloodInvestigationDate && typeof raw.bloodInvestigationDate === 'string' && raw.bloodInvestigationDate.trim()) {
      bloodCollections = [{
        id: `bld_migrated_${patientId}`,
        patientId,
        scheduledDate: raw.bloodInvestigationDate.trim(),
        scheduledTime: 'Before 8.30 am',
        status: 'Scheduled',
        bloodInvestigations: investigations,
        bloodOther: isOther && raw.bloodOther ? raw.bloodOther.trim() : undefined,
        notes: 'Initial scheduled blood collection',
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: raw.updatedAt || new Date().toISOString()
      }];
    }

    // Determine latest upcoming scheduled TCA appointment for fast top-level access
    const scheduledApts = appointments.filter(a => a.status === 'Scheduled');
    let activeApt: TCAAppointment | undefined;

    if (scheduledApts.length > 0) {
      const today = new Date().toISOString().slice(0, 10);
      const upcoming = scheduledApts.filter(a => a.tcaDate >= today).sort((a, b) => a.tcaDate.localeCompare(b.tcaDate));
      if (upcoming.length > 0) {
        activeApt = upcoming[0];
      } else {
        const overdue = [...scheduledApts].sort((a, b) => a.tcaDate.localeCompare(b.tcaDate));
        activeApt = overdue[0];
      }
    }

    // Determine latest upcoming scheduled Blood Collection appointment
    const scheduledBld = bloodCollections.filter(b => b.status === 'Scheduled');
    let activeBld: BloodCollectionAppointment | undefined;

    if (scheduledBld.length > 0) {
      const today = new Date().toISOString().slice(0, 10);
      const upcoming = scheduledBld.filter(b => b.scheduledDate >= today).sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
      if (upcoming.length > 0) {
        activeBld = upcoming[0];
      } else {
        const overdue = [...scheduledBld].sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate));
        activeBld = overdue[0];
      }
    }

    const nextTca = activeApt ? activeApt.tcaDate : undefined;
    const bloodDate = activeBld ? activeBld.scheduledDate : (raw.bloodInvestigationDate ? raw.bloodInvestigationDate.trim() : undefined);
    const currentBloodStatus: BloodCollectionStatus | undefined = activeBld
      ? activeBld.status
      : (bloodCollections.length > 0 ? bloodCollections[bloodCollections.length - 1].status : undefined);

    const activeInvs = activeBld ? activeBld.bloodInvestigations : (activeApt ? activeApt.bloodInvestigations : investigations);
    const activeOther = activeBld ? activeBld.bloodOther : (activeApt ? activeApt.bloodOther : (isOther && raw.bloodOther ? raw.bloodOther.trim() : undefined));
    const activePlan = activeApt && activeApt.plan ? activeApt.plan : (plan ? plan.trim() : undefined);

    return {
      id: raw.id,
      name: (raw.name || '').trim(),
      icNumber: (raw.icNumber || '').trim(),
      phone: raw.phone ? raw.phone.trim() : undefined,
      patientType: (raw.patientType as PatientType) || 'Existing',
      isActive,
      appointments,
      bloodCollections,
      nextTca,
      bloodInvestigationDate: bloodDate,
      currentBloodStatus,
      bloodInvestigations: activeInvs,
      bloodOther: activeOther,
      plan: activePlan,
      programs: this.normalizePrograms(raw.programs),
      ...(raw.mmt && typeof raw.mmt === 'object' ? { mmt: sanitizeMMT(raw.mmt) } : {}),
      ...(typeof raw.deletedAt === 'string' && raw.deletedAt ? { deletedAt: raw.deletedAt } : {}),
      ...(raw.purged === true && raw.deletedAt ? { purged: true } : {}),
      createdAt: raw.createdAt || new Date().toISOString(),
      updatedAt: raw.updatedAt || new Date().toISOString()
    };
  }

  private normalizePrograms(raw: unknown): ProgramId[] {
    const list = Array.isArray(raw) ? raw.filter((p): p is ProgramId => p === 'ARV' || p === 'MMT') : [];
    return list.length ? Array.from(new Set(list)) : ['ARV'];
  }

  // --- Soft delete (Recently Deleted) ---
  async softDelete(id: string): Promise<PatientRecord | null> {
    const rec = await this.get(id);
    if (!rec) return null;
    const now = new Date().toISOString();
    const updated: PatientRecord = { ...rec, deletedAt: now, updatedAt: now };
    await this.putRaw(updated);
    return updated;
  }

  async restore(id: string): Promise<PatientRecord | null> {
    const rec = await this.get(id);
    if (!rec) return null;
    const { deletedAt: _removed, ...rest } = rec;
    const updated: PatientRecord = { ...rest, updatedAt: new Date().toISOString() };
    await this.putRaw(updated);
    return updated;
  }

  /**
   * Delete forever: erases the patient's details now and keeps a blank marker
   * (see toTombstone) until the retention period ends, so a sync deletes them
   * on other devices instead of bringing them back.
   */
  async purge(id: string): Promise<void> {
    const rec = await this.get(id);
    if (!rec) return;
    await this.putRaw(toTombstone(rec, new Date().toISOString()));
  }

  /** Permanently removes deleted records and markers older than the retention period. */
  async purgeExpiredDeleted(): Promise<number> {
    const all = await this.listAll();
    const expired = all.filter(r => isExpiredTombstone(r));
    for (const rec of expired) await this.delete(rec.id);
    return expired.length;
  }

  /**
   * Newest-wins merge for sync. Unlike bulkImport this keeps the incoming
   * updatedAt, so records are not re-stamped and ping-ponged between devices.
   */
  async mergeNewer(incoming: PatientRecord[]): Promise<{ added: number; updated: number; unchanged: number; skipped: number }> {
    const local = await this.listAll();
    const normalized = incoming.map(r => this.normalizeRecord(r));
    const plan = planMerge(local, normalized);
    for (const rec of plan.toPut) await this.putRaw(rec);
    return { added: plan.added, updated: plan.updated, unchanged: plan.unchanged, skipped: plan.skipped };
  }

  /** Writes a record exactly as given (used for program changes and undo). */
  async put(record: PatientRecord): Promise<void> {
    await this.putRaw(record);
  }

  private async putRaw(record: PatientRecord): Promise<void> {
    const db = await this.getDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // --- TCA Appointment Methods ---
  async addAppointment(
    patientId: string,
    aptData: Omit<TCAAppointment, 'id' | 'patientId' | 'createdAt' | 'updatedAt'>
  ): Promise<TCAAppointment> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const now = new Date().toISOString();
    const aptId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `apt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const newApt: TCAAppointment = {
      ...aptData,
      id: aptId,
      patientId,
      status: aptData.status || 'Scheduled',
      bloodInvestigations: Array.isArray(aptData.bloodInvestigations) ? aptData.bloodInvestigations : [],
      createdAt: now,
      updatedAt: now
    };

    const appointments = [...(patient.appointments || []), newApt];
    await this.save({
      ...patient,
      appointments
    });

    return newApt;
  }

  async updateAppointment(
    patientId: string,
    aptId: string,
    updates: Partial<TCAAppointment>
  ): Promise<TCAAppointment> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const appointments = [...(patient.appointments || [])];
    const index = appointments.findIndex(a => a.id === aptId);
    if (index === -1) throw new Error(`Appointment ${aptId} not found`);

    const now = new Date().toISOString();
    const updatedApt: TCAAppointment = {
      ...appointments[index],
      ...updates,
      updatedAt: now
    };

    if (updates.status === 'Attended' && !updatedApt.attendedAt) {
      updatedApt.attendedAt = now;
    }

    appointments[index] = updatedApt;

    await this.save({
      ...patient,
      appointments
    });

    return updatedApt;
  }

  async rescheduleAppointment(
    patientId: string,
    oldAptId: string,
    newAptData: {
      tcaDate: string;
      notes?: string;
      plan?: string;
      bloodInvestigationDate?: string;
      bloodInvestigations?: string[];
      bloodOther?: string;
    }
  ): Promise<{ oldApt: TCAAppointment; newApt: TCAAppointment }> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const appointments = [...(patient.appointments || [])];
    const oldIndex = appointments.findIndex(a => a.id === oldAptId);
    if (oldIndex === -1) throw new Error(`Appointment ${oldAptId} not found`);

    const now = new Date().toISOString();
    const newAptId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `apt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // Mark old appointment as Rescheduled, referencing new appointment
    const oldApt: TCAAppointment = {
      ...appointments[oldIndex],
      status: 'Rescheduled',
      rescheduledToAppointmentId: newAptId,
      updatedAt: now
    };
    appointments[oldIndex] = oldApt;

    // Create new appointment
    const newApt: TCAAppointment = {
      id: newAptId,
      patientId,
      tcaDate: newAptData.tcaDate.trim(),
      status: 'Scheduled',
      notes: newAptData.notes ? newAptData.notes.trim() : `Rescheduled from ${oldApt.tcaDate}`,
      plan: newAptData.plan ? newAptData.plan.trim() : oldApt.plan,
      bloodInvestigationDate: newAptData.bloodInvestigationDate ? newAptData.bloodInvestigationDate.trim() : undefined,
      bloodInvestigations: Array.isArray(newAptData.bloodInvestigations) ? newAptData.bloodInvestigations : (oldApt.bloodInvestigations || []),
      bloodOther: newAptData.bloodOther ? newAptData.bloodOther.trim() : oldApt.bloodOther,
      rescheduledFromAppointmentId: oldAptId,
      createdAt: now,
      updatedAt: now
    };
    appointments.push(newApt);

    await this.save({
      ...patient,
      appointments
    });

    return { oldApt, newApt };
  }

  // --- Blood Collection Methods (Requirement 1 & 2) ---
  async addBloodCollection(
    patientId: string,
    data: {
      scheduledDate: string;
      scheduledTime?: string;
      bloodInvestigations?: string[];
      bloodOther?: string;
      notes?: string;
    }
  ): Promise<BloodCollectionAppointment> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const now = new Date().toISOString();
    const bldId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `bld_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const newBld: BloodCollectionAppointment = {
      id: bldId,
      patientId,
      scheduledDate: data.scheduledDate.trim(),
      scheduledTime: data.scheduledTime || 'Before 8.30 am',
      status: 'Scheduled',
      bloodInvestigations: Array.isArray(data.bloodInvestigations) ? data.bloodInvestigations : (patient.bloodInvestigations || []),
      bloodOther: data.bloodOther || patient.bloodOther,
      notes: data.notes ? data.notes.trim() : undefined,
      createdAt: now,
      updatedAt: now
    };

    const bloodCollections = [...(patient.bloodCollections || []), newBld];
    await this.save({
      ...patient,
      bloodCollections
    });

    return newBld;
  }

  async updateBloodCollectionStatus(
    patientId: string,
    collectionId: string,
    newStatus: BloodCollectionStatus,
    actualDate?: string,
    actualTime?: string,
    notes?: string
  ): Promise<BloodCollectionAppointment> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const collections = [...(patient.bloodCollections || [])];
    const index = collections.findIndex(c => c.id === collectionId);
    if (index === -1) throw new Error(`Blood collection ${collectionId} not found`);

    const now = new Date().toISOString();
    const updatedCollection: BloodCollectionAppointment = {
      ...collections[index],
      status: newStatus,
      actualCollectionDate: newStatus === 'Attended' ? (actualDate || new Date().toISOString().slice(0, 10)) : collections[index].actualCollectionDate,
      actualCollectionTime: newStatus === 'Attended' ? (actualTime || '08:15 AM') : collections[index].actualCollectionTime,
      notes: notes !== undefined ? notes : collections[index].notes,
      updatedAt: now
    };

    collections[index] = updatedCollection;

    await this.save({
      ...patient,
      bloodCollections: collections
    });

    return updatedCollection;
  }

  async rescheduleBloodCollection(
    patientId: string,
    oldCollectionId: string,
    newDate: string,
    reason?: string,
    time?: string
  ): Promise<{ oldCollection: BloodCollectionAppointment; nextCollection: BloodCollectionAppointment }> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const collections = [...(patient.bloodCollections || [])];
    const oldIndex = collections.findIndex(c => c.id === oldCollectionId);
    if (oldIndex === -1) throw new Error(`Blood collection ${oldCollectionId} not found`);

    const now = new Date().toISOString();
    const newId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `bld_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    // Mark old collection as Rescheduled
    const oldCollection: BloodCollectionAppointment = {
      ...collections[oldIndex],
      status: 'Rescheduled',
      rescheduledReason: reason ? reason.trim() : 'Rescheduled to new date',
      rescheduledToId: newId,
      updatedAt: now
    };
    collections[oldIndex] = oldCollection;

    // Create new collection appointment
    const nextCollection: BloodCollectionAppointment = {
      id: newId,
      patientId,
      scheduledDate: newDate.trim(),
      scheduledTime: time || oldCollection.scheduledTime || 'Before 8.30 am',
      status: 'Scheduled',
      bloodInvestigations: [...oldCollection.bloodInvestigations],
      bloodOther: oldCollection.bloodOther,
      notes: reason ? `Rescheduled from ${oldCollection.scheduledDate}: ${reason.trim()}` : `Rescheduled from ${oldCollection.scheduledDate}`,
      rescheduledFromId: oldCollectionId,
      createdAt: now,
      updatedAt: now
    };
    collections.push(nextCollection);

    // Save patient profile — preserves all patient data, TCA appointments, investigations!
    await this.save({
      ...patient,
      bloodCollections: collections
    });

    return { oldCollection, nextCollection };
  }

  /**
   * Sets the date of the patient's upcoming blood collection (used by the Blood tab
   * to put patients on one blood day). The scheduled collection is changed in place
   * with a note of the old date; with none scheduled, a new one is made with the
   * patient's tests. The next TCA appointment's blood date is kept in step because
   * the profile shows it. Collections already taken are never touched.
   */
  async setBloodDate(patientId: string, isoDate: string): Promise<PatientRecord> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    const collections = [...(patient.bloodCollections || [])];
    const scheduled = collections.filter(c => c.status === 'Scheduled');
    const target = scheduled.find(c => c.scheduledDate === patient.bloodInvestigationDate) || scheduled[0];
    if (target && target.scheduledDate === isoDate) return patient;

    const now = new Date().toISOString();
    if (target) {
      const index = collections.indexOf(target);
      const was = target.scheduledDate.split('-').reverse().join('/');
      collections[index] = {
        ...target,
        scheduledDate: isoDate,
        notes: `${target.notes ? `${target.notes} · ` : ''}Moved from ${was} (blood day)`,
        updatedAt: now
      };
    } else {
      collections.push({
        id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `bld_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        patientId,
        scheduledDate: isoDate,
        scheduledTime: 'Before 8.30 am',
        status: 'Scheduled',
        bloodInvestigations: [...(patient.bloodInvestigations || [])],
        bloodOther: patient.bloodOther,
        notes: 'Set from blood days',
        createdAt: now,
        updatedAt: now
      });
    }

    const appointments = (patient.appointments || []).map(a =>
      a.status === 'Scheduled' && a.tcaDate === patient.nextTca ? { ...a, bloodInvestigationDate: isoDate, updatedAt: now } : a
    );

    return this.save({ ...patient, appointments, bloodCollections: collections });
  }

  async setPatientActiveStatus(patientId: string, isActive: boolean): Promise<PatientRecord> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    return this.save({
      ...patient,
      isActive
    });
  }

  async setPatientCategory(patientId: string, category: PatientType): Promise<PatientRecord> {
    const patient = await this.get(patientId);
    if (!patient) throw new Error(`Patient ${patientId} not found`);

    return this.save({
      ...patient,
      patientType: category
    });
  }
}

export const recordStorage = new IndexedDBStorage();
