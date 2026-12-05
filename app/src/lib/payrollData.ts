// Gathers APPROVED records from the database and runs the deterministic
// payroll engine. Used by the Generate Payroll screen and the AI assistant.
import type { Api } from '../data/api';
import type { Activity, Employee, EmploymentClass, TaskAllocation, WorkLocation } from '../data/types';
import { addDays, dateRange } from './format';
import { calculatePayroll, isoDow, netMinutes, type AllocationIn, type CostCentre, type LabourDefault, type AbsenceIn, type AttendanceIn, type ItemIn, type PayFrequency, type PayrollResult, type TermsIn } from './payroll';

export type EmployeeFilter = 'all' | EmploymentClass;

export interface PayrollInputs {
  employees: Employee[]; terms: Record<string, TermsIn[]>; attendance: AttendanceIn[]; absences: AbsenceIn[]; items: ItemIn[];
  rules: { key: string; effective_from: string; value: any }[]; holidays: { date: string; name: string }[]; dob: Record<string, string | null>;
}

export async function loadPayrollInputs(api: Api, start: string, end: string, withDob = true): Promise<PayrollInputs> {
  const [employees, termsAll, attendance, exceptions, leave, items, rules, holidays] = await Promise.all([
    api.listEmployees(), api.listTerms(), api.listAttendance(addDays(start, -1), end), api.listExceptions(start, end), api.listLeave(),
    api.listItems(), api.listStatutoryRules(), api.listHolidays()]);
  const terms: Record<string, TermsIn[]> = {};
  for (const t of termsAll) (terms[t.employee_id] ??= []).push(t as unknown as TermsIn);
  const absences: AbsenceIn[] = [
    ...exceptions.filter((x) => !['late_arrival', 'early_departure'].includes(x.type)).map((x) => ({ employee_id: x.employee_id, date: x.work_date, type: x.type as AbsenceIn['type'], status: x.status })),
    ...leave.filter((l) => l.end_date >= start && l.start_date <= end && l.status !== 'rejected').flatMap((l) =>
      dateRange(l.start_date < start ? start : l.start_date, l.end_date > end ? end : l.end_date).map((d) => ({ employee_id: l.employee_id, date: d,
        type: ({ annual: 'annual_leave', sick: 'sick_leave', family_responsibility: 'family_responsibility', unpaid: 'unpaid_leave', maternity: 'maternity', parental: 'parental', other: 'other_approved' } as const)[l.leave_type],
        status: l.status }))),
  ];
  let dob: Record<string, string | null> = {};
  if (withDob) { try { dob = Object.fromEntries((await api.bankDetails('payroll calculation (age rebates)')).map((b) => [b.employee_id, b.date_of_birth])); } catch { dob = {}; } }
  return { employees, terms, attendance: attendance as AttendanceIn[], absences, items: items as ItemIn[], rules, holidays, dob };
}

export function runPayroll(inp: PayrollInputs, p: { start: string; end: string; frequency: PayFrequency; filter: EmployeeFilter; timezone: string; sdlLiable: 'yes' | 'no' | 'auto'; employeeIds?: string[] }): PayrollResult {
  const emps = inp.employees.filter((e) => (p.filter === 'all' || e.classification === p.filter) && (!p.employeeIds || p.employeeIds.includes(e.id))
    && e.start_date <= p.end && (!e.end_date || e.end_date >= p.start) && e.status !== 'suspended'
    && (inp.terms[e.id] ?? []).some((t) => t.effective_from <= p.end && (p.frequency === t.pay_frequency || p.employeeIds)));
  return calculatePayroll(
    emps.map((e) => ({ id: e.id, name: `${e.first_name} ${e.surname}`, employee_no: e.employee_no, classification: e.classification, start_date: e.start_date, end_date: e.end_date,
      scheduled_days: e.scheduled_days, ordinarily_works_sunday: e.ordinarily_works_sunday, normal_hours_per_day: e.normal_hours_per_day, date_of_birth: inp.dob[e.id] ?? null })),
    inp.terms, inp.attendance, inp.absences, inp.items, { periodStart: p.start, periodEnd: p.end, frequency: p.frequency, timezone: p.timezone, rules: inp.rules, holidays: inp.holidays, sdlLiable: p.sdlLiable });
}

