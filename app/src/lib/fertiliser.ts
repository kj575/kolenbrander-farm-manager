// Fertiliser program: one average dose for the whole orchard (the farm applies the
// same over all blocks — average of the advisor's fields), and weekly reminders.
import type { ProgramDone, ProgramItem } from '../data/types';
import { addDays, weekStart } from './format';
import { round } from './calc';

export interface AvgProduct { product: string; kgPerHa: number; gPerTree: number; totalKg: number; bags50: number; fields: number }

/** Simple average of the advisor's fields, then amounts for the orchard (hectares, trees). */
export function averageProducts(item: ProgramItem, hectares: number, trees: number): AvgProduct[] {
  const names = [...new Set([...item.products].sort((a, b) => a.sort_order - b.sort_order).map((p) => p.product))];
  return names.map((product) => {
    const rows = item.products.filter((p) => p.product === product);
    const kgPerHa = rows.reduce((t, p) => t + p.kg_per_ha, 0) / rows.length;
    const withG = rows.filter((p) => p.g_per_plant != null);
    const totalKg = kgPerHa * hectares;
    const gPerTree = withG.length ? withG.reduce((t, p) => t + p.g_per_plant!, 0) / withG.length : trees ? (totalKg * 1000) / trees : 0;
    return { product, kgPerHa: round(kgPerHa, 2), gPerTree: round(gPerTree, gPerTree < 10 ? 2 : 0), totalKg: round(totalKg, totalKg < 10 ? 2 : 1), bags50: round(totalKg / 50, 1), fields: rows.length };
  });
}

export interface ItemStatus { item: ProgramItem; done: ProgramDone | null; when: 'overdue' | 'this_week' | 'upcoming' | 'past' | 'later' }

/** Reminders: what is due this week, overdue (up to 4 weeks back, not done) and coming up (next 2 weeks). */
export function reminders(items: ProgramItem[], done: ProgramDone[], today: string): ItemStatus[] {
  const mon = weekStart(today);
  return items.map((item) => {
    const d = done.filter((x) => x.item_id === item.id).sort((a, b) => b.done_on.localeCompare(a.done_on))[0] ?? null;
    const w = item.item_date;
    const when: ItemStatus['when'] = w >= mon && w < addDays(mon, 7) ? 'this_week'
      : w >= addDays(mon, 7) && w < addDays(mon, 21) ? 'upcoming'
      : w < mon && w >= addDays(mon, -28) && !d ? 'overdue'
      : w < mon ? 'past' : 'later';
    return { item, done: d, when };
  });
}

export const KIND_LABEL: Record<ProgramItem['kind'], string> = { fertiliser: '🌱 Fertiliser', soil: '🪨 Soil correction', foliar: '🍃 Foliar feeding', task: '🛠 Orchard task' };
