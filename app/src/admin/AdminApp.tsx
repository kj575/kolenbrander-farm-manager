import { useMemo, useState } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import { APP_VERSION, useApp } from '../App';
import type { DailyReport, Instruction, Problem, Rainfall, Session } from '../data/types';
import { blocksOn, dailySeries, dayFigures, instructionOn, rainStats, sessionFigures, targetOn, trafficLight } from '../lib/calc';
import { addDays, fmtDate, fmtDateLong, fmtDateTime, fmtNum, fmtTime, minutesToHM, PROBLEM_LABELS, saDate } from '../lib/format';
import { Kpi, LightBadge, Photo, useAsync } from '../components/common';
import { LitresPerTreeChart, RainChart } from './charts';
import { Records } from './Records';
import { InstructionsPage, ProblemsPage, RainfallPage } from './Manage';
import { ReportsPage } from './Reports';
import { ImportPage } from './Import';
import { AuditPage, SettingsPage, UsersPage, WaterSourcesPage } from './Settings';
import { AttendancePage, EmployeesPage, LeavePage, PeopleDashboard } from './People';
import { LabourCostPage, PayrollPage } from './Payroll';
import { AssistantPage } from './Assistant';
import { ProgramApprovalCard } from '../components/ProgramCard';
import { SprayPage } from '../components/Spray';
import { FertiliserPage, ProgramReminders } from '../components/Fertiliser';
import { NotifyBanner } from '../components/Notifications';

export interface FarmData { sessions: Session[]; reports: DailyReport[]; rain: Rainfall[]; instructions: Instruction[]; problems: Problem[] }

export function useFarmData(from: string, to: string) {
  const { api } = useApp();
  return useAsync<FarmData>(async () => {
    const [sessions, reports, rain, instructions, problems] = await Promise.all([
      api.listSessions(from, to), api.listReports(from, to), api.listRainfall(from, to), api.listInstructions(), api.listProblems(),
    ]);
    return { sessions, reports, rain, instructions, problems };
  }, [api, from, to]);
}

