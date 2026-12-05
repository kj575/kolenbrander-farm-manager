// =====================================================================
// FM360 PAYROLL ENGINE — deterministic, unit-tested, no AI arithmetic.
//
// Turns APPROVED attendance + employment terms + effective-dated
// statutory rules into payroll lines. The same engine is used by the
// Generate Payroll screen and by the AI assistant's tools.
//
// Scope & limitations (documented for management):
//  * PAYE uses the SARS annualisation method per period (no year-to-date
//    averaging, no fringe benefits / medical credits / retirement funds).
//    IRP5/EMP501 submission is done in an established payroll system or
//    e@syFile using FM360's exports. Verify results against such a system.
//  * Sunday and public-holiday hours are paid at their own multipliers and
//    are not counted towards weekly ordinary hours.
// =====================================================================
import { addDays, dateRange } from './format';

export const ENGINE_VERSION = 'fm360-payroll-1.0.0';

export type PayBasis = 'hourly' | 'daily' | 'monthly';
export type PayFrequency = 'daily' | 'weekly' | 'fortnightly' | 'monthly';

export interface EmployeeIn {
  id: string; name: string; employee_no: string; classification: string; start_date: string; end_date?: string | null;
  scheduled_days: number[]; ordinarily_works_sunday: boolean; normal_hours_per_day: number; date_of_birth?: string | null;
}
export interface TermsIn {
  effective_from: string; pay_basis: PayBasis; pay_frequency: PayFrequency; hourly_rate: number | null; daily_rate: number | null;
  monthly_salary: number | null; ordinary_hours_per_week: number; uif_applicable: boolean; paye_applicable: boolean;
}
export interface AttendanceIn {
  id: string; employee_id: string; work_date: string; clock_in_at: string; clock_out_at: string | null;
  unpaid_break_minutes: number; paid_break_minutes: number; status: 'open' | 'closed' | 'void'; flags?: string[];
}
export interface AbsenceIn {   // approved leave or approved attendance exceptions, expanded to single dates
  employee_id: string; date: string;
  type: 'annual_leave' | 'sick_leave' | 'family_responsibility' | 'unpaid_leave' | 'absent' | 'public_holiday' | 'day_off' | 'no_work_available' | 'other_approved' | 'maternity' | 'parental';
  status: 'approved' | 'pending' | 'rejected';
}
export interface ItemIn { id: string; employee_id: string; kind: 'bonus' | 'allowance' | 'reimbursement' | 'deduction' | 'advance' | 'advance_recovery' | 'adjustment'; description: string; amount: number; taxable: boolean; item_date: string; recurring: boolean; recurring_until?: string | null; applied_run_id?: string | null }
export interface RuleIn { key: string; effective_from: string; value: any }

export interface PayrollContext {
  periodStart: string; periodEnd: string; frequency: PayFrequency; timezone: string;
  rules: RuleIn[]; holidays: { date: string; name: string }[];
  sdlLiable: 'yes' | 'no' | 'auto';
}

export interface DayBreakdown {
  date: string; workedHours: number; ordinaryHours: number; overtimeHours: number; sundayHours: number; publicHolidayHours: number;
  nightHours: number; topUpHours: number; paidLeaveHours: number; unpaidAbsence: boolean; rate: number; amount: number; note?: string;
}

export interface PayrollLine {
  employee_id: string; name: string; employee_no: string; basis: PayBasis; frequency: PayFrequency;
  daysWorked: number; ordinaryHours: number; overtimeHours: number; sundayHours: number; publicHolidayHours: number; nightHours: number;
  topUpHours: number; paidLeaveDays: number; unpaidDays: number;
  rate: number | null; salary: number | null;
  ordinaryPay: number; overtimePay: number; sundayPay: number; publicHolidayPay: number; nightAllowance: number; leavePay: number;
  bonuses: number; allowances: number; reimbursements: number; advancesPaid: number;
  gross: number; taxableIncome: number; uifEmployee: number; paye: number; otherDeductions: number; totalDeductions: number; net: number;
  uifEmployer: number; sdl: number; employerCost: number;
  issues: string[]; warnings: string[]; days: DayBreakdown[]; itemIds: string[];
  inputs: Record<string, unknown>;
}

