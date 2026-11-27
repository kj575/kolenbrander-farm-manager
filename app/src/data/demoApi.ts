// =====================================================================
// DEMO MODE — runs entirely in this browser so the app can be tried
// before Supabase is connected. Data lives only in this browser and is
// NOT the permanent farm database. A banner is always shown in demo mode.
// =====================================================================
import type { Api } from './api';
import { PermanentError } from './api';
import type {
  Block, DailyReport, FarmConfig, ImportCandidate, ImportMessage, Instruction, InstructionAck, Meter, MeterReading,
  Problem, Profile, Rainfall, Session, Target, AuditEntry, DeviceStatus,
} from './types';
import { blockOn, instructionOn, targetOn } from '../lib/calc';
import { saDate, uuid } from '../lib/format';

interface DemoDb {
  config: FarmConfig; sessions: Session[]; reports: DailyReport[]; rainfall: Rainfall[]; problems: Problem[];
  instructions: Instruction[]; acks: InstructionAck[]; audit: AuditEntry[]; profiles: (Profile & { email: string; password: string })[];
  candidates: ImportCandidate[]; messages: ImportMessage[]; photos: Record<string, string>; meterReadings: MeterReading[];
  devices: DeviceStatus[]; currentUser: string | null;
}
const KEY = 'kfm-demo-db-v1';
const ADMIN = 'demo-admin'; const LEVY = 'demo-levy';

function seed(): DemoDb {
  const blocks: Block[] = Array.from({ length: 12 }, (_, i) => ({
    id: uuid(), block_code: `B${String(i + 1).padStart(2, '0')}`, name: `Block ${i + 1}`, variety_id: i < 8 ? 1 : 2,
    hectares: i < 8 ? 0.875 : 0.75, trees: i < 8 ? 273 : 234, sort_order: i + 1, effective_from: '2017-01-01', effective_to: null,
  }));
  const meter: Meter = { id: 'demo-meter', name: 'Main orchard irrigation meter', kind: 'orchard_irrigation', unit: 'm3', installed_on: '2017-01-01', removed_on: null, initial_reading: 0, is_primary: true };
  const targets: Target[] = [{ id: uuid(), effective_from: '2017-01-01', litres_per_tree: 40, green_min_pct: 90, green_max_pct: 115, orange_min_pct: 70, red_above_pct: 130, daily_limit_litres: null }];
  const config: FarmConfig = {
    farm: { id: 1, name: 'Farm Kolenbrander', location: 'Mbombela, Mpumalanga, South Africa', crop: 'Macadamia nuts', year_planted: 2017, tree_spacing: '4 m × 8 m', irrigation_system: 'Micro-sprinklers / misters', timezone: 'Africa/Johannesburg' },
    varieties: [{ id: 1, code: 'A4', name: 'A4' }, { id: 2, code: '816', name: '816' }],
    blocks, targets, meters: [meter], gauges: [{ id: 1, name: 'Main rain gauge', location: 'Farm yard', active: true }],
    settings: {
      alerts: { enabled: { missing_report: true, opening_mismatch: true, unusual_consumption: true, instruction_incomplete: true, missing_photo: true, open_problem: true, unsynced: true }, report_cutoff_hour: 18, opening_tolerance_m3: 0.5, unsynced_hours: 6, email: { enabled: false, recipients: [], min_severity: 'red', quiet_start_hour: 20, quiet_end_hour: 6 } },
      rainfall: { effective_rainfall_pct: null, approved_by: null, approved_on: null },
      irrigation_defaults: { blocks_simultaneous: 2, minutes_per_block: 30 },
    },
  };
  const mkSession = (id: string, date: string, o: number, c: number, mins: number): Session => ({
    id, farm_date: date, meter_id: meter.id, started_at: null, ended_at: null, opening_reading: o, closing_reading: c,
    blocks_simultaneous: 2, interruption_minutes: 0, status: 'completed', source: 'manual_admin', confidence: 'confirmed',
    target_litres_per_tree: 40, comments: 'DEMO record', blocks: blocks.map((b) => ({ block_code: b.block_code, planned_minutes: mins, actual_minutes: mins, completed: true, trees_snapshot: b.trees, hectares_snapshot: b.hectares })),
  });
  const provisional: [string | null, number, number, number | null][] = [
    ['2026-01-29', 8486, 8619, null], ['2026-01-30', 8619, 8754, null], ['2026-09-03', 14800, 15001, 60], ['2026-09-04', 15001, 15142, 40],
    ['2026-09-21', 16176, 16315, null], ['2026-10-06', 16887, 17022, 40], ['2026-10-12', 17494, 17608, 40], ['2026-10-13', 17608, 17729, 40],
    ['2026-10-14', 17729, 17840, 40], ['2026-10-22', 19034, 19198, 60], ['2026-11-06', 19926, 20056, 45], ['2026-11-19', 20730, 20819, 30], [null, 19809, 19926, 40],
  ];
  return {
    config,
    sessions: [mkSession('demo-s-1119', '2026-11-19', 20730, 20819, 30)],
    reports: [{ id: uuid(), farm_date: '2026-11-19', status: 'approved', no_irrigation: false, no_irrigation_reason: null, no_irrigation_note: null, comments: 'DEMO', source: 'manual_admin' }],
    rainfall: [{ id: uuid(), farm_date: '2026-11-21', gauge_id: 1, mm: 12.5, comments: 'DEMO', photo_path: null, source: 'app', void: false }],
    problems: [], instructions: [], acks: [], audit: [],
    profiles: [
      { id: ADMIN, full_name: 'Farm Owner (demo)', role: 'admin', active: true, email: 'owner@demo', password: 'demo1234' },
      { id: LEVY, full_name: 'Levy (demo)', role: 'operator', active: true, email: 'levy@demo', password: 'demo1234' },
    ],
    candidates: provisional.map(([d, o, c, m]) => ({
      id: uuid(), batch_id: 'provisional', kind: 'irrigation', farm_date: d, opening_reading: o, closing_reading: c, minutes_per_block: m,
      blocks_count: null, block_codes: null, rainfall_mm: null, text_value: null, confidence: 'unverified',
      issues: ['Provisional – verify against original message and photo', ...(m === null ? ['Minutes per block unconfirmed'] : []), ...(d === null ? ['Date must be confirmed'] : []), 'Number of blocks irrigated not stated'],
      message_ids: [], photo_paths: [], source_ref: 'Management provisional list (Nov 2026)', status: 'pending', review_note: null,
    })),
    messages: [], photos: {}, meterReadings: [], devices: [], currentUser: null,
  };
}

