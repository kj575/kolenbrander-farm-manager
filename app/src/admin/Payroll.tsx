// =====================================================================
// FM360 · Payroll: Generate → Review → Approve → Pay → Finalise
// =====================================================================
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../App';
import type { PayrollLineRow, PayrollRun, PayrollStatus } from '../data/types';
import { addDays, fmtDate, fmtDateTime, fmtNum, saDate } from '../lib/format';
import { ENGINE_VERSION, allocateLabour, periodFor, type PayFrequency, type PayrollLine, type PayrollResult } from '../lib/payroll';
import { labourInputs, loadPayrollInputs, runPayroll, skippedEmployees, usualFrequency, type EmployeeFilter } from '../lib/payrollData';
import { exportCsv, exportExcel, exportPdf } from '../reports/export';
import { bankSchedule, payslipsPdf } from '../reports/payslip';
import { Kpi, Modal, useAsync } from '../components/common';

const R = (n: number | null | undefined) => (n === null || n === undefined ? '—' : 'R ' + fmtNum(n, 2));
const STATUS_LABEL: Record<PayrollStatus, string> = { draft: 'Draft', awaiting_verification: 'Awaiting attendance verification', awaiting_approval: 'Awaiting management approval', approved: 'Approved', paid: 'Paid', finalised: 'Finalised' };
const STATUS_COLOR: Record<PayrollStatus, string> = { draft: '', awaiting_verification: 'orange', awaiting_approval: 'orange', approved: 'blue', paid: 'green', finalised: 'green' };

