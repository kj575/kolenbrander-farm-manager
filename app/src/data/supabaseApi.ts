import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Api } from './api';
import { PermanentError } from './api';
import type { Session } from './types';

const BUCKET = 'farm-photos';

function check<T>(res: { data: T; error: any; status?: number }): T {
  if (res.error) {
    const e = res.error; const code: string = e.code ?? ''; const status = res.status ?? 0; const msg = e.message || String(e);
    // Validation / permission errors never succeed on retry → park them for review instead of retrying forever.
    if (/^(P0001|23\d{3}|22\d{3}|42501|42883|PGRST\d+)$/.test(code) || (status >= 400 && status < 500 && ![401, 408, 429].includes(status)))
      throw new PermanentError(msg);
    throw new Error(msg);
  }
  return res.data;
}
const num = <T extends Record<string, any>>(rows: T[] | null, fields: string[]) =>
  (rows ?? []).map((r) => { const o: any = { ...r }; for (const f of fields) if (o[f] !== null && o[f] !== undefined) o[f] = Number(o[f]); return o as T; });

export function createSupabaseApi(url: string, anonKey: string): Api {
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: {
      persistSession: true, autoRefreshToken: true, storageKey: 'fm360-auth',
      // Use a plain in-page lock instead of the browser's navigator.locks, which can hang on iOS
      // (backgrounded tabs / home-screen apps) and leave the app stuck on "Loading…".
      lock: async (_name: string, _timeout: number, fn: () => Promise<any>) => await fn(),
    },
  });
  let farm = localStorage.getItem('fm360-farm') ?? '';
  const F = () => { if (!farm) throw new Error('No farm selected'); return farm; };
  const uid = async () => (await sb.auth.getSession()).data.session?.user.id ?? null;
  /** Farm-scoped query builder: every read is filtered to the current farm (RLS enforces it again on the server). */
  const from = (t: string) => ({
    select: (cols = '*') => sb.from(t).select(cols).eq('farm_id', F()),
    insert: (rows: any) => sb.from(t).insert(Array.isArray(rows) ? rows.map((r) => ({ ...r, farm_id: F() })) : { ...rows, farm_id: F() }),
    upsert: (rows: any, opts?: any) => sb.from(t).upsert(Array.isArray(rows) ? rows.map((r) => ({ ...r, farm_id: F() })) : { ...rows, farm_id: F() }, opts),
    update: (vals: any) => sb.from(t).update(vals).eq('farm_id', F()),
  });
  const all = async (t: string, build?: (q: any) => any) => {
    const out: any[] = [];
    for (let i = 0; ; i += 1000) {
      let q = from(t).select('*'); if (build) q = build(q);
      const rows = check(await q.range(i, i + 999)) as any[]; out.push(...rows); if (rows.length < 1000) break;
    }
    return out;
  };

  const withBlocks = async (rows: any[]): Promise<Session[]> => {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id); const blocks: any[] = [];
    for (let i = 0; i < ids.length; i += 200) blocks.push(...((check(await from('session_blocks').select().in('session_id', ids.slice(i, i + 200))) as any[]) ?? []));
    return rows.map((r) => ({ ...r, opening_reading: Number(r.opening_reading), closing_reading: r.closing_reading === null ? null : Number(r.closing_reading),
      target_litres_per_tree: r.target_litres_per_tree === null ? null : Number(r.target_litres_per_tree),
      blocks: blocks.filter((b) => b.session_id === r.id).map((b) => ({ ...b, hectares_snapshot: b.hectares_snapshot === null ? null : Number(b.hectares_snapshot) })) }));
  };

  const api: Api = {
    mode: 'supabase',
    // ---------------- farms ----------------
    async myFarms() {
      const me = await uid(); if (!me) return [];
      const res = await sb.from('farm_members').select('role, can_view_pay, active, farm:farms(*)').eq('user_id', me).eq('active', true);
      if (res.error) { const c = localStorage.getItem('fm360-farms'); return c ? JSON.parse(c) : []; }
      const out = (res.data as any[]).filter((m) => m.farm?.active).map((m) => ({ farm: m.farm, role: m.role, can_view_pay: m.can_view_pay }));
      localStorage.setItem('fm360-farms', JSON.stringify(out));
      return out;
    },
    setFarm(id) { farm = id; localStorage.setItem('fm360-farm', id); },
    farmId: () => farm,
    async createFarm(name, crop, location) { return check(await sb.rpc('create_farm', { p_name: name, p_crop_code: crop, p_location: location })) as string; },
    async listMembers() {
      const rows = check(await from('farm_members').select('*, profile:profiles(full_name)')) as any[];
      return rows.map((r) => ({ ...r, full_name: r.profile?.full_name }));
    },
    async updateMember(userId, changes) { const { full_name: _f, email: _e, ...c } = changes as any; check(await from('farm_members').update(c).eq('user_id', userId)); },

    // ---------------- auth ----------------
    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password' : error.message);
    },
    async signOut() { await sb.auth.signOut(); },
    async currentProfile() {
      const { data } = await sb.auth.getSession(); const user = data.session?.user; if (!user) return null;
      const res = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
      if (res.error) { const c = localStorage.getItem('fm360-profile'); return c ? JSON.parse(c) : null; }
      const p = res.data ? { id: res.data.id, full_name: res.data.full_name, role: 'viewer' as const, active: true, email: user.email } : null;
      if (p) localStorage.setItem('fm360-profile', JSON.stringify(p));
      return p;
    },
    onAuthChange(cb) {
      // Never call other Supabase methods inside the auth callback itself (supabase-js holds a lock
      // there and calls like getSession() would wait forever). Defer until the callback has returned.
      const { data } = sb.auth.onAuthStateChange(() => { setTimeout(cb, 0); });
      return () => data.subscription.unsubscribe();
    },

    // ---------------- configuration ----------------
    async getConfig() {
      const [f, orchards, varieties, blocks, targets, meters, gauges, settings] = await Promise.all([
        sb.from('farms').select('*').eq('id', F()).maybeSingle(), from('orchards').select(), from('varieties').select().order('id'),
        from('blocks').select().order('sort_order'), from('irrigation_targets').select().order('effective_from'), from('meters').select().order('installed_on'),
        from('rain_gauges').select().order('id'), from('app_settings').select()]);
      const fr: any = check(f); const o: any = (check(orchards) as any[])[0];
      const crops = check(await sb.from('crops').select('*')) as any[];
      return {
        farm: { ...fr, orchard_id: o?.id ?? null, crop: crops.find((c) => c.id === (o?.crop_id ?? fr.primary_crop_id))?.name ?? null, year_planted: o?.year_planted ?? fr.year_established,
          tree_spacing: o?.tree_spacing ?? null, irrigation_system: o?.irrigation_system ?? null },
        varieties: check(varieties) as any, blocks: num(check(blocks) as any[], ['hectares', 'design_flow_lph', 'design_pressure_m']),
        targets: num(check(targets) as any[], ['litres_per_tree', 'green_min_pct', 'green_max_pct', 'orange_min_pct', 'red_above_pct', 'daily_limit_litres']),
        meters: num(check(meters) as any[], ['initial_reading']), gauges: check(gauges) as any,
        settings: Object.fromEntries((check(settings) as any[]).map((s) => [s.key, s.value])),
      };
    },
    async saveFarm(f) {
      const { orchard_id, crop: _c, year_planted, tree_spacing, irrigation_system, id: _i, timezone: _t, ...farmCols } = f as any;
      check(await sb.from('farms').update(farmCols).eq('id', F()));
      if (orchard_id) check(await from('orchards').update({ year_planted, tree_spacing, irrigation_system }).eq('id', orchard_id));
    },
    async saveBlockVersion(b, closePreviousOn) {
      if (b.id) { check(await from('blocks').update({ name: b.name, notes: b.notes, sort_order: b.sort_order, variety_id: b.variety_id }).eq('id', b.id)); return; }
      if (closePreviousOn) check(await from('blocks').update({ effective_to: closePreviousOn }).eq('block_code', b.block_code).is('effective_to', null));
      const { id: _x, ...rest } = b as any; check(await from('blocks').insert(rest));
    },
    async addTarget(t) { check(await from('irrigation_targets').insert({ ...t, created_by: await uid() })); },
    async saveMeter(m) { if (m.id) check(await from('meters').update(m).eq('id', m.id)); else check(await from('meters').insert(m)); },
    async saveSetting(key, value) { check(await from('app_settings').upsert({ key, value, updated_by: await uid(), updated_at: new Date().toISOString() })); },

    // ---------------- irrigation ----------------
    async listSessions(a, b) { return withBlocks(check(await from('irrigation_sessions').select().gte('farm_date', a).lte('farm_date', b).order('farm_date').order('opening_reading')) as any[]); },
    async openSession() {
      const rows = check(await from('irrigation_sessions').select().eq('status', 'in_progress').eq('operator_id', await uid()).order('created_at', { ascending: false }).limit(1)) as any[];
      return (await withBlocks(rows))[0] ?? null;
    },
    async lastClosing(meterId) {
      const rows = check(await from('irrigation_sessions').select('closing_reading, farm_date').eq('meter_id', meterId).eq('status', 'completed').order('closing_reading', { ascending: false }).limit(1)) as any[];
      return rows[0] ? { reading: Number(rows[0].closing_reading), date: rows[0].farm_date } : null;
    },
    async submitSession(p) { check(await sb.rpc('submit_session', { p: { ...p, farm_id: p.farm_id ?? farm } })); },
    async submitReport(p) { check(await sb.rpc('submit_daily_report', { p: { ...p, farm_id: p.farm_id ?? farm } })); },
    async listReports(a, b) { return check(await from('daily_reports').select().gte('farm_date', a).lte('farm_date', b)) as any; },
    async approveReport(d) { check(await from('daily_reports').update({ status: 'approved', approved_by: await uid(), approved_at: new Date().toISOString() }).eq('farm_date', d)); },
    async listRainfall(a, b) { return num(check(await from('rainfall').select().gte('farm_date', a).lte('farm_date', b).order('farm_date')) as any[], ['mm']); },
    async addRainfall(r: any) {
      const row = { ...r, farm_id: r.farm_id ?? F(), recorded_by: await uid() };
      const { error, status } = await sb.from('rainfall').insert(row);
      if (error?.code === '23505') {
        if ((await sb.from('rainfall').select('id').eq('id', r.id).maybeSingle()).data) return;
        throw new PermanentError('Rainfall for this day and gauge was already recorded. Ask management to correct it if needed.');
      }
      check({ data: null, error, status });
    },
    async listProblems(openOnly) { let q = from('problems').select().order('reported_at', { ascending: false }); if (openOnly) q = q.neq('status', 'resolved'); return check(await q) as any; },
    async addProblem(p: any) {
      const { error, status } = await sb.from('problems').insert({ ...p, farm_id: p.farm_id ?? F(), reported_by: await uid(), status: 'reported' });
      if (error?.code === '23505') return; check({ data: null, error, status });
    },
    async updateProblem(id, ch) { check(await from('problems').update({ ...ch, ...(ch.status === 'resolved' ? { resolved_at: new Date().toISOString() } : {}) }).eq('id', id)); },
    async listInstructions(fromDate) { let q = from('instructions').select().order('valid_from', { ascending: false }); if (fromDate) q = q.gte('valid_to', fromDate); return num(check(await q) as any[], ['target_litres_per_tree']); },
    async saveInstruction(i) { check(await from('instructions').upsert({ ...i, created_by: await uid() })); },
    async listAcks() { return check(await from('instruction_acks').select()) as any; },
    async ackInstruction(instructionId, completed, note) {
      const me = await uid();
      const ex = check(await from('instruction_acks').select().eq('instruction_id', instructionId).eq('user_id', me).maybeSingle());
      if (!ex) check(await from('instruction_acks').insert({ instruction_id: instructionId, user_id: me }));
      if (completed) check(await from('instruction_acks').update({ completed_at: new Date().toISOString(), completion_note: note ?? null }).eq('instruction_id', instructionId).eq('user_id', me));
    },

    // ---------------- photos ----------------
    async uploadPhoto(path, blob) {
      const { error } = await sb.storage.from(BUCKET).upload(path, blob, { upsert: false, contentType: blob.type || 'image/jpeg' });
      if (error && !/exists|duplicate/i.test(error.message)) {
        if (/row-level security|unauthori[sz]ed|403/i.test(error.message)) throw new PermanentError(error.message);
        throw new Error(error.message);
      }
    },
    async photoUrl(path) { const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600); return data?.signedUrl ?? null; },

    // ---------------- management ----------------
    async alerts(days = 14) { return check(await sb.rpc('current_alerts', { p_farm: F(), p_days: days })) as any; },
    async applyCorrection(t, id, ch, reason) { check(await sb.rpc('apply_correction', { p_table: t, p_id: id, p_changes: ch, p_reason: reason })); },
    async correctSessionBlock(s, b, pl, ac, co, reason) { check(await sb.rpc('correct_session_block', { p_session: s, p_block: b, p_planned: pl, p_actual: ac, p_completed: co, p_reason: reason })); },
    async createAdminSession(s) {
      const { blocks, ...row } = s;
      check(await from('irrigation_sessions').insert({ ...row, source: row.source ?? 'manual_admin' }));
      if (blocks.length) check(await from('session_blocks').insert(blocks.map((b) => ({ block_code: b.block_code, planned_minutes: b.planned_minutes, actual_minutes: b.actual_minutes, completed: b.completed, session_id: s.id }))));
    },
    async listAudit(limit = 300) { return check(await from('audit_log').select().order('id', { ascending: false }).limit(limit)) as any; },
    async listProfiles() {
      const rows = check(await from('farm_members').select('*, profile:profiles(id, full_name)')) as any[];
      return rows.map((r) => ({ id: r.user_id, full_name: r.profile?.full_name ?? '—', role: r.role === 'supervisor' ? 'operator' : r.role === 'viewer' ? 'viewer' : 'admin', active: r.active }));
    },
    async updateProfile(id, ch) { if (ch.full_name) check(await sb.from('profiles').update({ full_name: ch.full_name }).eq('id', id)); },
    async createUser(email, password, full_name, role, can_view_pay) {
      const { data, error } = await sb.functions.invoke('admin-users', { body: { email, password, full_name, role, can_view_pay, farm_id: F() } });
      if (error) throw new Error(error.message); if (data?.error) throw new Error(data.error);
    },
    async deviceStatuses() { return check(await from('device_sync_status').select()) as any; },
    async heartbeat(s) { const me = await uid(); if (!me || !farm) return; check(await from('device_sync_status').upsert({ ...s, user_id: me, last_sync_at: new Date().toISOString() })); },

    // ---------------- import ----------------
    async createImportBatch(name, messages) {
      const b = check(await from('import_batches').insert({ source_name: name, message_count: messages.length, created_by: await uid() }).select('id').single()) as any;
      for (let i = 0; i < messages.length; i += 500) check(await from('import_messages').insert(messages.slice(i, i + 500).map((m) => ({ ...m, batch_id: b.id }))));
      return b.id;
    },
    async listImportMessages(batchId) { return all('import_messages', (q) => q.eq('batch_id', batchId).order('line_no')); },
    async setMessageAttachmentPath(id, path) { check(await from('import_messages').update({ attachment_path: path }).eq('id', id)); },
    async addCandidates(batchId, c) { if (c.length) check(await from('import_candidates').insert(c.map((x) => ({ ...x, batch_id: batchId })))); },
    async listCandidates() { return num(check(await from('import_candidates').select().order('farm_date', { nullsFirst: true })) as any[], ['opening_reading', 'closing_reading', 'rainfall_mm']); },
    async updateCandidate(id, ch) { check(await from('import_candidates').update({ ...ch, ...(ch.status && ch.status !== 'pending' ? { reviewed_by: await uid(), reviewed_at: new Date().toISOString() } : {}) }).eq('id', id)); },
    async approveCandidate(id, note) { check(await sb.rpc('approve_import_candidate', { p_id: id, p_note: note || null })); },
    async readMeterPhoto(path) { const { data, error } = await sb.functions.invoke('read-meter', { body: { path } }); if (error) throw new Error(error.message); return data; },
    async listMeterReadings(meterId) { let q = from('meter_readings').select().order('read_at', { ascending: false }).limit(500); if (meterId) q = q.eq('meter_id', meterId); return num(check(await q) as any[], ['reading', 'pump_hours']); },
    async addMeterReading(r) { check(await from('meter_readings').insert({ ...r, recorded_by: await uid() })); },
    async exportAll() {
      const tables = ['varieties', 'orchards', 'blocks', 'irrigation_targets', 'meters', 'rain_gauges', 'app_settings', 'farm_members', 'instructions', 'instruction_acks', 'irrigation_fields', 'irrigation_program_weeks', 'auger_checks', 'irrigation_decisions', 'spray_programs', 'spray_steps', 'spray_step_products', 'spray_applications', 'farm_program_items', 'farm_program_products', 'farm_program_done',
        'irrigation_sessions', 'session_blocks', 'daily_reports', 'rainfall', 'problems', 'audit_log', 'import_batches', 'import_candidates', 'import_messages',
        'meter_readings', 'employees', 'employee_terms', 'attendance_sessions', 'attendance_exceptions', 'attendance_corrections', 'activities', 'work_locations', 'task_allocations',
        'leave_requests', 'leave_adjustments', 'payroll_items', 'payroll_runs', 'payroll_lines'];
      const out: Record<string, unknown[]> = { farm: [check(await sb.from('farms').select('*').eq('id', F()).single())] };
      for (const t of tables) { try { out[t] = await all(t); } catch { out[t] = []; } }   // tables the user may not read are skipped
      return out;
    },

    // ---------------- HR, attendance & payroll ----------------
    async listEmployees() { return num(check(await from('employees').select().order('employee_no')) as any[], ['normal_hours_per_day']); },
    async setEmployeePhoto(id, path) { check(await from('employees').update({ photo_path: path }).eq('id', id)); },
    async saveEmployee(e) {
      const { farm_id: _f, ...row } = e as any;
      if (row.default_location_id == null) delete row.default_location_id;   // columns added by database update 4
      if (row.default_activity_id == null) delete row.default_activity_id;
      const exists = check(await from('employees').select('id').eq('id', e.id).maybeSingle());
      check(exists ? await from('employees').update(row).eq('id', e.id) : await from('employees').insert(row));
    },
    async getConfidential(id) { return ((check(await sb.rpc('get_employee_confidential', { p_employee: id, p_purpose: 'view employee record' })) as any[]) ?? [])[0] ?? null; },
    async saveConfidential(c) { check(await from('employee_confidential').upsert(c, { onConflict: 'employee_id' })); },
    async listTerms() { return num(check(await from('employee_terms').select().order('effective_from')) as any[], ['hourly_rate', 'daily_rate', 'monthly_salary', 'ordinary_hours_per_week', 'annual_leave_days']); },
    async addTerms(t) {   // one set of terms per start date: saving the same date again corrects it (audited)
      const { id: _id, ...row } = t as any;
      check(await from('employee_terms').upsert({ ...row, created_by: await uid() }, { onConflict: 'employee_id,effective_from' }));
    },
    async listAttendance(a, b) { return all('attendance_sessions', (q) => q.gte('work_date', a).lte('work_date', b).order('clock_in_at')); },
    async submitAttendance(p) { check(await sb.rpc('submit_attendance', { p: { ...p, farm_id: p.farm_id ?? farm } })); },
    async correctAttendance(s, e, ch, reason) { check(await sb.rpc('correct_attendance', { p_session: s, p_employee: e, p_changes: ch, p_reason: reason })); },
    async listCorrections() { return check(await from('attendance_corrections').select().order('requested_at', { ascending: false }).limit(300)) as any; },
    async requestCorrection(c) {
      const { error, status } = await sb.from('attendance_corrections').insert({ ...c, farm_id: (c as any).farm_id ?? F(), requested_by: await uid() });
      if (error?.code === '23505') return; check({ data: null, error, status });
    },
    async decideCorrection(id, ok, note) { check(await sb.rpc('decide_attendance_correction', { p_id: id, p_approve: ok, p_note: note || null })); },
    async listExceptions(a, b) { return check(await from('attendance_exceptions').select().gte('work_date', a).lte('work_date', b)) as any; },
    async addException(x: any) {
      const { error, status } = await sb.from('attendance_exceptions').insert({ ...x, farm_id: x.farm_id ?? F(), recorded_by: await uid(), status: 'pending' });
      if (error?.code === '23505' && (await sb.from('attendance_exceptions').select('id').eq('id', x.id).maybeSingle()).data) return;
      check({ data: null, error, status });
    },
    async decideException(id, ok) { check(await sb.rpc('decide_exception', { p_id: id, p_approve: ok })); },
    async listActivities() { return check(await from('activities').select().order('id')) as any; },
    async saveActivity(a) { if (a.id) check(await from('activities').update({ name: a.name, active: a.active, category: a.category }).eq('id', a.id)); else check(await from('activities').insert({ code: a.code, name: a.name, category: a.category ?? 'crop' })); },
    async listLocations() {
      // Before database update 4 is installed the table doesn't exist yet: carry on without work places.
      const res = await from('work_locations').select().order('sort_order').order('id');
      if (res.error && /work_locations|does not exist|schema cache/i.test(res.error.message)) return [];
      return check(res) as any;
    },
    async saveLocation(l) {
      const { id, ...row } = l as any;
      if (id) check(await from('work_locations').update(row).eq('id', id)); else check(await from('work_locations').insert(row));
    },
    async listAllocations(a, b) { return num(check(await from('task_allocations').select().gte('work_date', a).lte('work_date', b)) as any[], ['hours']); },
    async addAllocation(a: any) {
      const row: any = { ...a, farm_id: a.farm_id ?? F(), captured_by: await uid() };
      if (row.location_id == null) delete row.location_id;   // works before and after database update 4
      const { error, status } = await sb.from('task_allocations').insert(row);
      if (error?.code === '23505') return; check({ data: null, error, status });
    },
    async listLeave() { return num(check(await from('leave_requests').select().order('start_date', { ascending: false })) as any[], ['days']); },
    async addLeave(l) { check(await from('leave_requests').insert({ ...l, requested_by: await uid(), status: 'pending' })); },
    async decideLeave(id, ok) { check(await sb.rpc('decide_leave', { p_id: id, p_approve: ok })); },
    async listLeaveAdjustments() { return num(check(await from('leave_adjustments').select()) as any[], ['days']); },
    async addLeaveAdjustment(a) { check(await from('leave_adjustments').insert({ ...a, created_by: await uid() })); },
    async listItems() { return num(check(await from('payroll_items').select().order('item_date', { ascending: false })) as any[], ['amount']); },
    async addItem(i) { check(await from('payroll_items').insert({ ...i, created_by: await uid() })); },
    async listStatutoryRules() { return check(await sb.from('statutory_rules').select('*').eq('country', 'ZA').order('effective_from')) as any; },
    async listHolidays() {
      const rows = check(await sb.from('public_holidays').select('holiday, name').or(`farm_id.is.null,farm_id.eq.${F()}`)) as any[];
      return rows.map((r) => ({ date: r.holiday, name: r.name }));
    },
    async listPayrollRuns() { return check(await from('payroll_runs').select().order('period_end', { ascending: false })) as any; },
    async listPayrollLines(runId) { let q = from('payroll_lines').select(); if (runId) q = q.eq('run_id', runId); return num(check(await q) as any[], ['gross', 'total_deductions', 'net', 'employer_cost']); },
    async savePayrollRun(p) { return check(await sb.rpc('save_payroll_run', { p: { ...p, farm_id: F() } })) as string; },
    async setPayrollStatus(id, st, ref, proof) { check(await sb.rpc('set_payroll_status', { p_run: id, p_status: st, p_reference: ref ?? null, p_proof_path: proof ?? null })); },
    async bankDetails(purpose) { return check(await sb.rpc('get_farm_bank_details', { p_farm: F(), p_purpose: purpose })) as any; },
    async listFields() {
      try { return num(check(await from('irrigation_fields').select().order('sort_order')) as any[], ['hectares', 'emitter_lph', 'emitters_per_tree', 'reservoir_l_per_tree']) as any; }
      catch { return []; }   // migration 5 not run yet
    },
    async listProgram(a, b) {
      try { return num(await all('irrigation_program_weeks', (q) => q.gte('week_start', a).lte('week_start', b).order('week_start')), ['litres_excl_rain', 'litres_incl_rain']); }
      catch { return []; }   // migration 5 not run yet
    },
    async saveProgramWeeks(rows) { check(await from('irrigation_program_weeks').upsert(rows.map(({ ...r }: any) => { delete r.id; return r; }), { onConflict: 'farm_id,field_code,week_start' })); },
    async listAugerChecks(a, b) { try { return check(await from('auger_checks').select().gte('check_date', a).lte('check_date', b).order('checked_at', { ascending: false })) as any; } catch { return []; } },
    async addAugerCheck(c) {
      const { error, status } = await sb.from('auger_checks').insert({ ...c, farm_id: (c as any).farm_id ?? F(), recorded_by: await uid() });
      if (error?.code === '23505') return; check({ data: null, error, status });
    },
    async listDecisions(a, b) { try { return check(await from('irrigation_decisions').select().gte('decision_date', a).lte('decision_date', b).order('decision_date', { ascending: false })) as any; } catch { return []; } },
    async approveIrrigationDecision(p) { return check(await sb.rpc('approve_irrigation_decision', { p: { ...p, farm_id: F() } })) as string; },
    async getSprayProgram() {
      try {
        const progs = check(await from('spray_programs').select().eq('active', true).order('id', { ascending: false }).limit(1)) as any[];
        if (!progs.length) return null;
        const p = num(progs, ['water_l_per_ha'])[0] as any;
        const steps = check(await from('spray_steps').select().eq('program_id', p.id).order('step_no')) as any[];
        const prods = num(check(await from('spray_step_products').select().in('step_id', steps.map((x) => x.id)).order('sort_order')) as any[], ['dose', 'price_per_unit']);
        return { ...p, steps: steps.map((st) => ({ ...st, products: prods.filter((x: any) => x.step_id === st.id) })) };
      } catch { return null; }   // migration 6 not run yet
    },
    async saveSprayStep(id, ch) { check(await from('spray_steps').update(ch).eq('id', id)); },
    async listSprayApplications(a, b) { try { return num(check(await from('spray_applications').select().gte('applied_on', a).lte('applied_on', b).order('applied_on', { ascending: false })) as any[], ['hectares', 'water_litres']) as any; } catch { return []; } },
    async addSprayApplication(x) {
      const { error, status } = await sb.from('spray_applications').insert({ ...x, farm_id: (x as any).farm_id ?? F(), recorded_by: await uid() });
      if (error?.code === '23505') return; check({ data: null, error, status });
    },
    async listProgramItems() {
      try {
        const items = check(await from('farm_program_items').select().eq('active', true).order('item_date').order('sort_order')) as any[];
        const prods = num(await all('farm_program_products'), ['kg_per_ha', 'g_per_plant']);
        return items.map((i) => ({ ...i, products: prods.filter((p: any) => p.item_id === i.id).sort((a: any, b: any) => a.sort_order - b.sort_order) }));
      } catch { return []; }   // migration 7 not run yet
    },
    async listProgramDone(a, b) { try { return check(await from('farm_program_done').select().gte('done_on', a).lte('done_on', b)) as any; } catch { return []; } },
    async addProgramDone(d) {
      const { error, status } = await sb.from('farm_program_done').insert({ ...d, farm_id: (d as any).farm_id ?? F(), recorded_by: await uid() });
      if (error?.code === '23505') return; check({ data: null, error, status });
    },
    async pushStatus() { return check(await sb.rpc('push_status')) as any; },
    async pushPublicKey() { return (check(await sb.rpc('push_public_key')) as string | null) ?? null; },
    async savePushSubscription(endpoint, p256dh, auth, ua) { check(await sb.rpc('save_push_subscription', { p_endpoint: endpoint, p_p256dh: p256dh, p_auth: auth, p_user_agent: ua })); },
    async sendTestPush() { return check(await sb.rpc('send_test_push')) as number; },
    async setPushConfig(url, secret, publicKey) { check(await sb.rpc('set_push_config', { p_url: url, p_secret: secret, p_public_key: publicKey })); },
    async connectionCheck() {
      const out: { step: string; ok: boolean; detail: string; ms: number }[] = [];
      const run = async (step: string, fn: () => Promise<string>) => {
        const t = performance.now();
        try { out.push({ step, ok: true, detail: await fn(), ms: Math.round(performance.now() - t) }); }
        catch (e: any) { out.push({ step, ok: false, detail: String(e?.message ?? e), ms: Math.round(performance.now() - t) }); }
      };
      await run('Internet on this device', async () => { if (!navigator.onLine) throw new Error('The device says it is offline'); return 'online'; });
      await run('Server reachable', async () => {
        const r = await fetch(`${url}/auth/v1/health`, { headers: { apikey: anonKey } });
        return `HTTP ${r.status}${r.ok ? '' : ' (server answered with an error)'}`;
      });
      await run('Signed in', async () => {
        const { data, error } = await sb.auth.getSession(); if (error) throw error;
        if (!data.session) throw new Error('No session — sign out and sign in again');
        const left = Math.round(((data.session.expires_at ?? 0) * 1000 - Date.now()) / 60000);
        return left > 0 ? `session valid for ${left} min` : 'session expired (it should renew by itself)';
      });
      await run('Read from the database', async () => { const r = check(await sb.from('farms').select('id').eq('id', F()).maybeSingle()); return r ? 'ok' : 'farm not visible'; });
      await run('Save to the database', async () => {
        const me = await uid();
        check(await from('device_sync_status').upsert({ device_id: 'connection-check-' + me, user_id: me, pending_count: 0, failed_count: 0, oldest_pending_at: null, last_sync_at: new Date().toISOString() }));
        return 'ok';
      });
      await run('Photo storage', async () => {
        const path = `${F()}/diagnostics/check-${Date.now()}.txt`;
        const { error } = await sb.storage.from(BUCKET).upload(path, new Blob(['ok'], { type: 'text/plain' }), { upsert: true, contentType: 'text/plain' });
        if (error) throw new Error(error.message);
        return 'upload ok';
      });
      return out;
    },
    async assistant(messages) {
      const { data, error } = await sb.functions.invoke('assistant', { body: { farm_id: F(), messages } });
      if (error) throw new Error(error.message); if (data?.error) throw new Error(data.error);
      return data;
    },
  };
  return api;
}
