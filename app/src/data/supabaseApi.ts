import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Api } from './api';
import { PermanentError } from './api';
import type { Session } from './types';

const BUCKET = 'farm-photos';

function check<T>(res: { data: T; error: any; status?: number }): T {
  if (res.error) {
    const e = res.error;
    const code: string = e.code ?? '';
    const status = res.status ?? 0;
    const msg = e.message || String(e);
    // Database/validation/permission errors will never succeed on retry.
    if (/^(P0001|23\d{3}|22\d{3}|42501|42883|PGRST\d+)$/.test(code) || (status >= 400 && status < 500 && ![401, 408, 429].includes(status)))
      throw new PermanentError(msg);
    throw new Error(msg);
  }
  return res.data;
}

export function createSupabaseApi(url: string, anonKey: string): Api {
  const sb: SupabaseClient = createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'kolenbrander-auth' },
  });

  const uid = async () => (await sb.auth.getSession()).data.session?.user.id ?? null;

  const withBlocks = async (rows: any[]): Promise<Session[]> => {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const blocks: any[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      blocks.push(...((check(await sb.from('session_blocks').select('*').in('session_id', ids.slice(i, i + 200))) as any[]) ?? []));
    }
    return rows.map((r) => ({
      ...r,
      opening_reading: Number(r.opening_reading),
      closing_reading: r.closing_reading === null ? null : Number(r.closing_reading),
      target_litres_per_tree: r.target_litres_per_tree === null ? null : Number(r.target_litres_per_tree),
      blocks: blocks.filter((b) => b.session_id === r.id).map((b) => ({ ...b, hectares_snapshot: b.hectares_snapshot === null ? null : Number(b.hectares_snapshot) })),
    }));
  };

  const num = <T extends Record<string, any>>(rows: T[], fields: string[]) =>
    rows.map((r) => { const o: any = { ...r }; for (const f of fields) if (o[f] !== null && o[f] !== undefined) o[f] = Number(o[f]); return o as T; });

  const api: Api = {
    mode: 'supabase',

    async signIn(email, password) {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password' : error.message);
    },
    async signOut() { await sb.auth.signOut(); },
    async currentProfile() {
      const { data } = await sb.auth.getSession();
      const user = data.session?.user;
      if (!user) return null;
      const res = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
      if (res.error) {
        // offline: use cached profile
        const cached = localStorage.getItem('kfm-profile');
        return cached ? JSON.parse(cached) : null;
      }
      const p = res.data ? { ...res.data, email: user.email } : null;
      if (p) localStorage.setItem('kfm-profile', JSON.stringify(p));
      return p;
    },
    onAuthChange(cb) {
      const { data } = sb.auth.onAuthStateChange(() => cb());
      return () => data.subscription.unsubscribe();
    },

    async getConfig() {
      const [farm, varieties, blocks, targets, meters, gauges, settings] = await Promise.all([
        sb.from('farm').select('*').maybeSingle(),
        sb.from('varieties').select('*').order('id'),
        sb.from('blocks').select('*').order('sort_order'),
        sb.from('irrigation_targets').select('*').order('effective_from'),
        sb.from('meters').select('*').order('installed_on'),
        sb.from('rain_gauges').select('*').order('id'),
        sb.from('app_settings').select('*'),
      ]);
      return {
        farm: check(farm) as any,
        varieties: check(varieties) as any,
        blocks: num(check(blocks) as any[], ['hectares']),
        targets: num(check(targets) as any[], ['litres_per_tree', 'green_min_pct', 'green_max_pct', 'orange_min_pct', 'red_above_pct', 'daily_limit_litres']),
        meters: num(check(meters) as any[], ['initial_reading']),
        gauges: check(gauges) as any,
        settings: Object.fromEntries((check(settings) as any[]).map((s) => [s.key, s.value])),
      };
    },
    async saveFarm(f) { check(await sb.from('farm').update(f).eq('id', 1)); },
    async saveBlockVersion(b, closePreviousOn) {
      if (b.id) {
        // in-place edit only for name/notes/sort (sizes change via new version)
        check(await sb.from('blocks').update({ name: b.name, notes: b.notes, sort_order: b.sort_order, variety_id: b.variety_id }).eq('id', b.id));
        return;
      }
      if (closePreviousOn) check(await sb.from('blocks').update({ effective_to: closePreviousOn }).eq('block_code', b.block_code).is('effective_to', null));
      const { id: _ignored, ...rest } = b as any;
      check(await sb.from('blocks').insert(rest));
    },
    async addTarget(t) { check(await sb.from('irrigation_targets').insert({ ...t, created_by: await uid() })); },
    async saveMeter(m) {
      if (m.id) check(await sb.from('meters').update(m).eq('id', m.id));
      else check(await sb.from('meters').insert(m));
    },
    async saveSetting(key, value) {
      check(await sb.from('app_settings').upsert({ key, value, updated_by: await uid(), updated_at: new Date().toISOString() }));
    },

    async listSessions(from, to) {
      const rows = check(await sb.from('irrigation_sessions').select('*').gte('farm_date', from).lte('farm_date', to).order('farm_date').order('opening_reading')) as any[];
      return withBlocks(rows);
    },
    async openSession() {
      const me = await uid();
      const rows = check(await sb.from('irrigation_sessions').select('*').eq('status', 'in_progress').eq('operator_id', me).order('created_at', { ascending: false }).limit(1)) as any[];
      return (await withBlocks(rows))[0] ?? null;
    },
    async lastClosing(meterId) {
      const rows = check(await sb.from('irrigation_sessions').select('closing_reading, farm_date').eq('meter_id', meterId).eq('status', 'completed')
        .order('closing_reading', { ascending: false }).limit(1)) as any[];
      return rows[0] ? { reading: Number(rows[0].closing_reading), date: rows[0].farm_date } : null;
    },
    async submitSession(p) { check(await sb.rpc('submit_session', { p })); },
    async submitReport(p) { check(await sb.rpc('submit_daily_report', { p })); },
    async listReports(from, to) { return check(await sb.from('daily_reports').select('*').gte('farm_date', from).lte('farm_date', to)) as any; },
    async approveReport(farmDate) {
      check(await sb.from('daily_reports').update({ status: 'approved', approved_by: await uid(), approved_at: new Date().toISOString() }).eq('farm_date', farmDate));
    },

    async listRainfall(from, to) {
      return num(check(await sb.from('rainfall').select('*').gte('farm_date', from).lte('farm_date', to).order('farm_date')) as any[], ['mm']);
    },
    async addRainfall(r) {
      const { error, status } = await sb.from('rainfall').insert({ ...r, recorded_by: await uid() });
      if (error && error.code === '23505') {
        // Same id already stored (offline re-send) → fine. Different id same day → real duplicate.
        const exists = await sb.from('rainfall').select('id').eq('id', r.id).maybeSingle();
        if (exists.data) return;
        throw new PermanentError('Rainfall for this day and gauge was already recorded. Ask management to correct it if needed.');
      }
      check({ data: null, error, status });
    },
    async listProblems(openOnly) {
      let q = sb.from('problems').select('*').order('reported_at', { ascending: false });
      if (openOnly) q = q.neq('status', 'resolved');
      return check(await q) as any;
    },
    async addProblem(p) {
      const { error, status } = await sb.from('problems').insert({ ...p, reported_by: await uid(), status: 'reported' });
      if (error?.code === '23505') return;   // already synced
      check({ data: null, error, status });
    },
    async updateProblem(id, changes) {
      const extra = changes.status === 'resolved' ? { resolved_at: new Date().toISOString() } : {};
      check(await sb.from('problems').update({ ...changes, ...extra }).eq('id', id));
    },

    async listInstructions(fromDate) {
      let q = sb.from('instructions').select('*').order('valid_from', { ascending: false });
      if (fromDate) q = q.gte('valid_to', fromDate);
      return num(check(await q) as any[], ['target_litres_per_tree']);
    },
    async saveInstruction(i) {
      check(await sb.from('instructions').upsert({ ...i, created_by: await uid() }));
    },
    async listAcks() { return check(await sb.from('instruction_acks').select('*')) as any; },
    async ackInstruction(instructionId, completed, note) {
      const me = await uid();
      const existing = check(await sb.from('instruction_acks').select('*').eq('instruction_id', instructionId).eq('user_id', me).maybeSingle()) as any;
      if (!existing) check(await sb.from('instruction_acks').insert({ instruction_id: instructionId, user_id: me }));
      if (completed) check(await sb.from('instruction_acks').update({ completed_at: new Date().toISOString(), completion_note: note ?? null }).eq('instruction_id', instructionId).eq('user_id', me));
    },

    async uploadPhoto(path, blob) {
      const { error } = await sb.storage.from(BUCKET).upload(path, blob, { upsert: false, contentType: blob.type || 'image/jpeg' });
      if (error && !/exists|duplicate/i.test(error.message)) throw new Error(error.message);
    },
    async photoUrl(path) {
      const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600);
      return data?.signedUrl ?? null;
    },

    async alerts(days = 14) { return check(await sb.rpc('current_alerts', { p_days: days })) as any; },
    async applyCorrection(table, id, changes, reason) {
      check(await sb.rpc('apply_correction', { p_table: table, p_id: id, p_changes: changes, p_reason: reason }));
    },
    async correctSessionBlock(sessionId, blockCode, planned, actual, completed, reason) {
      check(await sb.rpc('correct_session_block', { p_session: sessionId, p_block: blockCode, p_planned: planned, p_actual: actual, p_completed: completed, p_reason: reason }));
    },
    async createAdminSession(s) {
      const { blocks, ...row } = s;
      check(await sb.from('irrigation_sessions').insert({ ...row, source: 'manual_admin' }));
      if (blocks.length) check(await sb.from('session_blocks').insert(blocks.map((b) => ({ ...b, session_id: s.id, trees_snapshot: undefined, hectares_snapshot: undefined }))));
    },
    async listAudit(limit = 300) { return check(await sb.from('audit_log').select('*').order('id', { ascending: false }).limit(limit)) as any; },
    async listProfiles() { return check(await sb.from('profiles').select('*').order('full_name')) as any; },
    async updateProfile(id, changes) { check(await sb.from('profiles').update(changes).eq('id', id)); },
    async createUser(email, password, full_name, role) {
      const { data, error } = await sb.functions.invoke('admin-users', { body: { email, password, full_name, role } });
      if (error) throw new Error(error.message);
      if (data?.error) throw new Error(data.error);
    },
    async deviceStatuses() { return check(await sb.from('device_sync_status').select('*')) as any; },
    async heartbeat(s) {
      const me = await uid(); if (!me) return;
      check(await sb.from('device_sync_status').upsert({ ...s, user_id: me, last_sync_at: new Date().toISOString() }));
    },

    async createImportBatch(sourceName, messages) {
      const batch = check(await sb.from('import_batches').insert({ source_name: sourceName, message_count: messages.length, created_by: await uid() }).select('id').single()) as any;
      for (let i = 0; i < messages.length; i += 500) {
        check(await sb.from('import_messages').insert(messages.slice(i, i + 500).map((m) => ({ ...m, batch_id: batch.id }))));
      }
      return batch.id;
    },
    async listImportMessages(batchId) {
      const out: any[] = [];
      for (let from = 0; ; from += 1000) {
        const rows = check(await sb.from('import_messages').select('*').eq('batch_id', batchId).order('line_no').range(from, from + 999)) as any[];
        out.push(...rows); if (rows.length < 1000) break;
      }
      return out;
    },
    async setMessageAttachmentPath(messageId, path) { check(await sb.from('import_messages').update({ attachment_path: path }).eq('id', messageId)); },
    async addCandidates(batchId, c) {
      if (c.length) check(await sb.from('import_candidates').insert(c.map((x) => ({ ...x, batch_id: batchId }))));
    },
    async listCandidates() {
      return num(check(await sb.from('import_candidates').select('*').order('farm_date', { nullsFirst: true })) as any[], ['opening_reading', 'closing_reading', 'rainfall_mm']);
    },
    async updateCandidate(id, changes) {
      check(await sb.from('import_candidates').update({ ...changes, ...(changes.status && changes.status !== 'pending' ? { reviewed_by: await uid(), reviewed_at: new Date().toISOString() } : {}) }).eq('id', id));
    },
    async approveCandidate(id, note) { check(await sb.rpc('approve_import_candidate', { p_id: id, p_note: note || null })); },
    async readMeterPhoto(path) {
      const { data, error } = await sb.functions.invoke('read-meter', { body: { path } });
      if (error) throw new Error(error.message);
      return data;
    },

    async listMeterReadings(meterId) {
      let q = sb.from('meter_readings').select('*').order('read_at', { ascending: false }).limit(500);
      if (meterId) q = q.eq('meter_id', meterId);
      return num(check(await q) as any[], ['reading', 'pump_hours']);
    },
    async addMeterReading(r) { check(await sb.from('meter_readings').insert({ ...r, recorded_by: await uid() })); },

    async exportAll() {
      const tables = ['farm', 'varieties', 'blocks', 'irrigation_targets', 'meters', 'rain_gauges', 'app_settings', 'profiles',
        'instructions', 'instruction_acks', 'irrigation_sessions', 'session_blocks', 'daily_reports', 'rainfall', 'problems',
        'audit_log', 'import_batches', 'import_candidates', 'import_messages', 'meter_readings', 'dams', 'dam_levels',
        'abstraction_limits', 'harvests', 'input_applications', 'soil_moisture_readings', 'electricity_costs'];
      const out: Record<string, unknown[]> = {};
      for (const t of tables) {
        const rows: unknown[] = [];
        for (let from = 0; ; from += 1000) {
          const res = await sb.from(t).select('*').range(from, from + 999);
          if (res.error) break;
          rows.push(...res.data); if (res.data.length < 1000) break;
        }
        out[t] = rows;
      }
      return out;
    },
  };
  return api;
}
