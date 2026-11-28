// =====================================================================
// FM360 AI assistant (payroll & HR). Claude chooses tools; the tools run
// HERE in the browser with the signed-in user's permissions (row-level
// security) and the deterministic payroll engine. The model never does
// arithmetic, never sees ID/bank numbers or photos, and cannot approve
// or pay anything.
// =====================================================================
import { useRef, useState } from 'react';
import { useApp } from '../App';
import type { Api } from '../data/api';
import { addDays, fmtDate, saDate } from '../lib/format';
import { ENGINE_VERSION, allocateLabour, isoDow, periodFor, type PayFrequency } from '../lib/payroll';
import { attendanceSummary, labourInputs, loadPayrollInputs, runPayroll, type EmployeeFilter } from '../lib/payrollData';
import { payslipsPdf } from '../reports/payslip';

type Msg = { role: 'user' | 'assistant'; content: any };

async function runTool(name: string, input: any, ctx: { api: Api; tz: string; farm: any; canViewPay: boolean }): Promise<unknown> {
  const { api, tz } = ctx;
  const needPay = () => { if (!ctx.canViewPay) throw new Error('This user has no access to pay information.'); };
  const range = (i: any) => ({ from: i.from ?? addDays(saDate(), -6), to: i.to ?? saDate() });
  switch (name) {
    case 'list_employees': {
      const e = await api.listEmployees();
      return e.filter((x) => (!input.classification || x.classification === input.classification) && (input.include_inactive || x.status === 'active'))
        .map((x) => ({ employee_no: x.employee_no, name: `${x.first_name} ${x.surname}`, classification: x.classification, job: x.job_title, start_date: x.start_date, status: x.status, working_days: x.scheduled_days }));
    }
    case 'attendance_summary': {
      const { from, to } = range(input);
      const inp = await loadPayrollInputs(api, from, to, false);
      return { from, to, employees: attendanceSummary(inp, from, to).filter((r) => !input.employee || r.employee.toLowerCase().includes(String(input.employee).toLowerCase())) };
    }
    case 'attendance_detail': {
      const { from, to } = range(input);
      const [emps, att] = await Promise.all([api.listEmployees(), api.listAttendance(from, to)]);
      const e = emps.find((x) => `${x.first_name} ${x.surname}`.toLowerCase().includes(String(input.employee).toLowerCase()) || x.employee_no === input.employee);
      if (!e) return { error: 'Employee not found' };
      return { employee: `${e.first_name} ${e.surname}`, sessions: att.filter((a) => a.employee_id === e.id).map((a) => ({ date: a.work_date, clock_in: a.clock_in_at, clock_out: a.clock_out_at, unpaid_break_minutes: a.unpaid_break_minutes, status: a.status, flags: a.flags })) };
    }
    case 'overtime_report': case 'prepare_payroll': {
      needPay();
      const frequency: PayFrequency = input.frequency ?? 'weekly';
      const p = input.period_start && input.period_end ? { start: input.period_start, end: input.period_end } : name === 'overtime_report' ? range(input) && { start: range(input).from, end: range(input).to } : periodFor(frequency, frequency === 'monthly' ? saDate() : addDays(saDate(), -1));
      const inp = await loadPayrollInputs(api, p.start, p.end);
      const filter: EmployeeFilter = input.classification ?? 'all';
      const res = runPayroll(inp, { start: p.start, end: p.end, frequency, filter, timezone: tz, sdlLiable: 'auto', employeeIds: name === 'overtime_report' ? inp.employees.map((e) => e.id) : undefined });
      if (name === 'overtime_report') return { from: p.start, to: p.end, employees: res.lines.filter((l) => l.overtimeHours > 0 || l.sundayHours > 0 || l.publicHolidayHours > 0)
        .map((l) => ({ employee: l.name, overtime_hours: l.overtimeHours, overtime_pay: l.overtimePay, sunday_hours: l.sundayHours, public_holiday_hours: l.publicHolidayHours, warnings: l.warnings })) };
      let saved: string | null = null;
      if (input.save_draft && res.lines.length) {
        saved = await api.savePayrollRun({ name: `${frequency} payroll ${fmtDate(p.start)} – ${fmtDate(p.end)}${filter !== 'all' ? ` (${filter})` : ''} [assistant]`, frequency, period_start: p.start, period_end: p.end, employee_filter: filter,
          totals: res.totals, engine_version: ENGINE_VERSION, issues_count: res.issuesCount, lines: res.lines.map((l) => { const { inputs, ...result } = l; return { employee_id: l.employee_id, inputs, result, gross: l.gross, total_deductions: l.totalDeductions, net: l.net, employer_cost: l.employerCost, issues: l.issues }; }) });
      }
      return { period: p, frequency, filter, engine: ENGINE_VERSION, totals: res.totals, issues_count: res.issuesCount, saved_draft_run_id: saved, approval_note: 'Payroll must be reviewed and approved by management in the Payroll screen.',
        lines: res.lines.map((l) => ({ employee: l.name, days: l.daysWorked, ordinary_hours: l.ordinaryHours, overtime_hours: l.overtimeHours, gross: l.gross, uif: l.uifEmployee, paye: l.paye, other_deductions: l.otherDeductions, net: l.net, employer_cost: l.employerCost, issues: l.issues })) };
    }
    case 'labour_cost': case 'compare_labour_cost': {
      needPay();
      const calc = async (from: string, to: string) => {
        const [inp, allocs, acts, locs] = await Promise.all([loadPayrollInputs(api, from, to, false), api.listAllocations(from, to), api.listActivities(), api.listLocations()]);
        const res = runPayroll(inp, { start: from, end: to, frequency: 'monthly', filter: 'all', timezone: tz, sdlLiable: 'no', employeeIds: inp.employees.map((e) => e.id) });
        const li = labourInputs(inp.employees, allocs, acts, locs);
        const r = allocateLabour(res.lines, li.allocations, li.defaults);
        const rows = r.rows.filter((x) => (!input.activity || x.activity.toLowerCase().includes(String(input.activity).toLowerCase())) && (!input.location || x.location.toLowerCase().includes(String(input.location).toLowerCase())));
        return { from, to, total_cost: Math.round(rows.reduce((t, x) => t + x.cost, 0) * 100) / 100, total_hours: Math.round(rows.reduce((t, x) => t + x.hours, 0) * 100) / 100, rows };
      };
      if (name === 'labour_cost') { const { from, to } = range(input); return calc(from, to); }
      return { period_1: await calc(input.period1_from, input.period1_to), period_2: await calc(input.period2_from, input.period2_to) };
    }
    case 'payroll_history': {
      needPay();
      const [runs, lines, emps] = await Promise.all([api.listPayrollRuns(), api.listPayrollLines(), api.listEmployees()]);
      const e = input.employee ? emps.find((x) => `${x.first_name} ${x.surname}`.toLowerCase().includes(String(input.employee).toLowerCase())) : null;
      return runs.slice(0, input.limit ?? 12).map((r) => ({ run: r.name, period: [r.period_start, r.period_end], status: r.status, totals: r.totals,
        ...(e ? { employee_line: lines.filter((l) => l.run_id === r.id && l.employee_id === e.id).map((l) => ({ gross: l.gross, net: l.net })) } : {}) }));
    }
    case 'generate_payslips': {
      needPay();
      const runs = await api.listPayrollRuns();
      const run = runs.find((r) => (input.run_name && r.name.toLowerCase().includes(String(input.run_name).toLowerCase())) || (input.period_end && r.period_end === input.period_end)) ?? runs[0];
      if (!run) return { error: 'No payroll run found' };
      const [lines, emps] = await Promise.all([api.listPayrollLines(run.id), api.listEmployees()]);
      const bank = await api.bankDetails(`payslips for ${run.name} (assistant)`).catch(() => []);
      await payslipsPdf(run, lines, emps, ctx.farm, bank);
      return { generated_for_run: run.name, status: run.status, payslips: lines.length, note: 'PDF downloaded in the browser.' };
    }
  }
  return { error: `Unknown tool ${name}` };
}

