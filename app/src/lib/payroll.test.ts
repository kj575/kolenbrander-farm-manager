import { describe, expect, it } from 'vitest';
import { allocateLabour, annualTax, calculateEmployee, calculatePayroll, nightMinutes, periodFor, saPublicHolidays, type AttendanceIn, type EmployeeIn, type PayrollContext, type RuleIn, type TermsIn } from './payroll';
import { leaveBalances, leaveDays } from './leave';

// Same values as supabase/seed.sql
const rules: RuleIn[] = [
  { key: 'minimum_wage', effective_from: '2025-03-01', value: { hourly: 28.79 } },
  { key: 'minimum_wage', effective_from: '2026-03-01', value: { hourly: 30.23 } },
  { key: 'uif', effective_from: '2021-06-01', value: { employee_rate: 0.01, employer_rate: 0.01, monthly_ceiling: 17712 } },
  { key: 'sdl', effective_from: '2000-04-01', value: { rate: 0.01, annual_payroll_threshold: 500000 } },
  { key: 'paye', effective_from: '2025-03-01', value: { tax_year: '2025/26', brackets: [[0, 237100, 0, 0.18], [237101, 370500, 42678, 0.26], [370501, 512800, 77362, 0.31], [512801, 673000, 121475, 0.36], [673001, 857900, 179147, 0.39], [857901, 1817000, 251258, 0.41], [1817001, null, 644489, 0.45]], rebates: { primary: 17235, secondary: 9444, tertiary: 3145 }, periods_per_year: { daily: 365, weekly: 52, fortnightly: 26, monthly: 12 } } },
  { key: 'paye', effective_from: '2026-03-01', value: { tax_year: '2026/27', brackets: [[0, 245100, 0, 0.18], [245101, 383100, 44118, 0.26], [383101, 530200, 79998, 0.31], [530201, 695800, 125599, 0.36], [695801, 887000, 185215, 0.39], [887001, 1878600, 259783, 0.41], [1878601, null, 666339, 0.45]], rebates: { primary: 17820, secondary: 9765, tertiary: 3249 }, periods_per_year: { daily: 365, weekly: 52, fortnightly: 26, monthly: 12 } } },
  { key: 'working_time', effective_from: '2019-01-01', value: { ordinary_week_hours: 45, ordinary_day_hours_5day: 9, ordinary_day_hours_6day: 8, overtime_multiplier: 1.5, overtime_max_week: 10, overtime_max_day: 3, sunday_multiplier: 2, sunday_multiplier_if_ordinary: 1.5, public_holiday_multiplier: 2, min_paid_hours_per_day: 4, night_start: '18:00', night_end: '06:00', night_allowance_per_hour: 0 } },
  { key: 'leave', effective_from: '2019-01-01', value: { annual_days_5day: 15, sick_days_cycle_5day: 30, sick_days_cycle_6day: 36, sick_cycle_months: 36, sick_first6m_days_worked_per_day: 26, family_responsibility_days: 3, family_min_months: 4, family_min_days_per_week: 4 } },
];
const TZ = 'Africa/Johannesburg';
const week: PayrollContext = { periodStart: '2026-11-23', periodEnd: '2026-11-29', frequency: 'weekly', timezone: TZ, rules, holidays: saPublicHolidays(2026), sdlLiable: 'auto' };
const emp = (p: Partial<EmployeeIn> = {}): EmployeeIn => ({ id: 'e1', name: 'Employee 03', employee_no: 'E003', classification: 'casual', start_date: '2025-01-01', scheduled_days: [1, 2, 3, 4, 5], ordinarily_works_sunday: false, normal_hours_per_day: 9, ...p });
const hourly = (rate: number, from = '2026-03-01'): TermsIn => ({ effective_from: from, pay_basis: 'hourly', pay_frequency: 'weekly', hourly_rate: rate, daily_rate: null, monthly_salary: null, ordinary_hours_per_week: 45, uif_applicable: true, paye_applicable: true });
let n = 0;
/** session on a date from HH:MM to HH:MM (SA time) with a 60-minute unpaid lunch */
const att = (date: string, from: string, to: string, brk = 60, status: AttendanceIn['status'] = 'closed'): AttendanceIn =>
  ({ id: `a${++n}`, employee_id: 'e1', work_date: date, clock_in_at: `${date}T${from}:00+02:00`, clock_out_at: status === 'open' ? null : `${date}T${to}:00+02:00`, unpaid_break_minutes: brk, paid_break_minutes: 0, status });