export function AdminRoutes() {
  const { api } = useApp();
  const alerts = useAsync(() => api.alerts(14).catch(() => []), [api]);
  const n = alerts.data?.length ?? 0;
  return (
    <div className="admin-shell">
      <nav className="sidenav">
        <div className="section">Irrigation</div>
        <NavLink end to="/admin">Dashboard {n > 0 && <span className="badge red">{n}</span>}</NavLink>
        <NavLink to="/admin/records">Irrigation history</NavLink>
        <NavLink to="/admin/instructions">Instructions</NavLink>
        <NavLink to="/admin/rainfall">Rainfall</NavLink>
        <NavLink to="/admin/problems">Problems</NavLink>
        <NavLink to="/admin/reports">Reports & export</NavLink>
        <NavLink to="/admin/import">WhatsApp import</NavLink>
        <NavLink to="/admin/water">Water sources</NavLink>
        <NavLink to="/admin/spray">Spray program</NavLink>
        <NavLink to="/admin/fertiliser">Fertiliser program</NavLink>
        <div className="section">People & payroll</div>
        <NavLink to="/admin/people">People dashboard</NavLink>
        <NavLink to="/admin/employees">Employees</NavLink>
        <NavLink to="/admin/attendance">Attendance</NavLink>
        <NavLink to="/admin/leave">Leave</NavLink>
        <NavLink to="/admin/payroll">Payroll</NavLink>
        <NavLink to="/admin/labour">Labour cost</NavLink>
        <NavLink to="/admin/assistant">AI assistant</NavLink>
        <div className="section">Farm</div>
        <NavLink to="/admin/settings">Farm settings</NavLink>
        <NavLink to="/admin/users">Team & access</NavLink>
        <NavLink to="/admin/audit">Audit trail</NavLink>
      </nav>
      <main className="main">
        <Routes>
          <Route index element={<Dashboard alerts={alerts.data ?? []} />} />
          <Route path="records" element={<Records />} />
          <Route path="instructions" element={<InstructionsPage />} />
          <Route path="rainfall" element={<RainfallPage />} />
          <Route path="problems" element={<ProblemsPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="water" element={<WaterSourcesPage />} />
          <Route path="spray" element={<SprayPage />} />
          <Route path="fertiliser" element={<FertiliserPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="people" element={<PeopleDashboard />} />
          <Route path="employees" element={<EmployeesPage />} />
          <Route path="attendance" element={<AttendancePage />} />
          <Route path="leave" element={<LeavePage />} />
          <Route path="payroll" element={<PayrollPage />} />
          <Route path="labour" element={<LabourCostPage />} />
          <Route path="assistant" element={<AssistantPage />} />
        </Routes>
        <p className="small muted" style={{ textAlign: 'center', marginTop: 32 }}>FM360 version {APP_VERSION}</p>
      </main>
    </div>
  );
}

function Dashboard({ alerts }: { alerts: { code: string; severity: string; farm_date: string | null; message: string }[] }) {
  const { config } = useApp();
  const today = saDate();
  const [date, setDate] = useState(today);
  const from = addDays(date, -29);
  const { data, loading, error } = useFarmData(addDays(from, -365), date);
  const ctx = { blocks: config.blocks, targets: config.targets, instructions: data?.instructions };

  const view = useMemo(() => {
    if (!data) return null;
    const f = dayFigures(date, data.sessions, ctx);
    const report = data.reports.find((r) => r.farm_date === date && r.status !== 'void');
    const instruction = instructionOn(data.instructions, date);
    const target = targetOn(config.targets, date);
    const cutoff = (config.settings.alerts?.report_cutoff_hour ?? 18);
    const nowHour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Africa/Johannesburg' }).format(new Date()));
    const reportDue = !!instruction && !instruction.suspended && (date < today || nowHour >= cutoff);
    const openProblems = data.problems.filter((p) => p.status !== 'resolved');
    const light = trafficLight({ figures: f, target, report, instruction, majorProblemOpen: openProblems.some((p) => p.severity >= 3), reportDue });
    const completed = data.sessions.filter((s) => s.status === 'completed').sort((a, b) => (b.farm_date + (b.ended_at ?? '')).localeCompare(a.farm_date + (a.ended_at ?? '')));
    const last = completed[0];
    const lastDay = last ? dayFigures(last.farm_date, data.sessions, ctx) : null;
    const series = dailySeries(from, date, data.sessions, data.reports, data.rain, ctx);
    const rs = rainStats(data.rain, date);
    const orchardHa = blocksOn(config.blocks, date).reduce((t, b) => t + Number(b.hectares), 0);
    const orchardTrees = blocksOn(config.blocks, date).reduce((t, b) => t + b.trees, 0);
    const todaysSessions = data.sessions.filter((s) => s.farm_date === date && s.status !== 'void');
    return { f, report, instruction, target, light, last, lastDay, series, rs, openProblems, orchardHa, orchardTrees, todaysSessions };
  }, [data, date, config]);

  if (error) return <div className="error">{error}</div>;
  if (loading && !view) return <div className="muted">Loading…</div>;
  if (!view) return null;
  const { f, light, report, instruction, target, rs, lastDay, last, openProblems } = view;
  const statusWord = f.inProgress ? 'In progress' : f.sessions ? (report ? (report.status === 'approved' ? 'Completed · approved' : 'Completed · submitted') : 'Completed · report not submitted') : report?.no_irrigation ? 'No irrigation' : 'No irrigation recorded';

  return (
    <>
      <div className="row between mb">
        <div><h1 style={{ marginBottom: 0 }}>{fmtDateLong(date)}</h1><div className="muted">FM360 · {config.farm.name} · Irrigation</div></div>
        <div className="row no-print">
          <button className="btn secondary small" onClick={() => setDate(addDays(date, -1))}>◀</button>
          <input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} style={{ width: 160 }} />
          <button className="btn secondary small" disabled={date >= today} onClick={() => setDate(addDays(date, 1))}>▶</button>
        </div>
      </div>

      {date === today && <NotifyBanner />}
      {date === today && <ProgramApprovalCard date={date} />}
      {date === today && <ProgramReminders />}

      <div className={'status-hero ' + light.light}>
        <div style={{ fontSize: '2rem' }}>{{ green: '●', orange: '▲', red: '■', grey: '○' }[light.light]}</div>
        <div><div className="big">{statusWord}</div><div>{light.reason}{f.hasUnconfirmed && ' · includes unverified/imported readings'}</div></div>
      </div>

      <div className="grid">
        <Kpi label="Total irrigation water" value={<>{fmtNum(f.litres)} L</>} sub={<>Daily target: {fmtNum(f.targetLitres ?? (target ? target.litres_per_tree * view.orchardTrees : null))} L</>} blue />
        <Kpi label="Target achieved" value={f.pctOfTarget === null ? '—' : `${fmtNum(f.pctOfTarget, 1)}%`} sub={<div className="progress mt"><div style={{ width: `${Math.min(100, f.pctOfTarget ?? 0)}%` }} /></div>} />
        <Kpi label="Water per tree" value={<>{fmtNum(f.litresPerTree, 2)} L</>} sub={`Target: ${fmtNum(f.targetLitresPerTree ?? target?.litres_per_tree)} L/tree`} blue />
        <Kpi label="Irrigation duration" value={f.minutesPerBlock === null ? '—' : `${f.minutesPerBlock} min`} sub={`Per block · pump time ${minutesToHM(f.operatingMinutes)}`} />
        <Kpi label="Blocks completed" value={`${f.blocksIrrigated} / ${blocksOn(config.blocks, date).length}`} sub={instruction?.block_codes.length ? `Instructed: ${instruction.block_codes.length}` : undefined} />
        <Kpi label="Trees irrigated" value={fmtNum(f.trees)} sub={`${fmtNum(f.hectares, 2)} ha`} />
        <Kpi label="Opening meter" value={<>{fmtNum(f.openingReading)} m³</>} sub={view.todaysSessions[0] && fmtTime(view.todaysSessions[0].started_at)} />
        <Kpi label="Closing meter" value={<>{fmtNum(f.closingReading)} m³</>} sub={f.m3 !== null ? `${fmtNum(f.m3, f.m3 % 1 ? 2 : 0)} m³ used` : undefined} />
        <Kpi label="Rainfall today" value={rs.today === null ? '—' : `${rs.today} mm`} sub={`7 days: ${rs.last7} mm · 30 days: ${rs.last30} mm`} />
        <Kpi label="Depth / per hectare" value={<>{fmtNum(f.depthMm, 2)} mm</>} sub={`${fmtNum(f.litresPerHectare)} L/ha · ${fmtNum(f.flowLitresPerHour)} L/h`} />
      </div>

      <div className="grid two mt">
        <div className="card">
          <div className="row between"><h3>Alerts</h3><span className="small muted">last 14 days</span></div>
          {alerts.length === 0 ? <div className="muted">No alerts.</div> : alerts.slice(0, 12).map((a, i) => (
            <div key={i} className="row mb" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}><span className={'dot ' + a.severity} style={{ marginTop: 6, flexShrink: 0 }} />
              <div><div>{a.message}</div><div className="small muted">{a.farm_date && fmtDate(a.farm_date)} · {a.code.replace(/_/g, ' ')}</div></div></div>
          ))}
        </div>
        <div className="card">
          <div className="row between"><h3>Outstanding problems</h3><Link to="/admin/problems" className="small">All →</Link></div>
          {openProblems.length === 0 ? <div className="muted">None outstanding.</div> : openProblems.slice(0, 8).map((p) => (
            <div key={p.id} className="row mb"><LightBadge light={p.severity >= 3 ? 'red' : 'orange'}>{p.status.replace('_', ' ')}</LightBadge>
              <span>{PROBLEM_LABELS[p.category]}{p.block_code && ` – ${p.block_code}`}</span><span className="small muted">{fmtDate(p.farm_date)}</span></div>
          ))}
          <h3 className="mt">Last completed irrigation</h3>
          {last && lastDay ? <div>{fmtDate(last.farm_date)} · {fmtTime(last.ended_at)} · <b>{fmtNum(lastDay.litres)} L</b> · {fmtNum(lastDay.litresPerTree, 2)} L/tree · {lastDay.blocksIrrigated} blocks</div> : <div className="muted">None recorded.</div>}
          {instruction && <><h3 className="mt">Instruction for this day</h3><div>{instruction.suspended ? <b>Suspended: {instruction.suspension_reason}</b> : `${instruction.title} · ${instruction.minutes_per_block ?? '?'} min/block · ${instruction.blocks_simultaneous} at a time`}</div></>}
        </div>
      </div>

      <div className="card">
        <div className="row between"><h3>Water per tree — last 30 days</h3><Link to="/admin/records" className="small">Full history →</Link></div>
        <LitresPerTreeChart points={view.series} target={target?.litres_per_tree ?? null} />
        <h3 className="mt">Rainfall — last 30 days</h3>
        <RainChart points={view.series} />
      </div>

      {view.todaysSessions.length > 0 && (
        <div className="card">
          <h3>Irrigation duration per block</h3>
          <div className="small muted mb">Water per block is an <b>estimate</b> (main meter only — allocated by trees × minutes). It is not separately measured.</div>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Block</th><th className="num">Minutes</th><th className="num">Trees</th><th className="num">Hectares</th><th className="num">Est. litres</th><th className="num">Est. L/tree</th></tr></thead>
            <tbody>{f.blocks.map((b) => <tr key={b.block_code}><td>{b.block_code}</td><td className="num">{b.minutes}</td><td className="num">{fmtNum(b.trees)}</td><td className="num">{fmtNum(b.hectares, 3)}</td><td className="num">{fmtNum(b.estimatedLitres)}</td><td className="num">{b.estimatedLitres && b.trees ? fmtNum(b.estimatedLitres / b.trees, 1) : '—'}</td></tr>)}</tbody>
          </table></div>
          <h3 className="mt">Sessions</h3>
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Time</th><th className="num">Opening</th><th className="num">Closing</th><th className="num">m³</th><th className="num">Pump time</th><th>Photos</th><th>Comments</th></tr></thead>
            <tbody>{view.todaysSessions.map((s) => { const sf = sessionFigures(s); return (
              <tr key={s.id}><td className="nowrap">{fmtTime(s.started_at)}–{fmtTime(s.ended_at)}</td><td className="num">{fmtNum(s.opening_reading, 2)}</td><td className="num">{s.closing_reading === null ? 'running' : fmtNum(s.closing_reading, 2)}</td>
                <td className="num">{fmtNum(sf.m3, 2)}</td><td className="num" title={sf.operatingBasis ?? ''}>{minutesToHM(sf.operatingMinutes)}</td>
                <td><div className="row"><Photo path={s.opening_photo_path} /><Photo path={s.closing_photo_path} /></div></td><td className="small">{s.comments}</td></tr>
            ); })}</tbody>
          </table></div>
          {report && <div className="small muted mt">Report {report.status} {report.submitted_at && fmtDateTime(report.submitted_at)} {report.comments && `· "${report.comments}"`}</div>}
        </div>
      )}
    </>
  );
}