export const money = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const hrs = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Latest rule with that key effective on or before the date. */
export function ruleOn(rules: RuleIn[], key: string, date: string): any {
  const r = rules.filter((x) => x.key === key && x.effective_from <= date).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
  if (!r) throw new Error(`No statutory rule "${key}" effective on ${date}`);
  return r.value;
}
export function termsOn(terms: TermsIn[], date: string): TermsIn | undefined {
  return [...terms].filter((t) => t.effective_from <= date).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
}

/** ISO weekday 1 (Mon) … 7 (Sun) for YYYY-MM-DD. */
export const isoDow = (d: string) => { const n = new Date(d + 'T12:00:00Z').getUTCDay(); return n === 0 ? 7 : n; };

// ---------------------------------------------------------------------
// South African public holidays (Public Holidays Act, incl. Sunday → Monday)
// ---------------------------------------------------------------------
function easterSunday(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
export function saPublicHolidays(year: number): { date: string; name: string }[] {
  const fixed: [string, string][] = [['01-01', "New Year's Day"], ['03-21', 'Human Rights Day'], ['04-27', 'Freedom Day'], ['05-01', "Workers' Day"],
    ['06-16', 'Youth Day'], ['08-09', "Women's Day"], ['09-24', 'Heritage Day'], ['12-16', 'Day of Reconciliation'], ['12-25', 'Christmas Day'], ['12-26', 'Day of Goodwill']];
  const out: { date: string; name: string }[] = [];
  for (const [md, name] of fixed) {
    const d = `${year}-${md}`;
    out.push({ date: d, name });
    if (isoDow(d) === 7) out.push({ date: addDays(d, 1), name: `${name} (observed)` });
  }
  const easter = easterSunday(year);
  out.push({ date: addDays(easter, -2), name: 'Good Friday' }, { date: addDays(easter, 1), name: 'Family Day' });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------
// Time helpers (farm local time)
// ---------------------------------------------------------------------
function localMinutes(iso: string, tz: string): { date: string; minute: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
const hm = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };

/** Minutes of a session falling in the night window (default 18:00–06:00). */
export function nightMinutes(inIso: string, outIso: string, tz: string, nightStart = '18:00', nightEnd = '06:00'): number {
  const total = (Date.parse(outIso) - Date.parse(inIso)) / 60000;
  const start = localMinutes(inIso, tz).minute;
  const ns = hm(nightStart), ne = hm(nightEnd);
  let n = 0;
  for (let m = 0; m < total; m++) { const t = (start + m) % 1440; if (t >= ns || t < ne) n++; }
  return n;
}

export function sessionWorkedMinutes(a: AttendanceIn): number {
  if (!a.clock_out_at) return 0;
  return netMinutes((Date.parse(a.clock_out_at) - Date.parse(a.clock_in_at)) / 60000, a.unpaid_break_minutes);
}

// ---------------------------------------------------------------------
// Statutory deductions
// ---------------------------------------------------------------------
export function ageOn(dob: string | null | undefined, date: string): number | null {
  if (!dob) return null;
  const [y, m, d] = dob.split('-').map(Number); const [Y, M, D] = date.split('-').map(Number);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
}

/** Annual tax on taxable income using the bracket table, less age rebates. */
export function annualTax(taxable: number, paye: any, age: number | null): number {
  let tax = 0;
  for (const [lo, hi, base, rate] of paye.brackets as [number, number | null, number, number][]) {
    if (taxable >= lo && (hi === null || taxable <= hi)) { tax = base + (taxable - (lo === 0 ? 0 : lo - 1)) * rate; break; }
  }
  let rebate = paye.rebates.primary;
  if (age !== null && age >= 65) rebate += paye.rebates.secondary;
  if (age !== null && age >= 75) rebate += paye.rebates.tertiary;
  return Math.max(0, tax - rebate);
}

export function periodPaye(taxablePeriod: number, frequency: PayFrequency, paye: any, age: number | null): number {
  const n = paye.periods_per_year[frequency] as number;
  return money(annualTax(taxablePeriod * n, paye, age) / n);
}

export function uifCeilingForPeriod(monthlyCeiling: number, frequency: PayFrequency): number {
  return { monthly: monthlyCeiling, fortnightly: (monthlyCeiling * 12) / 26, weekly: (monthlyCeiling * 12) / 52, daily: (monthlyCeiling * 12) / 365 }[frequency];
}

// ---------------------------------------------------------------------
// Main calculation for one employee
// ---------------------------------------------------------------------
export function calculateEmployee(emp: EmployeeIn, termsAll: TermsIn[], attendance: AttendanceIn[], absences: AbsenceIn[], items: ItemIn[], ctx: PayrollContext): PayrollLine {
  const issues: string[] = []; const warnings: string[] = [];
  const { periodStart: ps, periodEnd: pe, timezone: tz } = ctx;
  const wt = ruleOn(ctx.rules, 'working_time', pe);
  const terms = termsOn(termsAll, pe);
  const base: PayrollLine = {
    employee_id: emp.id, name: emp.name, employee_no: emp.employee_no, basis: terms?.pay_basis ?? 'hourly', frequency: ctx.frequency,
    daysWorked: 0, ordinaryHours: 0, overtimeHours: 0, sundayHours: 0, publicHolidayHours: 0, nightHours: 0, topUpHours: 0, paidLeaveDays: 0, unpaidDays: 0,
    rate: null, salary: null, ordinaryPay: 0, overtimePay: 0, sundayPay: 0, publicHolidayPay: 0, nightAllowance: 0, leavePay: 0,
    bonuses: 0, allowances: 0, reimbursements: 0, advancesPaid: 0, gross: 0, taxableIncome: 0, uifEmployee: 0, paye: 0, otherDeductions: 0,
    totalDeductions: 0, net: 0, uifEmployer: 0, sdl: 0, employerCost: 0, issues, warnings, days: [], itemIds: [], inputs: {},
  };
  if (!terms) { issues.push('No employment terms (pay rate) effective for this period'); return base; }

  const holidays = new Map(ctx.holidays.map((h) => [h.date, h.name]));
  const mine = attendance.filter((a) => a.employee_id === emp.id && a.status !== 'void' && a.work_date >= ps && a.work_date <= pe);
  for (const a of mine) {
    if (a.status === 'open' || !a.clock_out_at) issues.push(`Missing clock-out on ${a.work_date} — correct the attendance record (no wages are deducted automatically)`);
    if (a.flags?.includes('missing_photo')) warnings.push(`Attendance photo missing on ${a.work_date}`);
    if (a.flags?.includes('unusual_time')) warnings.push(`Unusual clock time on ${a.work_date}`);
    if (a.flags?.includes('face_not_confirmed')) warnings.push(`Face not confirmed by the supervisor on ${a.work_date} — check the attendance photos`);
  }
  const abs = absences.filter((x) => x.employee_id === emp.id && x.date >= ps && x.date <= pe);
  for (const x of abs.filter((x) => x.status === 'pending')) issues.push(`${x.type.replace(/_/g, ' ')} on ${x.date} awaits management approval`);
  const approvedAbs = new Map(abs.filter((x) => x.status === 'approved').map((x) => [x.date, x.type]));

  const scheduledDaysPerWeek = emp.scheduled_days.filter((d) => d >= 1 && d <= 7).length || 5;
  const dailyLimit = scheduledDaysPerWeek > 5 ? wt.ordinary_day_hours_6day : wt.ordinary_day_hours_5day;
  const weeklyLimit = Math.min(wt.ordinary_week_hours, terms.ordinary_hours_per_week || wt.ordinary_week_hours);

  // Rate per hour on a date (for hourly pay, overtime & premiums)
  const hourlyOn = (date: string) => {
    const t = termsOn(termsAll, date) ?? terms;
    if (t.pay_basis === 'hourly') return t.hourly_rate ?? 0;
    if (t.pay_basis === 'daily') return (t.daily_rate ?? 0) / (emp.normal_hours_per_day || 9);
    return (t.monthly_salary ?? 0) / 4.33 / (t.ordinary_hours_per_week || 45);   // BCEA s35 monthly → weekly divisor
  };

  // Minimum-wage check on every rate in force during the period
  for (const t of termsAll.filter((t) => t.effective_from <= pe && (termsOn(termsAll, ps) === t || t.effective_from >= ps))) {
    const date = t.effective_from > ps ? t.effective_from : ps;
    const nmw = ruleOn(ctx.rules, 'minimum_wage', date).hourly;
    const eff = t.pay_basis === 'hourly' ? t.hourly_rate ?? 0 : t.pay_basis === 'daily' ? (t.daily_rate ?? 0) / (emp.normal_hours_per_day || 9)
      : (t.monthly_salary ?? 0) / 4.33 / (t.ordinary_hours_per_week || 45);
    if (eff + 0.0001 < nmw) issues.push(`Effective rate R${eff.toFixed(2)}/h is below the national minimum wage of R${nmw.toFixed(2)}/h (from ${date})`);
  }

  // ---- day by day ----------------------------------------------------
  const days: DayBreakdown[] = [];
  let weekOrdinary = 0; let weekKey = '';
  for (const date of dateRange(ps, pe)) {
    if (date < emp.start_date || (emp.end_date && date > emp.end_date)) continue;
    const dow = isoDow(date);
    const wk = addDays(date, 1 - dow);
    if (wk !== weekKey) { weekKey = wk; weekOrdinary = 0; }
    const sessions = mine.filter((a) => a.work_date === date && a.status === 'closed' && a.clock_out_at);
    const workedMin = sessions.reduce((t, a) => t + sessionWorkedMinutes(a), 0);
    let worked = hrs(workedMin / 60);
    const night = hrs(sessions.reduce((t, a) => t + nightMinutes(a.clock_in_at, a.clock_out_at!, tz, wt.night_start, wt.night_end), 0) / 60);
    const isPH = holidays.has(date) || approvedAbs.get(date) === 'public_holiday';
    const isSunday = dow === 7;
    const rate = hourlyOn(date);
    const day: DayBreakdown = { date, workedHours: worked, ordinaryHours: 0, overtimeHours: 0, sundayHours: 0, publicHolidayHours: 0, nightHours: night,
      topUpHours: 0, paidLeaveHours: 0, unpaidAbsence: false, rate, amount: 0 };

    if (worked > 0) {
      if (worked < wt.min_paid_hours_per_day) { day.topUpHours = hrs(wt.min_paid_hours_per_day - worked); }
      if (isPH) { day.publicHolidayHours = worked; day.note = holidays.get(date) ?? 'Public holiday'; }
      else if (isSunday) { day.sundayHours = worked; }
      else {
        const dayOrd = Math.min(worked, dailyLimit);
        const allowed = Math.max(0, weeklyLimit - weekOrdinary);
        day.ordinaryHours = hrs(Math.min(dayOrd, allowed));
        day.overtimeHours = hrs(worked - day.ordinaryHours);
        weekOrdinary += day.ordinaryHours;
      }
      if (day.overtimeHours > wt.overtime_max_day) warnings.push(`${day.overtimeHours} h overtime on ${date} exceeds the daily limit of ${wt.overtime_max_day} h`);
    } else {
      const absType = approvedAbs.get(date);
      const scheduled = emp.scheduled_days.includes(dow);
      if (isPH && scheduled) { day.paidLeaveHours = emp.normal_hours_per_day; day.note = `${holidays.get(date) ?? 'Public holiday'} (paid, not worked)`; }
      else if (absType && ['annual_leave', 'sick_leave', 'family_responsibility'].includes(absType) && scheduled) { day.paidLeaveHours = emp.normal_hours_per_day; day.note = absType.replace(/_/g, ' '); }
      else if (absType && ['unpaid_leave', 'absent'].includes(absType) && scheduled) { day.unpaidAbsence = true; day.note = absType.replace(/_/g, ' '); }
      else if (absType) { day.note = absType.replace(/_/g, ' '); }
    }
    days.push(day);
  }

  // weekly overtime limit warnings
  const otByWeek = new Map<string, number>();
  for (const d of days) { const k = addDays(d.date, 1 - isoDow(d.date)); otByWeek.set(k, (otByWeek.get(k) ?? 0) + d.overtimeHours); }
  for (const [k, ot] of otByWeek) if (ot > wt.overtime_max_week) warnings.push(`${hrs(ot)} h overtime in week of ${k} exceeds ${wt.overtime_max_week} h (BCEA limit unless agreed otherwise)`);

  // ---- pay -------------------------------------------------------------
  const sunMult = emp.ordinarily_works_sunday ? wt.sunday_multiplier_if_ordinary : wt.sunday_multiplier;
  let ordinaryPay = 0, overtimePay = 0, sundayPay = 0, phPay = 0, leavePay = 0, nightAllowance = 0;
  for (const d of days) {
    const r = d.rate;
    overtimePay += d.overtimeHours * r * wt.overtime_multiplier;
    sundayPay += d.sundayHours * r * sunMult;
    phPay += d.publicHolidayHours * r * wt.public_holiday_multiplier;
    nightAllowance += d.nightHours * (wt.night_allowance_per_hour ?? 0);
    if (terms.pay_basis !== 'monthly') {
      ordinaryPay += (d.ordinaryHours + d.topUpHours) * r;
      leavePay += d.paidLeaveHours * r;
    }
    d.amount = money((terms.pay_basis !== 'monthly' ? (d.ordinaryHours + d.topUpHours + d.paidLeaveHours) * r : 0) + d.overtimeHours * r * wt.overtime_multiplier
      + d.sundayHours * r * sunMult + d.publicHolidayHours * r * wt.public_holiday_multiplier);
  }
  if (terms.pay_basis === 'monthly') {
    const salary = terms.monthly_salary ?? 0;
    base.salary = salary;
    // Salary for the period (not converted to hours). Partial periods (start/end date) pro-rated by scheduled working days.
    const periodDays = dateRange(ps, pe).filter((d) => emp.scheduled_days.includes(isoDow(d)));
    const employedDays = periodDays.filter((d) => d >= emp.start_date && (!emp.end_date || d <= emp.end_date));
    const periodFactor = ctx.frequency === 'monthly' ? 1 : ctx.frequency === 'fortnightly' ? 12 / 26 : ctx.frequency === 'weekly' ? 12 / 52 : 12 / 365;
    const periodSalary = salary * periodFactor;
    ordinaryPay = periodDays.length ? periodSalary * (employedDays.length / periodDays.length) : periodSalary;
    if (employedDays.length < periodDays.length) warnings.push(`Salary pro-rated: employed ${employedDays.length} of ${periodDays.length} working days`);
    // Only APPROVED unpaid leave / unpaid absence reduces salary (BCEA s35 daily wage = weekly ÷ days per week)
    const dayWage = salary / 4.33 / scheduledDaysPerWeek;
    const unpaid = days.filter((d) => d.unpaidAbsence).length;
    ordinaryPay -= unpaid * dayWage;
    base.rate = money(hourlyOn(pe));
  } else {
    base.rate = money(hourlyOn(pe));
    if (terms.pay_basis === 'daily') base.salary = terms.daily_rate;
  }

  // ---- items -------------------------------------------------------------
  let bonuses = 0, allowances = 0, reimb = 0, advances = 0, otherDed = 0, taxableItems = 0;
  for (const it of items.filter((i) => i.employee_id === emp.id && !i.applied_run_id)) {
    const inPeriod = it.recurring ? it.item_date <= pe && (!it.recurring_until || it.recurring_until >= ps) : it.item_date >= ps && it.item_date <= pe;
    if (!inPeriod) continue;
    base.itemIds.push(it.id);
    switch (it.kind) {
      case 'bonus': bonuses += it.amount; if (it.taxable) taxableItems += it.amount; break;
      case 'allowance': case 'adjustment': allowances += it.amount; if (it.taxable) taxableItems += it.amount; break;
      case 'reimbursement': reimb += it.amount; break;
      case 'advance': advances += it.amount; break;
      case 'deduction': case 'advance_recovery': otherDed += it.amount; break;
    }
  }

  // ---- totals & statutory -------------------------------------------------
  const earnings = ordinaryPay + overtimePay + sundayPay + phPay + leavePay + nightAllowance;
  const gross = money(earnings + bonuses + allowances);
  const taxable = money(earnings + taxableItems);
  const uif = ruleOn(ctx.rules, 'uif', pe);
  const uifBase = Math.min(gross, uifCeilingForPeriod(uif.monthly_ceiling, ctx.frequency));
  const uifEmployee = terms.uif_applicable ? money(uifBase * uif.employee_rate) : 0;
  const uifEmployer = terms.uif_applicable ? money(uifBase * uif.employer_rate) : 0;
  const paye = terms.paye_applicable ? periodPaye(taxable, ctx.frequency, ruleOn(ctx.rules, 'paye', pe), ageOn(emp.date_of_birth, pe)) : 0;
  if (terms.paye_applicable && !emp.date_of_birth && paye > 0) warnings.push('Date of birth missing — age rebates not applied');
  // BCEA s34: deductions need written consent and may not exceed 25% of remuneration
  if (otherDed > gross * 0.25) issues.push(`Deductions R${otherDed.toFixed(2)} exceed 25% of remuneration (BCEA s34)`);
  const totalDeductions = money(uifEmployee + paye + otherDed);
  const net = money(gross - totalDeductions + reimb + advances);
  if (net < 0) issues.push('Net pay is negative');

  Object.assign(base, {
    daysWorked: days.filter((d) => d.workedHours > 0).length,
    ordinaryHours: hrs(days.reduce((t, d) => t + d.ordinaryHours, 0)), overtimeHours: hrs(days.reduce((t, d) => t + d.overtimeHours, 0)),
    sundayHours: hrs(days.reduce((t, d) => t + d.sundayHours, 0)), publicHolidayHours: hrs(days.reduce((t, d) => t + d.publicHolidayHours, 0)),
    nightHours: hrs(days.reduce((t, d) => t + d.nightHours, 0)), topUpHours: hrs(days.reduce((t, d) => t + d.topUpHours, 0)),
    paidLeaveDays: days.filter((d) => d.paidLeaveHours > 0).length, unpaidDays: days.filter((d) => d.unpaidAbsence).length,
    ordinaryPay: money(ordinaryPay), overtimePay: money(overtimePay), sundayPay: money(sundayPay), publicHolidayPay: money(phPay),
    nightAllowance: money(nightAllowance), leavePay: money(leavePay), bonuses: money(bonuses), allowances: money(allowances),
    reimbursements: money(reimb), advancesPaid: money(advances), gross, taxableIncome: taxable, uifEmployee, paye,
    otherDeductions: money(otherDed), totalDeductions, net, uifEmployer, days,
    inputs: { engine: ENGINE_VERSION, terms, termsAll, period: [ps, pe], frequency: ctx.frequency,
      rules: { working_time: wt, uif, minimum_wage: ruleOn(ctx.rules, 'minimum_wage', pe), paye_year: ruleOn(ctx.rules, 'paye', pe).tax_year } },
  });
  return base;
}

export interface PayrollResult { lines: PayrollLine[]; totals: Record<string, number>; sdlApplied: boolean; issuesCount: number }

export function calculatePayroll(employees: EmployeeIn[], terms: Record<string, TermsIn[]>, attendance: AttendanceIn[], absences: AbsenceIn[], items: ItemIn[], ctx: PayrollContext): PayrollResult {
  const lines = employees.map((e) => calculateEmployee(e, terms[e.id] ?? [], attendance, absences, items, ctx));
  const sdlRule = ruleOn(ctx.rules, 'sdl', ctx.periodEnd);
  const periodsPerYear = ruleOn(ctx.rules, 'paye', ctx.periodEnd).periods_per_year[ctx.frequency];
  const totalGross = lines.reduce((t, l) => t + l.gross, 0);
  const sdlApplied = ctx.sdlLiable === 'yes' || (ctx.sdlLiable === 'auto' && totalGross * periodsPerYear > sdlRule.annual_payroll_threshold);
  for (const l of lines) {
    l.sdl = sdlApplied ? money(l.gross * sdlRule.rate) : 0;
    l.employerCost = money(l.gross + l.reimbursements + l.uifEmployer + l.sdl);
  }
  const sum = (k: keyof PayrollLine) => money(lines.reduce((t, l) => t + (l[k] as number), 0));
  const totals = { employees: lines.length, gross: sum('gross'), net: sum('net'), paye: sum('paye'), uifEmployee: sum('uifEmployee'),
    uifEmployer: sum('uifEmployer'), sdl: sum('sdl'), otherDeductions: sum('otherDeductions'), employerCost: sum('employerCost'),
    ordinaryHours: sum('ordinaryHours'), overtimeHours: sum('overtimeHours'), overtimePay: sum('overtimePay') };
  return { lines, totals, sdlApplied, issuesCount: lines.reduce((t, l) => t + l.issues.length, 0) };
}

/** Period presets for the Generate Payroll screen. */
export function periodFor(frequency: PayFrequency, reference: string): { start: string; end: string } {
  if (frequency === 'monthly') { const [y, m] = reference.split('-').map(Number); const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); return { start: `${reference.slice(0, 7)}-01`, end }; }
  const monday = addDays(reference, 1 - isoDow(reference));
  if (frequency === 'weekly') return { start: monday, end: addDays(monday, 6) };
  if (frequency === 'fortnightly') return { start: addDays(monday, -7), end: addDays(monday, 6) };
  return { start: reference, end: reference };
}

// ---------------------------------------------------------------------
// Labour cost allocation to work places / activities / blocks (never double counts)
// ---------------------------------------------------------------------
export type CostCentre = 'farm' | 'household' | 'other_business' | 'unknown';
export interface AllocationIn { employee_id: string; work_date: string; activity: string; block_code: string | null; hours: number | null; void?: boolean; location?: string | null; costCentre?: CostCentre }
export interface LabourCostRow { location: string; costCentre: CostCentre; activity: string; block_code: string | null; hours: number; cost: number }
export interface LabourDefault { location: string; costCentre: CostCentre; activity: string }

/** Splits each employee-day's paid cost over its task allocations. Explicit hours first (scaled down if they exceed
 *  the hours worked), an allocation without hours takes the remainder. Time without any task goes to the employee's
 *  usual work place & job when known (marked "usual job — not recorded"), otherwise to "Unallocated". */
export function allocateLabour(lines: PayrollLine[], allocations: AllocationIn[], defaults: Record<string, LabourDefault> = {}): { rows: LabourCostRow[]; warnings: string[] } {
  const acc = new Map<string, LabourCostRow>(); const warnings: string[] = [];
  const add = (location: string, costCentre: CostCentre, activity: string, block: string | null, h: number, c: number) => {
    const k = `${location}|${activity}|${block ?? ''}`; const r = acc.get(k) ?? { location, costCentre, activity, block_code: block, hours: 0, cost: 0 };
    r.hours = hrs(r.hours + h); r.cost = money(r.cost + c); acc.set(k, r);
  };
  for (const l of lines) for (const d of l.days) {
    const paidHours = d.workedHours; if (paidHours <= 0) continue;
    const cost = d.amount || (l.basis === 'monthly' ? (l.ordinaryPay / Math.max(1, l.daysWorked)) : 0);
    const al = allocations.filter((a) => !a.void && a.employee_id === l.employee_id && a.work_date === d.date);
    const explicit = al.filter((a) => a.hours !== null); const rest = al.filter((a) => a.hours === null);
    const explicitTotal = explicit.reduce((t, a) => t + (a.hours ?? 0), 0);
    const scale = explicitTotal > paidHours ? paidHours / explicitTotal : 1;
    if (scale < 1) warnings.push(`${l.name} ${d.date}: ${explicitTotal} h allocated but ${paidHours} h worked — scaled to avoid double counting`);
    const def = defaults[l.employee_id];
    const loc = (a: AllocationIn) => a.location ?? def?.location ?? 'Not specified';
    const cc = (a: AllocationIn): CostCentre => a.costCentre ?? (a.location ? 'unknown' : def?.costCentre ?? 'unknown');
    let used = 0;
    for (const a of explicit) { const h = (a.hours ?? 0) * scale; used += h; add(loc(a), cc(a), a.activity, a.block_code, h, (cost * h) / paidHours); }
    const remaining = Math.max(0, paidHours - used);
    if (remaining > 0.001) {
      if (rest.length) for (const a of rest) add(loc(a), cc(a), a.activity, a.block_code, remaining / rest.length, (cost * remaining) / paidHours / rest.length);
      else if (def) add(def.location, def.costCentre, `${def.activity} (usual job — not recorded)`, null, remaining, (cost * remaining) / paidHours);
      else add('Unallocated', 'unknown', 'Unallocated', null, remaining, (cost * remaining) / paidHours);
    }
  }
  return { rows: [...acc.values()].sort((a, b) => b.cost - a.cost), warnings };
}

/** BCEA s14: a meal interval is due after 5 hours of continuous work, so the unpaid break is only
 *  deducted from shifts longer than 5 hours (a short shift is paid in full). */
export const MEAL_BREAK_AFTER_MINUTES = 300;
export function netMinutes(elapsedMinutes: number, unpaidBreakMinutes: number | null | undefined): number {
  const brk = elapsedMinutes > MEAL_BREAK_AFTER_MINUTES ? (unpaidBreakMinutes || 0) : 0;
  return Math.max(0, elapsedMinutes - brk);
}
