// =====================================================================
// Daily irrigation recommendation from the advisor's weekly program
// (e.g. Agriwiz), adjusted for recent rain and the hand-auger check.
// Deterministic and explainable: every number carries the reason for it.
// Management approves the result with one tap; that approval becomes
// Levy's instruction for the day.
// =====================================================================
import type { AugerCheck, Block, IrrigationField, IrrigationRules, ProgramWeek, Rainfall, Session, SoilFeel } from '../data/types';
import { addDays, weekStart } from './format';
import { blockOn, blocksOn, round } from './calc';

export const DEFAULT_RULES: IrrigationRules = {
  emitter_lph: 30, skip_rain_mm_48h: 15, reduce_rain_mm_48h: 6, reduce_factor: 0.5,
  auger_wet: 0, auger_moist: 0.5, auger_slightly_moist: 1, auger_dry: 1, auger_valid_days: 2, tree_area_m2: 32,
};

export const FEEL_LABELS: Record<SoilFeel, { label: string; hint: string }> = {
  dry: { label: 'Dry', hint: 'Crumbles, no colour on the hand' },
  slightly_moist: { label: 'Slightly moist', hint: 'Holds together a little, falls apart' },
  moist: { label: 'Moist', hint: 'Forms a ball, hand feels cool and damp' },
  wet: { label: 'Wet', hint: 'Sticky, water shows when squeezed' },
};
const FEEL_ORDER: SoilFeel[] = ['dry', 'slightly_moist', 'moist', 'wet'];

export interface FieldPlan {
  field_code: string; name: string; trees: number;
  week_start: string | null; times_per_week: number;
  program_litres_day: number | null;      // advisor: litres per tree per day, excluding rain
  program_litres_event: number | null;    // litres per tree on an irrigation day (4×/week rows spread over fewer days)
  factor: number;                         // 0 = skip, 0.5 = half, 1 = full program
  irrigate_today: boolean;
  litres_per_tree: number;                // recommended for today
  minutes: number;                        // what this field alone would need (information only)
  soil: SoilFeel | null;
  reasons: string[];
}
export interface DayPlan {
  date: string; available: boolean; irrigate: boolean;
  fields: FieldPlan[];
  litres_per_tree: number;                // tree-weighted average over the fields — every block gets this
  minutes_per_block: number;              // the same for every block
  lph_per_tree: number;                   // litres per tree per hour used to turn litres into minutes
  rain_mm_48h: number; reasons: string[]; warnings: string[];
}

/** The program week covering a date: the latest week starting on/before the date's Monday, at most 13 days old. */
export function programWeekFor(weeks: ProgramWeek[], field: string, date: string): ProgramWeek | undefined {
  const mon = weekStart(date);
  const w = weeks.filter((x) => x.field_code === field && x.week_start <= mon).sort((a, b) => b.week_start.localeCompare(a.week_start))[0];
  return w && w.week_start >= addDays(mon, -13) ? w : undefined;
}

/** Root-zone state from an auger check: the drier of 20–40 cm and 40–60 cm (where the roots draw water). */
export function rootZoneFeel(c: Pick<AugerCheck, 'depth_0_20' | 'depth_20_40' | 'depth_40_60'>): SoilFeel | null {
  const deep = [c.depth_20_40, c.depth_40_60].filter(Boolean) as SoilFeel[];
  const use = deep.length ? deep : ([c.depth_0_20].filter(Boolean) as SoilFeel[]);
  if (!use.length) return null;
  return use.reduce((a, b) => (FEEL_ORDER.indexOf(a) <= FEEL_ORDER.indexOf(b) ? a : b));
}

/** Latest auger check for a field (or for the whole orchard) that is still valid on the date. */
export function latestAuger(checks: AugerCheck[], field: string, date: string, validDays: number): AugerCheck | undefined {
  return checks
    .filter((c) => (c.field_code === field || !c.field_code) && c.check_date <= date && c.check_date > addDays(date, -validDays))
    .sort((a, b) => b.checked_at.localeCompare(a.checked_at))[0];
}

const days = (d: string) => Date.parse(d + 'T00:00:00Z') / 86400000;

export interface PlanInput {
  date: string; fields: IrrigationField[]; weeks: ProgramWeek[]; rain: Rainfall[]; augers: AugerCheck[];
  sessions: Session[]; blocks: Block[]; rules?: Partial<IrrigationRules>;
}

