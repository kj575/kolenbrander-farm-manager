import { useState } from 'react';
import { useApp } from '../App';
import type { Instruction, Problem, ProblemStatus } from '../data/types';
import { blocksOn, effectiveRainMm, rainByDate, rainStats, rainVolumeLitres, summarise, dailySeries } from '../lib/calc';
import { addDays, fmtDate, fmtDateTime, fmtNum, PROBLEM_LABELS, saDate, uuid } from '../lib/format';
import { Kpi, LightBadge, Photo, useAsync } from '../components/common';
import { PeriodChart, RainChart } from './charts';
import { useFarmData } from './AdminApp';

// ---------------------------------------------------------------------
// Instructions
// ---------------------------------------------------------------------
const blank = (date: string): Instruction => ({
  id: uuid(), title: 'Irrigate all 12 blocks', valid_from: date, valid_to: date, block_codes: [], minutes_per_block: 30, blocks_simultaneous: 2,
  target_litres_per_tree: null, suspended: false, suspension_reason: null,
  checklist: ['Check all misters', 'Report leaks and blocked misters', 'Capture opening and closing meter readings'], special_notes: null, cancelled: false,
});

export function InstructionsPage() {
  const { api, config, profile } = useApp();
  const list = useAsync(() => api.listInstructions(), [api]);
  const acks = useAsync(() => api.listAcks(), [api]);
  const people = useAsync(() => api.listProfiles(), [api]);
  const [edit, setEdit] = useState<Instruction | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const blocks = blocksOn(config.blocks, saDate());
  const canEdit = profile.role === 'admin';

  const save = async () => {
    if (!edit) return;
    setErr(null);
    if (edit.valid_to < edit.valid_from) return setErr('End date is before start date');
    try { await api.saveInstruction(edit); setEdit(null); list.reload(); } catch (e: any) { setErr(e.message); }
  };

  return (
    <>
      <div className="row between"><h1>Irrigation instructions</h1>
        {canEdit && <div className="row"><button className="btn" onClick={() => setEdit(blank(saDate()))}>+ New instruction</button>
          <button className="btn secondary" onClick={() => setEdit({ ...blank(saDate()), title: 'Irrigation suspended – rainfall', suspended: true, suspension_reason: 'Rainfall – do not irrigate', minutes_per_block: null, checklist: [] })}>Suspend for rain</button></div>}</div>
      {edit && (
        <div className="card">
          <div className="grid two">
            <label className="field"><span>Title</span><input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
            <div className="row"><label className="field" style={{ flex: 1 }}><span>From</span><input type="date" value={edit.valid_from} onChange={(e) => setEdit({ ...edit, valid_from: e.target.value, valid_to: edit.valid_to < e.target.value ? e.target.value : edit.valid_to })} /></label>
              <label className="field" style={{ flex: 1 }}><span>To</span><input type="date" value={edit.valid_to} onChange={(e) => setEdit({ ...edit, valid_to: e.target.value })} /></label></div>
          </div>
          <label className="field"><span><input type="checkbox" checked={edit.suspended} onChange={(e) => setEdit({ ...edit, suspended: e.target.checked })} /> Irrigation SUSPENDED (e.g. after rain) — shown grey, not as a failure</span></label>
          {edit.suspended ? <label className="field"><span>Reason</span><input value={edit.suspension_reason ?? ''} onChange={(e) => setEdit({ ...edit, suspension_reason: e.target.value })} /></label> : (
            <>
              <div className="grid two">
                <label className="field"><span>Minutes per block</span><input type="number" value={edit.minutes_per_block ?? ''} onChange={(e) => setEdit({ ...edit, minutes_per_block: e.target.value === '' ? null : Number(e.target.value) })} /></label>
                <label className="field"><span>Blocks simultaneously</span><input type="number" min={1} max={12} value={edit.blocks_simultaneous} onChange={(e) => setEdit({ ...edit, blocks_simultaneous: Number(e.target.value) })} /></label>
                <label className="field"><span>Target L/tree for these days (blank = standard target)</span><input type="number" value={edit.target_litres_per_tree ?? ''} onChange={(e) => setEdit({ ...edit, target_litres_per_tree: e.target.value === '' ? null : Number(e.target.value) })} /></label>
              </div>
              <div className="field"><span><b>Blocks</b> (none ticked = all blocks)</span>
                <div className="row">{blocks.map((b) => <label key={b.block_code} className="small"><input type="checkbox" checked={edit.block_codes.includes(b.block_code)} onChange={(e) => setEdit({ ...edit, block_codes: e.target.checked ? [...edit.block_codes, b.block_code] : edit.block_codes.filter((x) => x !== b.block_code) })} /> {b.block_code}</label>)}</div></div>
              <label className="field"><span>Checklist (one per line)</span><textarea value={edit.checklist.join('\n')} onChange={(e) => setEdit({ ...edit, checklist: e.target.value.split('\n').filter((x) => x.trim()) })} /></label>
            </>
          )}
          <label className="field"><span>Special instructions</span><textarea value={edit.special_notes ?? ''} onChange={(e) => setEdit({ ...edit, special_notes: e.target.value || null })} /></label>
          {edit.minutes_per_block != null && !edit.suspended && <div className="notice">{(edit.block_codes.length || blocks.length)} blocks × {edit.minutes_per_block} min ÷ {edit.blocks_simultaneous} at a time ≈ {fmtNum(((edit.block_codes.length || blocks.length) * edit.minutes_per_block) / edit.blocks_simultaneous / 60, 1)} hours system time (excluding interruptions)</div>}
          {err && <div className="error">{err}</div>}
          <div className="row"><button className="btn" onClick={save}>Save & send to Levy</button><button className="btn secondary" onClick={() => setEdit(null)}>Cancel</button></div>
        </div>
      )}
      <div className="card"><div className="table-wrap"><table className="data">
        <thead><tr><th>Dates</th><th>Instruction</th><th>Blocks</th><th className="num">Min/block</th><th>Received</th><th>Completed</th><th></th></tr></thead>
        <tbody>{(list.data ?? []).map((i) => {
          const a = (acks.data ?? []).filter((x) => x.instruction_id === i.id);
          const who = (id: string) => people.data?.find((p) => p.id === id)?.full_name ?? 'operator';
          return (
            <tr key={i.id} style={{ opacity: i.cancelled ? 0.5 : 1 }}>
              <td className="nowrap">{fmtDate(i.valid_from)}{i.valid_to !== i.valid_from && ` – ${fmtDate(i.valid_to)}`}</td>
              <td>{i.suspended ? <LightBadge light="grey">Suspended</LightBadge> : i.title}{i.cancelled && ' (cancelled)'}<div className="small muted">{i.suspension_reason ?? i.special_notes}</div></td>
              <td>{i.block_codes.length ? i.block_codes.join(', ') : 'All'}</td><td className="num">{i.minutes_per_block ?? '—'}</td>
              <td className="small">{a.length ? a.map((x) => `${who(x.user_id)} ${fmtDateTime(x.received_at)}`).join('; ') : <span className="badge orange">not yet</span>}</td>
              <td className="small">{a.some((x) => x.completed_at) ? a.filter((x) => x.completed_at).map((x) => fmtDateTime(x.completed_at)).join('; ') : '—'}</td>
              <td>{canEdit && !i.cancelled && <><button className="btn ghost small" onClick={() => setEdit(i)}>Edit</button><button className="btn ghost small" onClick={async () => { await api.saveInstruction({ ...i, cancelled: true }); list.reload(); }}>Cancel</button></>}</td>
            </tr>
          );
        })}</tbody>
      </table></div></div>
    </>
  );
}

