import { describe, expect, it } from 'vitest';
import type { Block, Rainfall, Session, Target } from '../data/types';
import {
  checkReadings, dailySeries, dayFigures, effectiveRainMm, meterGaps, parseReading, rainStats, rainVolumeLitres,
  sessionFigures, summarise, trafficLight,
} from './calc';

const blocks: Block[] = Array.from({ length: 12 }, (_, i) => ({
  id: `b${i + 1}`, block_code: `B${String(i + 1).padStart(2, '0')}`, name: `Block ${i + 1}`, variety_id: i < 8 ? 1 : 2,
  hectares: i < 8 ? 0.875 : 0.75, trees: i < 8 ? 273 : 234, sort_order: i + 1, effective_from: '2017-01-01', effective_to: null,
}));
const target40: Target = { id: 't1', effective_from: '2017-01-01', litres_per_tree: 40, green_min_pct: 90, green_max_pct: 115, orange_min_pct: 70, red_above_pct: 130, daily_limit_litres: null };
const ctx = { blocks, targets: [target40] };

function session(p: Partial<Session> & { id: string; farm_date: string; opening_reading: number; closing_reading: number | null }, codes = blocks.map((b) => b.block_code), minutes = 30): Session {
  return {
    meter_id: 'm1', started_at: null, ended_at: null, blocks_simultaneous: 2, interruption_minutes: 0, status: 'completed',
    source: 'app', confidence: 'confirmed',
    blocks: codes.map((c) => ({ block_code: c, planned_minutes: minutes, actual_minutes: minutes, completed: true })),
    ...p,
  };
}

describe('19 November 2026 reference example', () => {
  const s = session({ id: 's1', farm_date: '2026-11-19', opening_reading: 20730, closing_reading: 20819 });
  const f = dayFigures('2026-11-19', [s], ctx);

  it('matches every expected figure', () => {
    expect(f.m3).toBe(89);
    expect(f.litres).toBe(89000);
    expect(f.trees).toBe(3120);
    expect(f.hectares).toBe(10);
    expect(f.litresPerTree).toBe(28.53);
    expect(f.litresPerHectare).toBe(8900);
    expect(f.depthMm).toBe(0.89);
    expect(f.targetLitres).toBe(124800);
    expect(f.pctOfTarget).toBe(71.31);
    expect(f.blocksIrrigated).toBe(12);
    expect(f.minutesPerBlock).toBe(30);
  });

  it('treats 30 min per block with 2 simultaneous blocks as 3 hours system time, not 30 minutes', () => {
    const sf = sessionFigures(s);
    expect(sf.blockMinutesTotal).toBe(360);
    expect(sf.scheduledOperatingMinutes).toBe(180);
    expect(sf.operatingMinutes).toBe(180);
    expect(sf.flowLitresPerHour).toBe(29667);
    expect(f.operatingMinutes).toBe(180);
  });

  it('uses measured clock time minus interruptions when START/STOP times exist', () => {
    const live = { ...s, started_at: '2026-11-19T04:00:00Z', ended_at: '2026-11-19T07:20:00Z', interruption_minutes: 20 };
    const sf = sessionFigures(live);
    expect(sf.elapsedMinutes).toBe(200);
    expect(sf.operatingMinutes).toBe(180);
    expect(sf.operatingBasis).toBe('measured');
  });

  it('labels per-block water as an estimate allocated from the single meter', () => {
    const total = f.blocks.reduce((t, b) => t + (b.estimatedLitres ?? 0), 0);
    expect(Math.abs(total - 89000)).toBeLessThanOrEqual(12);
    expect(f.blocks[0].estimatedLitres).toBe(7788);
  });

  it('is orange (below target) on the traffic light', () => {
    const t = trafficLight({ figures: f, target: target40, report: undefined, instruction: undefined, majorProblemOpen: false, reportDue: false });
    expect(t.light).toBe('orange');
  });
});

describe('meter readings', () => {
  it('rejects closing lower than opening', () => {
    const r = checkReadings(20819, 20810);
    expect(r.ok).toBe(false);
  });
  it('supports decimal readings', () => {
    const r = checkReadings(20730.25, 20819.75);
    expect(r).toEqual({ ok: true, m3: 89.5 });
  });
  it('parses typed readings in common formats', () => {
    expect(parseReading('20 819')).toBe(20819);
    expect(parseReading('20,819')).toBe(20819);
    expect(parseReading('20819.4')).toBe(20819.4);
    expect(parseReading('20819,4')).toBe(20819.4);
    expect(parseReading('20,819.5')).toBe(20819.5);
    expect(parseReading('')).toBeNull();
    expect(parseReading('abc')).toBeNull();
  });
});