describe('weekly wage example from the FM360 brief', () => {
  // 5 days × 9 ordinary hours + 2 overtime hours in the week, at R32/h
  const sessions = [att('2026-11-23', '06:00', '16:00'), att('2026-11-24', '06:00', '17:00'), att('2026-11-25', '06:00', '16:00'), att('2026-11-26', '06:00', '17:00'), att('2026-11-27', '06:00', '16:00')];
  const l = calculateEmployee(emp(), [hourly(32)], sessions, [], [], week);
  it('ordinary 45 h = R1,440, overtime 2 h × 1.5 = R96, gross R1,536', () => {
    expect(l.daysWorked).toBe(5);
    expect(l.ordinaryHours).toBe(45);
    expect(l.overtimeHours).toBe(2);
    expect(l.ordinaryPay).toBe(1440);
    expect(l.overtimePay).toBe(96);
    expect(l.gross).toBe(1536);
  });
  it('statutory deductions: UIF 1% each, no PAYE below the tax threshold', () => {
    expect(l.uifEmployee).toBe(15.36);
    expect(l.uifEmployer).toBe(15.36);
    expect(l.paye).toBe(0);
    expect(l.net).toBe(1520.64);
    expect(l.issues).toEqual([]);
  });
});

describe('minimum wage and minimum daily pay', () => {
  it('flags a rate below R30.23 (from 1 March 2026) as a blocking issue', () => {
    const l = calculateEmployee(emp(), [hourly(29)], [att('2026-11-23', '07:00', '16:00')], [], [], week);
    expect(l.issues.join()).toMatch(/below the national minimum wage of R30.23/);
  });
  it('uses the minimum wage that applied on the historical date (R28.79 before March 2026)', () => {
    const feb: PayrollContext = { ...week, periodStart: '2026-02-02', periodEnd: '2026-02-08' };
    const l = calculateEmployee(emp(), [hourly(29, '2025-03-01')], [att('2026-02-02', '07:00', '16:00')], [], [], feb);
    expect(l.issues).toEqual([]);
  });
  it('pays at least 4 hours on a day worked for less than 4 hours (BCEA s9A)', () => {
    const l = calculateEmployee(emp(), [hourly(32)], [att('2026-11-23', '07:00', '09:00', 0)], [], [], week);
    expect(l.topUpHours).toBe(2);
    expect(l.ordinaryPay).toBe(128);
  });
});

describe('Sunday, public holidays, leave and night work', () => {
  it('Sunday work at double time (1.5× if the employee ordinarily works Sundays)', () => {
    const s = [att('2026-11-29', '07:00', '12:00', 0)];
    expect(calculateEmployee(emp(), [hourly(32)], s, [], [], week).sundayPay).toBe(320);
    expect(calculateEmployee(emp({ ordinarily_works_sunday: true }), [hourly(32)], s, [], [], week).sundayPay).toBe(240);
  });
  it('public holiday worked is paid double; a scheduled public holiday not worked is paid normally', () => {
    const dec: PayrollContext = { ...week, periodStart: '2026-12-14', periodEnd: '2026-12-20' };
    const worked = calculateEmployee(emp(), [hourly(32)], [att('2026-12-16', '07:00', '12:00', 0)], [], [], dec);
    expect(worked.publicHolidayPay).toBe(320);
    const notWorked = calculateEmployee(emp(), [hourly(32)], [], [], [], dec);
    expect(notWorked.leavePay).toBe(288);  // 9 h × R32 for Day of Reconciliation
  });
  it('approved paid leave is paid; approved unpaid leave is not; pending leave blocks approval', () => {
    const l = calculateEmployee(emp(), [hourly(32)], [], [
      { employee_id: 'e1', date: '2026-11-23', type: 'annual_leave', status: 'approved' },
      { employee_id: 'e1', date: '2026-11-24', type: 'unpaid_leave', status: 'approved' },
      { employee_id: 'e1', date: '2026-11-25', type: 'sick_leave', status: 'pending' },
    ], [], week);
    expect(l.leavePay).toBe(288);
    expect(l.unpaidDays).toBe(1);
    expect(l.issues.join()).toMatch(/awaits management approval/);
  });
  it('counts night hours between 18:00 and 06:00', () => {
    expect(nightMinutes('2026-11-23T16:00:00+02:00', '2026-11-23T20:00:00+02:00', TZ)).toBe(120);
    expect(nightMinutes('2026-11-23T04:00:00+02:00', '2026-11-23T08:00:00+02:00', TZ)).toBe(120);
  });
});