export function createDemoApi(): Api {
  let db: DemoDb;
  try { db = JSON.parse(localStorage.getItem(KEY) ?? '') as DemoDb; } catch { db = seed(); }
  if (!db?.config) db = seed();
  const listeners = new Set<() => void>();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* quota */ } };
  save();
  const me = () => db.profiles.find((p) => p.id === db.currentUser) ?? null;
  const isAdmin = () => me()?.role === 'admin';
  const requireAdmin = () => { if (!isAdmin()) throw new PermanentError('Only management can do this'); };
  const audit = (table: string, id: string, action: string, oldV: any, newV: any, reason: string | null) => {
    db.audit.unshift({ id: db.audit.length + 1, table_name: table, record_id: id, action, old_values: oldV, new_values: newV, changed_fields: newV ? Object.keys(newV) : null, reason, changed_by: db.currentUser, changed_at: new Date().toISOString() });
  };
  const delay = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 30));

  const api: Api = {
    mode: 'demo',
    async signIn(email, password) {
      const p = db.profiles.find((x) => x.email.toLowerCase() === email.toLowerCase().trim() && x.password === password);
      if (!p) throw new Error('Wrong email or password (demo: owner@demo or levy@demo, password demo1234)');
      db.currentUser = p.id; save(); listeners.forEach((l) => l());
    },
    async signOut() { db.currentUser = null; save(); listeners.forEach((l) => l()); },
    async currentProfile() { const p = me(); return p ? delay({ id: p.id, full_name: p.full_name, role: p.role, active: p.active, email: p.email }) : null; },
    onAuthChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },

    async getConfig() { return delay(db.config); },
    async saveFarm(f) { requireAdmin(); db.config.farm = { ...db.config.farm, ...f }; save(); },
    async saveBlockVersion(b, closePreviousOn) {
      requireAdmin();
      if (b.id) { const x = db.config.blocks.find((y) => y.id === b.id)!; Object.assign(x, { name: b.name, notes: b.notes, sort_order: b.sort_order, variety_id: b.variety_id }); }
      else {
        if (closePreviousOn) db.config.blocks.filter((x) => x.block_code === b.block_code && !x.effective_to).forEach((x) => (x.effective_to = closePreviousOn));
        db.config.blocks.push({ ...b, id: uuid(), effective_to: null } as Block);
      }
      save();
    },
    async addTarget(t) { requireAdmin(); db.config.targets.push({ ...t, id: uuid() }); save(); },
    async saveMeter(m) {
      requireAdmin();
      if (m.id) Object.assign(db.config.meters.find((x) => x.id === m.id)!, m);
      else db.config.meters.push({ unit: 'm3', removed_on: null, initial_reading: 0, is_primary: false, ...m, id: uuid() } as Meter);
      save();
    },
    async saveSetting(key, value) { requireAdmin(); db.config.settings[key] = value; save(); },

    async listSessions(from, to) { return delay(db.sessions.filter((s) => s.farm_date >= from && s.farm_date <= to)); },
    async openSession() { return delay(db.sessions.find((s) => s.status === 'in_progress' && s.operator_id === db.currentUser) ?? null); },
    async lastClosing(meterId) {
      const s = db.sessions.filter((x) => x.meter_id === meterId && x.status === 'completed').sort((a, b) => (b.closing_reading ?? 0) - (a.closing_reading ?? 0))[0];
      return s ? { reading: s.closing_reading!, date: s.farm_date } : null;
    },
    async submitSession(p) {
      if (!me()) throw new Error('Not signed in');
      let s = db.sessions.find((x) => x.id === p.id);
      if (s && s.status !== 'in_progress' && !isAdmin()) return;
      if (!s) {
        const prev = await api.lastClosing(p.meter_id!);
        if (prev && p.opening_reading! < prev.reading && !isAdmin()) throw new PermanentError(`Opening reading ${p.opening_reading} is lower than the previous closing reading ${prev.reading} on this meter.`);
        const instr = instructionOn(db.instructions, p.farm_date!);
        s = { id: p.id, farm_date: p.farm_date!, meter_id: p.meter_id!, instruction_id: p.instruction_id, started_at: p.started_at ?? null, ended_at: null,
          opening_reading: p.opening_reading!, closing_reading: null, opening_photo_path: p.opening_photo_path, opening_matches_previous: p.opening_matches_previous,
          blocks_simultaneous: p.blocks_simultaneous ?? 2, interruption_minutes: 0, comments: p.comments, status: 'in_progress', source: 'app', confidence: 'confirmed',
          target_litres_per_tree: instr?.target_litres_per_tree ?? targetOn(db.config.targets, p.farm_date!)?.litres_per_tree ?? null, operator_id: db.currentUser, device_id: p.device_id, blocks: [] };
        db.sessions.push(s); audit('irrigation_sessions', s.id, 'INSERT', null, { opening_reading: s.opening_reading }, null);
      }
      for (const b of p.blocks ?? []) {
        const ver = blockOn(db.config.blocks, b.block_code, s.farm_date);
        const ex = s.blocks.find((x) => x.block_code === b.block_code);
        if (ex) Object.assign(ex, { planned_minutes: b.planned_minutes ?? ex.planned_minutes, actual_minutes: b.actual_minutes ?? null, completed: !!b.completed });
        else s.blocks.push({ block_code: b.block_code, planned_minutes: b.planned_minutes ?? null, actual_minutes: b.actual_minutes ?? null, completed: !!b.completed, trees_snapshot: ver?.trees, hectares_snapshot: ver?.hectares });
      }
      if (p.closing_reading !== undefined) {
        if (p.closing_reading < s.opening_reading) throw new PermanentError('Closing reading is lower than opening reading');
        Object.assign(s, { closing_reading: p.closing_reading, closing_photo_path: p.closing_photo_path ?? s.closing_photo_path, ended_at: p.ended_at ?? new Date().toISOString(),
          interruption_minutes: p.interruption_minutes ?? 0, blocks_simultaneous: p.blocks_simultaneous ?? s.blocks_simultaneous, comments: p.comments ?? s.comments, status: 'completed' });
        audit('irrigation_sessions', s.id, 'UPDATE', null, { closing_reading: s.closing_reading, status: 'completed' }, null);
      }
      save();
    },
    async submitReport(p) {
      const ex = db.reports.find((r) => r.farm_date === p.farm_date);
      if (ex && (ex.status === 'approved' || ex.status === 'void')) return;
      const row: DailyReport = { id: ex?.id ?? p.id, farm_date: p.farm_date, status: 'submitted', no_irrigation: !!p.no_irrigation, no_irrigation_reason: (p.no_irrigation_reason as any) ?? null,
        no_irrigation_note: p.no_irrigation_note ?? null, comments: p.comments ?? null, submitted_by: db.currentUser, submitted_at: p.submitted_at ?? new Date().toISOString(), source: 'app' };
      if (ex) Object.assign(ex, row); else db.reports.push(row);
      save();
    },
    async listReports(from, to) { return delay(db.reports.filter((r) => r.farm_date >= from && r.farm_date <= to)); },
    async approveReport(d) { requireAdmin(); const r = db.reports.find((x) => x.farm_date === d); if (r) { r.status = 'approved'; r.approved_by = db.currentUser; r.approved_at = new Date().toISOString(); } save(); },

    async listRainfall(from, to) { return delay(db.rainfall.filter((r) => r.farm_date >= from && r.farm_date <= to)); },
    async addRainfall(r) {
      if (db.rainfall.some((x) => x.id === r.id)) return;
      if (db.rainfall.some((x) => !x.void && x.farm_date === r.farm_date && (x.gauge_id ?? 0) === (r.gauge_id ?? 0))) throw new PermanentError('Rainfall for this day and gauge was already recorded. Ask management to correct it if needed.');
      db.rainfall.push({ ...r, source: 'app', void: false, recorded_by: db.currentUser }); save();
    },
    async listProblems(openOnly) { return delay(db.problems.filter((p) => !openOnly || p.status !== 'resolved').sort((a, b) => b.reported_at.localeCompare(a.reported_at))); },
    async addProblem(p) { if (db.problems.some((x) => x.id === p.id)) return; db.problems.push({ ...p, status: 'reported', reported_at: p.reported_at ?? new Date().toISOString(), reported_by: db.currentUser }); save(); },
    async updateProblem(id, changes) { requireAdmin(); const p = db.problems.find((x) => x.id === id)!; audit('problems', id, 'UPDATE', { status: p.status }, changes, null); Object.assign(p, changes, changes.status === 'resolved' ? { resolved_at: new Date().toISOString() } : {}); save(); },

    async listInstructions(fromDate) { return delay(db.instructions.filter((i) => !fromDate || i.valid_to >= fromDate).sort((a, b) => b.valid_from.localeCompare(a.valid_from))); },
    async saveInstruction(i) { requireAdmin(); const ex = db.instructions.find((x) => x.id === i.id); if (ex) Object.assign(ex, i); else db.instructions.push({ ...i, created_at: new Date().toISOString() }); save(); },
    async listAcks() { return delay(db.acks); },
    async ackInstruction(id, completed, note) {
      let a = db.acks.find((x) => x.instruction_id === id && x.user_id === db.currentUser);
      if (!a) { a = { instruction_id: id, user_id: db.currentUser!, received_at: new Date().toISOString(), completed_at: null, completion_note: null }; db.acks.push(a); }
      if (completed) { a.completed_at = new Date().toISOString(); a.completion_note = note ?? null; }
      save();
    },

    async uploadPhoto(path, blob) {
      if (db.photos[path]) return;
      // store a small thumbnail only (browser storage is limited)
      db.photos[path] = await thumbnail(blob); save();
    },
    async photoUrl(path) { return db.photos[path] ?? null; },

    async alerts() {
      requireAdmin();
      const out = [] as any[];
      for (const p of db.problems.filter((x) => x.status !== 'resolved'))
        out.push({ code: 'open_problem', severity: p.severity >= 3 ? 'red' : 'orange', farm_date: p.farm_date, message: `${p.category.replace(/_/g, ' ')}${p.block_code ? ' – block ' + p.block_code : ''}${p.description ? ': ' + p.description : ''}`, ref_id: p.id });
      for (const s of db.sessions.filter((x) => x.status === 'completed' && x.source === 'app' && (!x.opening_photo_path || !x.closing_photo_path)))
        out.push({ code: 'missing_photo', severity: 'orange', farm_date: s.farm_date, message: 'Meter photo missing', ref_id: s.id });
      const today = saDate();
      for (const i of db.instructions.filter((x) => !x.cancelled && x.valid_from <= today && !db.acks.some((a) => a.instruction_id === x.id)))
        out.push({ code: 'instruction_not_received', severity: 'orange', farm_date: i.valid_from, message: `Instruction "${i.title}" not yet acknowledged`, ref_id: i.id });
      return out;
    },
    async applyCorrection(table, id, changes, reason) {
      requireAdmin(); if (!reason.trim()) throw new PermanentError('A reason is required for every correction');
      const coll: any[] = table === 'irrigation_sessions' ? db.sessions : table === 'rainfall' ? db.rainfall : table === 'daily_reports' ? db.reports : db.problems;
      const row = coll.find((x) => x.id === id); if (!row) throw new PermanentError('Record not found');
      const old: any = {}; for (const k of Object.keys(changes)) old[k] = row[k];
      Object.assign(row, changes); audit(table, id, 'CORRECTION', old, changes, reason); save();
    },
    async correctSessionBlock(sid, code, planned, actual, completed, reason) {
      requireAdmin(); const s = db.sessions.find((x) => x.id === sid)!;
      const b = s.blocks.find((x) => x.block_code === code);
      audit('session_blocks', `${sid}:${code}`, 'CORRECTION', b ? { ...b } : null, { planned_minutes: planned, actual_minutes: actual, completed }, reason);
      if (b) Object.assign(b, { planned_minutes: planned, actual_minutes: actual, completed });
      else { const v = blockOn(db.config.blocks, code, s.farm_date); s.blocks.push({ block_code: code, planned_minutes: planned, actual_minutes: actual, completed, trees_snapshot: v?.trees, hectares_snapshot: v?.hectares }); }
      save();
    },
    async createAdminSession(s) {
      requireAdmin();
      s.blocks = s.blocks.map((b) => { const v = blockOn(db.config.blocks, b.block_code, s.farm_date); return { ...b, trees_snapshot: v?.trees, hectares_snapshot: v?.hectares }; });
      s.target_litres_per_tree ??= targetOn(db.config.targets, s.farm_date)?.litres_per_tree ?? null;
      db.sessions.push({ ...s, source: 'manual_admin' }); audit('irrigation_sessions', s.id, 'INSERT', null, { opening_reading: s.opening_reading, closing_reading: s.closing_reading }, 'Entered by management'); save();
    },
    async listAudit() { return delay(db.audit); },
    async listProfiles() { return delay(db.profiles.map(({ password: _p, ...r }) => r)); },
    async updateProfile(id, changes) { requireAdmin(); Object.assign(db.profiles.find((x) => x.id === id)!, changes); save(); },
    async createUser(email, password, full_name, role) { requireAdmin(); db.profiles.push({ id: uuid(), email, password, full_name, role, active: true }); save(); },
    async deviceStatuses() { return delay(db.devices); },
    async heartbeat(s) { const ex = db.devices.find((d) => d.device_id === s.device_id); const row = { ...s, user_id: db.currentUser, last_sync_at: new Date().toISOString() }; if (ex) Object.assign(ex, row); else db.devices.push(row); save(); },

    async createImportBatch(_name, messages) {
      requireAdmin(); const id = uuid();
      db.messages.push(...messages.map((m) => ({ ...m, id: uuid(), batch_id: id, attachment_path: null })));
      save(); return id;
    },
    async listImportMessages(batchId) { return delay(db.messages.filter((m) => m.batch_id === batchId)); },
    async setMessageAttachmentPath(id, path) { const m = db.messages.find((x) => x.id === id); if (m) m.attachment_path = path; save(); },
    async addCandidates(batchId, c) { requireAdmin(); db.candidates.push(...c.map((x) => ({ ...x, id: uuid(), batch_id: batchId, status: 'pending' as const, review_note: null }))); save(); },
    async listCandidates() { return delay(db.candidates); },
    async updateCandidate(id, changes) { requireAdmin(); Object.assign(db.candidates.find((x) => x.id === id)!, changes); save(); },
    async approveCandidate(id, note) {
      requireAdmin();
      const c = db.candidates.find((x) => x.id === id)!;
      if (c.status !== 'pending') throw new PermanentError('Candidate already ' + c.status);
      if (!c.farm_date) throw new PermanentError('Date must be confirmed before import');
      if (c.kind === 'irrigation') {
        if (c.opening_reading == null || c.closing_reading == null) throw new PermanentError('Opening and closing readings are both required — missing readings are never invented');
        if (c.closing_reading < c.opening_reading) throw new PermanentError('Closing reading is lower than opening reading');
        const hit = db.sessions.find((s) => s.status === 'completed' && s.opening_reading < c.closing_reading! && (s.closing_reading ?? 0) > c.opening_reading!);
        if (hit) throw new PermanentError(`Meter range overlaps an existing record on ${hit.farm_date} (possible duplicate)`);
        const codes = c.block_codes?.length ? c.block_codes : (c.blocks_count == null || c.blocks_count >= 12) ? db.config.blocks.filter((b) => !b.effective_to).map((b) => b.block_code) : null;
        if (!codes) throw new PermanentError('Blocks irrigated must be specified when not all blocks were irrigated');
        const sid = uuid();
        await api.createAdminSession({ id: sid, farm_date: c.farm_date, meter_id: db.config.meters.find((m) => m.is_primary)!.id, started_at: null, ended_at: null,
          opening_reading: c.opening_reading, closing_reading: c.closing_reading, opening_photo_path: c.photo_paths[0], closing_photo_path: c.photo_paths[1],
          blocks_simultaneous: 2, interruption_minutes: 0, status: 'completed', source: 'whatsapp_import', confidence: c.confidence, source_ref: c.source_ref, comments: note,
          blocks: codes.map((b) => ({ block_code: b, planned_minutes: c.minutes_per_block, actual_minutes: c.minutes_per_block, completed: true })) });
        db.sessions[db.sessions.length - 1].source = 'whatsapp_import';
        c.imported_record_id = sid;
      } else if (c.kind === 'rainfall') {
        if (c.rainfall_mm == null) throw new PermanentError('Rainfall amount missing');
        db.rainfall.push({ id: uuid(), farm_date: c.farm_date, gauge_id: null, mm: c.rainfall_mm, comments: note, photo_path: null, source: 'whatsapp_import', void: false, source_ref: c.source_ref });
      } else throw new PermanentError('Only irrigation and rainfall candidates create records');
      c.status = 'approved'; c.review_note = note; save();
    },
    async readMeterPhoto() { return { reading: null, confidence: 'none', notes: 'Photo reading needs the Supabase "read-meter" function and an Anthropic API key (not available in demo mode).' }; },
    async listMeterReadings(meterId) { return delay(db.meterReadings.filter((r) => !meterId || r.meter_id === meterId)); },
    async addMeterReading(r) { db.meterReadings.push(r); save(); },
    async exportAll() {
      return delay({
        farm: [db.config.farm], blocks: db.config.blocks, irrigation_targets: db.config.targets, meters: db.config.meters,
        irrigation_sessions: db.sessions.map(({ blocks: _b, ...s }) => s),
        session_blocks: db.sessions.flatMap((s) => s.blocks.map((b) => ({ session_id: s.id, ...b }))),
        daily_reports: db.reports, rainfall: db.rainfall, problems: db.problems, instructions: db.instructions,
        instruction_acks: db.acks, audit_log: db.audit, import_candidates: db.candidates, meter_readings: db.meterReadings,
      });
    },
  };
  return api;
}

async function thumbnail(blob: Blob): Promise<string> {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = bmp.width * scale; c.height = bmp.height * scale;
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  } catch { return ''; }
}

export function resetDemo() { localStorage.removeItem(KEY); }
