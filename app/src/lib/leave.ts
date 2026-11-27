// Leave balances under the BCEA (configurable via the 'leave' statutory rule).
import { isoDow } from './payroll';
import { dateRange } from './format';

export interface LeaveBalance { type: 'annual' | 'sick' | 'family_responsibility'; entitlement: number; accrued: number; taken: number; adjustments: number; remaining: number; cycle: string; note?: string }

const monthsBetween = (a: string, b: string) => {
  const [y1, m1, d1] = a.split('-').map(Number); const [y2, m2, d2] = b.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
};
const addMonths = (d: string, n: number) => { const [y, m, dd] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, dd)); return t.toISOString().slice(0, 10); };

/** Working days of a leave period (scheduled days only, excluding public holidays). */
export function leaveDays(start: string, end: string, scheduled: number[], holidays: Set<string>): number {
  return dateRange(start, end).filter((d) => scheduled.includes(isoDow(d)) && !holidays.has(d)).length;
}

export function leaveBalances(p: {
  startDate: string; asOf: string; scheduledDaysPerWeek: number; annualDaysPerCycle: number;
  daysWorkedSinceStart: number; taken: { type: string; days: number; start: string }[]; adjustments: { type: string; days: number }[]; rule: any;
}): LeaveBalance[] {
  const { startDate, asOf, rule } = p;
  const months = Math.max(0, monthsBetween(startDate, asOf));
  const takenOf = (t: string, from: string) => p.taken.filter((x) => x.type === t && x.start >= from).reduce((s, x) => s + x.days, 0);
  const adjOf = (t: string) => p.adjustments.filter((x) => x.type === t).reduce((s, x) => s + x.days, 0);

  // Annual: entitlement per 12-month cycle, accrued monthly (balance carries; employer must grant within 6 months of cycle end)
  const annualCycleStart = addMonths(startDate, Math.floor(months / 12) * 12);
  const totalAccrued = (p.annualDaysPerCycle / 12) * months;
  const annualTaken = takenOf('annual', startDate);
  const annual: LeaveBalance = { type: 'annual', entitlement: p.annualDaysPerCycle, accrued: Math.round(totalAccrued * 100) / 100, taken: annualTaken,
    adjustments: adjOf('annual'), remaining: 0, cycle: `cycle from ${annualCycleStart}` };
  annual.remaining = Math.round((annual.accrued + annual.adjustments - annual.taken) * 100) / 100;

  // Sick: 36-month cycle; first 6 months 1 day per 26 days worked
  const cycleMonths = rule.sick_cycle_months ?? 36;
  const sickCycleStart = addMonths(startDate, Math.floor(months / cycleMonths) * cycleMonths);
  const fullSick = p.scheduledDaysPerWeek > 5 ? rule.sick_days_cycle_6day : rule.sick_days_cycle_5day;
  const sickEnt = months < 6 ? Math.floor(p.daysWorkedSinceStart / rule.sick_first6m_days_worked_per_day) : fullSick;
  const sickTaken = takenOf('sick', sickCycleStart);
  const sick: LeaveBalance = { type: 'sick', entitlement: sickEnt, accrued: sickEnt, taken: sickTaken, adjustments: adjOf('sick'),
    remaining: sickEnt + adjOf('sick') - sickTaken, cycle: `36-month cycle from ${sickCycleStart}`, note: months < 6 ? 'First 6 months: 1 day per 26 days worked' : undefined };

  // Family responsibility: 3 days per annual cycle if employed > 4 months and working ≥ 4 days a week
  const eligible = months >= rule.family_min_months && p.scheduledDaysPerWeek >= rule.family_min_days_per_week;
  const famTaken = takenOf('family_responsibility', annualCycleStart);
  const fam: LeaveBalance = { type: 'family_responsibility', entitlement: eligible ? rule.family_responsibility_days : 0, accrued: eligible ? rule.family_responsibility_days : 0,
    taken: famTaken, adjustments: adjOf('family_responsibility'), remaining: (eligible ? rule.family_responsibility_days : 0) + adjOf('family_responsibility') - famTaken,
    cycle: `annual cycle from ${annualCycleStart}`, note: eligible ? undefined : 'Not yet eligible (employed > 4 months and ≥ 4 days per week)' };
  return [annual, sick, fam];
}