// ---------------------------------------------------------------------
// Problems / maintenance register
// ---------------------------------------------------------------------
export function ProblemsPage() {
  const { api, profile } = useApp();
  const [openOnly, setOpenOnly] = useState(true);
  const list = useAsync(() => api.listProblems(openOnly), [api, openOnly]);
  const [note, setNote] = useState<Record<string, string>>({});
  const set = async (p: Problem, status: ProblemStatus) => { await api.updateProblem(p.id, { status, resolution_note: note[p.id] ?? p.resolution_note ?? null }); list.reload(); };
  return (
    <>
      <div className="row between"><h1>Irrigation problems & maintenance</h1>
        <div className="tabs"><button className={openOnly ? 'on' : ''} onClick={() => setOpenOnly(true)}>Outstanding</button><button className={!openOnly ? 'on' : ''} onClick={() => setOpenOnly(false)}>All</button></div></div>
      {(list.data ?? []).length === 0 && <div className="card muted">No problems {openOnly ? 'outstanding' : 'recorded'}.</div>}
      {(list.data ?? []).map((p) => (
        <div key={p.id} className="card">
          <div className="row between"><div><b>{PROBLEM_LABELS[p.category]}</b>{p.block_code && ` · ${p.block_code}`} {p.severity >= 3 && <span className="badge red">SERIOUS</span>}</div>
            <LightBadge light={p.status === 'resolved' ? 'green' : p.status === 'in_progress' ? 'orange' : 'red'}>{p.status.replace('_', ' ')}</LightBadge></div>
          <div className="small muted">Reported {fmtDateTime(p.reported_at)}</div>
          {p.description && <p>{p.description}</p>}
          <div className="row">{p.photo_paths.map((ph) => <Photo key={ph} path={ph} />)}</div>
          {p.resolved_at && <div className="small">Resolved {fmtDateTime(p.resolved_at)} {p.resolution_note && `— ${p.resolution_note}`}</div>}
          {profile.role === 'admin' && p.status !== 'resolved' && (
            <div className="row mt"><input placeholder="Action taken / note" value={note[p.id] ?? ''} onChange={(e) => setNote({ ...note, [p.id]: e.target.value })} style={{ flex: 1, minWidth: 200 }} />
              {p.status === 'reported' && <button className="btn secondary small" onClick={() => set(p, 'in_progress')}>In progress</button>}
              <button className="btn small" onClick={() => set(p, 'resolved')}>Resolved</button></div>
          )}
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------
// Rainfall register
// ---------------------------------------------------------------------
export function RainfallPage() {
  const { api, config, profile, reloadConfig } = useApp();
  const today = saDate();
  const [from, setFrom] = useState(addDays(today, -364));
  const { data, reload } = useFarmData(from, today);
  const rain = data?.rain ?? [];
  const s = rainStats(rain, today);
  const ha = blocksOn(config.blocks, today).reduce((t, b) => t + Number(b.hectares), 0);
  const cfg = config.settings.rainfall;
  const series = data ? dailySeries(from, today, data.sessions, data.reports, data.rain, { blocks: config.blocks, targets: config.targets }) : [];
  const months = summarise(series, 'month', ha);
  const [form, setForm] = useState({ date: today, mm: '', comments: '' });
  const [pct, setPct] = useState(String(cfg?.effective_rainfall_pct ?? ''));
  const [err, setErr] = useState<string | null>(null);
  const byDate = rainByDate(rain);

  return (
    <>
      <h1>Rainfall register</h1>
      <div className="row mb"><span className="muted">Showing from</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /></div>
      <div className="grid">
        <Kpi label="Today" value={s.today === null ? '—' : `${s.today} mm`} />
        <Kpi label="This week" value={`${s.week} mm`} />
        <Kpi label="Last 7 days" value={`${s.last7} mm`} />
        <Kpi label="Last 30 days" value={`${s.last30} mm`} sub={`${s.daysRecorded30} days with rain recorded`} />
        <Kpi label="This month" value={`${s.month} mm`} />
        <Kpi label="This year" value={`${s.year} mm`} />
        <Kpi label="Volume on orchard (30 days)" value={`${fmtNum(rainVolumeLitres(s.last30, ha) / 1000)} m³`} sub={`gross, ${fmtNum(ha, 1)} ha — not all available to trees`} blue />
        <Kpi label="Effective rainfall (30 d)" value={effectiveRainMm(s.last30, cfg) === null ? 'Not set' : `${effectiveRainMm(s.last30, cfg)} mm`} sub={cfg?.approved_by ? `${cfg.effective_rainfall_pct}% approved ${fmtDate(cfg.approved_on)}` : 'Requires management approval'} />
      </div>
      <div className="card mt"><h3>Daily rainfall</h3><RainChart points={series.slice(-120)} height={220} /></div>
      <div className="card"><h3>Monthly rainfall</h3><PeriodChart rows={months} metric="rainMm" /></div>
      {profile.role === 'admin' && (
        <div className="grid two">
          <div className="card"><h3>Add rainfall (management)</h3>
            <div className="row"><input type="date" value={form.date} max={today} onChange={(e) => setForm({ ...form, date: e.target.value })} style={{ width: 160 }} />
              <input placeholder="mm" value={form.mm} onChange={(e) => setForm({ ...form, mm: e.target.value })} style={{ width: 90 }} />
              <input placeholder="comment" value={form.comments} onChange={(e) => setForm({ ...form, comments: e.target.value })} style={{ flex: 1, minWidth: 120 }} />
              <button className="btn" onClick={async () => { setErr(null); try { await api.addRainfall({ id: uuid(), farm_date: form.date, gauge_id: config.gauges[0]?.id ?? null, mm: Number(form.mm), comments: form.comments || null, photo_path: null }); setForm({ ...form, mm: '', comments: '' }); reload(); } catch (e: any) { setErr(e.message); } }}>Add</button></div>
            {err && <div className="error">{err}</div>}
          </div>
          <div className="card"><h3>Effective rainfall setting</h3>
            <p className="small muted">Not all rain reaches the root zone. Set the percentage only once you have agreed it (e.g. with your consultant). Until approved, rainfall is shown but never used to adjust irrigation figures.</p>
            <div className="row"><input type="number" placeholder="%" value={pct} onChange={(e) => setPct(e.target.value)} style={{ width: 100 }} />
              <button className="btn" onClick={async () => { await api.saveSetting('rainfall', { ...cfg, effective_rainfall_pct: pct === '' ? null : Number(pct), approved_by: pct === '' ? null : profile.full_name, approved_on: pct === '' ? null : today }); await reloadConfig(); }}>Approve setting</button></div>
          </div>
        </div>
      )}
      <div className="card"><div className="table-wrap"><table className="data">
        <thead><tr><th>Date</th><th className="num">mm</th><th>Gauge</th><th>Source</th><th>Comment</th><th>Photo</th>{profile.role === 'admin' && <th></th>}</tr></thead>
        <tbody>{[...rain].reverse().map((r) => (
          <tr key={r.id} style={{ textDecoration: r.void ? 'line-through' : undefined }}><td>{fmtDate(r.farm_date)}</td><td className="num">{r.mm}</td><td>{config.gauges.find((g) => g.id === r.gauge_id)?.name ?? '—'}</td><td>{r.source.replace('_', ' ')}</td><td className="small">{r.comments}</td><td><Photo path={r.photo_path} /></td>
            {profile.role === 'admin' && <td>{!r.void && <button className="btn ghost small" onClick={async () => { const reason = prompt('Reason for correction?'); if (!reason) return; const mm = prompt('Correct mm (leave empty to void the entry)', String(r.mm)); await api.applyCorrection('rainfall', r.id, mm === '' || mm === null ? { void: true } : { mm: Number(mm) }, reason); reload(); }}>Correct</button>}</td>}</tr>
        ))}</tbody>
      </table></div><div className="small muted mt">{byDate.size} days with rainfall recorded in this period.</div></div>
    </>
  );
}
