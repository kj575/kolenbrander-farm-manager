// =====================================================================
// Irrigation calculations — the single source of truth in the app.
// Every figure is derived from raw meter readings and block minutes.
// =====================================================================
import type { Block, DailyReport, Instruction, Rainfall, Session, Target } from '../data/types';
import { addDays, dateRange, isoWeek } from './format';

export const round = (n: number, dp = 2) => Math.round((n + Number.EPSILON) * 10 ** dp) / 10 ** dp;

/** Block version applicable on a given date (blocks are effective-dated). */
export function blockOn(blocks: Block[], code: string, date: string): Block | undefined {
  return blocks
    .filter((b) => b.block_code === code && b.effective_from <= date && (!b.effective_to || b.effective_to >= date))
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
}

/** All blocks that existed on a date, in display order. */
export function blocksOn(blocks: Block[], date: string): Block[] {
  const codes = [...new Set(blocks.map((b) => b.block_code))];
  return codes.map((c) => blockOn(blocks, c, date)).filter((b): b is Block => !!b).sort((a, b) => a.sort_order - b.sort_order);
}

/** Target applicable on a date (latest effective_from <= date). */
export function targetOn(targets: Target[], date: string): Target | undefined {
  return [...targets].filter((t) => t.effective_from <= date).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
}

/** Instruction covering a date (latest created wins). */
export function instructionOn(instructions: Instruction[], date: string): Instruction | undefined {
  return instructions
    .filter((i) => !i.cancelled && i.valid_from <= date && i.valid_to >= date)
    .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
}

// ---------------------------------------------------------------------
// Meter readings
// ---------------------------------------------------------------------
export type ReadingCheck = { ok: true; m3: number } | { ok: false; error: string };

export function checkReadings(opening: number | null | undefined, closing: number | null | undefined): ReadingCheck {
  if (opening === null || opening === undefined || Number.isNaN(opening)) return { ok: false, error: 'Opening reading missing' };
  if (closing === null || closing === undefined || Number.isNaN(closing)) return { ok: false, error: 'Closing reading missing' };
  if (opening < 0 || closing < 0) return { ok: false, error: 'Readings cannot be negative' };
  if (closing < opening)
    return { ok: false, error: `Closing reading (${closing}) is LOWER than opening reading (${opening}). Check the meter again. If the meter was replaced, report a meter problem.` };
  return { ok: true, m3: round(closing - opening, 3) };
}

/** Parse a meter reading typed by the operator: "20 819", "20,819", "20819.4", "20819,4". */
export function parseReading(text: string): number | null {
  const t = text.trim().replace(/\s/g, '');
  if (!t) return null;
  let norm = t;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) norm = t.replace(/,/g, '');        // 20,819 or 20,819.5
  else if (/^\d+,\d{1,3}$/.test(t) && !/^\d{1,3},\d{3}$/.test(t)) norm = t.replace(',', '.'); // 20819,4 decimal comma
  else if (/^\d{1,3},\d{3}$/.test(t)) norm = t.replace(',', '');              // 20,819
  const n = Number(norm);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// ---------------------------------------------------------------------
// Session-level figures
// ---------------------------------------------------------------------
export interface SessionFigures {
  m3: number | null;
  litres: number | null;
  blockMinutesTotal: number;              // Σ minutes per block (NOT system time)
  scheduledOperatingMinutes: number;      // Σ block minutes ÷ blocks running simultaneously
  elapsedMinutes: number | null;          // clock time between START and STOP
  operatingMinutes: number | null;        // best figure for actual system operating time
  operatingBasis: 'override' | 'measured' | 'scheduled' | null;
  flowLitresPerHour: number | null;
}

