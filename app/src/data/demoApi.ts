// =====================================================================
// DEMO MODE — runs entirely in this browser so the app can be tried
// before Supabase is connected. Data lives only in this browser and is
// NOT the permanent farm database. A banner is always shown in demo mode.
// =====================================================================
import type { Api } from './api';
import { PermanentError } from './api';
import type {
  Activity, WorkLocation, AttendanceCorrection, AttendanceException, AttendanceSession, Employee, EmployeeConfidential, EmployeeTerms, LeaveAdjustment,
  LeaveRequest, PayrollItem, PayrollLineRow, PayrollRun, Block, DailyReport, FarmConfig, ImportCandidate, ImportMessage, Instruction, InstructionAck, Meter, MeterReading,
  Problem, Profile, Rainfall, Session, Target, AuditEntry, DeviceStatus,
  AugerCheck, IrrigationDecision, IrrigationField, ProgramWeek, SprayApplication, SprayProgram, ProgramDone, ProgramItem,
} from './types';
import { DEMO_PROGRAM } from './demoProgram';
import { demoSprayProgram } from './demoSpray';
import { DEMO_FERT_PROGRAM } from './demoFert';
import { blockOn, instructionOn, targetOn } from '../lib/calc';
import { saDate, uuid } from '../lib/format';
import { ZA_RULES } from '../lib/statutory';
import { saPublicHolidays } from '../lib/payroll';

interface DemoDb {
  config: FarmConfig; sessions: Session[]; reports: DailyReport[]; rainfall: Rainfall[]; problems: Problem[];
  instructions: Instruction[]; acks: InstructionAck[]; audit: AuditEntry[]; profiles: (Profile & { email: string; password: string })[];
  candidates: ImportCandidate[]; messages: ImportMessage[]; photos: Record<string, string>; meterReadings: MeterReading[];
  devices: DeviceStatus[]; currentUser: string | null;
  irr?: { fields: IrrigationField[]; weeks: ProgramWeek[]; augers: AugerCheck[]; decisions: IrrigationDecision[] };
  spray?: { program: SprayProgram; applications: SprayApplication[] };
  fert?: { items: ProgramItem[]; done: ProgramDone[] };
  layoutV?: number;
  hr: { employees: Employee[]; confidential: EmployeeConfidential[]; terms: EmployeeTerms[]; attendance: AttendanceSession[]; exceptions: AttendanceException[];
        corrections: AttendanceCorrection[]; activities: Activity[]; locations?: WorkLocation[]; allocations: any[]; leave: LeaveRequest[]; leaveAdj: LeaveAdjustment[]; items: PayrollItem[];
        runs: PayrollRun[]; lines: PayrollLineRow[] };
}
const KEY = 'fm360-demo-db-v2';
export const DEMO_FARM = '0f360000-0000-4000-8000-00000000f001';
const ADMIN = 'demo-admin'; const LEVY = 'demo-levy';

function seed(): DemoDb {
  const blocks: Block[] = Array.from({ length: 12 }, (_, i) => ({
    id: uuid(), block_code: `B${String(i + 1).padStart(2, '0')}`, name: `Block ${i + 1}`, variety_id: i < 8 ? 1 : 2,
    hectares: i < 8 ? 0.875 : 0.75, trees: i < 8 ? 273 : 234, sort_order: i + 1, effective_from: '2017-01-01', effective_to: null,
  }));
  const meter: Meter = { id: 'demo-meter', name: 'Main orchard irrigation meter', kind: 'orchard_irrigation', unit: 'm3', installed_on: '2017-01-01', removed_on: null, initial_reading: 0, is_primary: true };
  const targets: Target[] = [{ id: uuid(), effective_from: '2017-01-01', litres_per_tree: 40, green_min_pct: 90, green_max_pct: 115, orange_min_pct: 70, red_above_pct: 130, daily_limit_litres: null }];
  const config: FarmConfig = {
    farm: { id: DEMO_FARM, name: 'Farm Kolenbrander', location: 'Mbombela, Mpumalanga, South Africa', crop: 'Macadamia nuts', year_planted: 2017, tree_spacing: '4 m × 8 m', irrigation_system: 'Micro-sprinklers / misters', timezone: 'Africa/Johannesburg' },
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
    hr: demoHr(),
  };
}