export function planDay(inp: PlanInput): DayPlan {
  const r = { ...DEFAULT_RULES, ...(inp.rules ?? {}) };
  const date = inp.date;
  const rain48 = round(inp.rain.filter((x) => !x.void && (x.farm_date === date || x.farm_date === addDays(date, -1))).reduce((t, x) => t + Number(x.mm), 0), 1);
  const reasons: string[] = []; const warnings: string[] = [];
  let rainFactor = 1;
  if (rain48 >= r.skip_rain_mm_48h) { rainFactor = 0; reasons.push(`${rain48} mm rain in the last 2 days (≥ ${r.skip_rain_mm_48h} mm) → no irrigation`); }
  else if (rain48 >= r.reduce_rain_mm_48h) { rainFactor = r.reduce_factor; reasons.push(`${rain48} mm rain in the last 2 days (≥ ${r.reduce_rain_mm_48h} mm) → ${Math.round(r.reduce_factor * 100)}% of the program`); }
  else if (rain48 > 0) reasons.push(`${rain48} mm rain in the last 2 days (about ${Math.round(rain48 * r.tree_area_m2)} L per tree) — too little to change the program`);

  // Days this week (Mon … yesterday) on which water was given, for 4×/week programs
  const mon = weekStart(date);
  const irrigatedDays = new Set(inp.sessions.filter((s) => s.status === 'completed' && s.farm_date >= mon && s.farm_date < date).map((s) => s.farm_date));
  const irrigatedYesterday = irrigatedDays.has(addDays(date, -1));

  // The whole orchard gets the same minutes (the system gives every block the same litres per tree per minute).
  // Litres per tree per hour: from the irrigation design of the blocks when known, else the program's emitter.
  const layout = blocksOn(inp.blocks, date).filter((b) => b.design_flow_lph && b.trees > 0);
  const f0 = inp.fields[0];
  const designLph = layout.length ? layout.reduce((t, b) => t + b.design_flow_lph!, 0) / layout.reduce((t, b) => t + b.trees, 0) : null;
  const lph = designLph ?? (f0?.emitter_lph || r.emitter_lph) * (f0?.emitters_per_tree || 1);
  const toMinutes = (l: number) => (l > 0 ? Math.max(5, Math.round((l / lph) * 60 / 5) * 5) : 0);
  const fields: FieldPlan[] = inp.fields.filter((f) => f.active).sort((a, b) => a.sort_order - b.sort_order).map((f) => {
    const w = programWeekFor(inp.weeks, f.code, date);
    const fr: string[] = [];
    if (!w) return { field_code: f.code, name: f.name, trees: f.trees ?? 0, week_start: null, times_per_week: 7, program_litres_day: null, program_litres_event: null,
      factor: 0, irrigate_today: false, litres_per_tree: 0, minutes: 0, soil: null, reasons: ['No program loaded for this week'] };
    const perEvent = round((w.litres_excl_rain * 7) / w.times_per_week, 1);
    fr.push(w.times_per_week === 7
      ? `Program week of ${w.week_start}: ${w.litres_excl_rain} L/tree/day (${w.minutes_excl_rain} min)`
      : `Program week of ${w.week_start}: ${w.times_per_week}× per week, ${perEvent} L/tree each time (${w.minutes_excl_rain} min)`);

    let dayOn = true;
    if (w.times_per_week < 7) {
      const needed = w.times_per_week - irrigatedDays.size;
      const left = 7 - (days(date) - days(mon));             // days left this week including today
      dayOn = needed > 0 && (!irrigatedYesterday || needed >= left);
      fr.push(dayOn ? `${irrigatedDays.size} of ${w.times_per_week} irrigations done this week → water today` : needed <= 0
        ? `${w.times_per_week} irrigations already done this week → rest day` : 'Watered yesterday → rest day (program alternates days)');
    }

    let factor = dayOn ? rainFactor : 0;
    const a = latestAuger(inp.augers, f.code, date, r.auger_valid_days);
    const soil = a ? rootZoneFeel(a) : null;
    if (soil && dayOn && rainFactor > 0) {
      const af = Number((r as any)['auger_' + soil] ?? 1);
      if (af < factor) { factor = af; fr.push(`Auger ${a!.check_date}: root zone ${FEEL_LABELS[soil].label.toLowerCase()} → ${af === 0 ? 'no irrigation' : Math.round(af * 100) + '% of the program'}`); }
      else fr.push(`Auger ${a!.check_date}: root zone ${FEEL_LABELS[soil].label.toLowerCase()} → keep the program`);
    }
    const litres = factor > 0 ? round(Math.round((perEvent * factor) * 2) / 2, 1) : 0;
    const minutes = toMinutes(litres);
    return { field_code: f.code, name: f.name, trees: f.trees ?? 0, week_start: w.week_start, times_per_week: w.times_per_week,
      program_litres_day: w.litres_excl_rain, program_litres_event: perEvent, factor, irrigate_today: litres > 0, litres_per_tree: litres, minutes, soil, reasons: fr };
  });

  const avail = fields.some((f) => f.week_start);
  // Average over the program's fields (tree-weighted), because all blocks get the same water
  const prog = fields.filter((f) => f.week_start);
  const trees = prog.reduce((t, f) => t + (f.trees || 1), 0);
  const litres = trees ? round(Math.round((prog.reduce((t, f) => t + f.litres_per_tree * (f.trees || 1), 0) / trees) * 2) / 2, 1) : 0;
  const minutes = toMinutes(litres);
  if (litres > 0) reasons.push(`Same water for all blocks: average ${litres} L per tree ÷ ${round(lph, 1)} L/h per tree${designLph ? ' (irrigation design, all blocks)' : ''} = ${minutes} min per block`);
  if (designLph && litres > 0 && f0) {
    const pw = prog.map((f) => programWeekFor(inp.weeks, f.field_code, date)!).filter(Boolean);
    const progMin = pw.length ? Math.round(pw.reduce((t, w) => t + w.minutes_excl_rain, 0) / pw.length) : null;
    if (progMin) reasons.push(`The program's ${progMin} min assumes ${f0.emitter_lph || r.emitter_lph} L/h per tree; your sprinklers give about ${Math.round(lph)} L/h, so the time is shorter for the same litres`);
  }
  if (!avail) warnings.push('No irrigation program loaded for this week — load the advisor\'s new program in Farm settings.');
  if (avail && !inp.augers.some((c) => c.check_date > addDays(date, -r.auger_valid_days) && c.check_date <= date))
    warnings.push(`No auger check in the last ${r.auger_valid_days} day(s) — ask Levy to check the soil before irrigating.`);
  const flow = flowCheck(inp.sessions, inp.blocks, date, (inp.fields[0]?.emitter_lph || r.emitter_lph) / 60);
  if (flow.warning) warnings.push(flow.warning);
  return { date, available: avail, irrigate: litres > 0, fields, litres_per_tree: litres, minutes_per_block: minutes, lph_per_tree: round(lph, 1), rain_mm_48h: rain48, reasons, warnings };
}