export function sessionFigures(s: Session): SessionFigures {
  const check = checkReadings(s.opening_reading, s.closing_reading);
  const m3 = check.ok ? check.m3 : null;
  const litres = m3 === null ? null : round(m3 * 1000, 1);
  const done = s.blocks.filter((b) => b.completed);
  const blockMinutesTotal = done.reduce((t, b) => t + (b.actual_minutes ?? b.planned_minutes ?? 0), 0);
  const simultaneous = Math.max(1, s.blocks_simultaneous || 1);
  const scheduledOperatingMinutes = round(blockMinutesTotal / simultaneous, 1);
  const elapsedMinutes =
    s.started_at && s.ended_at ? round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000, 1) : null;

  let operatingMinutes: number | null = null;
  let operatingBasis: SessionFigures['operatingBasis'] = null;
  if (s.operating_minutes_override != null) {
    operatingMinutes = s.operating_minutes_override; operatingBasis = 'override';
  } else if (elapsedMinutes !== null && elapsedMinutes > 0 && s.source === 'app') {
    operatingMinutes = Math.max(0, round(elapsedMinutes - (s.interruption_minutes || 0), 1)); operatingBasis = 'measured';
  } else if (scheduledOperatingMinutes > 0) {
    operatingMinutes = scheduledOperatingMinutes; operatingBasis = 'scheduled';
  }
  const flowLitresPerHour = litres !== null && operatingMinutes ? round(litres / (operatingMinutes / 60), 0) : null;
  return { m3, litres, blockMinutesTotal, scheduledOperatingMinutes, elapsedMinutes, operatingMinutes, operatingBasis, flowLitresPerHour };
}

// ---------------------------------------------------------------------
// Daily figures — combines every session of the day without double counting
// ---------------------------------------------------------------------
export interface BlockDay {
  block_code: string; minutes: number; trees: number; hectares: number;
  estimatedLitres: number | null;   // ESTIMATE: allocated from the single main meter by trees × minutes
}

export interface DayFigures {
  date: string;
  sessions: number;
  m3: number | null;
  litres: number | null;
  blocksIrrigated: number;
  trees: number;
  hectares: number;
  litresPerTree: number | null;
  litresPerHectare: number | null;
  depthMm: number | null;
  targetLitresPerTree: number | null;
  targetLitres: number | null;
  pctOfTarget: number | null;
  operatingMinutes: number | null;
  flowLitresPerHour: number | null;
  minutesPerBlock: number | null;     // most common minutes per block that day
  blocks: BlockDay[];
  hasUnconfirmed: boolean;
  openingReading: number | null;
  closingReading: number | null;
  inProgress: boolean;
}

export interface DayContext { blocks: Block[]; targets: Target[]; instructions?: Instruction[] }