const EXAMPLES = ['Prepare this week’s wages for all casual workers', 'Prepare the permanent employees’ monthly salaries', 'Show me who was absent this month',
  'Show me who worked overtime last week', 'Calculate how much labour cost us during harvesting', 'Show me Levy’s attendance history', 'Generate all payslips for this month',
  'Compare this month’s labour costs against last month'];

export function AssistantPage() {
  const { api, config, membership, canViewPay } = useApp();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  const ask = async (q: string) => {
    if (!q.trim()) return;
    setErr(null); setBusy(true); setText('');
    let conv: Msg[] = [...msgs, { role: 'user', content: `${q}\n\n(Today is ${saDate()} (${['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][isoDow(saDate())]}), farm: ${membership.farm.name}, currency ZAR.)` }];
    setMsgs(conv);
    try {
      for (let i = 0; i < 8; i++) {
        const res = await api.assistant(conv);
        conv = [...conv, { role: 'assistant', content: res.content }];
        setMsgs(conv);
        if (res.stop_reason !== 'tool_use') break;
        const results = [];
        for (const b of res.content.filter((x: any) => x.type === 'tool_use')) {
          setLog((l) => [...l, `→ ${b.name}(${JSON.stringify(b.input)})`]);
          try { results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(await runTool(b.name, b.input, { api, tz: config.farm.timezone, farm: membership.farm, canViewPay })) }); }
          catch (e: any) { results.push({ type: 'tool_result', tool_use_id: b.id, content: String(e?.message ?? e), is_error: true }); }
        }
        conv = [...conv, { role: 'user', content: results }];
      }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); setTimeout(() => end.current?.scrollIntoView({ behavior: 'smooth' }), 50); }
  };
  const dictate = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setErr('Voice dictation is not supported in this browser — type instead.'); return; }
    const r = new SR(); r.lang = 'en-ZA'; r.onresult = (e: any) => setText(e.results[0][0].transcript); r.onend = () => setListening(false); setListening(true); r.start();
  };
  const visible = msgs.filter((m) => typeof m.content === 'string' || m.content.some?.((b: any) => b.type === 'text'));
  return (
    <>
      <h1>FM360 assistant</h1>
      <p className="small muted">Ask about attendance, wages, overtime and labour cost. Answers come only from approved FM360 records and the verified payroll engine; the assistant cannot approve or pay. Names, hours and amounts are sent to Anthropic (Claude) to word the answer — never ID numbers, bank details or photographs.</p>
      <div className="card" style={{ minHeight: 240 }}>
        {visible.length === 0 && <div className="row">{EXAMPLES.map((e) => <button key={e} className="btn secondary small" onClick={() => ask(e)}>{e}</button>)}</div>}
        {visible.map((m, i) => (
          <div key={i} style={{ margin: '10px 0', textAlign: m.role === 'user' ? 'right' : 'left' }}>
            <div style={{ display: 'inline-block', maxWidth: '92%', background: m.role === 'user' ? 'var(--green-100)' : 'var(--grey-100)', padding: '10px 12px', borderRadius: 12, whiteSpace: 'pre-wrap', textAlign: 'left' }}>
              {typeof m.content === 'string' ? m.content.split('\n\n(Today is')[0] : m.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n')}
            </div>
          </div>
        ))}
        {busy && <div className="muted">Working…</div>}
        <div ref={end} />
      </div>
      {err && <div className="error">{err}</div>}
      <form className="row" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Prepare this week’s wages for all casual workers" style={{ flex: 1, minWidth: 220 }} />
        <button type="button" className="btn secondary" onClick={dictate}>{listening ? '🎙 Listening…' : '🎙 Dictate'}</button>
        <button className="btn" disabled={busy}>Ask</button>
      </form>
      {log.length > 0 && <details className="mt"><summary className="small muted">Records the assistant looked up ({log.length})</summary><pre className="msg">{log.join('\n')}</pre></details>}
    </>
  );
}
