// =====================================================================
// FM360 · People: HR dashboard, employee register, attendance, leave
// =====================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../App';
import type { AttendanceSession, Employee, EmployeeConfidential, EmployeeTerms, LeaveRequest } from '../data/types';
import { addDays, fmtDate, fmtDateTime, fmtNum, fmtTime, minutesToHM, parseAmount, saDate, uuid } from '../lib/format';
import { isoDow, netMinutes, periodFor, saPublicHolidays } from '../lib/payroll';
import { leaveBalances, leaveDays } from '../lib/leave';
import { loadPayrollInputs, runPayroll } from '../lib/payrollData';
import { enqueue, savePhoto as savePhotoLocal } from '../offline/outbox';
import { DateField, Kpi, LiveCamera, Modal, Photo, compressPhoto, dobFromSaId, useAsync } from '../components/common';
import { EXCEPTION_LABELS, empName, workedMinutes } from '../operator/Attendance';

const CLASS_LABEL: Record<string, string> = { permanent: 'Permanent', casual: 'Casual', seasonal: 'Seasonal', fixed_term: 'Fixed-term', contractor: 'Contractor' };
const R = (n: number | null | undefined) => (n === null || n === undefined ? '—' : 'R ' + fmtNum(n, 2));

// ---------------------------------------------------------------------
// HR dashboard
// ---------------------------------------------------------------------
export function PeopleDashboard() {
  const { api, canViewPay, config } = useApp();
  const today = saDate();
  const monthStart = today.slice(0, 8) + '01';
  const data = useAsync(async () => {
    const [employees, att, exc, leave, runs] = await Promise.all([api.listEmployees(), api.listAttendance(addDays(today, -40), today), api.listExceptions(today, today), api.listLeave(), api.listPayrollRuns()]);
    let money: { today: number; week: number; month: number; overtimeHours: number } | null = null;
    if (canViewPay) {
      const inp = await loadPayrollInputs(api, monthStart < addDays(today, 1 - isoDow(today)) ? monthStart : addDays(today, 1 - isoDow(today)), today, false);
      const calc = (start: string, freq: 'weekly' | 'monthly') => runPayroll(inp, { start, end: today, frequency: freq, filter: 'all', timezone: config.farm.timezone, sdlLiable: 'auto', employeeIds: employees.map((e) => e.id) });
      const wk = calc(addDays(today, 1 - isoDow(today)), 'weekly'); const mo = calc(monthStart, 'monthly');
      const dayCost = wk.lines.reduce((t, l) => t + (l.days.find((d) => d.date === today)?.amount ?? 0), 0);
      money = { today: dayCost, week: wk.totals.gross, month: mo.totals.employerCost, overtimeHours: mo.totals.overtimeHours };
    }
    return { employees, att, exc, leave, runs, money };
  }, [api, canViewPay]);
  if (data.error) return <div className="error">{data.error}</div>;
  if (!data.data) return <div className="muted">Loading…</div>;
  const { employees, att, exc, leave, runs, money } = data.data;
  const active = employees.filter((e) => e.status === 'active');
  const todayAtt = att.filter((a) => a.work_date === today && a.status !== 'void');
  const present = new Set(todayAtt.map((a) => a.employee_id));
  const scheduled = active.filter((e) => e.scheduled_days.includes(isoDow(today)));
  const missingOut = att.filter((a) => a.status === 'open' && (a.work_date < today || Date.now() - Date.parse(a.clock_in_at) > 13 * 3600e3));
  const hoursToday = todayAtt.reduce((t, a) => t + (a.clock_out_at ? workedMinutes(a) : netMinutes((Date.now() - Date.parse(a.clock_in_at)) / 60000, a.unpaid_break_minutes)), 0) / 60;
  const lastRun = runs[0];
  const nextPay = periodFor('weekly', today).end;

  return (
    <>
      <h1>People & payroll</h1>
      <div className="grid">
        <Kpi label="Active employees" value={active.length} sub={`${scheduled.length} scheduled today`} />
        <Kpi label="Present today" value={present.size} blue />
        <Kpi label="Absent today" value={scheduled.filter((e) => !present.has(e.id)).length} sub={`${exc.filter((x) => x.type !== 'late_arrival' && x.type !== 'early_departure').length} with a recorded reason`} />
        <Kpi label="Clocked in now" value={todayAtt.filter((a) => a.status === 'open').length} />
        <Kpi label="Missing clock-outs" value={missingOut.length} sub={missingOut.length ? 'needs correction' : 'none'} />
        <Kpi label="Labour hours today" value={fmtNum(hoursToday, 1)} />
        {money && <Kpi label="Est. labour cost today" value={R(money.today)} sub="hourly & daily staff" />}
        {money && <Kpi label="Labour cost this week" value={R(money.week)} sub="gross, to date" />}
        {money && <Kpi label="Payroll cost this month" value={R(money.month)} sub="incl. employer UIF/SDL" />}
        {money && <Kpi label="Overtime this month" value={`${fmtNum(money.overtimeHours, 1)} h`} />}
        <Kpi label="Leave applications" value={leave.filter((l) => l.status === 'pending').length} sub="awaiting approval" />
        <Kpi label="Next weekly pay date" value={fmtDate(nextPay)} sub={lastRun ? `Last run: ${lastRun.name} (${lastRun.status.replace('_', ' ')})` : 'No payroll yet'} />
      </div>
      <div className="card mt">
        <div className="row between"><h3>Today</h3><Link to="/admin/attendance" className="small">All attendance →</Link></div>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Employee</th><th>In</th><th>Out</th><th className="num">Worked</th><th>Photos</th><th>Flags</th></tr></thead>
          <tbody>{scheduled.concat(active.filter((e) => !scheduled.includes(e) && present.has(e.id))).map((e) => {
            const s = todayAtt.filter((a) => a.employee_id === e.id);
            const x = exc.find((y) => y.employee_id === e.id);
            if (!s.length) return <tr key={e.id} className="missing"><td>{empName(e)}</td><td colSpan={5}>{x ? `${EXCEPTION_LABELS[x.type]} (${x.status})` : 'Not clocked in'}</td></tr>;
            return s.map((a) => <tr key={a.id}><td>{empName(e)}</td><td>{fmtTime(a.clock_in_at)}</td><td>{a.clock_out_at ? fmtTime(a.clock_out_at) : <span className="badge green">in</span>}</td>
              <td className="num">{a.clock_out_at ? minutesToHM(workedMinutes(a)) : '—'}</td><td><div className="row"><Photo path={a.clock_in_photo_path} /><Photo path={a.clock_out_photo_path} /></div></td>
              <td>{a.flags.map((f) => <span key={f} className={'badge ' + (f === 'face_not_confirmed' ? 'red' : 'orange')}>{f.replace(/_/g, ' ')}</span>)}</td></tr>);
          })}</tbody></table></div>
      </div>
      <div className="row">
        <Link className="btn" to="/admin/payroll">GENERATE PAYROLL →</Link>
        <Link className="btn secondary" to="/admin/employees">Employees</Link>
        <Link className="btn secondary" to="/admin/leave">Leave</Link>
        <Link className="btn secondary" to="/admin/labour">Labour cost</Link>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------
// Employee register
// ---------------------------------------------------------------------
export function EmployeesPage() {
  const { api, profile } = useApp();
  const list = useAsync(() => api.listEmployees(), [api]);
  const [edit, setEdit] = useState<Employee | null>(null);
  const [filter, setFilter] = useState<'active' | 'all'>('active');
  const canEdit = profile.role === 'admin';
  const next = `E${String((list.data?.length ?? 0) + 1).padStart(3, '0')}`;
  const blank = (): Employee => ({ id: uuid(), employee_no: next, first_name: '', surname: '', classification: 'permanent', status: 'active', start_date: saDate(),
    scheduled_days: [1, 2, 3, 4, 5], ordinarily_works_sunday: false, normal_hours_per_day: 9, unpaid_break_minutes: 60, job_title: 'General farm worker' });
  if (edit) return <EmployeeEditor e={edit} isNew={!list.data?.some((x) => x.id === edit.id)} onClose={() => { setEdit(null); list.reload(); }} />;
  const rows = (list.data ?? []).filter((e) => filter === 'all' || e.status === 'active');
  return (
    <>
      <div className="row between"><h1>Employees</h1>{canEdit && <button className="btn" onClick={() => setEdit(blank())}>+ Register employee</button>}</div>
      <div className="tabs"><button className={filter === 'active' ? 'on' : ''} onClick={() => setFilter('active')}>Active</button><button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All</button></div>
      <div className="card"><div className="table-wrap"><table className="data">
        <thead><tr><th></th><th>No.</th><th>Name</th><th>Job</th><th>Type</th><th>Since</th><th>Status</th><th></th></tr></thead>
        <tbody>{rows.map((e) => <tr key={e.id} onClick={() => setEdit(e)} style={{ cursor: 'pointer' }}><td><Photo path={e.photo_path} /></td><td>{e.employee_no}</td><td>{empName(e)}</td><td>{e.job_title}</td><td>{CLASS_LABEL[e.classification]}</td><td>{fmtDate(e.start_date)}</td>
          <td><span className={'badge ' + (e.status === 'active' ? 'green' : 'orange')}>{e.status}</span></td><td><button className="btn ghost small" onClick={(ev) => { ev.stopPropagation(); setEdit(e); }}>Open</button></td></tr>)}</tbody>
      </table></div>{rows.length === 0 && <div className="muted">No employees yet.</div>}</div>
      <p className="small muted">An employee's classification (casual, seasonal…) never removes statutory protections: minimum wage, UIF, leave and overtime rules still apply.</p>
    </>
  );
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function EmployeeEditor({ e: initial, isNew, onClose }: { e: Employee; isNew: boolean; onClose: () => void }) {
  const { api, canViewPay, profile, config } = useApp();
  const [e, setE] = useState<Employee>(initial);
  const [tab, setTab] = useState<'details' | 'pay' | 'private' | 'leave' | 'history'>('details');
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const canEdit = profile.role === 'admin';
  const set = (k: keyof Employee, v: any) => setE({ ...e, [k]: v });
  const [cam, setCam] = useState(false);
  const [registered, setRegistered] = useState(!isNew);
  /** Uploads the profile photo and, for an existing employee, saves it straight away (no extra Save needed). */
  const savePhoto = async (blob: Blob) => {
    setErr(null); setOk(null);
    const path = `${api.farmId()}/employees/${e.id}/profile-${Date.now()}.jpg`;
    const next = { ...e, photo_path: path };
    try {
      await api.uploadPhoto(path, blob);
      setE(next);
      if (!registered) setOk('Photo added — press Save employee to register.');
      else { await api.setEmployeePhoto(e.id, path); setOk('Profile photo saved.'); }
    } catch (x: any) {
      if (x?.permanent) return setErr(x.message);
      // no connection to the photo storage: keep it on this device and send it automatically later
      await savePhotoLocal(path, blob);
      setE(next);
      if (registered) await enqueue({ kind: 'employee_photo', payload: { employee_id: e.id, photo_path: path } });
      setOk(registered ? 'No connection to the photo storage right now — the photo is kept on this device and will upload by itself (see the sync indicator at the top).'
        : 'Photo kept on this device — press Save employee to register.');
    }
  };
  const save = async () => {
    setErr(null); setOk(null);
    if (!e.first_name.trim() || !e.surname.trim()) return setErr('Name and surname are required');
    try { await api.saveEmployee(e); setRegistered(true); setOk('Saved'); if (isNew) setTab('pay'); } catch (x: any) { setErr(x.message); }
  };
  const f = (k: keyof Employee, label: string, type = 'text') => <label className="field"><span>{label}</span><input type={type} disabled={!canEdit} value={(e[k] as any) ?? ''} onChange={(ev) => set(k, type === 'number' ? Number(ev.target.value) : ev.target.value || null)} /></label>;
  return (
    <>
      <div className="row between"><h1>{isNew ? 'Register employee' : empName(e)}</h1><button className="btn secondary" onClick={onClose}>← Back to list</button></div>
      <div className="tabs">
        {(['details', ...(canViewPay ? ['pay', 'private'] : []), 'leave', 'history'] as const).map((t) => <button key={t} className={tab === t ? 'on' : ''} disabled={isNew && t !== 'details' && !ok} onClick={() => setTab(t as any)}>{{ details: 'Details', pay: 'Pay & terms', private: 'ID, tax & bank', leave: 'Leave', history: 'Attendance & payslips' }[t]}</button>)}
      </div>
      {ok && <div className="ok">{ok}</div>}{err && <div className="error">{err}</div>}
      {tab === 'details' && (
        <div className="card">
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div style={{ textAlign: 'center' }}><Photo path={e.photo_path} className="thumb" />
              {canEdit && <>
                <button className="btn small" style={{ display: 'block', margin: '6px auto' }} onClick={() => setCam(true)}>📷 {e.photo_path ? 'New profile photo' : 'Add profile photo'}</button>
                <label className="btn ghost small" style={{ display: 'block' }}>From gallery<input type="file" accept="image/*" style={{ display: 'none' }} onChange={async (ev) => {
                  const file = ev.target.files?.[0]; ev.target.value = ''; if (file) await savePhoto(await compressPhoto(file)); }} /></label>
              </>}
              <div className="small muted" style={{ maxWidth: 120 }}>Used by the supervisor to verify identity at clock-in.</div></div>
            <div className="grid two" style={{ flex: 1 }}>
              {f('employee_no', 'Employee number')}{f('first_name', 'First name')}{f('surname', 'Surname')}{f('known_as', 'Known as')}{f('job_title', 'Job description')}
              <label className="field"><span>Employment type</span><select disabled={!canEdit} value={e.classification} onChange={(ev) => set('classification', ev.target.value)}>{Object.entries(CLASS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label className="field"><span>Status</span><select disabled={!canEdit} value={e.status} onChange={(ev) => set('status', ev.target.value)}><option value="active">Active</option><option value="suspended">Suspended</option><option value="terminated">Terminated</option></select></label>
              <DateField label="Employment start date" disabled={!canEdit} value={e.start_date} fromYear={1980} onChange={(d) => set('start_date', d)} />
              <DateField label="End date (fixed-term / termination)" disabled={!canEdit} value={e.end_date} fromYear={1980} onChange={(d) => set('end_date', d)} />
              {f('contact_phone', 'Contact number')}{f('emergency_contact_name', 'Emergency contact')}{f('emergency_contact_phone', 'Emergency contact number')}
              {f('normal_hours_per_day', 'Normal working hours per day', 'number')}{f('unpaid_break_minutes', 'Unpaid meal break (minutes)', 'number')}
            </div>
          </div>
          <UsualWork e={e} canEdit={canEdit} set={set} />
          <div className="field"><span><b>Working days</b></span><div className="row">{DAYS.map((d, i) => <label key={d} className="small"><input type="checkbox" disabled={!canEdit} checked={e.scheduled_days.includes(i + 1)}
            onChange={(ev) => set('scheduled_days', ev.target.checked ? [...e.scheduled_days, i + 1].sort() : e.scheduled_days.filter((x) => x !== i + 1))} /> {d}</label>)}
            <label className="small"><input type="checkbox" disabled={!canEdit} checked={e.ordinarily_works_sunday} onChange={(ev) => set('ordinarily_works_sunday', ev.target.checked)} /> Ordinarily works Sundays (1.5× instead of 2×)</label></div>
            <div className="small muted" style={{ marginTop: 4 }}>Public holidays are paid when they fall on a ticked working day (BCEA s18).
              {e.classification === 'casual' || e.classification === 'seasonal'
                ? <> For a casual worker who only comes when called, <b>untick all days</b> — then public holidays are not paid. If they work fixed days every week, the law treats those as their ordinary days and the holidays must be paid.</>
                : <> Workers who only come when called: untick all days.</>}</div></div>
          {canEdit && <button className="btn" onClick={save}>Save employee</button>}
        </div>
      )}
      {cam && (
        <Modal onClose={() => setCam(false)}>
          <h2>Profile photo — {empName(e) || 'new employee'}</h2>
          <p className="small muted">Face the person to the camera in good light, like a passport photo.</p>
          <LiveCamera stampLines={[empName(e) || 'Employee', 'Profile photo']} onCancel={() => setCam(false)} onCapture={async (b) => { setCam(false); if (b) await savePhoto(b); }} />
        </Modal>)}
      {tab === 'pay' && canViewPay && <TermsTab employee={e} canEdit={canEdit} />}
      {tab === 'private' && canViewPay && <ConfidentialTab employee={e} canEdit={canEdit} />}
      {tab === 'leave' && <LeaveTab employee={e} />}
      {tab === 'history' && <HistoryTab employee={e} canViewPay={canViewPay} tz={config.farm.timezone} />}
    </>
  );
}

function UsualWork({ e, canEdit, set }: { e: Employee; canEdit: boolean; set: (k: keyof Employee, v: any) => void }) {
  const { api } = useApp();
  const locs = useAsync(() => api.listLocations(), [api]);
  const acts = useAsync(() => api.listActivities(), [api]);
  return (
    <div className="grid two">
      <label className="field"><span>Usual work place</span><select disabled={!canEdit} value={e.default_location_id ?? ''} onChange={(ev) => set('default_location_id', ev.target.value ? Number(ev.target.value) : null)}>
        <option value="">— not set —</option>{(locs.data ?? []).filter((l) => l.active).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className="field"><span>Usual job</span><select disabled={!canEdit} value={e.default_activity_id ?? ''} onChange={(ev) => set('default_activity_id', ev.target.value ? Number(ev.target.value) : null)}>
        <option value="">— not set —</option>{(acts.data ?? []).filter((a) => a.active).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
    </div>
  );
}

function TermsTab({ employee, canEdit }: { employee: Employee; canEdit: boolean }) {
  const { api } = useApp();
  const terms = useAsync(() => api.listTerms().then((t) => t.filter((x) => x.employee_id === employee.id)), [api, employee.id]);
  const items = useAsync(() => api.listItems().then((t) => t.filter((x) => x.employee_id === employee.id)), [api, employee.id]);
  const rules = useAsync(() => api.listStatutoryRules(), [api]);
  const cur = terms.data?.[terms.data.length - 1];
  const [t, setT] = useState<EmployeeTerms>({ employee_id: employee.id, effective_from: saDate(), pay_basis: employee.classification === 'permanent' ? 'monthly' : 'hourly', pay_frequency: employee.classification === 'permanent' ? 'monthly' : 'weekly', hourly_rate: null, daily_rate: null, monthly_salary: null, ordinary_hours_per_week: 45, annual_leave_days: 15, uif_applicable: true, paye_applicable: true });
  // what was typed (keeps "30," while typing; comma or dot both work)
  const [txt, setTxt] = useState({ rate: '', hours: '45', leave: '15' });
  const [item, setItem] = useState({ kind: 'allowance', description: '', amount: '', taxable: true, item_date: saDate(), recurring: false, consent_reference: '' });
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [filled, setFilled] = useState(false);
  const touched = useRef(false);
  useEffect(() => {   // start from the current pay terms, so a change or correction only needs the field that changes
    if (filled || !terms.data) return; setFilled(true);
    if (!cur || touched.current) return;   // never overwrite what the user already typed
    setT({ ...cur, effective_from: saDate() });
    setTxt({ rate: String(cur.pay_basis === 'hourly' ? cur.hourly_rate : cur.pay_basis === 'daily' ? cur.daily_rate : cur.monthly_salary).replace('.', ','),
      hours: String(cur.ordinary_hours_per_week).replace('.', ','), leave: String(cur.annual_leave_days).replace('.', ',') });
  }, [terms.data]);
  const sameDay = terms.data?.find((x) => x.effective_from === t.effective_from);
  const nmw = rules.data?.filter((r) => r.key === 'minimum_wage' && r.effective_from <= t.effective_from).sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0]?.value.hourly;
  const rate = parseAmount(txt.rate); const hoursWk = parseAmount(txt.hours);
  const eff = rate === null ? null : t.pay_basis === 'hourly' ? rate : t.pay_basis === 'daily' ? rate / (employee.normal_hours_per_day || 9) : rate / 4.33 / (hoursWk || 45);
  return (
    <>
      <div className="card">
        <h3>Pay history</h3>
        <table className="data"><thead><tr><th>From</th><th>Basis</th><th>Paid</th><th className="num">Rate / salary</th><th>UIF</th><th>PAYE</th></tr></thead>
          <tbody>{(terms.data ?? []).map((x) => <tr key={x.id ?? x.effective_from}><td>{fmtDate(x.effective_from)}</td><td>{x.pay_basis}</td><td>{x.pay_frequency}</td>
            <td className="num">{x.pay_basis === 'hourly' ? `${R(x.hourly_rate)}/h` : x.pay_basis === 'daily' ? `${R(x.daily_rate)}/day` : `${R(x.monthly_salary)}/month`}</td><td>{x.uif_applicable ? 'yes' : 'no'}</td><td>{x.paye_applicable ? 'yes' : 'no'}</td></tr>)}</tbody></table>
        {!cur && <div className="warn">No pay terms yet — this employee cannot be included in payroll.</div>}
      </div>
      {canEdit && (
        <div className="card"><h3>{sameDay ? `Correct the pay terms from ${fmtDate(t.effective_from)}` : cur ? 'Increase / change pay from a date' : 'Set pay terms'}</h3>
          <p className="small muted">{sameDay ? 'Pay terms already start on this date — saving corrects them (the change is kept in the audit trail).' : 'Earlier pay stays in history; completed payroll is never recalculated.'}</p>
          <div className="grid">
            <label className="field"><span>Effective from</span><input type="date" value={t.effective_from} onChange={(ev) => setT({ ...t, effective_from: ev.target.value })} /></label>
            <label className="field"><span>Pay basis</span><select value={t.pay_basis} onChange={(ev) => { touched.current = true; setT({ ...t, pay_basis: ev.target.value as any }); }}><option value="hourly">Hourly</option><option value="daily">Daily</option><option value="monthly">Fixed monthly salary</option></select></label>
            <label className="field"><span>Paid</span><select value={t.pay_frequency} onChange={(ev) => setT({ ...t, pay_frequency: ev.target.value as any })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></label>
            <label className="field"><span>{t.pay_basis === 'hourly' ? 'Hourly rate (R)' : t.pay_basis === 'daily' ? 'Daily rate (R)' : 'Monthly salary (R)'}</span>
              <input type="text" inputMode="decimal" placeholder={t.pay_basis === 'hourly' ? 'e.g. 30,23' : t.pay_basis === 'daily' ? 'e.g. 272,07' : 'e.g. 5 500'} value={txt.rate} onChange={(ev) => { touched.current = true; setTxt({ ...txt, rate: ev.target.value }); }} /></label>
            <label className="field"><span>Ordinary hours per week</span><input type="text" inputMode="decimal" value={txt.hours} onChange={(ev) => setTxt({ ...txt, hours: ev.target.value })} /></label>
            <label className="field"><span>Annual leave (working days / cycle)</span><input type="text" inputMode="decimal" value={txt.leave} onChange={(ev) => setTxt({ ...txt, leave: ev.target.value })} /></label>
          </div>
          <div className="row"><label className="small"><input type="checkbox" checked={t.uif_applicable} onChange={(ev) => setT({ ...t, uif_applicable: ev.target.checked })} /> UIF applies</label>
            <label className="small"><input type="checkbox" checked={t.paye_applicable} onChange={(ev) => setT({ ...t, paye_applicable: ev.target.checked })} /> PAYE applies</label>
            {!t.uif_applicable && <input placeholder="Reason UIF does not apply (required)" value={t.exemption_reason ?? ''} onChange={(ev) => setT({ ...t, exemption_reason: ev.target.value })} style={{ flex: 1 }} />}</div>
          {nmw && eff !== null && eff < nmw && <div className="error">Effective rate R{eff.toFixed(2)}/h is below the national minimum wage of R{nmw.toFixed(2)}/h.</div>}
          {!t.uif_applicable && <div className="small muted">UIF applies to every employee who works more than 24 hours a month — also when paid in cash. Only leave it off for someone working 24 hours a month or less (or another legal exemption).</div>}
          {err && <div className="error">{err}</div>}{saved && <div className="ok">{saved}</div>}
          <button className="btn mt" onClick={async () => {
            setErr(null); setSaved(null);
            const leave = parseAmount(txt.leave);
            if (rate === null || rate <= 0) return setErr(`Enter the ${t.pay_basis === 'hourly' ? 'hourly rate' : t.pay_basis === 'daily' ? 'daily rate' : 'monthly salary'} (for example 30,23).`);
            if (hoursWk === null || hoursWk <= 0 || hoursWk > 60) return setErr('Enter the ordinary hours per week (for example 45).');
            if (leave === null || leave < 0) return setErr('Enter the annual leave days (for example 15).');
            if (!t.uif_applicable && !t.exemption_reason?.trim()) return setErr('Give the reason UIF does not apply.');
            if (t.pay_basis === 'monthly' && rate < 1000) return setErr(`R${rate} is not a monthly salary. For an hourly rate, choose Pay basis: Hourly.`);
            if (nmw && eff !== null && eff < nmw && !confirm(`R${eff.toFixed(2)} per hour is below the national minimum wage of R${nmw.toFixed(2)}. Save anyway?`)) return;
            const row: EmployeeTerms = { ...t, hourly_rate: t.pay_basis === 'hourly' ? rate : null, daily_rate: t.pay_basis === 'daily' ? rate : null,
              monthly_salary: t.pay_basis === 'monthly' ? rate : null, ordinary_hours_per_week: hoursWk, annual_leave_days: leave };
            try { await api.addTerms(row); terms.reload(); setSaved(sameDay ? 'Pay terms corrected.' : 'Pay terms saved.'); } catch (x: any) { setErr(x.message); }
          }}>{sameDay ? 'Save correction' : 'Save pay terms'}</button>
        </div>
      )}
      <div className="card"><h3>Allowances, bonuses, advances & deductions</h3>
        <table className="data small"><thead><tr><th>Date</th><th>Type</th><th>Description</th><th className="num">Amount</th><th>Recurring</th><th>Status</th></tr></thead>
          <tbody>{(items.data ?? []).map((i) => <tr key={i.id}><td>{fmtDate(i.item_date)}</td><td>{i.kind.replace('_', ' ')}</td><td>{i.description}</td><td className="num">{R(i.amount)}</td><td>{i.recurring ? `until ${i.recurring_until ?? '—'}` : ''}</td><td>{i.applied_run_id ? 'paid' : 'pending'}</td></tr>)}</tbody></table>
        {canEdit && <div className="row mt">
          <select value={item.kind} onChange={(ev) => setItem({ ...item, kind: ev.target.value })} style={{ width: 160 }}>{['allowance', 'bonus', 'reimbursement', 'advance', 'advance_recovery', 'deduction'].map((k) => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}</select>
          <input placeholder="Description" value={item.description} onChange={(ev) => setItem({ ...item, description: ev.target.value })} style={{ width: 200 }} />
          <input type="text" placeholder="R" inputMode="decimal" value={item.amount} onChange={(ev) => setItem({ ...item, amount: ev.target.value })} style={{ width: 90 }} />
          <input type="date" value={item.item_date} onChange={(ev) => setItem({ ...item, item_date: ev.target.value })} style={{ width: 150 }} />
          <label className="small"><input type="checkbox" checked={item.recurring} onChange={(ev) => setItem({ ...item, recurring: ev.target.checked })} /> every period</label>
          {['deduction', 'advance_recovery'].includes(item.kind) && <input placeholder="Written consent / order ref (required)" value={item.consent_reference} onChange={(ev) => setItem({ ...item, consent_reference: ev.target.value })} style={{ width: 220 }} />}
          <button className="btn small" onClick={async () => { setErr(null); if (!(parseAmount(item.amount)! > 0)) return setErr('Enter the amount (for example 250,00).'); try { await api.addItem({ id: uuid(), employee_id: employee.id, kind: item.kind as any, description: item.description, amount: parseAmount(item.amount) ?? NaN, taxable: !['reimbursement', 'advance', 'advance_recovery', 'deduction'].includes(item.kind), item_date: item.item_date, recurring: item.recurring, consent_reference: item.consent_reference || null }); items.reload(); setItem({ ...item, description: '', amount: '' }); } catch (x: any) { setErr(x.message); } }}>Add</button></div>}
      </div>
    </>
  );
}

function ConfidentialTab({ employee, canEdit }: { employee: Employee; canEdit: boolean }) {
  const { api } = useApp();
  const conf = useAsync(() => api.getConfidential(employee.id), [api, employee.id]);
  const [c, setC] = useState<EmployeeConfidential | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const v = c ?? conf.data ?? { employee_id: employee.id };
  const f = (k: keyof EmployeeConfidential, label: string, type = 'text') => <label className="field"><span>{label}</span><input type={type} disabled={!canEdit} value={(v[k] as any) ?? ''} onChange={(ev) => setC({ ...v, [k]: ev.target.value || null })} /></label>;
  return (
    <div className="card">
      <div className="notice">Confidential (POPIA). Visible only to users with pay access; every view is logged. Never shared with AI services.</div>
      <div className="grid two">
        <label className="field"><span>ID number</span><input type="text" disabled={!canEdit} inputMode="numeric" value={v.id_number ?? ''} onChange={(ev) => {
          const id = ev.target.value || null; const dob = dobFromSaId(id);
          setC({ ...v, id_number: id, date_of_birth: dob && !v.date_of_birth ? dob : v.date_of_birth });
        }} />{dobFromSaId(v.id_number) && <span className="small muted">Born {dobFromSaId(v.id_number)!.split('-').reverse().join('/')} (from the ID number)</span>}</label>
        {f('passport_number', 'Passport number')}
        <DateField label="Date of birth (for tax rebates)" disabled={!canEdit} value={v.date_of_birth} fromYear={1930} toYear={new Date().getFullYear() - 14} onChange={(d) => setC({ ...v, date_of_birth: d })} />
        {f('tax_number', 'Income tax number')}{f('uif_number', 'UIF reference')}{f('bank_name', 'Bank')}{f('bank_account_holder', 'Account holder')}
        {f('bank_account_number', 'Account number')}{f('bank_branch_code', 'Branch code')}{f('bank_account_type', 'Account type (cheque/savings)')}</div>
      {canEdit && <div className="row">
        <label className="btn secondary small">Upload contract<input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} onChange={async (ev) => { const file = ev.target.files?.[0]; if (!file) return; const path = `${api.farmId()}/hr-private/${employee.id}/contract-${Date.now()}.${file.name.split('.').pop()}`; await api.uploadPhoto(path, file); setC({ ...v, contract_path: path }); setOk('Contract uploaded — press Save'); }} /></label>
        <label className="btn secondary small">Upload ID document<input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} onChange={async (ev) => { const file = ev.target.files?.[0]; if (!file) return; const path = `${api.farmId()}/hr-private/${employee.id}/id-${Date.now()}.${file.name.split('.').pop()}`; await api.uploadPhoto(path, file); setC({ ...v, id_document_path: path }); setOk('ID document uploaded — press Save'); }} /></label>
        {v.contract_path && <a className="small" onClick={async () => { const u = await api.photoUrl(v.contract_path!); if (u) window.open(u); }}>View contract</a>}
        <button className="btn" onClick={async () => { await api.saveConfidential(v as EmployeeConfidential); setOk('Saved'); }}>Save</button></div>}
      {ok && <div className="ok">{ok}</div>}
    </div>
  );
}

function LeaveTab({ employee }: { employee: Employee }) {
  const { api } = useApp();
  const d = useAsync(async () => {
    const [leave, adj, rules, terms, att] = await Promise.all([api.listLeave(), api.listLeaveAdjustments().catch(() => []), api.listStatutoryRules(), api.listTerms().catch(() => []), api.listAttendance(employee.start_date, saDate())]);
    return { leave: leave.filter((l) => l.employee_id === employee.id), adj: adj.filter((a) => a.employee_id === employee.id), rule: rules.filter((r) => r.key === 'leave').pop()?.value,
      annual: terms.filter((t) => t.employee_id === employee.id).pop()?.annual_leave_days ?? 15, daysWorked: new Set(att.filter((a) => a.employee_id === employee.id).map((a) => a.work_date)).size };
  }, [api, employee.id]);
  if (!d.data) return <div className="muted">Loading…</div>;
  const typeMap: Record<string, string> = { annual: 'annual', sick: 'sick', family_responsibility: 'family_responsibility' };
  const bal = leaveBalances({ startDate: employee.start_date, asOf: saDate(), scheduledDaysPerWeek: employee.scheduled_days.length, annualDaysPerCycle: d.data.annual, daysWorkedSinceStart: d.data.daysWorked,
    taken: d.data.leave.filter((l) => l.status === 'approved' && typeMap[l.leave_type]).map((l) => ({ type: l.leave_type, days: l.days, start: l.start_date })), adjustments: d.data.adj.map((a) => ({ type: a.leave_type, days: a.days })), rule: d.data.rule });
  return (
    <div className="card"><h3>Leave balances</h3>
      <table className="data"><thead><tr><th>Type</th><th className="num">Entitlement</th><th className="num">Accrued</th><th className="num">Taken</th><th className="num">Adjust.</th><th className="num">Remaining</th><th>Cycle</th></tr></thead>
        <tbody>{bal.map((b) => <tr key={b.type}><td>{b.type.replace('_', ' ')}</td><td className="num">{b.entitlement}</td><td className="num">{b.accrued}</td><td className="num">{b.taken}</td><td className="num">{b.adjustments}</td><td className="num"><b>{b.remaining}</b></td><td className="small">{b.cycle}{b.note && <div className="muted">{b.note}</div>}</td></tr>)}</tbody></table>
      <h3 className="mt">Applications</h3>
      {d.data.leave.map((l) => <div key={l.id} className="small">{fmtDate(l.start_date)} – {fmtDate(l.end_date)} · {l.leave_type.replace('_', ' ')} · {l.days} days · <b>{l.status}</b></div>)}
      <Link to="/admin/leave" className="small">Manage leave →</Link>
    </div>
  );
}

function HistoryTab({ employee, canViewPay }: { employee: Employee; canViewPay: boolean; tz: string }) {
  const { api } = useApp();
  const d = useAsync(async () => ({ att: (await api.listAttendance(addDays(saDate(), -90), saDate())).filter((a) => a.employee_id === employee.id).reverse(),
    lines: canViewPay ? (await api.listPayrollLines()).filter((l) => l.employee_id === employee.id) : [], runs: canViewPay ? await api.listPayrollRuns() : [] }), [api, employee.id]);
  if (!d.data) return <div className="muted">Loading…</div>;
  return (
    <>
      <div className="card"><h3>Attendance — last 90 days</h3><div className="table-wrap"><table className="data">
        <thead><tr><th>Date</th><th>In</th><th>Out</th><th className="num">Break</th><th className="num">Worked</th><th>Photos</th><th>Flags</th></tr></thead>
        <tbody>{d.data.att.map((a) => <tr key={a.id}><td>{fmtDate(a.work_date)}</td><td>{fmtTime(a.clock_in_at)}</td><td>{fmtTime(a.clock_out_at)}</td><td className="num">{a.unpaid_break_minutes}</td><td className="num">{minutesToHM(workedMinutes(a))}</td>
          <td><div className="row"><Photo path={a.clock_in_photo_path} /><Photo path={a.clock_out_photo_path} /></div></td><td className="small">{a.flags.join(', ')}</td></tr>)}</tbody></table></div></div>
      {canViewPay && <div className="card"><h3>Payment history</h3><table className="data"><thead><tr><th>Run</th><th>Period</th><th>Status</th><th className="num">Gross</th><th className="num">Net</th></tr></thead>
        <tbody>{d.data.lines.map((l) => { const r = d.data!.runs.find((x) => x.id === l.run_id); return <tr key={l.run_id}><td>{r?.name}</td><td>{r && `${fmtDate(r.period_start)} – ${fmtDate(r.period_end)}`}</td><td>{r?.status}</td><td className="num">{R(l.gross)}</td><td className="num">{R(l.net)}</td></tr>; })}</tbody></table>
        <Link className="small" to="/admin/payroll">Payslips are in Payroll →</Link></div>}
    </>
  );
}

// ---------------------------------------------------------------------
// Attendance review: records, corrections, exceptions
// ---------------------------------------------------------------------
export function AttendancePage() {
  const { api, profile } = useApp();
  const today = saDate();
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const d = useAsync(async () => {
    const [employees, att, exc, corr] = await Promise.all([api.listEmployees(), api.listAttendance(from, to), api.listExceptions(addDays(today, -60), today), api.listCorrections()]);
    return { employees, att, exc, corr };
  }, [api, from, to]);
  const [fix, setFix] = useState<{ session: AttendanceSession | null; employee_id: string } | null>(null);
  const [who, setWho] = useState<string>('all');
  const [showVoid, setShowVoid] = useState(true);
  const isMgr = profile.role === 'admin';
  if (!d.data) return <div className="muted">Loading…</div>;
  const rows = [...d.data.att].reverse().filter((a) => (who === 'all' || a.employee_id === who) && (showVoid || a.status !== 'void'));
  const totalMin = rows.filter((a) => a.status !== 'void').reduce((t, a) => t + workedMinutes(a), 0);
  const emp = (id: string) => d.data!.employees.find((e) => e.id === id);
  const pendingCorr = d.data.corr.filter((c) => c.status === 'pending');
  const pendingExc = d.data.exc.filter((x) => x.status === 'pending');
  return (
    <>
      <h1>Attendance</h1>
      {(pendingCorr.length > 0 || pendingExc.length > 0) && (
        <div className="card" style={{ borderColor: 'var(--orange)' }}>
          <h3>Awaiting management approval</h3>
          {pendingCorr.map((c) => <div key={c.id} className="row mb"><span className="badge orange">correction</span><span><b>{empName(emp(c.employee_id))}</b> — {c.reason}<div className="small muted">{Object.entries(c.requested_changes).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'string' && v.includes('T') ? fmtDateTime(v) : v}`).join(' · ')}</div></span>
            {isMgr && <><button className="btn small" onClick={async () => { await api.decideCorrection(c.id, true, 'Approved'); d.reload(); }}>Approve</button><button className="btn danger small" onClick={async () => { await api.decideCorrection(c.id, false, prompt('Reason for rejecting?') ?? ''); d.reload(); }}>Reject</button></>}</div>)}
          {pendingExc.map((x) => <div key={x.id} className="row mb"><span className="badge">{EXCEPTION_LABELS[x.type]}</span><span><b>{empName(emp(x.employee_id))}</b> · {fmtDate(x.work_date)}{x.minutes ? ` · ${x.minutes} min` : ''}{x.note ? ` — ${x.note}` : ''}</span>{x.document_path && <Photo path={x.document_path} />}
            {isMgr && <><button className="btn small" onClick={async () => { await api.decideException(x.id, true); d.reload(); }}>Approve</button><button className="btn danger small" onClick={async () => { await api.decideException(x.id, false); d.reload(); }}>Reject</button></>}</div>)}
        </div>
      )}
      <div className="row mb"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /><input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} />
        <select aria-label="Employee" value={who} onChange={(e) => setWho(e.target.value)} style={{ width: 220 }}>
          <option value="all">All employees</option>
          {[...d.data.employees].sort((a, b) => empName(a).localeCompare(empName(b))).map((e) => <option key={e.id} value={e.id}>{empName(e)}{e.status !== 'active' ? ` (${e.status})` : ''}</option>)}
        </select>
        <label className="small"><input type="checkbox" checked={showVoid} onChange={(e) => setShowVoid(e.target.checked)} /> show voided</label>
        {isMgr && <button className="btn secondary small" onClick={() => setFix({ session: null, employee_id: who !== 'all' ? who : d.data!.employees[0]?.id })}>+ Add missing record</button>}</div>
      <div className="small muted mb" data-testid="attendance-summary">{rows.length} record{rows.length === 1 ? '' : 's'}{who !== 'all' ? ` for ${empName(emp(who))}` : ''} · {minutesToHM(totalMin)} worked (voided records not counted)</div>
      <div className="card"><div className="table-wrap"><table className="data">
        <thead><tr><th>Date</th><th>Employee</th><th>In</th><th>Out</th><th className="num">Worked</th><th>Captured / received</th><th>Photos</th><th>Flags</th><th></th></tr></thead>
        <tbody>{rows.length === 0 && <tr><td colSpan={9} className="muted">No attendance records for this choice.</td></tr>}
          {rows.map((a) => <tr key={a.id} style={{ opacity: a.status === 'void' ? 0.5 : 1 }}>
          <td>{fmtDate(a.work_date)}</td><td>{empName(emp(a.employee_id))}</td><td>{fmtTime(a.clock_in_at)}</td><td>{a.clock_out_at ? fmtTime(a.clock_out_at) : <span className="badge orange">open</span>}</td>
          <td className="num">{a.status === 'void' ? <span className="badge">voided</span> : minutesToHM(workedMinutes(a))}</td><td className="small muted">{fmtTime(a.clock_in_at)} / {fmtTime(a.clock_in_received_at)}</td>
          <td><div className="row"><Photo path={a.clock_in_photo_path} /><Photo path={a.clock_out_photo_path} /></div></td>
          <td>{a.flags.map((f) => <span key={f} className={'badge ' + (f === 'face_not_confirmed' ? 'red' : 'orange')}>{f.replace(/_/g, ' ')}</span>)}</td>
          <td>{isMgr && <button className="btn ghost small" onClick={() => setFix({ session: a, employee_id: a.employee_id })}>Correct</button>}</td></tr>)}</tbody>
      </table></div></div>
      <div className="card"><h3>Correction history</h3>{d.data.corr.filter((c) => c.status !== 'pending').slice(0, 30).map((c) => <div key={c.id} className="small">{fmtDateTime(c.requested_at)} · {empName(emp(c.employee_id))} · <b>{c.status}</b> — {c.reason}</div>)}</div>
      {fix && <CorrectionModal fix={fix} employees={d.data.employees} onClose={() => { setFix(null); d.reload(); }} />}
    </>
  );
}

function CorrectionModal({ fix, employees, onClose }: { fix: { session: AttendanceSession | null; employee_id: string }; employees: Employee[]; onClose: () => void }) {
  const { api } = useApp();
  const s = fix.session;
  const toLocal = (iso: string | null | undefined) => (iso ? new Date(Date.parse(iso) + 2 * 3600e3).toISOString().slice(0, 16) : '');
  const [emp, setEmp] = useState(fix.employee_id);
  const [inAt, setIn] = useState(toLocal(s?.clock_in_at) || `${saDate()}T07:00`);
  const [outAt, setOut] = useState(toLocal(s?.clock_out_at));
  const [brk, setBrk] = useState(String(s?.unpaid_break_minutes ?? 60));
  const [voidIt, setVoid] = useState(false);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal onClose={onClose}>
      <h2>{s ? 'Correct attendance' : 'Add missing attendance'}</h2>
      <p className="small muted">The original values remain in the audit trail with your name and reason.</p>
      {!s && <label className="field"><span>Employee</span><select value={emp} onChange={(e) => setEmp(e.target.value)}>{employees.map((e) => <option key={e.id} value={e.id}>{empName(e)}</option>)}</select></label>}
      <div className="grid two"><label className="field"><span>Clock in (SA time)</span><input type="datetime-local" value={inAt} onChange={(e) => setIn(e.target.value)} /></label>
        <label className="field"><span>Clock out</span><input type="datetime-local" value={outAt} onChange={(e) => setOut(e.target.value)} /></label>
        <label className="field"><span>Unpaid break (min)</span><input value={brk} onChange={(e) => setBrk(e.target.value)} /></label></div>
      {s && <label className="small"><input type="checkbox" checked={voidIt} onChange={(e) => setVoid(e.target.checked)} /> Void this record (e.g. captured for the wrong person)</label>}
      <label className="field mt"><span>Reason (required)</span><input value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      {err && <div className="error">{err}</div>}
      <div className="row"><button className="btn" onClick={async () => {
        setErr(null); if (!reason.trim()) return setErr('A reason is required');
        const ch: Record<string, unknown> = voidIt ? { status: 'void' } : { clock_in_at: `${inAt}:00+02:00`, unpaid_break_minutes: Number(brk), work_date: inAt.slice(0, 10), ...(outAt ? { clock_out_at: `${outAt}:00+02:00` } : {}) };
        try { await api.correctAttendance(s?.id ?? null, emp, ch, reason); onClose(); } catch (e: any) { setErr(e.message); }
      }}>Save correction</button><button className="btn secondary" onClick={onClose}>Cancel</button></div>
    </Modal>
  );
}

// ---------------------------------------------------------------------
// Leave management
// ---------------------------------------------------------------------
export function LeavePage() {
  const { api, profile } = useApp();
  const d = useAsync(async () => ({ employees: await api.listEmployees(), leave: await api.listLeave() }), [api]);
  const [n, setN] = useState<Partial<LeaveRequest>>({ leave_type: 'annual', start_date: saDate(), end_date: saDate() });
  const [err, setErr] = useState<string | null>(null);
  const holidays = useMemo(() => new Set(saPublicHolidays(Number(saDate().slice(0, 4))).concat(saPublicHolidays(Number(saDate().slice(0, 4)) + 1)).map((h) => h.date)), []);
  if (!d.data) return <div className="muted">Loading…</div>;
  const emp = (id: string) => d.data!.employees.find((e) => e.id === id);
  const sel = n.employee_id ? emp(n.employee_id) : undefined;
  const days = sel && n.start_date && n.end_date ? leaveDays(n.start_date, n.end_date, sel.scheduled_days, holidays) : 0;
  return (
    <>
      <h1>Leave</h1>
      <div className="card"><h3>New leave application</h3>
        <div className="row">
          <select value={n.employee_id ?? ''} onChange={(e) => setN({ ...n, employee_id: e.target.value })} style={{ width: 200 }}><option value="">Employee…</option>{d.data.employees.filter((e) => e.status === 'active').map((e) => <option key={e.id} value={e.id}>{empName(e)}</option>)}</select>
          <select value={n.leave_type} onChange={(e) => setN({ ...n, leave_type: e.target.value as any })} style={{ width: 200 }}>{['annual', 'sick', 'family_responsibility', 'unpaid', 'maternity', 'parental', 'other'].map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select>
          <input type="date" value={n.start_date} onChange={(e) => setN({ ...n, start_date: e.target.value })} style={{ width: 150 }} /><input type="date" value={n.end_date} onChange={(e) => setN({ ...n, end_date: e.target.value })} style={{ width: 150 }} />
          <span className="small">{days} working day(s)</span>
          <input placeholder="Reason" value={n.reason ?? ''} onChange={(e) => setN({ ...n, reason: e.target.value })} style={{ width: 180 }} />
          <button className="btn small" disabled={!n.employee_id || !days} onClick={async () => { setErr(null); try { await api.addLeave({ id: uuid(), employee_id: n.employee_id!, leave_type: n.leave_type!, start_date: n.start_date!, end_date: n.end_date!, days, reason: n.reason ?? null, document_path: null }); d.reload(); } catch (x: any) { setErr(x.message); } }}>Submit</button>
        </div>{err && <div className="error">{err}</div>}
        <p className="small muted">Approved paid leave is included in payroll automatically. Sick leave of more than 2 consecutive days may require a medical certificate (BCEA s23).</p>
      </div>
      <div className="card"><table className="data"><thead><tr><th>Employee</th><th>Type</th><th>Dates</th><th className="num">Days</th><th>Reason</th><th>Status</th><th></th></tr></thead>
        <tbody>{d.data.leave.map((l) => <tr key={l.id}><td>{empName(emp(l.employee_id))}</td><td>{l.leave_type.replace('_', ' ')}</td><td>{fmtDate(l.start_date)} – {fmtDate(l.end_date)}</td><td className="num">{l.days}</td><td className="small">{l.reason}</td>
          <td><span className={'badge ' + (l.status === 'approved' ? 'green' : l.status === 'pending' ? 'orange' : '')}>{l.status}</span></td>
          <td>{profile.role === 'admin' && l.status === 'pending' && <><button className="btn small" onClick={async () => { await api.decideLeave(l.id, true); d.reload(); }}>Approve</button> <button className="btn danger small" onClick={async () => { await api.decideLeave(l.id, false); d.reload(); }}>Reject</button></>}</td></tr>)}</tbody></table></div>
    </>
  );
}