describe('never deducts automatically for missing records', () => {
  it('an open session (no clock-out) is a blocking issue, not a silent deduction', () => {
    const l = calculateEmployee(emp(), [hourly(32)], [att('2026-11-23', '07:00', '', 60, 'open')], [], [], week);
    expect(l.issues.join()).toMatch(/Missing clock-out on 2026-11-23/);
  });
  it('a salaried employee without attendance still receives the salary (absence only flagged)', () => {
    const monthly: TermsIn = { ...hourly(0), pay_basis: 'monthly', pay_frequency: 'monthly', hourly_rate: null, monthly_salary: 8000 };
    const nov: PayrollContext = { ...week, frequency: 'monthly', periodStart: '2026-11-01', periodEnd: '2026-11-30' };
    const l = calculateEmployee(emp({ classification: 'permanent' }), [monthly], [], [], [], nov);
    expect(l.ordinaryPay).toBe(8000);
    expect(l.gross).toBe(8000);
  });
});

describe('salaried employees, UIF ceiling and PAYE', () => {
  const nov: PayrollContext = { ...week, frequency: 'monthly', periodStart: '2026-11-01', periodEnd: '2026-11-30' };
  const monthly = (salary: number, from = '2025-03-01'): TermsIn => ({ ...hourly(0, from), pay_basis: 'monthly', pay_frequency: 'monthly', hourly_rate: null, monthly_salary: salary });
  it('PAYE on R30,000/month with the 2026/27 table = R4,681.00', () => {
    const l = calculateEmployee(emp({ date_of_birth: '1980-05-05' }), [monthly(30000)], [], [], [], nov);
    expect(l.paye).toBe(4681);
    expect(l.uifEmployee).toBe(177.12);            // capped at the R17,712 ceiling
  });
  it('history: a February 2026 payroll uses the 2025/26 table (R4,783.08)', () => {
    const feb: PayrollContext = { ...nov, periodStart: '2026-02-01', periodEnd: '2026-02-28' };
    expect(calculateEmployee(emp({ date_of_birth: '1980-05-05' }), [monthly(30000)], [], [], [], feb).paye).toBe(4783.08);
  });
  it('age rebates (65+)', () => {
    expect(annualTax(360000, rules[5].value, 66)).toBe(360000 > 0 ? 44118 + (360000 - 245100) * 0.26 - 17820 - 9765 : 0);
  });
  it('overtime for salaried staff uses the BCEA hourly equivalent; salary itself is not converted to hours', () => {
    const l = calculateEmployee(emp(), [monthly(8000)], [att('2026-11-02', '06:00', '18:00')], [], [], nov);
    expect(l.ordinaryPay).toBe(8000);
    expect(l.overtimeHours).toBe(2);
    expect(l.overtimePay).toBeCloseTo(2 * (8000 / 4.33 / 45) * 1.5, 2);
  });
  it('approved unpaid leave reduces the salary by a BCEA day wage', () => {
    const l = calculateEmployee(emp(), [monthly(8000)], [], [{ employee_id: 'e1', date: '2026-11-02', type: 'unpaid_leave', status: 'approved' }], [], nov);
    expect(l.ordinaryPay).toBeCloseTo(8000 - 8000 / 4.33 / 5, 2);
  });
});

