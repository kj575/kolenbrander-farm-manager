// =====================================================================
// Offline outbox. Every capture on the phone is written here FIRST
// (IndexedDB, survives app restarts and phone reboots), then sent to the
// server in order. Each record carries an id generated on the phone, and
// the server treats a re-send of the same id as a no-op, so records are
// never duplicated even if the connection drops mid-send.
// =====================================================================
import { createStore, del, entries, get, set } from 'idb-keyval';
import type { Api, ReportPayload, SessionPayload } from '../data/api';
import type { AttendancePayload } from '../data/api';
import type { AugerCheck, ProgramDone, SprayApplication, AttendanceCorrection, AttendanceException, Problem, Rainfall, TaskAllocation } from '../data/types';
import { uuid } from '../lib/format';

export type OutboxOp =
  | { kind: 'photo'; path: string }
  | { kind: 'session'; payload: SessionPayload }
  | { kind: 'report'; payload: ReportPayload }
  | { kind: 'rainfall'; payload: Omit<Rainfall, 'source' | 'void'> }
  | { kind: 'problem'; payload: Omit<Problem, 'status' | 'reported_at'> & { reported_at: string } }
  | { kind: 'ack'; payload: { instructionId: string; completed: boolean; note?: string } }
  | { kind: 'attendance'; payload: AttendancePayload; label?: string }
  | { kind: 'exception'; payload: Omit<AttendanceException, 'status'> }
  | { kind: 'allocation'; payload: TaskAllocation }
  | { kind: 'correction'; payload: Omit<AttendanceCorrection, 'status' | 'requested_at'> }
  | { kind: 'auger'; payload: AugerCheck }
  | { kind: 'spray'; payload: SprayApplication }
  | { kind: 'program_done'; payload: ProgramDone; label?: string }
  | { kind: 'employee_photo'; payload: { employee_id: string; photo_path: string } };

export interface OutboxItem { key: string; seq: number; createdAt: string; op: OutboxOp; attempts: number; lastError: string | null; failed: boolean; label: string; farmId?: string }

let currentFarm = '';
/** The farm new records belong to (set when the user selects a farm). */
export const setOutboxFarm = (id: string) => { currentFarm = id; };

const outboxStore = () => createStore('kfm-outbox', 'items');
const photoStore = () => createStore('kfm-photos', 'blobs');
const cacheStore = () => createStore('kfm-cache', 'values');

let seqCounter = Date.now();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
export const onOutboxChange = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

function labelOf(op: OutboxOp): string {
  switch (op.kind) {
    case 'photo': return 'Meter photo';
    case 'session': return op.payload.closing_reading !== undefined ? 'Stop irrigation' : 'Start irrigation';
    case 'report': return op.payload.no_irrigation ? 'No irrigation report' : 'Daily report';
    case 'rainfall': return `Rainfall ${op.payload.mm} mm`;
    case 'problem': return 'Problem report';
    case 'ack': return op.payload.completed ? 'Instruction completed' : 'Instruction received';
    case 'attendance': return op.label ?? (op.payload.action === 'clock_in' ? 'Clock in' : 'Clock out');
    case 'exception': return 'Attendance: ' + op.payload.type.replace(/_/g, ' ');
    case 'allocation': return 'Task allocation';
    case 'correction': return 'Attendance correction request';
    case 'auger': return 'Soil moisture check';
    case 'spray': return 'Spray record';
    case 'program_done': return op.label ?? 'Program task done';
    case 'employee_photo': return 'Employee profile photo';
  }
}

export async function enqueue(op: OutboxOp): Promise<void> {
  const seq = ++seqCounter;
  const key = `${String(seq).padStart(16, '0')}-${uuid()}`;
  const item: OutboxItem = { key, seq, createdAt: new Date().toISOString(), op, attempts: 0, lastError: null, failed: false, label: labelOf(op), farmId: currentFarm || undefined };
  await set(key, item, outboxStore());
  notify();
}

export async function savePhoto(path: string, blob: Blob): Promise<void> {
  await set(path, blob, photoStore());
  await enqueue({ kind: 'photo', path });
}
export const localPhoto = (path: string) => get<Blob>(path, photoStore());

export async function listOutbox(): Promise<OutboxItem[]> {
  const all = await entries<string, OutboxItem>(outboxStore());
  return all.map(([, v]) => v).sort((a, b) => a.seq - b.seq);
}

export async function outboxStatus() {
  const items = await listOutbox();
  const pending = items.filter((i) => !i.failed);
  const failed = items.filter((i) => i.failed);
  return { pending: pending.length, failed: failed.length, oldest: pending[0]?.createdAt ?? null, items };
}

