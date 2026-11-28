import { describe, expect, it } from 'vitest';
import { demoSprayProgram } from '../data/demoSpray';
import { fmtQty, harvestFrom, mixFor, productUnit, programStatus, seasonStart } from './spray';

const prog = demoSprayProgram();
const early = prog.steps.find((s) => s.growth_stage === 'Early Maturity')!;

describe('spray program', () => {
  it('has the 10 sprays from Martin\'s Master Generic sheet', () => {
    expect(prog.steps).toHaveLength(10);
    expect(prog.steps.flatMap((s) => s.products)).toHaveLength(52);
  });

  it('reproduces the spreadsheet\'s cost per hectare (per-100 L and per-ha doses)', () => {
    expect(mixFor(early, 1, 2000, 1000).costPerHa).toBe(3817);
    expect(mixFor(prog.steps[1], 1, 2000, 1000).costPerHa).toBe(737.5);
  });

  it('works out the tank mix for the blocks being sprayed', () => {
    const m = mixFor(early, 2.06, 2000, 1000);          // blocks 1 + 2
    expect(m.water).toBe(4120);
    expect(m.tanks).toBe(5); expect(m.fullTanks).toBe(4); expect(m.lastTankLitres).toBe(120);
    const cormoran = m.lines.find((l) => l.product.trade_name === 'Cormoran')!;
    expect(cormoran.total).toBeCloseTo(3.09, 3);          // 0.075 L per 100 L × 4,120 L
    expect(cormoran.perTank).toBeCloseTo(0.75, 3);        // per 1,000 L tank
    const bostrin = m.lines.find((l) => l.product.trade_name === 'Bostrin/Prevent')!;
    expect(bostrin.total).toBeCloseTo(1.648, 3);          // 0.8 per ha × 2.06 ha
    expect(fmtQty(0.75, 'L')).toBe('750 ml');
  });

  it('knows powders from liquids and withholding periods', () => {
    expect(productUnit('Thiatox 250 WDG')).toBe('kg');
    expect(productUnit('Samurai 20 SC')).toBe('L');
    expect(prog.steps.flatMap((s) => s.products).find((p) => p.trade_name === 'Bulldock 125 SC')!.phi_days).toBe(14);
    expect(harvestFrom({ applied_on: '2027-02-01', products: [{ trade_name: 'Bulldock', quantity: 1, unit: 'L', phi_days: 14 }, { trade_name: 'x', quantity: 1, unit: 'L', phi_days: null }] })).toBe('2027-02-15');
  });

  it('tracks the season from 1 July and suggests the next spray', () => {
    expect(seasonStart('2026-11-28')).toBe('2026-07-01');
    expect(seasonStart('2027-03-01')).toBe('2026-07-01');
    const dates: Record<number, string> = { 1: '2026-06-10', 2: '2026-08-10', 3: '2026-09-10', 4: '2026-11-10' };
    const apps = [1, 2, 3, 4].map((n) => ({ id: String(n), step_id: n, applied_on: dates[n], block_codes: [], hectares: 10.24, water_litres: null,
      products: [{ trade_name: 'Samurai', quantity: 1, unit: 'L', phi_days: 56 }], sprayed_by: null, wind: null, notes: null, photo_path: null }));
    const st = programStatus(prog, apps, '2026-11-28');
    expect(st.next!.growth_stage).toBe('Early Maturity');  // step 1 (June) was last season
    expect(st.steps[0].done).toHaveLength(0);
    expect(st.harvestFrom).toBe('2027-01-05');             // 10 Nov + 56 days
    expect(st.unconfirmed).toEqual(['Goliath WS', 'Mariphos/Hygrophos']);
  });
});