export function dayFigures(date: string, sessionsAll: Session[], ctx: DayContext): DayFigures {
  const sessions = sessionsAll.filter((s) => s.farm_date === date && s.status !== 'void');
  const completed = sessions.filter((s) => s.status === 'completed');
  let m3: number | null = null;
  let operating = 0; let operatingKnown = false;
  for (const s of completed) {
    const f = sessionFigures(s);
    if (f.m3 !== null) m3 = round((m3 ?? 0) + f.m3, 3);
    if (f.operatingMinutes !== null) { operating += f.operatingMinutes; operatingKnown = true; }
  }
  const litres = m3 === null ? null : round(m3 * 1000, 1);

  // Each block counted once per day even if irrigated in two sessions.
  const perBlock = new Map<string, BlockDay>();
  for (const s of completed) {
    for (const b of s.blocks.filter((x) => x.completed)) {
      const ver = blockOn(ctx.blocks, b.block_code, date);
      const trees = b.trees_snapshot ?? ver?.trees ?? 0;
      const ha = b.hectares_snapshot ?? ver?.hectares ?? 0;
      const prev = perBlock.get(b.block_code);
      const mins = b.actual_minutes ?? b.planned_minutes ?? 0;
      if (prev) prev.minutes += mins;
      else perBlock.set(b.block_code, { block_code: b.block_code, minutes: mins, trees, hectares: Number(ha), estimatedLitres: null });
    }
  }
  const blocks = [...perBlock.values()].sort((a, b) => a.block_code.localeCompare(b.block_code));
  const trees = blocks.reduce((t, b) => t + b.trees, 0);
  const hectares = round(blocks.reduce((t, b) => t + b.hectares, 0), 3);

  // Estimated allocation per block (single main meter ⇒ NOT measured).
  const weight = blocks.reduce((t, b) => t + b.trees * b.minutes, 0);
  if (litres !== null && weight > 0) for (const b of blocks) b.estimatedLitres = round((litres * b.trees * b.minutes) / weight, 0);

  const snapshotTarget = completed.find((s) => s.target_litres_per_tree != null)?.target_litres_per_tree;
  const instr = ctx.instructions ? instructionOn(ctx.instructions, date) : undefined;
  const targetLpt = snapshotTarget ?? instr?.target_litres_per_tree ?? targetOn(ctx.targets, date)?.litres_per_tree ?? null;
  const targetLitres = targetLpt !== null && trees > 0 ? round(trees * targetLpt, 1) : null;

  const minuteCounts = new Map<number, number>();
  for (const b of blocks) minuteCounts.set(b.minutes, (minuteCounts.get(b.minutes) ?? 0) + 1);
  const minutesPerBlock = blocks.length ? [...minuteCounts.entries()].sort((a, b) => b[1] - a[1])[0][0] : null;

  const sortedByOpen = [...completed].sort((a, b) => a.opening_reading - b.opening_reading);
  return {
    date,
    sessions: completed.length,
    m3,
    litres,
    blocksIrrigated: blocks.length,
    trees,
    hectares,
    litresPerTree: litres !== null && trees > 0 ? round(litres / trees, 2) : null,
    litresPerHectare: litres !== null && hectares > 0 ? round(litres / hectares, 0) : null,
    depthMm: litres !== null && hectares > 0 ? round(litres / (hectares * 10000), 2) : null,
    targetLitresPerTree: targetLpt,
    targetLitres,
    pctOfTarget: litres !== null && targetLitres ? round((litres / targetLitres) * 100, 2) : null,
    operatingMinutes: operatingKnown ? round(operating, 1) : null,
    flowLitresPerHour: litres !== null && operatingKnown && operating > 0 ? round(litres / (operating / 60), 0) : null,
    minutesPerBlock,
    blocks,
    hasUnconfirmed: completed.some((s) => s.confidence !== 'confirmed'),
    openingReading: sortedByOpen[0]?.opening_reading ?? null,
    closingReading: sortedByOpen.length ? sortedByOpen[sortedByOpen.length - 1].closing_reading : null,
    inProgress: sessions.some((s) => s.status === 'in_progress'),
  };
}

/** Gaps between consecutive sessions on the same meter (unaccounted water). */
export interface MeterGap { meter_id: string; afterSessionId: string; beforeSessionId: string; fromReading: number; toReading: number; m3: number; date: string }
export function meterGaps(sessions: Session[], toleranceM3 = 0.5): MeterGap[] {
  const out: MeterGap[] = [];
  const byMeter = new Map<string, Session[]>();
  for (const s of sessions.filter((x) => x.status === 'completed')) {
    byMeter.set(s.meter_id, [...(byMeter.get(s.meter_id) ?? []), s]);
  }
  for (const [meter, list] of byMeter) {
    list.sort((a, b) => a.opening_reading - b.opening_reading || a.farm_date.localeCompare(b.farm_date));
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]; const cur = list[i];
      const diff = round(cur.opening_reading - (prev.closing_reading ?? prev.opening_reading), 3);
      if (Math.abs(diff) > toleranceM3)
        out.push({ meter_id: meter, afterSessionId: prev.id, beforeSessionId: cur.id, fromReading: prev.closing_reading ?? 0, toReading: cur.opening_reading, m3: diff, date: cur.farm_date });
    }
  }
  return out;
}

// ---------------------------------------------------------------------
// Traffic light
// ---------------------------------------------------------------------
export type Light = 'green' | 'orange' | 'red' | 'grey';
export interface LightInput {
  figures: DayFigures | null;
  target: Target | undefined;
  report: DailyReport | undefined;
  instruction: Instruction | undefined;
  majorProblemOpen: boolean;
  reportDue: boolean;          // scheduled day whose report deadline has passed
}

