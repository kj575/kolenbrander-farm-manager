// Spray program helpers: tank mixes, cost per hectare, withholding periods.
import type { SprayApplication, SprayProduct, SprayProgram, SprayStep } from '../data/types';
import { addDays } from './format';
import { round } from './calc';

/** kg for powders/granules (WP, WG, WDG, WS, SP, DF), L for liquids (SC, EC, SL, DS …). */
export function productUnit(trade: string): 'kg' | 'L' {
  return /\b(WP|WG|WDG|WS|SP|DF|GR)\b/i.test(trade) ? 'kg' : 'L';
}
export const doseLabel = (p: Pick<SprayProduct, 'dose' | 'dose_unit' | 'trade_name'>) =>
  `${p.dose} ${productUnit(p.trade_name)} ${p.dose_unit === 'per_100l' ? 'per 100 L water' : 'per ha'}`;

/** Amount of a product for an area (ha) sprayed at water_l_per_ha. */
export function productAmount(p: Pick<SprayProduct, 'dose' | 'dose_unit'>, hectares: number, waterPerHa: number): number {
  return p.dose_unit === 'per_100l' ? (p.dose * hectares * waterPerHa) / 100 : p.dose * hectares;
}

export interface MixLine { product: SprayProduct; unit: 'kg' | 'L'; total: number; perTank: number }
export interface Mix { hectares: number; water: number; tankLitres: number; tanks: number; fullTanks: number; lastTankLitres: number; lines: MixLine[]; costPerHa: number; cost: number }

export function mixFor(step: SprayStep, hectares: number, waterPerHa: number, tankLitres: number): Mix {
  const water = round(hectares * waterPerHa, 0);
  const tanks = tankLitres > 0 ? Math.ceil(water / tankLitres) : 1;
  const fullTanks = tankLitres > 0 ? Math.floor(water / tankLitres) : 1;
  const lastTankLitres = round(water - fullTanks * tankLitres, 0);
  const lines = step.products.map((p) => {
    const total = productAmount(p, hectares, waterPerHa);
    return { product: p, unit: productUnit(p.trade_name), total: round(total, 3), perTank: water ? round((total * Math.min(tankLitres, water)) / water, 3) : 0 };
  });
  const costPerHa = round(step.products.reduce((t, p) => t + productAmount(p, 1, waterPerHa) * (p.price_per_unit ?? 0), 0), 2);
  return { hectares, water, tankLitres, tanks, fullTanks, lastTankLitres, lines, costPerHa, cost: round(costPerHa * hectares, 2) };
}

/** Earliest date the fruit may be harvested after a spray (applied date + longest withholding period). */
export function harvestFrom(a: Pick<SprayApplication, 'applied_on' | 'products'>): string | null {
  const phi = Math.max(0, ...a.products.map((p) => p.phi_days ?? 0));
  return phi ? addDays(a.applied_on, phi) : null;
}

/** Season starts 1 July (pre-season spray) — returns the season's first day for a date. */
export function seasonStart(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return `${m >= 7 ? y : y - 1}-07-01`;
}

/** Program steps with what has been done this season, and the next one due. */
export function programStatus(program: SprayProgram, apps: SprayApplication[], today: string) {
  const since = seasonStart(today);
  const season = apps.filter((a) => a.applied_on >= since && a.applied_on <= today);
  const steps = program.steps.map((s) => ({ step: s, done: season.filter((a) => a.step_id === s.id).sort((a, b) => b.applied_on.localeCompare(a.applied_on)) }));
  const lastDone = Math.max(-1, ...steps.map((s, i) => (s.done.length ? i : -1)));   // the step after the latest one sprayed
  const next = steps[lastDone + 1]?.step ?? null;
  const harvest = season.map(harvestFrom).filter(Boolean).sort().pop() ?? null;
  return { steps, next, harvestFrom: harvest, unconfirmed: [...new Set(program.steps.flatMap((s) => s.products.filter((p) => !p.unit_confirmed).map((p) => p.trade_name)))] };
}

export const fmtQty = (n: number, unit: string) => (n >= 10 ? `${round(n, 1)} ${unit}` : n >= 1 ? `${round(n, 2)} ${unit}` : unit === 'L' ? `${Math.round(n * 1000)} ml` : `${Math.round(n * 1000)} g`);