function demoLocations(): WorkLocation[] {
  return [{ id: 1, name: 'Macadamia orchard', kind: 'orchard', cost_centre: 'farm', active: true, sort_order: 1 },
    { id: 2, name: 'Farm yard & sheds', kind: 'workshop', cost_centre: 'farm', active: true, sort_order: 2 },
    { id: 3, name: "Owner's house", kind: 'house', cost_centre: 'household', active: true, sort_order: 3 },
    { id: 4, name: 'MTS depot', kind: 'depot', cost_centre: 'other_business', active: true, sort_order: 4 }];
}

function demoHr(): DemoDb['hr'] {
  const names: [string, string, 'permanent' | 'casual', string | null][] = [
    ['Levy', 'Supervisor', 'permanent', LEVY], ['Employee', '02', 'permanent', null], ['Employee', '03', 'casual', null], ['Employee', '04', 'casual', null],
    ['Employee', '05', 'casual', null], ['Employee', '06', 'seasonal' as any, null], ['Employee', '07', 'casual', null], ['Employee', '08', 'casual', null]];
  const employees: Employee[] = names.map(([f, s, c, u], i) => ({ id: `demo-emp-${i + 1}`, employee_no: `E${String(i + 1).padStart(3, '0')}`, first_name: f, surname: s,
    job_title: i === 0 ? 'Farm supervisor' : 'General farm worker', classification: c, status: 'active', start_date: i < 2 ? '2020-02-01' : '2026-01-05',
    scheduled_days: [1, 2, 3, 4, 5], ordinarily_works_sunday: false, normal_hours_per_day: 9, unpaid_break_minutes: 60, user_id: u }));
  const terms: EmployeeTerms[] = employees.map((e, i) => i === 0
    ? { employee_id: e.id, effective_from: '2026-03-01', pay_basis: 'monthly', pay_frequency: 'monthly', hourly_rate: null, daily_rate: null, monthly_salary: 9500, ordinary_hours_per_week: 45, annual_leave_days: 15, uif_applicable: true, paye_applicable: true }
    : i === 1 ? { employee_id: e.id, effective_from: '2026-03-01', pay_basis: 'monthly', pay_frequency: 'monthly', hourly_rate: null, daily_rate: null, monthly_salary: 6500, ordinary_hours_per_week: 45, annual_leave_days: 15, uif_applicable: true, paye_applicable: true }
    : { employee_id: e.id, effective_from: '2026-03-01', pay_basis: 'hourly', pay_frequency: 'weekly', hourly_rate: 32, daily_rate: null, monthly_salary: null, ordinary_hours_per_week: 45, annual_leave_days: 15, uif_applicable: true, paye_applicable: true });
  const activities: Activity[] = [['irrigation', 'Irrigation'], ['fertiliser', 'Fertiliser application'], ['foliar_spray', 'Foliar spraying'], ['chemical_spray', 'Chemical spraying'],
    ['weed_control', 'Weed control'], ['harvesting', 'Harvesting'], ['orchard_maintenance', 'Orchard maintenance'], ['pump_maintenance', 'Pump maintenance'],
    ['dam_maintenance', 'Dam maintenance'], ['general', 'General farm work'], ['domestic', 'Domestic / garden work'], ['depot_work', 'Depot work'],
    ['driving', 'Driving / transport'], ['maintenance', 'Maintenance & repairs'], ['other', 'Other (type it in)']].map(([code, name], i) => ({ id: i + 1, code, name, active: true,
      category: (code === 'other' ? 'other' : ['domestic'].includes(code) ? 'household' : ['depot_work', 'driving'].includes(code) ? 'business' : ['general', 'maintenance', 'pump_maintenance', 'dam_maintenance'].includes(code) ? 'general' : 'crop') as Activity['category'] }));
  // A demo week of attendance (Mon 23 – Thu 26 Nov 2026) for the casual workers
  const attendance: AttendanceSession[] = [];
  for (const e of employees.slice(2)) for (const d of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26']) {
    attendance.push({ id: uuid(), employee_id: e.id, work_date: d, clock_in_at: `${d}T06:45:00+02:00`, clock_out_at: `${d}T16:45:00+02:00`, clock_in_photo_path: null,
      clock_out_photo_path: null, unpaid_break_minutes: 60, paid_break_minutes: 0, comments: 'DEMO', status: 'closed', flags: ['missing_photo'] });
  }
  employees[1].default_location_id = 3; employees[1].default_activity_id = 11;   // Employee 02 works at the owner's house
  for (const e of employees.slice(2)) { e.default_location_id = 1; e.default_activity_id = 10; }
  return { employees, confidential: [], terms, attendance, exceptions: [], corrections: [], activities, locations: demoLocations(), allocations: [], leave: [], leaveAdj: [], items: [], runs: [], lines: [] };
}

