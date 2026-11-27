import { useMemo, useState } from 'react';
import { useApp } from '../App';
import type { Session } from '../data/types';
import { blocksOn, dailySeries, dayFigures, meterGaps, sessionFigures, summarise, targetOn, type SeriesPoint } from '../lib/calc';
import { addDays, fmtDate, fmtDateTime, fmtNum, fmtTime, minutesToHM, NO_IRRIGATION_LABELS, saDate, uuid } from '../lib/format';
import { Modal, Photo } from '../components/common';
import { LitresPerTreeChart, PeriodChart, RainChart } from './charts';
import { useFarmData, type FarmData } from './AdminApp';

const PRESETS: [string, number][] = [['30 days', 30], ['90 days', 90], ['1 year', 365], ['3 years', 365 * 3], ['All', 365 * 15]];

export function Records() {
  const { config, profile } = useApp();
  const today = saDate();
  const [from, setFrom] = useState(addDays(today, -89));
  const [to, setTo] = useState(today);
  const [gran, setGran] = useState<'day' | 'week' | 'month' | 'year'>('day');
  const [metric, setMetric] = useState<'m3' | 'avgLitresPerTreePerIrrigatedDay' | 'rainMm' | 'pctOfTarget'>('m3');
  const [open, setOpen] = useState<string | null>(null);
  const [onlyGaps, setOnlyGaps] = useState(false);
  const { data, reload, loading } = useFarmData(from, to);
  const ctx = { blocks: config.blocks, targets: config.targets, instructions: data?.instructions };
  const series = useMemo(() => (data ? dailySeries(from, to, data.sessions, data.reports, data.rain, ctx) : []), [data, from, to, config]);
  const ha = blocksOn(config.blocks, to).reduce((t, b) => t + Number(b.hectares), 0);
  const periods = gran === 'day' ? [] : summarise(series, gran, ha);
  const gaps = data ? meterGaps(data.sessions, config.settings.alerts?.opening_tolerance_m3 ?? 0.5) : [];
  const total = summarise(series, 'year', ha).reduce((acc, p) => ({ litres: acc.litres + p.litres, missing: acc.missing + p.daysMissing, irrigated: acc.irrigated + p.daysIrrigated, rain: acc.rain + p.rainMm }), { litres: 0, missing: 0, irrigated: 0, rain: 0 });

  return (
    <>
      <h1>Irrigation history</h1>
      <div className="card no-print">
        <div className="row">
          <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /></label>
          <label>To <input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} /></label>
          {PRESETS.map(([l, d]) => <button key={l} className="btn secondary small" onClick={() => { setFrom(addDays(today, -d + 1)); setTo(today); }}>{l}</button>)}
        </div>
        <div className="tabs mt">{(['day', 'week', 'month', 'year'] as const).map((g) => <button key={g} className={gran === g ? 'on' : ''} onClick={() => setGran(g)}>{{ day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Annual' }[g]}</button>)}</div>
      </div>
      {loading && <div className="muted">Loading…</div>}
      <div className="grid mb">
        <div className="kpi"><div className="label">Water applied</div><div className="value blue">{fmtNum(total.litres / 1000, 0)} m³</div><div className="sub">{fmtNum(total.litres)} L</div></div>
        <div className="kpi"><div className="label">Days irrigated</div><div className="value">{total.irrigated}</div></div>
        <div className="kpi"><div className="label">Days missing</div><div className="value" style={{ color: total.missing ? 'var(--orange)' : undefined }}>{total.missing}</div><div className="sub">no report — not counted as zero</div></div>
        <div className="kpi"><div className="label">Rainfall</div><div className="value">{fmtNum(total.rain, 1)} mm</div></div>
      </div>

      {gran === 'day' ? (
        <div className="card"><h3>Litres per tree per day</h3><LitresPerTreeChart points={series.length > 400 ? series.slice(-400) : series} target={targetOn(config.targets, to)?.litres_per_tree ?? null} />
          <h3 className="mt">Rainfall</h3><RainChart points={series.length > 400 ? series.slice(-400) : series} /></div>
      ) : (
        <div className="card">
          <div className="tabs">{([['m3', 'Water m³'], ['avgLitresPerTreePerIrrigatedDay', 'L/tree/day'], ['pctOfTarget', '% of target'], ['rainMm', 'Rainfall']] as const).map(([k, l]) => <button key={k} className={metric === k ? 'on' : ''} onClick={() => setMetric(k)}>{l}</button>)}</div>
          <PeriodChart rows={periods} metric={metric} />
        </div>
      )}

      {gaps.length > 0 && (
        <div className="card">
          <h3>Meter gaps (water not linked to any record)</h3>
          <div className="small muted mb">Water between one record's closing and the next record's opening. It is shown here and is <b>not</b> allocated to any date automatically.</div>
          <button className="btn small secondary mb" onClick={() => setOnlyGaps(!onlyGaps)}>{onlyGaps ? 'Hide' : 'Show'} {gaps.length} gaps</button>
          {onlyGaps && <div className="table-wrap"><table className="data"><thead><tr><th>Before record on</th><th className="num">Previous closing</th><th className="num">Next opening</th><th className="num">Difference m³</th></tr></thead>
            <tbody>{gaps.map((g) => <tr key={g.beforeSessionId}><td>{fmtDate(g.date)}</td><td className="num">{fmtNum(g.fromReading, 2)}</td><td className="num">{fmtNum(g.toReading, 2)}</td><td className="num">{fmtNum(g.m3, 2)}</td></tr>)}</tbody></table></div>}
        </div>
      )}

      <div className="card">
        <div className="table-wrap">
          {gran === 'day' ? (
            <table className="data">
              <thead><tr><th>Date</th><th>Status</th><th className="num">Opening</th><th className="num">Closing</th><th className="num">Litres</th><th className="num">L/tree</th><th className="num">% target</th><th className="num">Min/block</th><th className="num">Blocks</th><th className="num">Rain mm</th><th></th></tr></thead>
              <tbody>{[...series].reverse().map((p) => <DayRow key={p.date} p={p} onOpen={() => setOpen(p.date)} />)}</tbody>
            </table>
          ) : (
            <table className="data">
              <thead><tr><th>Period</th><th className="num">m³</th><th className="num">Avg L/tree/day</th><th className="num">L/ha</th><th className="num">% target</th><th className="num">Irrigated</th><th className="num">No irrig.</th><th className="num">Missing</th><th className="num">Pump hours</th><th className="num">Rain mm</th></tr></thead>
              <tbody>{[...periods].reverse().map((r) => (
                <tr key={r.key}><td>{r.key}</td><td className="num">{fmtNum(r.m3, 1)}</td><td className="num">{fmtNum(r.avgLitresPerTreePerIrrigatedDay, 2)}</td><td className="num">{fmtNum(r.litresPerHectare)}</td><td className="num">{fmtNum(r.pctOfTarget, 1)}</td>
                  <td className="num">{r.daysIrrigated}</td><td className="num">{r.daysNoIrrigation}</td><td className="num">{r.daysMissing}</td><td className="num">{fmtNum(r.operatingMinutes / 60, 1)}</td><td className="num">{fmtNum(r.rainMm, 1)}</td></tr>
              ))}</tbody>
            </table>
          )}
        </div>
      </div>
      {open && data && <DayDetail date={open} data={data} canEdit={profile.role === 'admin'} onClose={() => setOpen(null)} onChanged={reload} />}
    </>
  );
}

function DayRow({ p, onOpen }: { p: SeriesPoint; onOpen: () => void }) {
  const f = p.figures;
  const status = { irrigated: <span className="badge blue">irrigated{f?.hasUnconfirmed ? ' · unverified' : ''}</span>, no_irrigation: <span className="badge">no irrigation</span>, suspended: <span className="badge">suspended</span>, missing: <span className="badge orange">missing</span>, in_progress: <span className="badge orange">in progress</span> }[p.state];
  return (
    <tr className={p.state === 'missing' ? 'missing' : ''}>
      <td className="nowrap">{fmtDate(p.date)}</td><td>{status}</td>
      <td className="num">{f ? fmtNum(f.openingReading, 2) : ''}</td><td className="num">{f ? fmtNum(f.closingReading, 2) : ''}</td>
      <td className="num">{f ? fmtNum(f.litres) : ''}</td><td className="num">{f ? fmtNum(f.litresPerTree, 2) : ''}</td><td className="num">{f ? fmtNum(f.pctOfTarget, 1) : ''}</td>
      <td className="num">{f?.minutesPerBlock ?? ''}</td><td className="num">{f?.blocksIrrigated ?? ''}</td><td className="num">{p.rainMm ?? ''}</td>
      <td><button className="btn ghost small" onClick={onOpen}>Open</button></td>
    </tr>
  );
}

function DayDetail({ date, data, canEdit, onClose, onChanged }: { date: string; data: FarmData; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const { api, config } = useApp();
  const sessions = data.sessions.filter((s) => s.farm_date === date);
  const report = data.reports.find((r) => r.farm_date === date);
  const f = dayFigures(date, sessions, { blocks: config.blocks, targets: config.targets, instructions: data.instructions });
  const [editing, setEditing] = useState<Session | null>(null);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  return (
    <Modal onClose={onClose}>
      <div className="row between"><h2>{fmtDate(date)}</h2><button className="btn ghost" onClick={onClose}>✕</button></div>
      <div className="grid two mb">
        <div><b>{fmtNum(f.litres)} L</b> · {fmtNum(f.litresPerTree, 2)} L/tree · {fmtNum(f.pctOfTarget, 1)}% of target</div>
        <div>{f.blocksIrrigated} blocks · {fmtNum(f.trees)} trees · depth {fmtNum(f.depthMm, 2)} mm</div>
      </div>
      {report && <div className="notice">Report: <b>{report.status}</b>{report.no_irrigation && ` · NO IRRIGATION (${NO_IRRIGATION_LABELS[report.no_irrigation_reason ?? 'other']}) ${report.no_irrigation_note ?? ''}`}{report.comments && ` · "${report.comments}"`}
        {canEdit && report.status === 'submitted' && <button className="btn small mt" style={{ marginLeft: 8 }} onClick={async () => { await api.approveReport(date); onChanged(); onClose(); }}>Approve report</button>}</div>}
      {sessions.map((s) => {
        const sf = sessionFigures(s);
        return (
          <div key={s.id} className="card flat">
            <div className="row between"><b>{fmtTime(s.started_at)}–{fmtTime(s.ended_at)}</b>
              <span className="row"><span className="badge">{s.source.replace('_', ' ')}</span><span className={'badge ' + (s.confidence === 'confirmed' ? 'green' : 'orange')}>{s.confidence}</span>{s.status === 'void' && <span className="badge red">void</span>}</span></div>
            <div className="num">{fmtNum(s.opening_reading, 2)} → {fmtNum(s.closing_reading, 2)} m³ = <b>{fmtNum(sf.litres)} L</b></div>
            <div className="small muted">Block minutes Σ {sf.blockMinutesTotal} · {s.blocks_simultaneous} at a time → scheduled {minutesToHM(sf.scheduledOperatingMinutes)} · measured {minutesToHM(sf.elapsedMinutes)} · interruptions {s.interruption_minutes} min · flow {fmtNum(sf.flowLitresPerHour)} L/h ({sf.operatingBasis})</div>
            <div className="small">{s.blocks.map((b) => `${b.block_code}: ${b.completed ? (b.actual_minutes ?? b.planned_minutes) + ' min' : 'not done'}`).join(' · ')}</div>
            {s.source_ref && <div className="small muted">Source: {s.source_ref}</div>}
            {s.comments && <div className="small">"{s.comments}"</div>}
            <div className="row mt"><Photo path={s.opening_photo_path} /><Photo path={s.closing_photo_path} />
              {canEdit && <button className="btn secondary small" onClick={() => setEditing(s)}>Correct…</button>}</div>
          </div>
        );
      })}
      {canEdit && <button className="btn secondary small" onClick={() => setAdding(true)}>+ Add record manually</button>}
      {err && <div className="error">{err}</div>}
      {editing && <CorrectSession s={editing} onDone={() => { setEditing(null); onChanged(); onClose(); }} onCancel={() => setEditing(null)} />}
      {adding && <AddManual date={date} onDone={() => { setAdding(false); onChanged(); onClose(); }} onError={setErr} onCancel={() => setAdding(false)} />}
    </Modal>
  );
}

function CorrectSession({ s, onDone, onCancel }: { s: Session; onDone: () => void; onCancel: () => void }) {
  const { api } = useApp();
  const [v, setV] = useState({ farm_date: s.farm_date, opening_reading: String(s.opening_reading), closing_reading: String(s.closing_reading ?? ''), blocks_simultaneous: String(s.blocks_simultaneous), interruption_minutes: String(s.interruption_minutes), operating_minutes_override: String(s.operating_minutes_override ?? ''), confidence: s.confidence, status: s.status });
  const [mins, setMins] = useState(s.blocks.map((b) => ({ ...b })));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    setErr(null);
    if (!reason.trim()) return setErr('A reason is required for every correction.');
    const changes: Record<string, unknown> = {};
    const numOrNull = (x: string) => (x.trim() === '' ? null : Number(x));
    if (v.farm_date !== s.farm_date) changes.farm_date = v.farm_date;
    if (Number(v.opening_reading) !== s.opening_reading) changes.opening_reading = Number(v.opening_reading);
    if (numOrNull(v.closing_reading) !== s.closing_reading) changes.closing_reading = numOrNull(v.closing_reading);
    if (Number(v.blocks_simultaneous) !== s.blocks_simultaneous) changes.blocks_simultaneous = Number(v.blocks_simultaneous);
    if (Number(v.interruption_minutes) !== s.interruption_minutes) changes.interruption_minutes = Number(v.interruption_minutes);
    if (numOrNull(v.operating_minutes_override) !== (s.operating_minutes_override ?? null)) changes.operating_minutes_override = numOrNull(v.operating_minutes_override);
    if (v.confidence !== s.confidence) changes.confidence = v.confidence;
    if (v.status !== s.status) changes.status = v.status;
    try {
      if (Object.keys(changes).length) await api.applyCorrection('irrigation_sessions', s.id, changes, reason);
      for (const b of mins) {
        const o = s.blocks.find((x) => x.block_code === b.block_code)!;
        if (o.actual_minutes !== b.actual_minutes || o.completed !== b.completed || o.planned_minutes !== b.planned_minutes)
          await api.correctSessionBlock(s.id, b.block_code, b.planned_minutes, b.actual_minutes, b.completed, reason);
      }
      onDone();
    } catch (e: any) { setErr(e.message); }
  };
  const field = (k: keyof typeof v, label: string, type = 'text') => <label className="field"><span>{label}</span><input type={type} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></label>;
  return (
    <div className="card" style={{ borderColor: 'var(--orange)' }}>
      <h3>Correct record</h3>
      <div className="small muted mb">The original values stay in the audit trail with your name and reason.</div>
      <div className="grid two">{field('farm_date', 'Date', 'date')}{field('opening_reading', 'Opening m³')}{field('closing_reading', 'Closing m³')}{field('blocks_simultaneous', 'Blocks at the same time')}{field('interruption_minutes', 'Interruptions (min)')}{field('operating_minutes_override', 'Actual pump minutes (override)')}
        <label className="field"><span>Confidence</span><select value={v.confidence} onChange={(e) => setV({ ...v, confidence: e.target.value as any })}><option value="confirmed">Confirmed</option><option value="estimated">Estimated</option><option value="unverified">Unverified</option></select></label>
        <label className="field"><span>Status</span><select value={v.status} onChange={(e) => setV({ ...v, status: e.target.value as any })}><option value="completed">Completed</option><option value="in_progress">In progress</option><option value="void">Void (exclude)</option></select></label></div>
      <div className="table-wrap"><table className="data"><thead><tr><th>Block</th><th>Done</th><th>Actual min</th></tr></thead><tbody>
        {mins.map((b, i) => <tr key={b.block_code}><td>{b.block_code}</td><td><input type="checkbox" checked={b.completed} onChange={(e) => setMins(mins.map((x, j) => (j === i ? { ...x, completed: e.target.checked } : x)))} /></td>
          <td><input type="number" value={b.actual_minutes ?? ''} onChange={(e) => setMins(mins.map((x, j) => (j === i ? { ...x, actual_minutes: e.target.value === '' ? null : Number(e.target.value) } : x)))} style={{ width: 90 }} /></td></tr>)}
      </tbody></table></div>
      <label className="field mt"><span>Reason for correction (required)</span><input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Photo shows 20 820, Levy typed 20 819" /></label>
      {err && <div className="error">{err}</div>}
      <div className="row"><button className="btn" onClick={save}>Save correction</button><button className="btn secondary" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

function AddManual({ date, onDone, onError, onCancel }: { date: string; onDone: () => void; onError: (e: string) => void; onCancel: () => void }) {
  const { api, config } = useApp();
  const meters = config.meters.filter((m) => m.kind === 'orchard_irrigation');
  const blocks = blocksOn(config.blocks, date);
  const [meter, setMeter] = useState(meters.find((m) => m.is_primary)?.id ?? meters[0]?.id);
  const [o, setO] = useState(''); const [c, setC] = useState(''); const [mins, setMins] = useState('30'); const [simul, setSimul] = useState('2');
  const [sel, setSel] = useState(blocks.map((b) => b.block_code)); const [conf, setConf] = useState<'confirmed' | 'estimated' | 'unverified'>('confirmed'); const [note, setNote] = useState('');
  return (
    <div className="card">
      <h3>Add record for {fmtDate(date)}</h3>
      <div className="grid two">
        <label className="field"><span>Meter</span><select value={meter} onChange={(e) => setMeter(e.target.value)}>{meters.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <label className="field"><span>Opening m³</span><input value={o} onChange={(e) => setO(e.target.value)} /></label>
        <label className="field"><span>Closing m³</span><input value={c} onChange={(e) => setC(e.target.value)} /></label>
        <label className="field"><span>Minutes per block</span><input value={mins} onChange={(e) => setMins(e.target.value)} /></label>
        <label className="field"><span>Blocks at same time</span><input value={simul} onChange={(e) => setSimul(e.target.value)} /></label>
        <label className="field"><span>Confidence</span><select value={conf} onChange={(e) => setConf(e.target.value as any)}><option value="confirmed">Confirmed</option><option value="estimated">Estimated</option><option value="unverified">Unverified</option></select></label>
      </div>
      <div className="row mb">{blocks.map((b) => <label key={b.block_code} className="small"><input type="checkbox" checked={sel.includes(b.block_code)} onChange={(e) => setSel(e.target.checked ? [...sel, b.block_code] : sel.filter((x) => x !== b.block_code))} /> {b.block_code}</label>)}</div>
      <label className="field"><span>Note / source</span><input value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="row"><button className="btn" onClick={async () => {
        if (!o || !c || Number(c) < Number(o)) return onError('Opening and closing readings are required and closing must not be lower than opening.');
        try {
          await api.createAdminSession({ id: uuid(), farm_date: date, meter_id: meter!, started_at: null, ended_at: null, opening_reading: Number(o), closing_reading: Number(c), blocks_simultaneous: Number(simul) || 2,
            interruption_minutes: 0, status: 'completed', source: 'manual_admin', confidence: conf, comments: note || null, blocks: sel.map((b) => ({ block_code: b, planned_minutes: Number(mins), actual_minutes: Number(mins), completed: true })) });
          onDone();
        } catch (e: any) { onError(e.message); }
      }}>Save record</button><button className="btn secondary" onClick={onCancel}>Cancel</button></div>
      <div className="small muted mt">Entered {fmtDateTime(new Date().toISOString())} — recorded in the audit trail.</div>
    </div>
  );
}