describe('multiple sessions in one day', () => {
  const a = session({ id: 'a', farm_date: '2026-11-20', opening_reading: 20819, closing_reading: 20860 }, blocks.slice(0, 6).map((b) => b.block_code), 40);
  const b = session({ id: 'b', farm_date: '2026-11-20', opening_reading: 20860, closing_reading: 20900 }, blocks.slice(6).map((b) => b.block_code), 40);
  it('adds each session interval once (no double counting)', () => {
    const f = dayFigures('2026-11-20', [a, b], ctx);
    expect(f.sessions).toBe(2);
    expect(f.litres).toBe(81000);
    expect(f.trees).toBe(3120);
    expect(f.openingReading).toBe(20819);
    expect(f.closingReading).toBe(20900);
  });
  it('counts a block once even if irrigated in two sessions', () => {
    const c = session({ id: 'c', farm_date: '2026-11-20', opening_reading: 20900, closing_reading: 20905 }, ['B01'], 10);
    const f = dayFigures('2026-11-20', [a, b, c], ctx);
    expect(f.trees).toBe(3120);
    expect(f.blocks.find((x) => x.block_code === 'B01')!.minutes).toBe(50);
  });
  it('detects unaccounted water between sessions', () => {
    const gap = session({ id: 'g', farm_date: '2026-11-21', opening_reading: 20910, closing_reading: 20950 });
    expect(meterGaps([a, b, gap])).toHaveLength(1);
    expect(meterGaps([a, b, gap])[0].m3).toBe(10);
  });
  it('ignores void sessions', () => {
    const v = { ...session({ id: 'v', farm_date: '2026-11-20', opening_reading: 1, closing_reading: 999 }), status: 'void' as const };
    expect(dayFigures('2026-11-20', [a, b, v], ctx).litres).toBe(81000);
  });
});

describe('history protection', () => {
  const s = session({ id: 's1', farm_date: '2026-11-19', opening_reading: 20730, closing_reading: 20819 });
  it('a new target effective later does not change past performance', () => {
    const newer: Target = { ...target40, id: 't2', effective_from: '2026-11-21', litres_per_tree: 50 };
    expect(dayFigures('2026-11-19', [s], { blocks, targets: [target40, newer] }).pctOfTarget).toBe(71.31);
  });
  it('the target snapshotted on the session wins over the configured table', () => {
    const snap = { ...s, target_litres_per_tree: 40 };
    const changed: Target = { ...target40, litres_per_tree: 60 };
    expect(dayFigures('2026-11-19', [snap], { blocks, targets: [changed] }).pctOfTarget).toBe(71.31);
  });
  it('a block size change only applies from its effective date', () => {
    const v2: Block = { ...blocks[0], id: 'b1v2', trees: 300, effective_from: '2026-11-22' };
    const v1: Block = { ...blocks[0], effective_to: '2026-11-21' };
    const newBlocks = [v1, v2, ...blocks.slice(1)];
    expect(dayFigures('2026-11-19', [s], { blocks: newBlocks, targets: [target40] }).trees).toBe(3120);
    const later = session({ id: 's2', farm_date: '2026-11-23', opening_reading: 0, closing_reading: 95 });
    expect(dayFigures('2026-11-23', [later], { blocks: newBlocks, targets: [target40] }).trees).toBe(3147);
  });
});

describe('missing records', () => {
  it('are shown as missing, never zero', () => {
    const s = session({ id: 's1', farm_date: '2026-11-19', opening_reading: 20730, closing_reading: 20819 });
    const pts = dailySeries('2026-11-17', '2026-11-20', [s], [
      { id: 'r', farm_date: '2026-11-18', status: 'submitted', no_irrigation: true, no_irrigation_reason: 'rainfall', no_irrigation_note: null, comments: null, source: 'app' },
    ], [], ctx);
    expect(pts.map((p) => p.state)).toEqual(['missing', 'no_irrigation', 'irrigated', 'missing']);
    expect(pts[0].figures).toBeNull();
    const sum = summarise(pts, 'month', 10)[0];
    expect(sum.daysMissing).toBe(2);
    expect(sum.litres).toBe(89000);
  });
});