/** Employees left out of a payroll run, and why (so an empty or short payroll explains itself). */
export function skippedEmployees(inp: PayrollInputs, p: { start: string; end: string; frequency: PayFrequency; filter: EmployeeFilter }): { name: string; reason: string; frequency?: PayFrequency }[] {
  const out: { name: string; reason: string; frequency?: PayFrequency }[] = [];
  for (const e of inp.employees) {
    if (e.status === 'terminated' && (!e.end_date || e.end_date < p.start)) continue;
    const name = `${e.first_name} ${e.surname}`;
    const terms = (inp.terms[e.id] ?? []).filter((t) => t.effective_from <= p.end).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];
    if (p.filter !== 'all' && e.classification !== p.filter) continue;   // the filter was chosen on purpose
    if (e.status === 'suspended') out.push({ name, reason: 'suspended' });
    else if (e.start_date > p.end) out.push({ name, reason: `starts on ${e.start_date}, after this period` });
    else if (e.end_date && e.end_date < p.start) out.push({ name, reason: `left on ${e.end_date}, before this period` });
    else if (!terms) out.push({ name, reason: (inp.terms[e.id] ?? []).length ? 'pay terms start after this period' : 'no pay terms yet (Employees → Pay & terms)' });
    else if (terms.pay_frequency !== p.frequency) out.push({ name, reason: `paid ${terms.pay_frequency} — choose “${terms.pay_frequency}” above`, frequency: terms.pay_frequency as PayFrequency });
  }
  return out;
}

/** The pay frequency most employees are on (to start the payroll screen on the right one). */
export function usualFrequency(inp: PayrollInputs): PayFrequency | null {
  const n: Record<string, number> = {};
  for (const e of inp.employees) { if (e.status !== 'active') continue; const t = (inp.terms[e.id] ?? []).slice(-1)[0]; if (t) n[t.pay_frequency] = (n[t.pay_frequency] ?? 0) + 1; }
  return (Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] as PayFrequency) ?? null;
}

/** Attendance summary per employee (days, hours, absences) — no money involved. */
export function attendanceSummary(inp: PayrollInputs, start: string, end: string) {
  return inp.employees.map((e) => {
    const s = inp.attendance.filter((a) => a.employee_id === e.id && a.work_date >= start && a.work_date <= end && a.status !== 'void');
    const minutes = s.reduce((t, a) => t + (a.clock_out_at ? netMinutes((Date.parse(a.clock_out_at) - Date.parse(a.clock_in_at)) / 60000, a.unpaid_break_minutes) : 0), 0);
    const scheduledDays = dateRange(start, end).filter((d) => e.scheduled_days.includes(isoDow(d)) && d >= e.start_date);
    const present = new Set(s.map((a) => a.work_date));
    const absences = inp.absences.filter((x) => x.employee_id === e.id && x.date >= start && x.date <= end);
    const unexplained = scheduledDays.filter((d) => !present.has(d) && !absences.some((x) => x.date === d) && !inp.holidays.some((h) => h.date === d));
    return { employee: `${e.first_name} ${e.surname}`, employee_no: e.employee_no, classification: e.classification, daysPresent: present.size,
      hours: Math.round((minutes / 60) * 100) / 100, openSessions: s.filter((a) => a.status === 'open').length,
      absences: absences.map((x) => `${x.date} ${x.type.replace(/_/g, ' ')}${x.status !== 'approved' ? ` (${x.status})` : ''}`), unexplainedAbsences: unexplained };
  });
}

/** Turns stored task allocations into labour-cost inputs (with work place and cost centre) plus each employee's usual job. */
export function labourInputs(employees: Employee[], allocs: TaskAllocation[], acts: Activity[], locs: WorkLocation[]) {
  const act = (id?: number | null, notes?: string | null) => {
    const a = acts.find((x) => x.id === id);
    if (a?.code === 'other') return `Other – ${notes?.trim() || 'not described'}`;          // typed in by the supervisor
    if (notes?.startsWith('Other: ')) return `Other – ${notes.slice(7).trim()}`;
    return a?.name ?? '?';
  };
  const loc = (id?: number | null) => locs.find((l) => l.id === id);
  const allocations: AllocationIn[] = allocs.map((a) => ({ employee_id: a.employee_id, work_date: a.work_date, activity: act(a.activity_id, a.notes), block_code: a.block_code, hours: a.hours, void: a.void,
    location: loc(a.location_id)?.name ?? null, costCentre: (loc(a.location_id)?.cost_centre ?? undefined) as CostCentre | undefined }));
  const defaults: Record<string, LabourDefault> = {};
  for (const e of employees) { const l = loc(e.default_location_id); if (l) defaults[e.id] = { location: l.name, costCentre: l.cost_centre, activity: e.default_activity_id ? act(e.default_activity_id) : 'General work' }; }
  return { allocations, defaults };
}