describe('items, deductions and the full payroll run', () => {
  it('bonuses, allowances, reimbursements and lawful deductions', () => {
    const l = calculateEmployee(emp(), [hourly(32)], [att('2026-11-23', '07:00', '17:00')], [], [
      { id: 'i1', employee_id: 'e1', kind: 'bonus', description: 'Harvest bonus', amount: 200, taxable: true, item_date: '2026-11-25', recurring: false },
      { id: 'i2', employee_id: 'e1', kind: 'reimbursement', description: 'Fuel', amount: 50, taxable: false, item_date: '2026-11-25', recurring: false },
      { id: 'i3', employee_id: 'e1', kind: 'advance_recovery', description: 'Advance', amount: 100, taxable: false, item_date: '2026-11-25', recurring: false },
    ], week);
    expect(l.gross).toBe(288 + 200);
    expect(l.net).toBe(488 - 4.88 - 100 + 50);
  });
  it('deductions above 25% of remuneration are blocked (BCEA s34)', () => {
    const l = calculateEmployee(emp(), [hourly(32)], [att('2026-11-23', '07:00', '17:00')], [], [
      { id: 'i4', employee_id: 'e1', kind: 'deduction', description: 'Loan', amount: 200, taxable: false, item_date: '2026-11-25', recurring: false }], week);
    expect(l.issues.join()).toMatch(/exceed 25%/);
  });
  it('totals, employer contributions and SDL only above the R500,000 annual payroll threshold', () => {
    const r = calculatePayroll([emp()], { e1: [hourly(32)] }, [att('2026-11-23', '07:00', '17:00')], [], [], week);
    expect(r.sdlApplied).toBe(false);
    expect(r.totals.employerCost).toBe(288 + 2.88);
    const r2 = calculatePayroll([emp()], { e1: [hourly(32)] }, [att('2026-11-23', '07:00', '17:00')], [], [], { ...week, sdlLiable: 'yes' });
    expect(r2.lines[0].sdl).toBe(2.88);
  });
});