export function trafficLight(x: LightInput): { light: Light; reason: string } {
  if (x.instruction?.suspended) return { light: 'grey', reason: `Irrigation suspended by management${x.instruction.suspension_reason ? ': ' + x.instruction.suspension_reason : ''}` };
  if (x.report?.no_irrigation && x.report.status !== 'void') {
    if (x.report.no_irrigation_reason === 'rainfall' || x.report.no_irrigation_reason === 'management_instruction')
      return { light: 'grey', reason: 'No irrigation — intentional (' + x.report.no_irrigation_reason.replace('_', ' ') + ')' };
    return { light: 'orange', reason: 'No irrigation — ' + (x.report.no_irrigation_reason ?? '').replace('_', ' ') };
  }
  if (x.majorProblemOpen) return { light: 'red', reason: 'Major irrigation problem reported' };
  const f = x.figures;
  if (!f || (f.sessions === 0 && !f.inProgress)) {
    if (x.reportDue) return { light: 'red', reason: 'Report missing' };
    if (!x.instruction) return { light: 'grey', reason: 'No irrigation scheduled' };
    return { light: 'grey', reason: 'Awaiting irrigation' };
  }
  if (f.inProgress && f.sessions === 0) return { light: 'orange', reason: 'Irrigation in progress' };
  if (f.pctOfTarget === null || !x.target) return { light: 'orange', reason: 'Target could not be calculated' };
  const p = f.pctOfTarget;
  const t = x.target;
  if (p >= t.green_min_pct && p <= t.green_max_pct) return { light: 'green', reason: 'Within target range' };
  if (p < t.orange_min_pct) return { light: 'red', reason: `Significantly below target (${p}%)` };
  if (p > t.red_above_pct) return { light: 'red', reason: `Significantly above target (${p}%)` };
  return { light: 'orange', reason: p < t.green_min_pct ? `Below target (${p}%)` : `Above target (${p}%)` };
}

// ---------------------------------------------------------------------
// Rainfall
// ---------------------------------------------------------------------
export interface RainStats {
  today: number | null; last7: number; last30: number; week: number; month: number; year: number;
  daysRecorded30: number;
}
/** One value per date: when several gauges exist, the average of gauges that day. */
export function rainByDate(rows: Rainfall[]): Map<string, number> {
  const acc = new Map<string, number[]>();
  for (const r of rows.filter((x) => !x.void)) acc.set(r.farm_date, [...(acc.get(r.farm_date) ?? []), Number(r.mm)]);
  const out = new Map<string, number>();
  for (const [d, v] of acc) out.set(d, round(v.reduce((a, b) => a + b, 0) / v.length, 1));
  return out;
}

export function rainStats(rows: Rainfall[], today: string): RainStats {
  const by = rainByDate(rows);
  const sumBetween = (from: string, to: string) => {
    let t = 0; for (const [d, v] of by) if (d >= from && d <= to) t += v; return round(t, 1);
  };
  const [y, m] = today.split('-');
  const wk = isoWeek(today);
  let week = 0; for (const [d, v] of by) if (isoWeek(d) === wk && d <= today) week += v;
  let days30 = 0; for (const d of by.keys()) if (d > addDays(today, -30) && d <= today) days30++;
  return {
    today: by.get(today) ?? null,
    last7: sumBetween(addDays(today, -6), today),
    last30: sumBetween(addDays(today, -29), today),
    week: round(week, 1),
    month: sumBetween(`${y}-${m}-01`, today),
    year: sumBetween(`${y}-01-01`, today),
    daysRecorded30: days30,
  };
}

/** 1 mm over 1 ha = 10 m³ = 10,000 L.  Gross volume — NOT effective rainfall. */
export function rainVolumeLitres(mm: number, hectares: number): number {
  return round(mm * hectares * 10000, 0);
}
/** Effective rainfall only when management has configured AND approved a percentage. */
export function effectiveRainMm(mm: number, cfg: { effective_rainfall_pct: number | null; approved_by: string | null } | undefined): number | null {
  if (!cfg || cfg.effective_rainfall_pct == null || !cfg.approved_by) return null;
  return round((mm * cfg.effective_rainfall_pct) / 100, 1);
}