export function PayrollPage() {
  const { api, canViewPay, config, membership } = useApp();
  const runs = useAsync(() => (canViewPay ? api.listPayrollRuns() : Promise.resolve([])), [api, canViewPay]);
  const [freq, setFreq] = useState<PayFrequency>('weekly');
  const [filter, setFilter] = useState<EmployeeFilter>('all');
  const [period, setPeriod] = useState(periodFor('weekly', addDays(saDate(), -1)));
  const [preview, setPreview] = useState<PayrollResult | null>(null);
  const [skipped, setSkipped] = useState<ReturnType<typeof skippedEmployees>>([]);
  const [hols, setHols] = useState<{ date: string; name: string }[]>([]);
  const chooseFreq = (f: PayFrequency) => { setFreq(f); setPeriod(periodFor(f, f === 'monthly' ? saDate() : addDays(saDate(), -1))); setPreview(null); setSkipped([]); };
  // start on the pay frequency most employees are paid on
  useEffect(() => { if (!canViewPay) return; let alive = true;
    Promise.all([api.listEmployees(), api.listTerms()]).then(([employees, termsAll]) => {
      const terms: Record<string, any[]> = {}; for (const t of termsAll) (terms[t.employee_id] ??= []).push(t);
      const f = usualFrequency({ employees, terms } as any); if (alive && f && f !== 'weekly') chooseFreq(f);
    }).catch(() => undefined);
    return () => { alive = false; }; }, [api, canViewPay]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<PayrollRun | null>(null);
  const sdl = (config.settings.payroll?.sdl_liable ?? 'auto') as 'yes' | 'no' | 'auto';

  if (!canViewPay) return <div className="card"><h2>Payroll</h2><p>You do not have access to confidential pay information on this farm. The farm owner can grant pay access under Team & access.</p></div>;

  const generate = async () => {
    setBusy(true); setErr(null);
    try {
      const inp = await loadPayrollInputs(api, period.start, period.end);
      setPreview(runPayroll(inp, { start: period.start, end: period.end, frequency: freq, filter, timezone: config.farm.timezone, sdlLiable: sdl }));
      setSkipped(skippedEmployees(inp, { start: period.start, end: period.end, frequency: freq, filter }));
      setHols(inp.holidays.filter((h) => h.date >= period.start && h.date <= period.end));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const saveDraft = async () => {
    if (!preview) return;
    setBusy(true); setErr(null);
    try {
      const id = await api.savePayrollRun({ name: `${freq[0].toUpperCase() + freq.slice(1)} payroll ${fmtDate(period.start)} – ${fmtDate(period.end)}${filter !== 'all' ? ` (${filter})` : ''}`,
        frequency: freq, period_start: period.start, period_end: period.end, employee_filter: filter, totals: preview.totals, engine_version: ENGINE_VERSION, issues_count: preview.issuesCount,
        lines: preview.lines.map(toRow) });
      setPreview(null); runs.reload();
      const r = (await api.listPayrollRuns()).find((x) => x.id === id); if (r) setOpen(r);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  if (open) return <RunDetail run={open} onClose={() => { setOpen(null); runs.reload(); }} />;

  return (
    <>
      <h1>Payroll</h1>
      <div className="card">
        <h3>Generate payroll</h3>
        <div className="row">
          <div className="tabs" style={{ margin: 0 }}>{(['weekly', 'fortnightly', 'monthly', 'daily'] as PayFrequency[]).map((f) => <button key={f} className={freq === f ? 'on' : ''} onClick={() => chooseFreq(f)}>{f}</button>)}</div>
          <select value={filter} onChange={(e) => { setFilter(e.target.value as EmployeeFilter); setPreview(null); }} style={{ width: 210 }}>
            <option value="all">All employees</option><option value="permanent">Permanent employees only</option><option value="casual">Casual workers only</option><option value="seasonal">Seasonal employees only</option><option value="fixed_term">Fixed-term only</option></select>
          <input type="date" value={period.start} onChange={(e) => { setPeriod({ ...period, start: e.target.value }); setPreview(null); }} style={{ width: 150 }} />
          <input type="date" value={period.end} onChange={(e) => { setPeriod({ ...period, end: e.target.value }); setPreview(null); }} style={{ width: 150 }} />
          <button className="btn" disabled={busy} onClick={generate}>{busy ? 'Calculating…' : 'GENERATE PAYROLL'}</button>
        </div>
        <p className="small muted">Uses approved attendance, approved leave and the employment terms and statutory rules that applied in this period. Employees are included when their pay frequency matches. Calculations: {ENGINE_VERSION} (deterministic — no AI arithmetic).</p>
        {err && <div className="error">{err}</div>}
        {preview && period.end > saDate() && (
          <div className="warn mt" data-testid="payroll-unfinished">
            <b>This period has not finished yet</b> (it runs to {fmtDate(period.end)}). Only the days worked so far are in. Run the payroll for real at the end of the period.
            {hols.length > 0 && <> “Other earn.” includes <b>public holiday pay</b> for {hols.map((h) => `${fmtDate(h.date)} (${h.name})`).join(', ')} — paid by law when a public holiday falls on a day the person normally works.</>}
          </div>)}
        {preview && period.end <= saDate() && hols.length > 0 && <div className="small muted mt">Public holidays in this period: {hols.map((h) => `${fmtDate(h.date)} (${h.name})`).join(', ')} — paid as “Other earn.” for people who normally work that day.</div>}
        {preview && skipped.length > 0 && (
          <div className="warn mt" data-testid="payroll-skipped">
            <b>{preview.lines.length === 0 ? 'Nobody is in this payroll.' : `${skipped.length} employee(s) not in this payroll:`}</b>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{skipped.map((x) => <li key={x.name}>{x.name}: {x.reason}</li>)}</ul>
            {(() => { const f = skipped.find((x) => x.frequency)?.frequency; return f ? <button className="btn small mt" onClick={() => chooseFreq(f)}>Switch to {f} payroll</button> : null; })()}
          </div>)}
      </div>
      {preview && <PayrollReview result={preview} footer={<button className="btn" disabled={busy || !preview.lines.length} onClick={saveDraft}>Save as draft payroll →</button>} />}
      <div className="card"><h3>Payroll register</h3>
        <div className="table-wrap"><table className="data"><thead><tr><th>Run</th><th>Period</th><th>Status</th><th className="num">Employees</th><th className="num">Gross</th><th className="num">Net</th><th className="num">Cost</th><th></th></tr></thead>
          <tbody>{(runs.data ?? []).map((r) => <tr key={r.id}><td>{r.name}</td><td className="nowrap">{fmtDate(r.period_start)} – {fmtDate(r.period_end)}</td><td><span className={'badge ' + STATUS_COLOR[r.status]}>{STATUS_LABEL[r.status]}</span>{r.issues_count > 0 && <span className="badge red">{r.issues_count} issues</span>}</td>
            <td className="num">{r.totals.employees}</td><td className="num">{R(r.totals.gross)}</td><td className="num">{R(r.totals.net)}</td><td className="num">{R(r.totals.employerCost)}</td><td><button className="btn ghost small" onClick={() => setOpen(r)}>Open</button></td></tr>)}</tbody></table></div>
        {!runs.data?.length && <div className="muted">No payroll runs yet for {membership.farm.name}.</div>}
      </div>
      <p className="small muted">Before relying on FM360 for actual salary payments, have the calculations independently checked against an established South African payroll system. PAYE uses the 2026/27 tables marked "verify" until confirmed against SARS.</p>
    </>
  );
}

/** "Attendance photo missing on 2026-11-23" ×4 → "Attendance photo missing on 23, 24, 25, 26 Nov". */
function groupWarnings(ws: string[]): string[] {
  const groups = new Map<string, string[]>(); const rest: string[] = [];
  for (const w of ws) { const m = w.match(/^(.*) on (\d{4}-\d{2}-\d{2})$/); if (m) groups.set(m[1], [...(groups.get(m[1]) ?? []), m[2]]); else rest.push(w); }
  return [...[...groups.entries()].map(([k, ds]) => `${k} on ${ds.map((d) => fmtDate(d).replace(/ \d{4}$/, '')).join(', ')}`), ...rest];
}

const toRow = (l: PayrollLine): Omit<PayrollLineRow, 'run_id'> => {
  const { inputs, ...result } = l;
  return { employee_id: l.employee_id, inputs, result, gross: l.gross, total_deductions: l.totalDeductions, net: l.net, employer_cost: l.employerCost, issues: l.issues };
};

function PayrollReview({ result, footer }: { result: PayrollResult; footer?: React.ReactNode }) {
  const [detail, setDetail] = useState<PayrollLine | null>(null);
  const t = result.totals;
  return (
    <div className="card">
      <div className="grid">
        <Kpi label="Employees" value={t.employees} /><Kpi label="Gross remuneration" value={R(t.gross)} blue /><Kpi label="Net payments" value={R(t.net)} />
        <Kpi label="PAYE + UIF (employee)" value={R(t.paye + t.uifEmployee)} /><Kpi label="Employer UIF + SDL" value={R(t.uifEmployer + t.sdl)} sub={result.sdlApplied ? 'SDL applied' : 'SDL not applicable'} />
        <Kpi label="Total employment cost" value={R(t.employerCost)} />
      </div>
      {result.issuesCount > 0 && <div className="error mt">{result.issuesCount} issue(s) must be resolved before approval (fix the attendance/leave/terms, then generate again).</div>}
      <div className="table-wrap mt"><table className="data">
        <thead><tr><th>Employee</th><th className="num">Days</th><th className="num">Ord. h</th><th className="num">OT h</th><th className="num">Rate / salary</th><th className="num">Ordinary</th><th className="num">Overtime</th><th className="num">Other earn.</th><th className="num">Gross</th><th className="num">UIF</th><th className="num">PAYE</th><th className="num">Other ded.</th><th className="num">Net</th><th className="num">Employer</th><th className="num">Total cost</th><th></th></tr></thead>
        <tbody>{result.lines.map((l) => <tr key={l.employee_id} style={{ background: l.issues.length ? 'var(--red-100)' : undefined }}>
          <td style={{ minWidth: 190 }}>{l.name}<div className="small muted">{l.employee_no}</div>{l.issues.map((i) => <div key={i} className="small" style={{ color: 'var(--red)' }}>⚠ {i}</div>)}
            {l.warnings.length > 0 && <details className="small" style={{ color: '#8a4a00' }}><summary>{l.warnings.length} warning{l.warnings.length > 1 ? 's' : ''}</summary>{groupWarnings(l.warnings).map((w) => <div key={w}>• {w}</div>)}</details>}</td>
          <td className="num">{l.daysWorked}</td><td className="num">{fmtNum(l.ordinaryHours + l.topUpHours, 2)}</td><td className="num">{fmtNum(l.overtimeHours, 2)}</td>
          <td className="num">{l.basis === 'monthly' ? `${R(l.salary)}/m` : `${R(l.rate)}/h`}</td><td className="num">{R(l.ordinaryPay)}</td><td className="num">{R(l.overtimePay)}</td>
          <td className="num">{R(l.sundayPay + l.publicHolidayPay + l.leavePay + l.nightAllowance + l.allowances + l.bonuses)}</td><td className="num"><b>{R(l.gross)}</b></td>
          <td className="num">{R(l.uifEmployee)}</td><td className="num">{R(l.paye)}</td><td className="num">{R(l.otherDeductions)}</td><td className="num"><b>{R(l.net)}</b></td><td className="num">{R(l.uifEmployer + l.sdl)}</td><td className="num">{R(l.employerCost)}</td>
          <td><button className="btn ghost small" onClick={() => setDetail(l)}>Days</button></td></tr>)}</tbody>
      </table></div>
      <div className="row mt">{footer}</div>
      {detail && <Modal onClose={() => setDetail(null)}><h2>{detail.name}</h2>
        <table className="data small"><thead><tr><th>Date</th><th className="num">Worked</th><th className="num">Ord.</th><th className="num">OT</th><th className="num">Sun</th><th className="num">PH</th><th className="num">Leave</th><th className="num">Top-up</th><th className="num">Amount</th><th>Note</th></tr></thead>
          <tbody>{detail.days.map((d) => <tr key={d.date}><td>{fmtDate(d.date)}</td><td className="num">{d.workedHours}</td><td className="num">{d.ordinaryHours}</td><td className="num">{d.overtimeHours}</td><td className="num">{d.sundayHours}</td><td className="num">{d.publicHolidayHours}</td><td className="num">{d.paidLeaveHours}</td><td className="num">{d.topUpHours}</td><td className="num">{R(d.amount)}</td><td>{d.note}{d.unpaidAbsence ? ' (unpaid)' : ''}</td></tr>)}</tbody></table>
        <button className="btn secondary mt" onClick={() => setDetail(null)}>Close</button></Modal>}
    </div>
  );
}

function RunDetail({ run: initial, onClose }: { run: PayrollRun; onClose: () => void }) {
  const { api, membership, config } = useApp();
  const [run, setRun] = useState(initial);
  const d = useAsync(async () => ({ lines: await api.listPayrollLines(run.id), employees: await api.listEmployees() }), [api, run.id]);
  const [err, setErr] = useState<string | null>(null);
  const [ref, setRef] = useState(run.payment_reference ?? '');
  const [busy, setBusy] = useState(false);
  const result = useMemo<PayrollResult | null>(() => d.data ? { lines: d.data.lines.map((l) => ({ ...l.result, inputs: l.inputs })), totals: run.totals, sdlApplied: (run.totals.sdl ?? 0) > 0, issuesCount: run.issues_count } : null, [d.data, run]);

  const move = async (st: PayrollStatus, extra?: { ref?: string; proof?: string }) => {
    setErr(null); setBusy(true);
    try { await api.setPayrollStatus(run.id, st, extra?.ref, extra?.proof); const r = (await api.listPayrollRuns()).find((x) => x.id === run.id); if (r) setRun(r); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const recalc = async () => {
    setErr(null); setBusy(true);
    try {
      const inp = await loadPayrollInputs(api, run.period_start, run.period_end);
      const res = runPayroll(inp, { start: run.period_start, end: run.period_end, frequency: run.frequency, filter: run.employee_filter as EmployeeFilter, timezone: config.farm.timezone, sdlLiable: (config.settings.payroll?.sdl_liable ?? 'auto') });
      await api.savePayrollRun({ id: run.id, totals: res.totals, engine_version: ENGINE_VERSION, issues_count: res.issuesCount, lines: res.lines.map(toRow) });
      const r = (await api.listPayrollRuns()).find((x) => x.id === run.id); if (r) setRun(r); d.reload();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const bankAnd = async (fn: (b: ReturnType<typeof bankSchedule>) => void) => {
    try { const bank = await api.bankDetails(`bank payment file for ${run.name}`); const b = bankSchedule(run, d.data!.lines, d.data!.employees, bank, membership.farm.name);
      if (b.missing.length) alert(`Bank details missing for: ${b.missing.join(', ')}. Add them under Employees → ID, tax & bank.`); fn(b); } catch (e: any) { setErr(e.message); }
  };
  const slips = async (emp?: string) => { try { const bank = await api.bankDetails(`payslips for ${run.name}`).catch(() => []); await payslipsPdf(run, d.data!.lines, d.data!.employees, membership.farm, bank, emp); } catch (e: any) { setErr(e.message); } };
  const editable = ['draft', 'awaiting_verification', 'awaiting_approval'].includes(run.status);
  const steps: PayrollStatus[] = ['draft', 'awaiting_verification', 'awaiting_approval', 'approved', 'paid', 'finalised'];

  return (
    <>
      <div className="row between"><h1>{run.name}</h1><button className="btn secondary" onClick={onClose}>← Payroll</button></div>
      <div className="tabs">{steps.map((s) => <button key={s} className={run.status === s ? 'on' : ''} style={{ cursor: 'default' }}>{steps.indexOf(s) < steps.indexOf(run.status) ? '✓ ' : ''}{STATUS_LABEL[s]}</button>)}</div>
      {err && <div className="error">{err}</div>}
      <div className="card row">
        {editable && <button className="btn secondary" disabled={busy} onClick={recalc}>↻ Recalculate from latest attendance</button>}
        {run.status === 'draft' && <button className="btn" disabled={busy} onClick={() => move('awaiting_verification')}>Send for attendance verification</button>}
        {(run.status === 'draft' || run.status === 'awaiting_verification') && <button className="btn" disabled={busy} onClick={() => move('awaiting_approval')}>Attendance verified → submit for approval</button>}
        {run.status === 'awaiting_approval' && <button className="btn" disabled={busy || run.issues_count > 0} onClick={() => confirm(`Approve ${run.name} for ${R(run.totals.net)} net? Approved payroll is locked.`) && move('approved')}>✓ APPROVE PAYROLL</button>}
        {run.status === 'approved' && <>
          <button className="btn blue" onClick={() => bankAnd((b) => b.xlsx())}>Download bank payments (Excel)</button>
          <button className="btn blue" onClick={() => bankAnd((b) => b.csv())}>Bank import (CSV)</button>
          <input placeholder="Bank payment reference" value={ref} onChange={(e) => setRef(e.target.value)} style={{ width: 220 }} />
          <label className="btn secondary">Upload proof<input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const path = `${api.farmId()}/hr-private/payroll/${run.id}/proof-${Date.now()}.${f.name.split('.').pop()}`; await api.uploadPhoto(path, f); await move('paid', { ref: ref || 'see proof', proof: path }); }} /></label>
          <button className="btn" disabled={!ref.trim()} onClick={() => move('paid', { ref })}>Confirm payment made</button></>}
        {run.status === 'paid' && <button className="btn" onClick={() => confirm('Finalise and lock this payroll permanently?') && move('finalised')}>Finalise & lock</button>}
        {d.data && <button className="btn secondary" onClick={() => slips()}>All payslips (PDF)</button>}
        {d.data && <button className="btn secondary" onClick={() => exportExcel([{ title: run.name, subtitle: `${STATUS_LABEL[run.status]} · ${fmtDate(run.period_start)} – ${fmtDate(run.period_end)}`, columns: ['Employee', 'No', 'Days', 'Ordinary h', 'OT h', 'Gross', 'UIF', 'PAYE', 'Other ded.', 'Net', 'Employer UIF', 'SDL', 'Total cost'],
          rows: d.data!.lines.map((l) => [l.result.name, l.result.employee_no, l.result.daysWorked, l.result.ordinaryHours, l.result.overtimeHours, l.gross, l.result.uifEmployee, l.result.paye, l.result.otherDeductions, l.net, l.result.uifEmployer, l.result.sdl, l.employer_cost]) }], `payroll-${run.period_end}.xlsx`)}>Payroll summary (Excel)</button>}
      </div>
      <div className="small muted mb">FM360 never releases bank payments. Upload the file to your bank, authorise it there, then confirm the payment here.
        {run.approved_at && ` Approved ${fmtDateTime(run.approved_at)}.`}{run.paid_at && ` Paid ${fmtDateTime(run.paid_at)} (ref ${run.payment_reference}).`}{run.finalised_at && ` Finalised ${fmtDateTime(run.finalised_at)}.`}</div>
      {result && <PayrollReview result={result} footer={d.data && <div className="row">{d.data.lines.map((l) => <button key={l.employee_id} className="btn ghost small" onClick={() => slips(l.employee_id)}>Payslip: {l.result.name}</button>)}</div>} />}
      {!editable && <p className="small muted">This payroll is locked. Corrections are made as an auditable adjustment item (Employees → Pay & terms → Allowances/Deductions, type "adjustment") in the next payroll.</p>}
    </>
  );
}

// ---------------------------------------------------------------------
// Labour cost per activity, block and cultivar
// ---------------------------------------------------------------------
export function LabourCostPage() {
  const { api, canViewPay, config } = useApp();
  const [from, setFrom] = useState(saDate().slice(0, 8) + '01');
  const [to, setTo] = useState(saDate());
  const d = useAsync(async () => {
    if (!canViewPay) return null;
    const [inp, allocs, acts, locs] = await Promise.all([loadPayrollInputs(api, from, to, false), api.listAllocations(from, to), api.listActivities(), api.listLocations()]);
    const res = runPayroll(inp, { start: from, end: to, frequency: 'monthly', filter: 'all', timezone: config.farm.timezone, sdlLiable: 'no', employeeIds: inp.employees.map((e) => e.id) });
    const li = labourInputs(inp.employees, allocs, acts, locs);
    return allocateLabour(res.lines, li.allocations, li.defaults);
  }, [api, from, to, canViewPay]);
  if (!canViewPay) return <div className="card">Labour cost needs pay access.</div>;
  const rows = d.data?.rows ?? [];
  const CC: Record<string, string> = { farm: 'Farm production', household: 'Household (private)', other_business: 'Other business', unknown: 'Not specified' };
  const byCentre = new Map<string, { hours: number; cost: number }>();
  const byPlace = new Map<string, { hours: number; cost: number }>();
  for (const r of rows) {
    const c = byCentre.get(r.costCentre) ?? { hours: 0, cost: 0 }; c.hours += r.hours; c.cost += r.cost; byCentre.set(r.costCentre, c);
    const p = byPlace.get(r.location) ?? { hours: 0, cost: 0 }; p.hours += r.hours; p.cost += r.cost; byPlace.set(r.location, p);
  }
  const byActivity = new Map<string, { hours: number; cost: number }>();
  const byVariety = new Map<string, { hours: number; cost: number }>();
  for (const r of rows.filter((x) => x.costCentre === 'farm' || x.costCentre === 'unknown')) {
    const a = byActivity.get(r.activity) ?? { hours: 0, cost: 0 }; a.hours += r.hours; a.cost += r.cost; byActivity.set(r.activity, a);
    const blk = config.blocks.find((b) => b.block_code === r.block_code && !b.effective_to);
    const v = config.varieties.find((x) => x.id === blk?.variety_id)?.name ?? (r.block_code ? 'Unknown cultivar' : 'Not block-specific');
    const c = byVariety.get(v) ?? { hours: 0, cost: 0 }; c.hours += r.hours; c.cost += r.cost; byVariety.set(v, c);
  }
  const total = rows.reduce((t, r) => t + r.cost, 0);
  const table = { title: 'Labour cost by work place, job and block', subtitle: `${fmtDate(from)} – ${fmtDate(to)}`, columns: ['Work place', 'Cost type', 'Job', 'Block', 'Hours', 'Cost (R)'], rows: rows.map((r) => [r.location, CC[r.costCentre], r.activity, r.block_code ?? '', r.hours, r.cost]) };
  return (
    <>
      <h1>Labour cost</h1>
      <div className="row mb"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} />
        <button className="btn secondary small" onClick={() => exportExcel([table], `labour-cost-${from}-${to}.xlsx`)}>Excel</button><button className="btn secondary small" onClick={() => exportCsv(table, `labour-cost-${from}-${to}.csv`)}>CSV</button>
        <button className="btn secondary small" onClick={() => exportPdf(table, `labour-cost-${from}-${to}.pdf`)}>PDF</button></div>
      <p className="small muted">Paid working time is split over the tasks the supervisor allocated each day. Hours are never counted twice; time without a task shows as "Unallocated". Costs are gross wages before employer contributions.</p>
      <div className="grid two">
        <div className="card"><h3>By cost type</h3><table className="data"><tbody>{[...byCentre.entries()].map(([k, v]) => <tr key={k}><td>{CC[k]}</td><td className="num">{fmtNum(v.hours, 1)} h</td><td className="num">{R(v.cost)}</td><td className="num">{total ? fmtNum((v.cost / total) * 100, 1) : 0}%</td></tr>)}</tbody></table>
          <p className="small muted">Only "Farm production" counts towards the cost of producing the crop.</p></div>
        <div className="card"><h3>By work place</h3><table className="data"><tbody>{[...byPlace.entries()].sort((a, b) => b[1].cost - a[1].cost).map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{fmtNum(v.hours, 1)} h</td><td className="num">{R(v.cost)}</td></tr>)}</tbody></table></div>
      </div>
      <div className="grid two">
        <div className="card"><h3>Farm production — by job</h3><table className="data"><tbody>{[...byActivity.entries()].sort((a, b) => b[1].cost - a[1].cost).map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{fmtNum(v.hours, 1)} h</td><td className="num">{R(v.cost)}</td><td className="num">{total ? fmtNum((v.cost / total) * 100, 1) : 0}%</td></tr>)}</tbody></table></div>
        <div className="card"><h3>Farm production — by cultivar</h3><table className="data"><tbody>{[...byVariety.entries()].map(([k, v]) => <tr key={k}><td>{k}</td><td className="num">{fmtNum(v.hours, 1)} h</td><td className="num">{R(v.cost)}</td></tr>)}</tbody></table></div>
      </div>
      <div className="card"><h3>All work — by place, job and block</h3><div className="table-wrap"><table className="data"><thead><tr><th>Work place</th><th>Cost type</th><th>Job</th><th>Block</th><th className="num">Hours</th><th className="num">Cost</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.location + r.activity + r.block_code}><td>{r.location}</td><td>{CC[r.costCentre]}</td><td>{r.activity}</td><td>{r.block_code ?? '—'}</td><td className="num">{fmtNum(r.hours, 1)}</td><td className="num">{R(r.cost)}</td></tr>)}</tbody></table></div>
        {d.data?.warnings.map((w) => <div key={w} className="small warn">{w}</div>)}</div>
    </>
  );
}