export function createDemoApi(): Api {
  let db: DemoDb;
  try { db = JSON.parse(localStorage.getItem(KEY) ?? '') as DemoDb; } catch { db = seed(); }
  if (!db?.config) db = seed();
  db.irr ??= {
    fields: [
      { code: 'MAC816', name: 'Mac-816', variety_code: '816', hectares: 2.6, trees: 813, emitter_lph: 30, emitters_per_tree: 1, reservoir_l_per_tree: 50.6, root_depth_cm: 60, sort_order: 1, active: true },
      { code: 'A4MID', name: 'Mac-A4 Middel', variety_code: 'A4', hectares: 3.4, trees: 1063, emitter_lph: 30, emitters_per_tree: 1, reservoir_l_per_tree: 50.6, root_depth_cm: 60, sort_order: 2, active: true },
      { code: 'A4', name: 'Mac-A4', variety_code: 'A4', hectares: 3.84, trees: 1200, emitter_lph: 30, emitters_per_tree: 1, reservoir_l_per_tree: 50.8, root_depth_cm: 60, sort_order: 3, active: true }],
    weeks: DEMO_PROGRAM, augers: [], decisions: [] };
  db.config.settings.irrigation_rules ??= { emitter_lph: 30, skip_rain_mm_48h: 15, reduce_rain_mm_48h: 6, reduce_factor: 0.5, auger_wet: 0, auger_moist: 0.5, auger_slightly_moist: 1, auger_dry: 1, auger_valid_days: 2, tree_area_m2: 32 };
  const irr = () => db.irr!;
  db.spray ??= { program: demoSprayProgram(), applications: [] };
  db.fert ??= { items: DEMO_FERT_PROGRAM, done: [] };
  db.config.settings.spray ??= { tank_litres: 1000 };
  // demo profile photo for the first employee, so the "Face matches" check can be tried
  if (db.hr.employees[0] && !db.hr.employees[0].photo_path) {
    db.hr.employees[0].photo_path = 'demo/profile-e001.svg';
    db.photos['demo/profile-e001.svg'] = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 120"><rect width="90" height="120" fill="#6b8f71"/><circle cx="45" cy="45" r="22" fill="#e9d3b5"/><rect x="18" y="74" width="54" height="46" rx="20" fill="#1e5631"/></svg>');
  }
  if ((db.layoutV ?? 0) < 2) {   // real block layout (Mabili Irrigation design): area, trees, design flow, shift, field
    const L: Record<string, [number, number, number, number, string, string]> = {
      B01: [1.10, 335, 23049.6, 1, 'MAC816', '816'], B02: [0.96, 293, 19005.3, 2, 'MAC816', '816'], B03: [0.96, 293, 18348.5, 3, 'MAC816', '816'], B04: [0.96, 293, 18713.0, 4, 'A4MID', 'A4'],
      B05: [0.96, 293, 18408.8, 5, 'A4MID', 'A4'], B06: [0.53, 161, 11554.1, 2, 'MAC816', '816'], B07: [0.70, 213, 14284.1, 3, 'MAC816', '816'], B08: [0.87, 265, 18655.0, 4, 'A4MID', 'A4'],
      B09: [1.11, 338, 23362.1, 5, 'A4MID', 'A4'], B10: [0.64, 195, 12819.9, 6, 'A4', 'A4'], B11: [0.71, 216, 14219.0, 6, 'A4', 'A4'], B12: [0.74, 225, 15254.3, 6, 'A4', 'A4'] };
    for (const b of db.config.blocks) { const x = L[b.block_code]; if (!x || b.effective_to) continue;
      Object.assign(b, { hectares: x[0], trees: x[1], design_flow_lph: x[2], shift_no: x[3], field_code: x[4], variety_id: x[5] === 'A4' ? 1 : 2 }); }
    db.layoutV = 2;
  }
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
      if (blob.type.startsWith('video/')) { db.photos[path] = ''; save(); return; }   // demo keeps no videos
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
    async createUser(email, password, full_name, role) { requireAdmin(); db.profiles.push({ id: uuid(), email, password, full_name, role: role === 'supervisor' ? 'operator' : role === 'viewer' ? 'viewer' : 'admin', active: true }); save(); },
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

    // ---------------- farms (demo has one farm) ----------------
    async myFarms() { return me() ? [{ farm: { id: DEMO_FARM, name: db.config.farm.name, location: db.config.farm.location, organisation_id: 'demo', timezone: 'Africa/Johannesburg', employer_name: 'Farm Kolenbrander' } as any, role: (isAdmin() ? 'owner' : 'supervisor') as any, can_view_pay: isAdmin() }] : []; },
    setFarm() { /* single demo farm */ },
    farmId: () => DEMO_FARM,
    async createFarm() { throw new PermanentError('Registering more farms requires the live FM360 database (Supabase).'); },
    async listMembers() { return db.profiles.map((p) => ({ farm_id: DEMO_FARM, user_id: p.id, role: p.role === 'admin' ? 'owner' : 'supervisor', can_view_pay: p.role === 'admin', active: p.active, full_name: p.full_name, email: p.email })) as any; },
    async updateMember(userId, ch) { requireAdmin(); const p = db.profiles.find((x) => x.id === userId)!; if (ch.active !== undefined) p.active = ch.active; if (ch.role) p.role = ch.role === 'supervisor' ? 'operator' : ch.role === 'viewer' ? 'viewer' : 'admin'; save(); },
    // ---------------- HR ----------------
    async listEmployees() { return delay(db.hr.employees); },
    async setEmployeePhoto(id, path) { requireAdmin(); const e = db.hr.employees.find((x) => x.id === id); if (e) e.photo_path = path; save(); },
    async saveEmployee(e) { requireAdmin(); const i = db.hr.employees.findIndex((x) => x.id === e.id); if (i >= 0) db.hr.employees[i] = e; else db.hr.employees.push(e); save(); },
    async getConfidential(id) { requireAdmin(); return delay(db.hr.confidential.find((c) => c.employee_id === id) ?? null); },
    async saveConfidential(c) { requireAdmin(); const i = db.hr.confidential.findIndex((x) => x.employee_id === c.employee_id); if (i >= 0) db.hr.confidential[i] = c; else db.hr.confidential.push(c); save(); },
    async listTerms() { return isAdmin() ? delay(db.hr.terms) : []; },
    async addTerms(t) { requireAdmin(); const i = db.hr.terms.findIndex((x) => x.employee_id === t.employee_id && x.effective_from === t.effective_from);
      if (i >= 0) db.hr.terms[i] = { ...t, id: db.hr.terms[i].id }; else db.hr.terms.push({ ...t, id: uuid() }); save(); },
    async listAttendance(a, b) { return delay(db.hr.attendance.filter((x) => x.work_date >= a && x.work_date <= b)); },
    async submitAttendance(p) {
      if (!me()) throw new Error('Not signed in');
      const ex = db.hr.attendance.find((x) => x.id === p.id);
      if (p.action === 'clock_in') {
        if (ex) return;
        const emp = db.hr.employees.find((x) => x.id === p.employee_id);
        if (!emp || emp.status !== 'active') throw new PermanentError('Employee is not active on this farm');
        const open = db.hr.attendance.find((x) => x.employee_id === p.employee_id && x.status === 'open');
        if (open) throw new PermanentError(`${emp.first_name} ${emp.surname} is already clocked in. Clock out first.`);
        db.hr.attendance.push({ id: p.id, employee_id: p.employee_id!, work_date: saDate(new Date(p.at)), clock_in_at: p.at, clock_in_received_at: new Date().toISOString(), clock_in_photo_path: p.photo_path ?? null,
          clock_in_by: db.currentUser, clock_out_at: null, clock_out_photo_path: null, unpaid_break_minutes: emp.unpaid_break_minutes, paid_break_minutes: 0, comments: null, status: 'open', flags: [...(p.photo_path ? [] : ['missing_photo']), ...(p.face_check === 'not_matched' ? ['face_not_confirmed'] : p.face_check === 'no_reference' ? ['no_profile_photo'] : [])] });
      } else {
        if (!ex) throw new PermanentError('Clock-in record not found');
        if (ex.status !== 'open') return;
        if (p.at <= ex.clock_in_at) throw new PermanentError('Clock-out must be after clock-in');
        Object.assign(ex, { clock_out_at: p.at, clock_out_received_at: new Date().toISOString(), clock_out_photo_path: p.photo_path ?? null, clock_out_by: db.currentUser,
          unpaid_break_minutes: p.unpaid_break_minutes ?? ex.unpaid_break_minutes, paid_break_minutes: p.paid_break_minutes ?? 0, comments: p.comments ?? ex.comments, status: 'closed',
          flags: [...new Set([...ex.flags, ...(p.photo_path ? [] : ['missing_photo']), ...(p.face_check === 'not_matched' ? ['face_not_confirmed'] : [])])] });
      }
      save();
    },
    async correctAttendance(sid, eid, ch, reason) {
      requireAdmin(); if (!reason.trim()) throw new PermanentError('A reason is required');
      const c: AttendanceCorrection = { id: uuid(), session_id: sid, employee_id: eid, requested_changes: ch, reason, requested_by: db.currentUser, requested_at: new Date().toISOString(), status: 'pending' };
      db.hr.corrections.unshift(c); await api.decideCorrection(c.id, true, 'Entered by management');
    },
    async listCorrections() { return delay(db.hr.corrections); },
    async requestCorrection(c) { if (db.hr.corrections.some((x) => x.id === c.id)) return; db.hr.corrections.unshift({ ...c, status: 'pending', requested_at: new Date().toISOString(), requested_by: db.currentUser }); save(); },
    async decideCorrection(id, ok, note) {
      requireAdmin(); const c = db.hr.corrections.find((x) => x.id === id)!; if (c.status !== 'pending') throw new PermanentError('Already decided');
      c.status = ok ? 'approved' : 'rejected'; c.decision_note = note;
      if (ok) {
        const ch: any = c.requested_changes;
        if (c.session_id) { const s = db.hr.attendance.find((x) => x.id === c.session_id)!; const old = { ...s };
          Object.assign(s, ch, { status: ch.status ?? (ch.clock_out_at || s.clock_out_at ? 'closed' : s.status), flags: [...new Set([...s.flags, 'corrected'])] });
          audit('attendance_sessions', s.id, 'CORRECTION', Object.fromEntries(Object.keys(ch).map((k) => [k, (old as any)[k]])), ch, c.reason); }
        else { const s: AttendanceSession = { id: uuid(), employee_id: c.employee_id, work_date: ch.work_date ?? saDate(new Date(ch.clock_in_at)), clock_in_at: ch.clock_in_at, clock_out_at: ch.clock_out_at ?? null,
          clock_in_photo_path: null, clock_out_photo_path: null, unpaid_break_minutes: ch.unpaid_break_minutes ?? 60, paid_break_minutes: 0, comments: 'Added by approved correction: ' + c.reason, status: ch.clock_out_at ? 'closed' : 'open', flags: ['manual_entry'] };
          db.hr.attendance.push(s); audit('attendance_sessions', s.id, 'CORRECTION', null, ch, c.reason); }
      }
      save();
    },
    async listExceptions(a, b) { return delay(db.hr.exceptions.filter((x) => x.work_date >= a && x.work_date <= b)); },
    async addException(x) { if (db.hr.exceptions.some((e) => e.id === x.id)) return; if (db.hr.exceptions.some((e) => e.employee_id === x.employee_id && e.work_date === x.work_date && e.type === x.type && e.status !== 'rejected')) throw new PermanentError('Already recorded');
      db.hr.exceptions.push({ ...x, status: 'pending', recorded_by: db.currentUser }); save(); },
    async decideException(id, ok) { requireAdmin(); db.hr.exceptions.find((x) => x.id === id)!.status = ok ? 'approved' : 'rejected'; save(); },
    async listActivities() { return delay(db.hr.activities); },
    async saveActivity(a) { requireAdmin(); if (a.id) Object.assign(db.hr.activities.find((x) => x.id === a.id)!, a); else db.hr.activities.push({ id: db.hr.activities.length + 1, code: a.code, name: a.name, active: true, category: a.category ?? 'crop' }); save(); },
    async listLocations() { db.hr.locations ??= demoLocations(); return delay(db.hr.locations); },
    async saveLocation(l) { requireAdmin(); db.hr.locations ??= demoLocations(); if (l.id) Object.assign(db.hr.locations.find((x) => x.id === l.id)!, l); else db.hr.locations.push({ kind: 'other', cost_centre: 'farm', active: true, sort_order: db.hr.locations.length + 1, ...l, id: Math.max(0, ...db.hr.locations.map((x) => x.id)) + 1 } as WorkLocation); save(); },
    async listAllocations(a, b) { return delay(db.hr.allocations.filter((x) => x.work_date >= a && x.work_date <= b)); },
    async addAllocation(a) { if (db.hr.allocations.some((x) => x.id === a.id)) return; db.hr.allocations.push(a); save(); },
    async listLeave() { return delay(db.hr.leave); },
    async addLeave(l) { db.hr.leave.unshift({ ...l, status: 'pending' }); save(); },
    async decideLeave(id, ok) { requireAdmin(); db.hr.leave.find((x) => x.id === id)!.status = ok ? 'approved' : 'rejected'; save(); },
    async listLeaveAdjustments() { return delay(db.hr.leaveAdj); },
    async addLeaveAdjustment(a) { requireAdmin(); db.hr.leaveAdj.push({ ...a, id: uuid() }); save(); },
    async listItems() { return isAdmin() ? delay(db.hr.items) : []; },
    async addItem(i) { requireAdmin(); if ((i.kind === 'deduction' || i.kind === 'advance_recovery') && !i.consent_reference) throw new PermanentError('Deductions need a written consent reference (BCEA s34)'); db.hr.items.unshift(i); save(); },
    async listStatutoryRules() { return delay(ZA_RULES); },
    async listHolidays() { const y = Number(saDate().slice(0, 4)); return [...saPublicHolidays(y - 1), ...saPublicHolidays(y), ...saPublicHolidays(y + 1)]; },
    async listPayrollRuns() { return isAdmin() ? delay([...db.hr.runs].sort((a, b) => b.period_end.localeCompare(a.period_end))) : []; },
    async listPayrollLines(runId) { return isAdmin() ? delay(db.hr.lines.filter((l) => !runId || l.run_id === runId)) : []; },
    async savePayrollRun(p) {
      requireAdmin();
      let r = p.id ? db.hr.runs.find((x) => x.id === p.id) : undefined;
      if (r && !['draft', 'awaiting_verification', 'awaiting_approval'].includes(r.status)) throw new PermanentError(`Payroll run is ${r.status} and locked`);
      if (!r) { r = { id: uuid(), name: p.name!, frequency: p.frequency as any, period_start: p.period_start!, period_end: p.period_end!, employee_filter: p.employee_filter ?? 'all', status: 'draft', totals: p.totals, issues_count: p.issues_count, engine_version: p.engine_version, created_at: new Date().toISOString(), notes: p.notes ?? null }; db.hr.runs.push(r); }
      else Object.assign(r, { totals: p.totals, issues_count: p.issues_count, engine_version: p.engine_version, status: 'draft' });
      db.hr.lines = db.hr.lines.filter((l) => l.run_id !== r!.id).concat(p.lines.map((l) => ({ ...l, run_id: r!.id })));
      save(); return r.id;
    },
    async setPayrollStatus(id, st, ref) {
      requireAdmin(); const r = db.hr.runs.find((x) => x.id === id)!;
      const next: Record<string, string[]> = { draft: ['awaiting_verification', 'awaiting_approval'], awaiting_verification: ['awaiting_approval', 'draft'], awaiting_approval: ['approved', 'draft'], approved: ['paid'], paid: ['finalised'], finalised: [] };
      if (!next[r.status].includes(st)) throw new PermanentError(`Cannot move payroll from ${r.status} to ${st}`);
      if (st === 'approved') {
        if (r.issues_count > 0) throw new PermanentError(`Resolve the ${r.issues_count} flagged payroll issue(s) before approval`);
        const emps = new Set(db.hr.lines.filter((l) => l.run_id === id).map((l) => l.employee_id));
        const clash = db.hr.runs.find((o) => o.id !== id && ['approved', 'paid', 'finalised'].includes(o.status) && o.period_start <= r.period_end && o.period_end >= r.period_start && db.hr.lines.some((l) => l.run_id === o.id && emps.has(l.employee_id)));
        if (clash) throw new PermanentError('Duplicate payment prevented: an employee in this run is already in another approved run for an overlapping period');
        r.approved_at = new Date().toISOString();
      }
      if (st === 'paid') { r.paid_at = new Date().toISOString(); r.payment_reference = ref ?? null; }
      if (st === 'finalised') { r.finalised_at = new Date().toISOString(); for (const it of db.hr.items) if (!it.recurring && !it.applied_run_id && it.item_date >= r.period_start && it.item_date <= r.period_end) it.applied_run_id = id; }
      r.status = st; save();
    },
    async bankDetails() { requireAdmin(); return delay(db.hr.confidential.map((c) => ({ employee_id: c.employee_id, bank_name: c.bank_name ?? null, bank_account_holder: c.bank_account_holder ?? null, bank_account_number: c.bank_account_number ?? null, bank_branch_code: c.bank_branch_code ?? null, bank_account_type: c.bank_account_type ?? null, tax_number: c.tax_number ?? null, uif_number: c.uif_number ?? null, id_number: c.id_number ?? null, date_of_birth: c.date_of_birth ?? null }))); },
    async listFields() { return delay(irr().fields); },
    async listProgram(a, b) { return delay(irr().weeks.filter((w) => w.week_start >= a && w.week_start <= b)); },
    async saveProgramWeeks(rows) { requireAdmin(); for (const r of rows) { const i = irr().weeks.findIndex((w) => w.field_code === r.field_code && w.week_start === r.week_start); if (i >= 0) irr().weeks[i] = r; else irr().weeks.push(r); } save(); },
    async listAugerChecks(a, b) { return delay(irr().augers.filter((c) => c.check_date >= a && c.check_date <= b).sort((x, y) => y.checked_at.localeCompare(x.checked_at))); },
    async addAugerCheck(c) { if (!me()) throw new PermanentError('Not signed in'); if (!irr().augers.some((x) => x.id === c.id)) irr().augers.push({ ...c, recorded_by: db.currentUser }); save(); },
    async listDecisions(a, b) { return delay(irr().decisions.filter((d) => d.decision_date >= a && d.decision_date <= b)); },
    async approveIrrigationDecision(p) {
      requireAdmin();
      const ex = irr().decisions.find((d) => d.decision_date === p.decision_date);
      if (ex?.instruction_id) { const old = db.instructions.find((i) => i.id === ex.instruction_id); if (old) old.cancelled = true; }
      const id = uuid();
      db.instructions.push({ id, title: p.title, valid_from: p.decision_date, valid_to: p.decision_date, block_codes: p.block_codes ?? [], minutes_per_block: p.minutes_per_block, block_minutes: p.block_minutes ?? null,
        blocks_simultaneous: p.blocks_simultaneous ?? 2, target_litres_per_tree: p.target_litres_per_tree, suspended: p.status === 'skipped',
        suspension_reason: p.status === 'skipped' ? (p.note || 'No irrigation today (approved by management)') : null, checklist: p.checklist ?? [], special_notes: p.special_notes,
        cancelled: false, created_at: new Date().toISOString() });
      const d = { id: ex?.id ?? uuid(), decision_date: p.decision_date, status: p.status, proposal: p.proposal, final: p.final, note: p.note ?? null, instruction_id: id, approved_by: db.currentUser, approved_at: new Date().toISOString() };
      irr().decisions = [...irr().decisions.filter((x) => x.decision_date !== p.decision_date), d];
      save(); return id;
    },
    async getSprayProgram() { return delay(db.spray!.program); },
    async saveSprayStep(id, ch) { requireAdmin(); const st = db.spray!.program.steps.find((x) => x.id === id); if (st) Object.assign(st, ch); save(); },
    async listSprayApplications(a, b) { return delay(db.spray!.applications.filter((x) => x.applied_on >= a && x.applied_on <= b).sort((x, y) => y.applied_on.localeCompare(x.applied_on))); },
    async addSprayApplication(x) { if (!me()) throw new PermanentError('Not signed in'); if (!db.spray!.applications.some((y) => y.id === x.id)) db.spray!.applications.push({ ...x, recorded_by: db.currentUser }); save(); },
    async listProgramItems() { return delay(db.fert!.items); },
    async listProgramDone(a, b) { return delay(db.fert!.done.filter((d) => d.done_on >= a && d.done_on <= b)); },
    async addProgramDone(d) { if (!me()) throw new PermanentError('Not signed in'); if (!db.fert!.done.some((x) => x.id === d.id)) db.fert!.done.push({ ...d, recorded_by: db.currentUser }); save(); },
    async pushStatus() { return delay({ configured: false, pg_net: false, pg_cron: false, my_devices: 0, last: null }); },
    async pushPublicKey() { return null; },
    async savePushSubscription() { throw new PermanentError('Phone notifications need the live FM360 server.'); },
    async sendTestPush() { throw new PermanentError('Phone notifications need the live FM360 server.'); },
    async setPushConfig() { throw new PermanentError('Phone notifications need the live FM360 server.'); },
    async connectionCheck() { return [{ step: 'Demo mode', ok: true, detail: 'no server — data stays in this browser', ms: 0 }]; },
    async assistant() { throw new PermanentError('The AI assistant needs the live FM360 server (Supabase "assistant" function and an Anthropic API key). It is not available in demo mode.'); },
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