// ---------------------------------------------------------------------
// Period series — missing days stay MISSING (null), never zero
// ---------------------------------------------------------------------
export type DayState = 'irrigated' | 'no_irrigation' | 'suspended' | 'missing' | 'in_progress';
export interface SeriesPoint { date: string; state: DayState; figures: DayFigures | null; rainMm: number | null }

export function dailySeries(from: string, to: string, sessions: Session[], reports: DailyReport[], rain: Rainfall[], ctx: DayContext): SeriesPoint[] {
  const rainMap = rainByDate(rain);
  const reportMap = new Map(reports.filter((r) => r.status !== 'void').map((r) => [r.farm_date, r]));
  const datesWithSessions = new Set(sessions.filter((s) => s.status !== 'void').map((s) => s.farm_date));
  return dateRange(from, to).map((date) => {
    const rep = reportMap.get(date);
    const instr = ctx.instructions ? instructionOn(ctx.instructions, date) : undefined;
    let state: DayState = 'missing';
    let figures: DayFigures | null = null;
    if (datesWithSessions.has(date)) {
      figures = dayFigures(date, sessions, ctx);
      state = figures.sessions > 0 ? 'irrigated' : 'in_progress';
    } else if (rep?.no_irrigation) state = 'no_irrigation';
    else if (instr?.suspended) state = 'suspended';
    return { date, state, figures, rainMm: rainMap.get(date) ?? null };
  });
}

export interface PeriodSummary {
  key: string; from: string; to: string; days: number; daysIrrigated: number; daysNoIrrigation: number; daysMissing: number;
  litres: number; m3: number; avgLitresPerTreePerIrrigatedDay: number | null; litresPerHectare: number | null;
  targetLitres: number; pctOfTarget: number | null; rainMm: number; operatingMinutes: number;
}

export function summarise(points: SeriesPoint[], by: 'week' | 'month' | 'year', orchardHectares: number): PeriodSummary[] {
  const keyOf = (d: string) => (by === 'week' ? isoWeek(d) : by === 'month' ? d.slice(0, 7) : d.slice(0, 4));
  const groups = new Map<string, SeriesPoint[]>();
  for (const p of points) groups.set(keyOf(p.date), [...(groups.get(keyOf(p.date)) ?? []), p]);
  return [...groups.entries()].map(([key, ps]) => {
    const irrigated = ps.filter((p) => p.state === 'irrigated' && p.figures);
    const litres = round(irrigated.reduce((t, p) => t + (p.figures!.litres ?? 0), 0), 0);
    const target = round(irrigated.reduce((t, p) => t + (p.figures!.targetLitres ?? 0), 0), 0);
    const lpt = irrigated.filter((p) => p.figures!.litresPerTree !== null);
    return {
      key, from: ps[0].date, to: ps[ps.length - 1].date, days: ps.length,
      daysIrrigated: irrigated.length,
      daysNoIrrigation: ps.filter((p) => p.state === 'no_irrigation' || p.state === 'suspended').length,
      daysMissing: ps.filter((p) => p.state === 'missing').length,
      litres, m3: round(litres / 1000, 1),
      avgLitresPerTreePerIrrigatedDay: lpt.length ? round(lpt.reduce((t, p) => t + p.figures!.litresPerTree!, 0) / lpt.length, 2) : null,
      litresPerHectare: orchardHectares > 0 ? round(litres / orchardHectares, 0) : null,
      targetLitres: target,
      pctOfTarget: target > 0 ? round((litres / target) * 100, 1) : null,
      rainMm: round(ps.reduce((t, p) => t + (p.rainMm ?? 0), 0), 1),
      operatingMinutes: round(irrigated.reduce((t, p) => t + (p.figures!.operatingMinutes ?? 0), 0), 0),
    };
  });
}