async function execute(api: Api, op: OutboxOp) {
  switch (op.kind) {
    case 'photo': {
      const blob = await get<Blob>(op.path, photoStore());
      if (blob) await api.uploadPhoto(op.path, blob);
      return;
    }
    case 'session': return api.submitSession(op.payload);
    case 'report': return api.submitReport(op.payload);
    case 'rainfall': return api.addRainfall(op.payload);
    case 'problem': return api.addProblem(op.payload);
    case 'ack': return api.ackInstruction(op.payload.instructionId, op.payload.completed, op.payload.note);
    case 'attendance': return api.submitAttendance(op.payload);
    case 'exception': return api.addException(op.payload);
    case 'allocation': return api.addAllocation(op.payload);
    case 'correction': return api.requestCorrection(op.payload);
    case 'auger': return api.addAugerCheck(op.payload);
    case 'spray': return api.addSprayApplication(op.payload);
    case 'program_done': return api.addProgramDone(op.payload);
    case 'employee_photo': return api.setEmployeePhoto(op.payload.employee_id, op.payload.photo_path);
  }
}

let flushing: Promise<{ sent: number; failed: number; stoppedOnNetwork: boolean }> | null = null;

/** Send everything waiting, oldest first. Stops at the first network error (retried later). */
export function flush(api: Api): Promise<{ sent: number; failed: number; stoppedOnNetwork: boolean }> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0; let failed = 0; let stoppedOnNetwork = false;
    try {
      for (const item of await listOutbox()) {
        if (item.failed) continue;
        const previousFarm = api.farmId?.() ?? '';
        try {
          if (item.farmId && api.setFarm) api.setFarm(item.farmId);   // records always go to the farm they were captured for
          await execute(api, item.op);
          await del(item.key, outboxStore());
          if (item.op.kind === 'photo') await del(item.op.path, photoStore());
          sent++;
        } catch (e: any) {
          const permanent = !!e?.permanent;
          await set(item.key, { ...item, attempts: item.attempts + 1, lastError: String(e?.message ?? e), failed: permanent }, outboxStore());
          if (permanent) { failed++; continue; }
          stoppedOnNetwork = true;
          break;
        } finally {
          if (item.farmId && previousFarm && api.setFarm) api.setFarm(previousFarm);
        }
      }
    } finally {
      flushing = null;
      notify();
    }
    return { sent, failed, stoppedOnNetwork };
  })();
  return flushing;
}

/** Retry a failed item (e.g. after management fixed the previous reading). */
export async function retryItem(key: string) {
  const item = await get<OutboxItem>(key, outboxStore());
  if (item) await set(key, { ...item, failed: false, lastError: null }, outboxStore());
  notify();
}

// ---------------------------------------------------------------------
// Small offline cache for reference data (blocks, instruction, last reading)
// ---------------------------------------------------------------------
export const cacheGet = <T,>(key: string) => get<T>(key, cacheStore());
export const cacheSet = (key: string, value: unknown) => set(key, value, cacheStore());
export const cacheDel = (key: string) => del(key, cacheStore());

/** Try the network, fall back to the last cached copy when offline. */
export async function cached<T>(key: string, fn: () => Promise<T>): Promise<{ value: T | undefined; fromCache: boolean }> {
  try {
    const value = await fn();
    await cacheSet(key, value);
    return { value, fromCache: false };
  } catch {
    return { value: await cacheGet<T>(key), fromCache: true };
  }
}

export function deviceId(): string {
  let id = localStorage.getItem('kfm-device-id');
  if (!id) { id = uuid(); localStorage.setItem('kfm-device-id', id); }
  return id;
}

/** Start background sync: on reconnect, on app focus, and every 30 s. */
export function startSync(api: Api, appVersion: string): () => void {
  const run = async () => {
    if (!navigator.onLine) return;
    await flush(api);
    try {
      const st = await outboxStatus();
      await api.heartbeat({ device_id: deviceId(), pending_count: st.pending, failed_count: st.failed, oldest_pending_at: st.oldest, app_version: appVersion });
    } catch { /* offline */ }
  };
  const onVis = () => document.visibilityState === 'visible' && run();
  window.addEventListener('online', run);
  document.addEventListener('visibilitychange', onVis);
  const t = setInterval(run, 30000);
  run();
  return () => { window.removeEventListener('online', run); document.removeEventListener('visibilitychange', onVis); clearInterval(t); };
}