/** Compares the meter's litres per tree per minute (last 14 days) with the design emitter rate. */
export function flowCheck(sessions: Session[], blocks: Block[], date: string, designLpm: number): { measuredLpm: number | null; ratio: number | null; warning: string | null } {
  let litres = 0; let treeMinutes = 0; let expected = 0; let allDesign = true;
  for (const s of sessions) {
    if (s.status !== 'completed' || s.closing_reading == null || s.farm_date < addDays(date, -14) || s.farm_date >= date) continue;
    let tm = 0; let ex = 0;
    for (const b of s.blocks.filter((x) => x.completed)) {
      const mins = b.actual_minutes ?? b.planned_minutes ?? 0; const blk = blockOn(blocks, b.block_code, s.farm_date);
      const trees = b.trees_snapshot ?? blk?.trees ?? 0;
      tm += mins * trees;
      if (blk?.design_flow_lph) ex += blk.design_flow_lph * mins / 60; else { allDesign = false; ex += trees * mins * designLpm; }
    }
    if (!tm) continue;
    litres += (s.closing_reading - s.opening_reading) * 1000; treeMinutes += tm; expected += ex;
  }
  if (!treeMinutes || litres <= 0) return { measuredLpm: null, ratio: null, warning: null };
  const m = round(litres / treeMinutes, 2); const ratio = round(litres / expected, 2);
  const basis = allDesign ? `the irrigation design expects ${round(expected / treeMinutes, 2)}` : `the program assumes ${round(designLpm, 2)} (${Math.round(designLpm * 60)} L/h drippers)`;
  const warning = ratio > 1.25 || ratio < 0.75
    ? `The meter shows ${m} L per tree per minute, but ${basis} — ${ratio > 1 ? 'trees may be getting more water than planned' : 'trees may be getting less water than planned (blocked sprinklers, low pressure or leaks?)'} (×${ratio}). Do a bucket test on a few sprinklers.`
    : null;
  return { measuredLpm: m, ratio, warning };
}

/** Text Levy sees under the instruction. */
export function planNotes(p: DayPlan): string {
  return p.irrigate ? `All blocks ${p.minutes_per_block} min (about ${p.litres_per_tree} L per tree)` : 'No irrigation'
}