describe('traffic light', () => {
  const base = { target: target40, report: undefined, instruction: undefined, majorProblemOpen: false, reportDue: false };
  it('grey when irrigation is intentionally suspended after rain (not a failure)', () => {
    const t = trafficLight({ ...base, figures: null, instruction: { id: 'i', title: '', valid_from: '2026-11-21', valid_to: '2026-11-21', block_codes: [], minutes_per_block: null, blocks_simultaneous: 2, target_litres_per_tree: null, suspended: true, suspension_reason: 'Rain 25 mm', checklist: [], special_notes: null, cancelled: false } });
    expect(t.light).toBe('grey');
  });
  it('grey for NO IRRIGATION TODAY because of rainfall', () => {
    const t = trafficLight({ ...base, figures: null, report: { id: 'r', farm_date: 'x', status: 'submitted', no_irrigation: true, no_irrigation_reason: 'rainfall', no_irrigation_note: null, comments: null, source: 'app' } });
    expect(t.light).toBe('grey');
  });
  it('red when the report is missing', () => {
    expect(trafficLight({ ...base, figures: null, reportDue: true }).light).toBe('red');
  });
  it('green within target, red far below', () => {
    const mk = (close: number) => dayFigures('2026-11-19', [session({ id: 'x', farm_date: '2026-11-19', opening_reading: 20730, closing_reading: close })], ctx);
    expect(trafficLight({ ...base, figures: mk(20730 + 124.8) }).light).toBe('green');
    expect(trafficLight({ ...base, figures: mk(20730 + 50) }).light).toBe('red');
  });
  it('reduced instruction target is judged against the reduced target', () => {
    const instr = { id: 'i', title: '', valid_from: '2026-11-19', valid_to: '2026-11-19', block_codes: [], minutes_per_block: 30, blocks_simultaneous: 2, target_litres_per_tree: 28, suspended: false, suspension_reason: null, checklist: [], special_notes: null, cancelled: false };
    const f = dayFigures('2026-11-19', [session({ id: 'x', farm_date: '2026-11-19', opening_reading: 20730, closing_reading: 20819 })], { ...ctx, instructions: [instr] });
    expect(f.targetLitresPerTree).toBe(28);
    expect(trafficLight({ ...base, figures: f, instruction: instr }).light).toBe('green');
  });
});

describe('rainfall', () => {
  const r = (d: string, mm: number): Rainfall => ({ id: d, farm_date: d, gauge_id: 1, mm, comments: null, photo_path: null, source: 'app', void: false });
  const rows = [r('2026-11-27', 5), r('2026-11-25', 10), r('2026-11-10', 20), r('2026-10-31', 30), r('2026-01-05', 40)];
  it('daily, 7-day, 30-day, monthly and annual totals', () => {
    const s = rainStats(rows, '2026-11-27');
    expect(s.today).toBe(5);
    expect(s.last7).toBe(15);
    expect(s.last30).toBe(65); // 28 Oct–27 Nov includes 31 Oct
    expect(s.month).toBe(35);
    expect(s.year).toBe(105);
    expect(s.week).toBe(15);
  });
  it('volume over the orchard (gross, not effective)', () => {
    expect(rainVolumeLitres(10, 10)).toBe(1000000);
  });
  it('effective rainfall requires an approved management setting', () => {
    expect(effectiveRainMm(10, { effective_rainfall_pct: 70, approved_by: null })).toBeNull();
    expect(effectiveRainMm(10, { effective_rainfall_pct: 70, approved_by: 'owner' })).toBe(7);
  });
});

import { parseAmount } from './format';
describe('amounts typed on any keyboard', () => {
  it('reads comma and dot decimals, spaces and R', () => {
    expect(parseAmount('30,23')).toBe(30.23);
    expect(parseAmount('30.23')).toBe(30.23);
    expect(parseAmount('R 5 500')).toBe(5500);
    expect(parseAmount('1 250,50')).toBe(1250.5);
    expect(parseAmount('1,250.50')).toBe(1250.5);
    expect(parseAmount('1.250,50')).toBe(1250.5);
    expect(parseAmount('30,')).toBe(30);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('NaN')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
  });
});
