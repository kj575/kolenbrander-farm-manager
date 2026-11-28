import { describe, expect, it } from 'vitest';
import { DEMO_FERT_PROGRAM } from '../data/demoFert';
import { averageProducts, reminders } from './fertiliser';

const byDate = (d: string, kind = 'fertiliser') => DEMO_FERT_PROGRAM.find((i) => i.item_date === d && i.kind === kind)!;

describe('fertiliser program', () => {
  it('has the Agriwiz schedule: 7 fertiliser applications, foliar feeds and orchard tasks', () => {
    expect(DEMO_FERT_PROGRAM).toHaveLength(31);
    expect(DEMO_FERT_PROGRAM.filter((i) => i.kind === 'fertiliser')).toHaveLength(7);
  });

  it('averages the three fields and works out the whole orchard', () => {
    const [k] = averageProducts(structuredClone(byDate('2026-11-23')), 10.24, 3120);
    expect(k.product).toBe('K2SO4 (42% K)');
    expect(k.kgPerHa).toBeCloseTo(108.9, 1);          // (107 + 95.7 + 124) / 3
    expect(k.gPerTree).toBe(348);                     // (341 + 306 + 396) / 3
    expect(k.totalKg).toBeCloseTo(1115.1, 1);         // × 10.24 ha
    expect(k.bags50).toBe(22.3);
  });

  it('lists every product of a mixed application, with small amounts in grams', () => {
    const a = averageProducts(structuredClone(byDate('2026-08-31')), 10.24, 3120);
    expect(a.map((x) => x.product)).toEqual(['LAN (28% N)', 'K2SO4 (42% K)', 'Solubor (20% B)', 'ZnSO4 (21% Zn)', 'Sodium molybdate (NaMo)']);
    expect(a[0].kgPerHa).toBeCloseTo(42, 1);
    expect(a[4].totalKg).toBeCloseTo(0.82, 2);
  });

  it('uses the orchard\'s trees when the advisor gives no grams per plant (gypsum)', () => {
    const [g] = averageProducts(structuredClone(byDate('2026-03-16', 'soil')), 10.24, 3120);
    expect(g.kgPerHa).toBeCloseTo(1177, 0);
    expect(g.gPerTree).toBe(3863);
  });

  it('reminds what is due this week, what is overdue, and what is coming', () => {
    const r = reminders(DEMO_FERT_PROGRAM, [], '2026-11-28');
    const of = (w: string) => r.filter((x) => x.when === w).map((x) => `${x.item.item_date} ${x.item.title}`);
    expect(of('this_week')).toEqual(['2026-11-23 Potassium (nut fill)']);
    expect(of('overdue')).toEqual(['2026-11-02 Nitrogen', '2026-11-09 Annual soil, leaf and water analysis', '2026-11-09 Phytophthora check', '2026-11-16 Foliar spray with nut-borer spray']);
    expect(of('upcoming')).toEqual(['2026-11-30 Water-shoot control']);
    const done = [{ id: 'x', item_id: r.find((x) => x.item.title === 'Nitrogen')!.item.id, done_on: '2026-11-05', status: 'done' as const, products: [], block_codes: [], done_by: null, notes: null }];
    expect(reminders(DEMO_FERT_PROGRAM, done, '2026-11-28').find((x) => x.item.title === 'Nitrogen')!.when).toBe('past');
  });
});