describe('calendar', () => {
  it('South African public holidays incl. Sunday → Monday', () => {
    const h = saPublicHolidays(2026).map((x) => x.date);
    expect(h).toContain('2026-04-03');    // Good Friday
    expect(h).toContain('2026-04-06');    // Family Day
    expect(h).toContain('2026-08-10');    // Women's Day observed (9 Aug is a Sunday)
    expect(saPublicHolidays(2027).map((x) => x.date)).toContain('2027-12-27');
  });
  it('period presets', () => {
    expect(periodFor('weekly', '2026-11-27')).toEqual({ start: '2026-11-23', end: '2026-11-29' });
    expect(periodFor('monthly', '2026-11-27')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
  });
});

describe('labour cost allocation', () => {
  const l = calculateEmployee(emp(), [hourly(32)], [att('2026-11-23', '07:00', '17:00')], [], [], week);   // 9 h = R288
  it('splits a day across activities without double counting', () => {
    const r = allocateLabour([l], [
      { employee_id: 'e1', work_date: '2026-11-23', activity: 'Irrigation', block_code: 'B01', hours: 3 },
      { employee_id: 'e1', work_date: '2026-11-23', activity: 'Weed control', block_code: null, hours: null }]);
    expect(r.rows.find((x) => x.activity === 'Irrigation')).toMatchObject({ hours: 3, cost: 96 });
    expect(r.rows.find((x) => x.activity === 'Weed control')).toMatchObject({ hours: 6, cost: 192 });
  });
  it('keeps household and other-business work out of farm production cost', () => {
    const r = allocateLabour([l], [
      { employee_id: 'e1', work_date: '2026-11-23', activity: 'Domestic / garden work', block_code: null, hours: 4, location: "Owner's house", costCentre: 'household' },
      { employee_id: 'e1', work_date: '2026-11-23', activity: 'Weed control', block_code: 'B03', hours: null, location: 'Macadamia orchard', costCentre: 'farm' }]);
    const by = (c: string) => r.rows.filter((x) => x.costCentre === c).reduce((t, x) => t + x.cost, 0);
    expect(by('household')).toBe(128);
    expect(by('farm')).toBe(160);
  });
  it('time without a recorded task goes to the employee\'s usual place and job', () => {
    const r = allocateLabour([l], [], { e1: { location: 'MTS depot', costCentre: 'other_business', activity: 'Depot work' } });
    expect(r.rows[0]).toMatchObject({ location: 'MTS depot', costCentre: 'other_business', hours: 9, cost: 288 });
    expect(r.rows[0].activity).toMatch(/usual job/);
  });
  it('scales over-allocated hours down to the hours actually worked', () => {
    const r = allocateLabour([l], [
      { employee_id: 'e1', work_date: '2026-11-23', activity: 'Harvesting', block_code: null, hours: 9 },
      { employee_id: 'e1', work_date: '2026-11-23', activity: 'Irrigation', block_code: null, hours: 9 }]);
    expect(r.rows.reduce((t, x) => t + x.cost, 0)).toBe(288);
    expect(r.warnings.length).toBe(1);
  });
});

describe('leave balances', () => {
  it('annual leave accrues monthly; family responsibility after 4 months', () => {
    const b = leaveBalances({ startDate: '2026-01-01', asOf: '2026-11-27', scheduledDaysPerWeek: 5, annualDaysPerCycle: 15, daysWorkedSinceStart: 220,
      taken: [{ type: 'annual', days: 3, start: '2026-06-01' }], adjustments: [], rule: rules[7].value });
    expect(b[0].accrued).toBe(12.5);
    expect(b[0].remaining).toBe(9.5);
    expect(b[1].entitlement).toBe(30);
    expect(b[2].entitlement).toBe(3);
  });
  it('leave days exclude weekends and public holidays', () => {
    expect(leaveDays('2026-12-14', '2026-12-18', [1, 2, 3, 4, 5], new Set(['2026-12-16']))).toBe(4);
  });
});

import { netMinutes } from './payroll';
describe('meal break (BCEA s14)', () => {
  it('is only deducted from shifts longer than 5 hours', () => {
    expect(netMinutes(5, 60)).toBe(5);          // a few minutes: paid in full
    expect(netMinutes(240, 60)).toBe(240);      // 4 hours: no break due
    expect(netMinutes(300, 60)).toBe(300);      // exactly 5 hours
    expect(netMinutes(600, 60)).toBe(540);      // 10 hours less 1 hour break
  });
});

import { skippedEmployees, usualFrequency } from './payrollData';
describe('who is left out of a payroll', () => {
  const emp = (id: string, extra: any = {}) => ({ id, first_name: id, surname: 'X', employee_no: id, classification: 'permanent', status: 'active', start_date: '2026-01-01', scheduled_days: [1, 2, 3, 4, 5], ordinarily_works_sunday: false, normal_hours_per_day: 9, unpaid_break_minutes: 60, ...extra });
  const t = (freq: string) => [{ employee_id: '', effective_from: '2026-12-05', pay_basis: 'hourly', pay_frequency: freq, hourly_rate: 30.23 }];
  const inp: any = { employees: [emp('Dudu'), emp('Thomas'), emp('Weekly')], terms: { Dudu: t('monthly'), Weekly: t('weekly') }, attendance: [], absences: [], items: [], rules: [], holidays: [], dob: {} };
  it('explains a wrong pay frequency and missing pay terms', () => {
    const s = skippedEmployees(inp, { start: '2026-11-30', end: '2026-12-06', frequency: 'weekly', filter: 'all' });
    expect(s).toEqual([{ name: 'Dudu X', reason: 'paid monthly — choose “monthly” above', frequency: 'monthly' }, { name: 'Thomas X', reason: 'no pay terms yet (Employees → Pay & terms)' }]);
  });
  it('finds the usual pay frequency', () => {
    expect(usualFrequency({ ...inp, terms: { Dudu: t('monthly'), Thomas: t('monthly'), Weekly: t('weekly') } })).toBe('monthly');
  });
});
