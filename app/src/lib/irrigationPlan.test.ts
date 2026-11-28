import { describe, expect, it } from 'vitest';
import type { AugerCheck, IrrigationField, ProgramWeek, Rainfall, Session } from '../data/types';
import { flowCheck, planDay, programWeekFor, rootZoneFeel } from './irrigationPlan';

const fields: IrrigationField[] = [
  { code: 'MAC816', name: 'Mac-816', variety_code: '816', hectares: 2.6, trees: 813, emitter_lph: 30, emitters_per_tree: 1, reservoir_l_per_tree: 50.6, root_depth_cm: 60, sort_order: 1, active: true },
  { code: 'A4MID', name: 'Mac-A4 Middel', variety_code: 'A4', hectares: 3.4, trees: 1063, emitter_lph: 30, emitters_per_tree: 1, reservoir_l_per_tree: 50.6, root_depth_cm: 60, sort_order: 2, active: true },
  { code: 'A4', name: 'Mac-A4', variety_code: 'A4', hectares: 3.84, trees: 1200, emitter_lph: 30, emitters_per_tree: 1, reservoir_l_per_tree: 50.8, root_depth_cm: 60, sort_order: 3, active: true },
];
const wk = (field_code: string, week_start: string, minutes: number, litres: number, times = 7): ProgramWeek =>
  ({ field_code, week_start, minutes_excl_rain: minutes, litres_excl_rain: litres, times_per_week: times, minutes_incl_rain: null, litres_incl_rain: null, rain_sufficient: false });
const weeks = [wk('MAC816', '2026-11-23', 90, 45), wk('A4MID', '2026-11-23', 88, 44), wk('A4', '2026-11-23', 100, 50)];
const rain = (farm_date: string, mm: number): Rainfall => ({ id: farm_date, farm_date, gauge_id: 1, mm, comments: null, photo_path: null, source: 'app', void: false });
const auger = (check_date: string, d1: any, d2: any, d3: any, field_code: string | null = null): AugerCheck =>
  ({ id: check_date + field_code, check_date, checked_at: check_date + 'T06:00:00Z', field_code, block_code: null, depth_0_20: d1, depth_20_40: d2, depth_40_60: d3, photo_path: null, video_path: null, notes: null });
const base = { date: '2026-11-27', fields, weeks, rain: [], augers: [auger('2026-11-27', 'dry', 'slightly_moist', 'moist')], sessions: [], blocks: [] };

describe('daily irrigation plan', () => {
  it('follows the program on a normal day', () => {
    const p = planDay(base);
    expect(p.irrigate).toBe(true);
    expect(p.fields.map((f) => [f.litres_per_tree, f.minutes])).toEqual([[45, 90], [44, 90], [50, 100]]);
    expect(p.litres_per_tree).toBeCloseTo((45 * 813 + 44 * 1063 + 50 * 1200) / 3076, 1);
    expect(p.minutes_per_block).toBe(95);
    expect(p.warnings).toEqual([]);
  });

  it('skips after heavy rain and halves after moderate rain', () => {
    expect(planDay({ ...base, rain: [rain('2026-11-26', 20)] }).irrigate).toBe(false);
    const half = planDay({ ...base, rain: [rain('2026-11-27', 4), rain('2026-11-26', 4)] });
    expect(half.rain_mm_48h).toBe(8);
    expect(half.fields[2].litres_per_tree).toBe(25);
    expect(half.fields[2].minutes).toBe(50);
    expect(planDay({ ...base, rain: [rain('2026-11-25', 30)] }).irrigate).toBe(true);   // older than 2 days
  });

  it('uses the root zone from the auger: wet → skip, moist → half, dry top soil alone does not count', () => {
    expect(rootZoneFeel({ depth_0_20: 'dry', depth_20_40: 'wet', depth_40_60: 'wet' })).toBe('wet');
    expect(rootZoneFeel({ depth_0_20: 'wet', depth_20_40: 'moist', depth_40_60: 'dry' })).toBe('dry');
    expect(planDay({ ...base, augers: [auger('2026-11-27', 'dry', 'wet', 'wet')] }).irrigate).toBe(false);
    const p = planDay({ ...base, augers: [auger('2026-11-26', 'moist', 'moist', 'wet', 'A4')] });
    expect(p.fields.find((f) => f.field_code === 'A4')!.litres_per_tree).toBe(25);
    expect(p.fields.find((f) => f.field_code === 'MAC816')!.litres_per_tree).toBe(45);   // check was for A4 only
    expect(p.warnings).toEqual([]);
    // too old
    expect(planDay({ ...base, augers: [auger('2026-11-24', 'wet', 'wet', 'wet')] }).warnings[0]).toMatch(/No auger check/);
  });

  it('handles 4× per week programs: bigger dose on watering days, rest days in between', () => {
    const w4 = [wk('MAC816', '2026-11-23', 92, 26.3, 4)];
    const s = (d: string): Session => ({ id: d, farm_date: d, meter_id: 'm', started_at: null, ended_at: null, opening_reading: 0, closing_reading: 1, blocks_simultaneous: 2, interruption_minutes: 0, status: 'completed', source: 'app', confidence: 'confirmed', blocks: [] });
    const one = [fields[0]];
    const mon = planDay({ ...base, date: '2026-11-23', fields: one, weeks: w4, augers: [] });
    expect(mon.fields[0].litres_per_tree).toBe(46);     // 26.3 × 7 / 4
    expect(mon.fields[0].minutes).toBe(90);
    expect(planDay({ ...base, date: '2026-11-24', fields: one, weeks: w4, sessions: [s('2026-11-23')] }).irrigate).toBe(false);
    expect(planDay({ ...base, date: '2026-11-25', fields: one, weeks: w4, sessions: [s('2026-11-23')] }).irrigate).toBe(true);
    // 4 done → rest
    expect(planDay({ ...base, date: '2026-11-29', fields: one, weeks: w4, sessions: ['23', '25', '26', '27'].map((d) => s('2026-11-' + d)) }).irrigate).toBe(false);
    // behind schedule: must water even after yesterday
    expect(planDay({ ...base, date: '2026-11-28', fields: one, weeks: w4, sessions: [s('2026-11-27')] }).irrigate).toBe(true);
  });

  it('warns when no program is loaded or the week is too old', () => {
    expect(programWeekFor(weeks, 'A4', '2026-12-03')!.week_start).toBe('2026-11-23');
    expect(programWeekFor(weeks, 'A4', '2026-12-10')).toBeUndefined();
    const p = planDay({ ...base, date: '2026-12-20' });
    expect(p.available).toBe(false);
    expect(p.warnings[0]).toMatch(/No irrigation program/);
  });

  it('flags when the meter shows much more water per tree-minute than the drippers are rated for', () => {
    // 19 Nov: 89 m³ for 12 blocks × 30 min, 3120 trees → 89 000 / (3120×30) ≈ 0.95 L/tree/min vs 0.5 design
    const blocks = Array.from({ length: 12 }, (_, i) => ({ block_code: 'B' + (i + 1), planned_minutes: 30, actual_minutes: 30, completed: true, trees_snapshot: 260 }));
    const s: Session = { id: 'x', farm_date: '2026-11-19', meter_id: 'm', started_at: null, ended_at: null, opening_reading: 20730, closing_reading: 20819, blocks_simultaneous: 2, interruption_minutes: 0, status: 'completed', source: 'app', confidence: 'confirmed', blocks };
    const f = flowCheck([s], [], '2026-11-27', 0.5);
    expect(f.measuredLpm).toBeCloseTo(0.95, 2);
    expect(f.warning).toMatch(/bucket test/);
  });
});
