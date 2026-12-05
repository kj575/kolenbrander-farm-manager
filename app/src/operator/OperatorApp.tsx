import { useEffect, useMemo, useState } from 'react';
import { Link, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { APP_VERSION, useApp } from '../App';
import type { Instruction, InstructionAck, Problem, ProblemCategory, Rainfall, Session } from '../data/types';
import { blocksOn, checkReadings, dayFigures, instructionOn, parseReading, sessionFigures } from '../lib/calc';
import { addDays, fmtDate, fmtDateLong, fmtNum, fmtTime, minutesToHM, NO_IRRIGATION_LABELS, PROBLEM_LABELS, saDate, uuid } from '../lib/format';
import { cached, cacheDel, cacheGet, cacheSet, deviceId, enqueue, listOutbox, retryItem, savePhoto, type OutboxItem } from '../offline/outbox';
import { PhotoCapture, Stepper } from '../components/common';
import { AttendanceScreen, AttendanceTile, TasksScreen } from './Attendance';
import { AugerScreen } from './Auger';
import { SprayScreen } from '../components/Spray';
import { ProgramReminders } from '../components/Fertiliser';
import { NotifyBanner } from '../components/Notifications';
import { LevyProgramCard, ShiftTable } from '../components/ProgramCard';

// ---------------------------------------------------------------------
// Local state helpers (everything works without signal)
// ---------------------------------------------------------------------
const ACTIVE = 'active-session';
const LOCAL = 'local-sessions';

async function localSessions(): Promise<Session[]> { return (await cacheGet<Session[]>(LOCAL)) ?? []; }
async function rememberSession(s: Session) {
  const keep = (await localSessions()).filter((x) => x.id !== s.id && x.farm_date >= addDays(saDate(), -14));
  await cacheSet(LOCAL, [...keep, s]);
}

function usePrimaryMeter() {
  const { config } = useApp();
  return config.meters.find((m) => m.kind === 'orchard_irrigation' && m.is_primary && !m.removed_on)
    ?? config.meters.find((m) => m.kind === 'orchard_irrigation' && !m.removed_on);
}

function useInstructions() {
  const { api } = useApp();
  const [list, setList] = useState<Instruction[]>([]);
  const [acks, setAcks] = useState<InstructionAck[]>([]);
  useEffect(() => {
    cached('instructions', () => api.listInstructions(addDays(saDate(), -2))).then((r) => setList(r.value ?? []));
    cached('acks', () => api.listAcks()).then((r) => setAcks(r.value ?? []));
  }, [api]);
  return { list, acks, setAcks };
}

/** Sessions for a date: server copy merged with this phone's own (newer) copies. */
async function sessionsFor(api: ReturnType<typeof useApp>['api'], date: string): Promise<Session[]> {
  const local = (await localSessions()).filter((s) => s.farm_date === date);
  const remote = (await cached(`sessions-${date}`, () => api.listSessions(date, date))).value ?? [];
  const map = new Map(remote.map((s) => [s.id, s]));
  for (const l of local) { const r = map.get(l.id); if (!r || (r.status === 'in_progress' && l.status === 'completed')) map.set(l.id, l); }
  return [...map.values()];
}

async function lastKnownClosing(api: ReturnType<typeof useApp>['api'], meterId: string) {
  const remote = (await cached(`last-closing-${meterId}`, () => api.lastClosing(meterId))).value ?? null;
  const local = (await localSessions()).filter((s) => s.meter_id === meterId && s.status === 'completed' && s.closing_reading !== null)
    .sort((a, b) => b.closing_reading! - a.closing_reading!)[0];
  if (local && (!remote || local.closing_reading! > remote.reading)) return { reading: local.closing_reading!, date: local.farm_date };
  return remote;
}

export function OperatorRoutes() {
  return (
    <div className="op">
      <Routes>
        <Route index element={<Home />} />
        <Route path="start" element={<Start />} />
        <Route path="stop" element={<Stop />} />
        <Route path="summary" element={<Summary />} />
        <Route path="none" element={<NoIrrigation />} />
        <Route path="rain" element={<RainEntry />} />
        <Route path="problem" element={<ProblemEntry />} />
        <Route path="history" element={<History />} />
        <Route path="attendance" element={<AttendanceScreen />} />
        <Route path="tasks" element={<TasksScreen />} />
        <Route path="auger" element={<AugerScreen />} />
        <Route path="spray" element={<SprayRoute />} />
      </Routes>
      <p className="small muted" style={{ textAlign: 'center', marginTop: 32 }}>FM360 version {APP_VERSION}</p>
    </div>
  );
}

function SprayRoute() { const nav = useNavigate(); return <SprayScreen onBack={() => nav('/levy')} />; }

// ---------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------
function Home() {
  const { api, profile, config } = useApp();
  const nav = useNavigate();
  const today = saDate();
  const [active, setActive] = useState<Session | null | undefined>(undefined);
  const [todays, setTodays] = useState<Session[]>([]);
  const { list, acks, setAcks } = useInstructions();
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const instr = instructionOn(list, today) ?? list.filter((i) => !i.cancelled && i.valid_from > today).sort((a, b) => a.valid_from.localeCompare(b.valid_from))[0];
  const ack = instr && acks.find((a) => a.instruction_id === instr.id && a.user_id === profile.id);
  const [approvedId, setApprovedId] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      let a = (await cacheGet<Session>(ACTIVE)) ?? null;
      if (!a && navigator.onLine) {
        a = await api.openSession().catch(() => null);
        if (a) await cacheSet(ACTIVE, a);
      }
      setActive(a);
      setTodays(await sessionsFor(api, today));
      setOutbox(await listOutbox());
    })();
  }, [api, today]);

  const ackNow = async (completed: boolean) => {
    if (!instr) return;
    await enqueue({ kind: 'ack', payload: { instructionId: instr.id, completed } });
    const now = new Date().toISOString();
    const next = [...acks.filter((a) => !(a.instruction_id === instr.id && a.user_id === profile.id)),
      { instruction_id: instr.id, user_id: profile.id, received_at: ack?.received_at ?? now, completed_at: completed ? now : null, completion_note: null }];
    setAcks(next); await cacheSet('acks', next);
  };

  const doneToday = todays.filter((s) => s.status === 'completed');
  const failed = outbox.filter((o) => o.failed);

  return (
    <>
      <h1>Hello {profile.full_name.split(' ')[0]}</h1>
      <div className="muted mb">{fmtDateLong(today)}</div>

      <NotifyBanner />
      <LevyProgramCard onAuger={() => nav('/levy/auger')} approvedInstructionId={setApprovedId} />

      {instr && (
        <div className={'card instruction' + (instr.suspended ? ' suspended' : '')}>
          <div className="step">{instr.valid_from > today ? `Instruction for ${fmtDate(instr.valid_from)}` : 'Today’s instruction'}</div>
          {approvedId === instr.id && <span className="badge green">✓ Approved by management</span>}
          <h2>{instr.suspended ? '⛔ IRRIGATION SUSPENDED' : instr.title}</h2>
          {instr.suspended ? <p>{instr.suspension_reason || 'Do not irrigate.'}</p> : (
            <ul style={{ paddingLeft: 20, margin: '6px 0' }}>
              <li>{instr.block_codes.length ? `Blocks ${instr.block_codes.join(', ')}` : 'All blocks'}</li>
              {instr.block_minutes ? <li>Minutes <b>for each block</b> — see the shifts below</li>
                : instr.minutes_per_block != null && <li><b>{instr.minutes_per_block} minutes</b> per block</li>}
              <li>{instr.blocks_simultaneous} block{instr.blocks_simultaneous > 1 ? 's' : ''} at the same time</li>
              {instr.checklist.map((c) => <li key={c}>{c}</li>)}
            </ul>
          )}
          {!instr.suspended && instr.block_minutes && <ShiftTable blocks={Object.entries(instr.block_minutes).map(([block_code, minutes]) => ({ block_code, minutes: Number(minutes), shift_no: config.blocks.find((b) => b.block_code === block_code && !b.effective_to)?.shift_no ?? null }))} />}
          {instr.special_notes && !instr.block_minutes && <p><b>Note:</b> {instr.special_notes}</p>}
          {!ack ? <button className="btn blue" style={{ width: '100%', padding: 14 }} onClick={() => ackNow(false)}>✓ I HAVE READ THIS</button>
            : !ack.completed_at ? <div className="row"><span className="badge green">Received {fmtTime(ack.received_at)}</span><div className="spacer" style={{ flex: 1 }} />
                <button className="btn secondary small" onClick={() => ackNow(true)}>Mark instruction completed</button></div>
            : <span className="badge green">✓ Completed {fmtTime(ack.completed_at)}</span>}
        </div>
      )}

      {active === undefined ? null : active ? (
        <button className="big-btn stop" onClick={() => nav('/levy/stop')}>
          ■ STOP IRRIGATION
          <small>Started {fmtTime(active.started_at)} · opening {fmtNum(active.opening_reading, active.opening_reading % 1 ? 2 : 0)} m³ · {active.blocks.length} blocks</small>
        </button>
      ) : (
        <button className="big-btn start" onClick={() => nav('/levy/start')}>
          ▶ START IRRIGATION
          <small>{doneToday.length ? `${doneToday.length} session${doneToday.length > 1 ? 's' : ''} done today — start another` : 'Opening meter reading & photo'}</small>
        </button>
      )}

      {doneToday.length > 0 && !active && (
        <button className="big-btn blue" onClick={() => nav('/levy/summary')}>TODAY’S SUMMARY & SUBMIT<small>Check the totals and send the daily report</small></button>
      )}

      <AttendanceTile />
      <ProgramReminders compact />
      <div className="op-tiles">
        <button className="big-btn white" onClick={() => nav('/levy/tasks')}>🧑‍🌾 Daily tasks</button>
        <button className="big-btn white" onClick={() => nav('/levy/rain')}>🌧 Rainfall</button>
        <button className="big-btn white" onClick={() => nav('/levy/spray')}>🧪 Spraying</button>
        <button className="big-btn white" onClick={() => nav('/levy/problem')}>⚠ Report problem</button>
        <button className="big-btn white" onClick={() => nav('/levy/none')}>NO IRRIGATION TODAY</button>
        <button className="big-btn white" onClick={() => nav('/levy/history')}>My submissions</button>
      </div>

      {failed.length > 0 && (
        <div className="card mt" style={{ borderColor: 'var(--red)' }}>
          <h3 style={{ color: 'var(--red)' }}>Not accepted by the server</h3>
          <p className="small">These records were kept on this phone. Show this to management.</p>
          {failed.map((f) => (
            <div key={f.key} className="mb"><b>{f.label}</b> · {fmtDate(f.createdAt)} {fmtTime(f.createdAt)}<div className="small error">{f.lastError}</div>
              <button className="btn small secondary" onClick={async () => { await retryItem(f.key); setOutbox(await listOutbox()); }}>Try again</button></div>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// START
// ---------------------------------------------------------------------
function Start() {
  const { api, config } = useApp();
  const nav = useNavigate();
  const meter = usePrimaryMeter();
  const today = saDate();
  const { list } = useInstructions();
  const instr = instructionOn(list, today);
  const allBlocks = blocksOn(config.blocks, today);
  const defaults = config.settings.irrigation_defaults ?? { blocks_simultaneous: 2, minutes_per_block: 30 };

  const [prev, setPrev] = useState<{ reading: number; date: string } | null | undefined>(undefined);
  const [readingText, setReadingText] = useState('');
  const [matches, setMatches] = useState<boolean | null>(null);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [selected, setSelected] = useState<string[]>(allBlocks.map((b) => b.block_code));
  const [minutes, setMinutes] = useState<number>(defaults.minutes_per_block ?? 30);
  const [simul, setSimul] = useState<number>(defaults.blocks_simultaneous ?? 2);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [perBlock, setPerBlock] = useState<Record<string, number> | null>(null);   // from the approved program

  useEffect(() => { if (meter) lastKnownClosing(api, meter.id).then(setPrev); }, [api, meter]);
  useEffect(() => { setPerBlock(instr?.block_minutes && !instr.suspended ? Object.fromEntries(Object.entries(instr.block_minutes).map(([k, v]) => [k, Number(v)])) : null); }, [instr?.id]);
  useEffect(() => {
    if (!instr) return;
    if (instr.minutes_per_block != null) setMinutes(instr.minutes_per_block);
    setSimul(instr.blocks_simultaneous);
    if (instr.block_codes.length) setSelected(instr.block_codes);
  }, [instr?.id]);

  const all = selected.length === allBlocks.length;
  const reading = parseReading(readingText);
  const minsOf = (c: string) => perBlock?.[c] ?? minutes;
  const shiftOf = (c: string) => allBlocks.find((b) => b.block_code === c)?.shift_no ?? null;
  const hasShifts = selected.every((c) => shiftOf(c) != null);
  const sysMin = perBlock && hasShifts
    ? [...new Set(selected.map(shiftOf))].reduce<number>((t, sh) => t + Math.max(...selected.filter((c) => shiftOf(c) === sh).map(minsOf)), 0)
    : Math.round(selected.reduce((t, c) => t + minsOf(c), 0) / Math.max(1, simul));

  if (!meter) return <div className="error">No orchard water meter is configured. Ask management.</div>;

  const start = async () => {
    setError(null);
    if (reading === null) return setError('Enter the opening meter reading.');
    if (prev && reading < prev.reading) return setError(`The reading ${fmtNum(reading)} is LOWER than the last closing reading ${fmtNum(prev.reading)}. Check the meter again. If the meter was replaced, report a meter problem.`);
    if (!selected.length) return setError('Select at least one block.');
    if (!photo && !confirm('No photo of the meter. Start without a photo?')) return;
    setBusy(true);
    const id = uuid();
    const photoPath = photo ? `${api.farmId()}/irrigation/${today}/${id}/opening.jpg` : null;
    if (photo && photoPath) await savePhoto(photoPath, photo);
    const startedAt = new Date().toISOString();
    const blocks = selected.map((c) => ({ block_code: c, planned_minutes: minsOf(c), actual_minutes: null, completed: false }));
    await enqueue({ kind: 'session', payload: {
      id, farm_date: today, meter_id: meter.id, instruction_id: instr?.id ?? null, started_at: startedAt, opening_reading: reading,
      opening_photo_path: photoPath, opening_matches_previous: matches, blocks_simultaneous: simul, device_id: deviceId(), blocks,
    } });
    const s: Session = { id, farm_date: today, meter_id: meter.id, instruction_id: instr?.id ?? null, started_at: startedAt, ended_at: null,
      opening_reading: reading, closing_reading: null, opening_photo_path: photoPath, blocks_simultaneous: simul, interruption_minutes: 0,
      status: 'in_progress', source: 'app', confidence: 'confirmed', blocks };
    await cacheSet(ACTIVE, s); await rememberSession(s);
    nav('/levy');
  };

  return (
    <>
      <Link to="/levy">← Back</Link>
      <h1 className="mt">Start irrigation</h1>
      <div className="muted mb">{fmtDateLong(today)} · {fmtTime(new Date().toISOString())}</div>

      <div className="card">
        <div className="step">Step 1 · Opening meter reading (m³)</div>
        {prev && (
          <div className="notice">Last closing reading: <b>{fmtNum(prev.reading, prev.reading % 1 ? 2 : 0)} m³</b> ({fmtDate(prev.date)})
            <button className="btn blue mt" style={{ width: '100%' }} onClick={() => { setReadingText(String(prev.reading)); setMatches(true); }}>
              ✓ The meter shows the same: {fmtNum(prev.reading, prev.reading % 1 ? 2 : 0)}
            </button>
          </div>
        )}
        <input className="reading-input" inputMode="decimal" placeholder="e.g. 20730" value={readingText}
          onChange={(e) => { setReadingText(e.target.value); setMatches(prev ? parseReading(e.target.value) === prev.reading : null); }} />
        <div className="small muted mt">Big black numbers = m³. Add the small red dials after a dot if you want (e.g. 20730.4).</div>
        {prev && reading !== null && reading !== prev.reading && reading > prev.reading && (
          <div className="warn">Different from last closing by {fmtNum(reading - prev.reading, 1)} m³ — management will be told.</div>
        )}
      </div>

      <div className="card">
        <div className="step">Step 2 · Photo of the meter</div>
        <PhotoCapture label="Take photo of opening meter" value={photo} onChange={setPhoto} />
      </div>

      <div className="card">
        <div className="step">Step 3 · Blocks</div>
        <button className={'choice' + (all ? ' on' : '')} onClick={() => setSelected(all ? [] : allBlocks.map((b) => b.block_code))}>
          {all ? '☑' : '☐'} ALL {allBlocks.length} BLOCKS
        </button>
        <div className="block-grid">
          {allBlocks.map((b) => {
            const on = selected.includes(b.block_code);
            return <button key={b.block_code} className={'block-chip' + (on ? ' on' : '')}
              onClick={() => setSelected(on ? selected.filter((x) => x !== b.block_code) : [...selected, b.block_code])}>{b.block_code.replace(/^B0?/, '')}</button>;
          })}
        </div>
      </div>

      <div className="card">
        <div className="step">Step 4 · Planned minutes per block</div>
        {perBlock ? <>
          <div className="notice">Minutes for each block from the <b>approved program</b>:</div>
          <ShiftTable blocks={selected.map((c) => ({ block_code: c, minutes: minsOf(c), shift_no: shiftOf(c) }))} />
          <button className="btn secondary small mt" onClick={() => setPerBlock(null)}>Use the same minutes for every block instead</button>
        </> : <Stepper value={minutes} onChange={setMinutes} />}
        <div className="step mt">Blocks running at the same time</div>
        <Stepper value={simul} onChange={setSimul} step={1} min={1} max={12} suffix="blocks" />
        <div className="notice mt">{perBlock ? <>{selected.length} blocks{hasShifts ? ', shift by shift' : ` ÷ ${simul} at a time`}</> : <>{selected.length} blocks × {minutes} min ÷ {simul} at a time</>} ≈ <b>{minutesToHM(sysMin)}</b> pump time</div>
      </div>

      {error && <div className="error">{error}</div>}
      <button className="big-btn start" disabled={busy} onClick={start}>▶ START IRRIGATION</button>
    </>
  );
}

// ---------------------------------------------------------------------
// STOP
// ---------------------------------------------------------------------
function Stop() {
  const nav = useNavigate();
  const { config, api } = useApp();
  const [s, setS] = useState<Session | null>(null);
  const [readingText, setReadingText] = useState('');
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [asPlanned, setAsPlanned] = useState(true);
  const [lines, setLines] = useState<{ block_code: string; minutes: number; completed: boolean }[]>([]);
  const [interrupt, setInterrupt] = useState(0);
  const [comments, setComments] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    cacheGet<Session>(ACTIVE).then((a) => {
      if (!a) { nav('/levy'); return; }
      setS(a);
      setLines(a.blocks.map((b) => ({ block_code: b.block_code, minutes: b.planned_minutes ?? 0, completed: true })));
    });
  }, [nav]);
  if (!s) return null;

  const reading = parseReading(readingText);
  const check = reading === null ? null : checkReadings(s.opening_reading, reading);
  const preview = check?.ok ? dayFigures(s.farm_date, [{ ...s, closing_reading: reading, status: 'completed', blocks: lines.map((l) => ({ block_code: l.block_code, planned_minutes: l.minutes, actual_minutes: l.minutes, completed: l.completed })) }], { blocks: config.blocks, targets: config.targets }) : null;

  const stop = async () => {
    setError(null);
    if (reading === null) return setError('Enter the closing meter reading.');
    if (check && !check.ok) return setError(check.error);
    if (check?.ok && check.m3 === 0 && !confirm('The meter did not move (0 m³). Is that correct?')) return;
    if (!photo && !confirm('No photo of the closing meter. Continue without a photo?')) return;
    setBusy(true);
    const photoPath = photo ? `${api.farmId()}/irrigation/${s.farm_date}/${s.id}/closing.jpg` : null;
    if (photo && photoPath) await savePhoto(photoPath, photo);
    const endedAt = new Date().toISOString();
    const blocks = lines.map((l) => ({ block_code: l.block_code, actual_minutes: l.completed ? l.minutes : 0, completed: l.completed }));
    await enqueue({ kind: 'session', payload: { id: s.id, closing_reading: reading, closing_photo_path: photoPath, ended_at: endedAt, interruption_minutes: interrupt, comments: comments || null, blocks } });
    const done: Session = { ...s, closing_reading: reading, closing_photo_path: photoPath, ended_at: endedAt, interruption_minutes: interrupt, comments: comments || null, status: 'completed',
      blocks: s.blocks.map((b) => { const l = lines.find((x) => x.block_code === b.block_code)!; return { ...b, actual_minutes: l.completed ? l.minutes : 0, completed: l.completed }; }) };
    await rememberSession(done); await cacheDel(ACTIVE);
    nav('/levy/summary');
  };

  return (
    <>
      <Link to="/levy">← Back</Link>
      <h1 className="mt">Stop irrigation</h1>
      <div className="card">
        <div className="row between"><span className="muted">Started</span><b>{fmtTime(s.started_at)}</b></div>
        <div className="row between"><span className="muted">Opening reading</span><b>{fmtNum(s.opening_reading, s.opening_reading % 1 ? 2 : 0)} m³</b></div>
        <div className="row between"><span className="muted">Blocks</span><b>{s.blocks.length}</b></div>
      </div>

      <div className="card">
        <div className="step">Closing meter reading (m³)</div>
        <input className="reading-input" inputMode="decimal" placeholder={String(Math.floor(s.opening_reading))} value={readingText} onChange={(e) => setReadingText(e.target.value)} />
        {check && !check.ok && <div className="error">{check.error}</div>}
        {preview && <div className="ok">{fmtNum(preview.litres)} litres · {fmtNum(preview.litresPerTree, 1)} L per tree</div>}
      </div>

      <div className="card">
        <div className="step">Photo of the meter</div>
        <PhotoCapture label="Take photo of closing meter" value={photo} onChange={setPhoto} />
      </div>

      <div className="card">
        <div className="step">Blocks completed</div>
        <button className={'choice' + (asPlanned ? ' on' : '')} onClick={() => { setAsPlanned(true); setLines(s.blocks.map((b) => ({ block_code: b.block_code, minutes: b.planned_minutes ?? 0, completed: true }))); }}>
          {asPlanned ? '☑' : '☐'} All {s.blocks.length} blocks done as planned ({s.blocks[0]?.planned_minutes ?? '?'} min each)
        </button>
        <button className={'choice' + (!asPlanned ? ' on' : '')} onClick={() => setAsPlanned(false)}>{!asPlanned ? '☑' : '☐'} Something was different</button>
        {!asPlanned && lines.map((l, i) => (
          <div key={l.block_code} className="row mb" style={{ flexWrap: 'nowrap' }}>
            <button className={'block-chip' + (l.completed ? ' on' : '')} style={{ width: 70 }}
              onClick={() => setLines(lines.map((x, j) => (j === i ? { ...x, completed: !x.completed } : x)))}>{l.block_code}</button>
            <div style={{ flex: 1 }}>{l.completed ? <Stepper value={l.minutes} onChange={(v) => setLines(lines.map((x, j) => (j === i ? { ...x, minutes: v } : x)))} /> : <span className="muted">Not irrigated</span>}</div>
          </div>
        ))}
        <div className="step mt">Stoppages / interruptions (if any)</div>
        <Stepper value={interrupt} onChange={setInterrupt} />
      </div>

      <div className="card">
        <div className="step">Problems or comments</div>
        <textarea value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Optional" />
        <Link to="/levy/problem" className="small">Report a leak / blocked mister / pump problem →</Link>
      </div>

      {error && <div className="error">{error}</div>}
      <button className="big-btn stop" disabled={busy} onClick={stop}>■ STOP IRRIGATION</button>
    </>
  );
}

// ---------------------------------------------------------------------
// Daily summary & submit
// ---------------------------------------------------------------------
function Summary() {
  const { api, config } = useApp();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const date = params.get('date') ?? saDate();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [rain, setRain] = useState<Rainfall[]>([]);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [comments, setComments] = useState('');
  const [sent, setSent] = useState(false);
  const { list } = useInstructions();

  useEffect(() => {
    (async () => {
      setSessions(await sessionsFor(api, date));
      setRain([...((await cached(`rain-${date}`, () => api.listRainfall(date, date))).value ?? []), ...((await cacheGet<Rainfall[]>('local-rain')) ?? []).filter((r) => r.farm_date === date)]);
      setProblems([...((await cached('problems-open', () => api.listProblems(true))).value ?? []), ...((await cacheGet<Problem[]>('local-problems')) ?? [])].filter((p) => p.farm_date === date));
    })();
  }, [api, date]);

  const f = useMemo(() => dayFigures(date, sessions, { blocks: config.blocks, targets: config.targets, instructions: list }), [date, sessions, config, list]);
  const rainMm = rain.length ? Math.max(...rain.map((r) => Number(r.mm))) : null;
  const uniqProblems = problems.filter((p, i) => problems.findIndex((x) => x.id === p.id) === i);

  const submit = async () => {
    await enqueue({ kind: 'report', payload: { id: uuid(), farm_date: date, comments: comments || null, submitted_at: new Date().toISOString() } });
    setSent(true);
  };

  return (
    <>
      <Link to="/levy">← Home</Link>
      <h1 className="mt">Daily summary</h1>
      <div className="muted mb">{fmtDateLong(date)} · {f.sessions} session{f.sessions === 1 ? '' : 's'}</div>
      <div className="card">
        <div className="summary-num">{fmtNum(f.litres)} L</div>
        <div className="center muted" style={{ textAlign: 'center' }}>{fmtNum(f.m3, f.m3 && f.m3 % 1 ? 2 : 0)} m³ of water</div>
        <div className="grid two mt">
          <div className="kpi"><div className="label">Per tree</div><div className="value blue">{fmtNum(f.litresPerTree, 2)} L</div><div className="sub">Target {fmtNum(f.targetLitresPerTree)} L</div></div>
          <div className="kpi"><div className="label">Target achieved</div><div className="value">{fmtNum(f.pctOfTarget, 1)}%</div><div className="sub">of {fmtNum(f.targetLitres)} L</div></div>
          <div className="kpi"><div className="label">Blocks</div><div className="value">{f.blocksIrrigated}</div><div className="sub">{fmtNum(f.trees)} trees</div></div>
          <div className="kpi"><div className="label">Rainfall</div><div className="value">{rainMm === null ? '—' : `${rainMm} mm`}</div></div>
        </div>
      </div>
      <div className="card">
        <h3>Minutes per block</h3>
        <div className="block-grid">{f.blocks.map((b) => <div key={b.block_code} className="block-chip on" style={{ cursor: 'default' }}>{b.block_code.replace(/^B0?/, '')}<div className="small">{b.minutes}m</div></div>)}</div>
        {sessions.map((s) => { const sf = sessionFigures(s); return (
          <div key={s.id} className="small muted mt">{fmtTime(s.started_at)}–{fmtTime(s.ended_at)} · {fmtNum(s.opening_reading)} → {s.closing_reading === null ? 'running' : fmtNum(s.closing_reading)} m³ {sf.operatingMinutes ? `· ${minutesToHM(sf.operatingMinutes)} pump time` : ''}</div>
        ); })}
      </div>
      {uniqProblems.length > 0 && <div className="card"><h3>Problems reported</h3>{uniqProblems.map((p) => <div key={p.id}>⚠ {PROBLEM_LABELS[p.category]} {p.block_code && `– ${p.block_code}`}</div>)}</div>}
      {sent ? (
        <div className="ok" style={{ fontSize: '1.2rem', textAlign: 'center', padding: 18 }}>✓ Daily report saved. It is sent automatically when there is signal.
          <button className="big-btn white mt" onClick={() => nav('/levy')}>Back to home</button></div>
      ) : (
        <>
          <label className="field"><span>Comments for management (optional)</span><textarea value={comments} onChange={(e) => setComments(e.target.value)} /></label>
          <button className="big-btn start" disabled={!f.sessions} onClick={submit}>SUBMIT DAILY REPORT</button>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------------
// NO IRRIGATION TODAY
// ---------------------------------------------------------------------
function NoIrrigation() {
  const nav = useNavigate();
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [done, setDone] = useState(false);
  if (done) return <><div className="ok" style={{ padding: 20, fontSize: '1.2rem' }}>✓ Saved: no irrigation today.</div><button className="big-btn white" onClick={() => nav('/levy')}>Back to home</button></>;
  return (
    <>
      <Link to="/levy">← Back</Link>
      <h1 className="mt">No irrigation today</h1>
      <div className="step mb">Why?</div>
      {Object.entries(NO_IRRIGATION_LABELS).map(([k, v]) => <button key={k} className={'choice' + (reason === k ? ' on' : '')} onClick={() => setReason(k)}>{v}</button>)}
      <label className="field mt"><span>Comment</span><textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === 'rainfall' ? 'How much rain?' : 'Optional'} /></label>
      <button className="big-btn grey" disabled={!reason || (reason === 'other' && !note.trim())} onClick={async () => {
        await enqueue({ kind: 'report', payload: { id: uuid(), farm_date: saDate(), no_irrigation: true, no_irrigation_reason: reason, no_irrigation_note: note || null, submitted_at: new Date().toISOString() } });
        setDone(true);
      }}>SAVE — NO IRRIGATION</button>
      {reason === 'rainfall' && <Link to="/levy/rain">Also record the rain gauge reading →</Link>}
    </>
  );
}

// ---------------------------------------------------------------------
// Rainfall
// ---------------------------------------------------------------------
function RainEntry() {
  const { config, api } = useApp();
  const nav = useNavigate();
  const gauges = config.gauges.filter((g) => g.active);
  const [date, setDate] = useState(saDate());
  const [mm, setMm] = useState('');
  const [gauge, setGauge] = useState<number | null>(gauges[0]?.id ?? null);
  const [comments, setComments] = useState('');
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (done) return <><div className="ok" style={{ padding: 20, fontSize: '1.2rem' }}>✓ Rainfall saved: {mm} mm</div><button className="big-btn white" onClick={() => nav('/levy')}>Back to home</button></>;
  return (
    <>
      <Link to="/levy">← Back</Link>
      <h1 className="mt">Rainfall</h1>
      <label className="field"><span>Date</span><input type="date" value={date} max={saDate()} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="field"><span>Rain in the gauge (mm)</span><input className="reading-input" inputMode="decimal" value={mm} onChange={(e) => setMm(e.target.value)} placeholder="0" /></label>
      {gauges.length > 1 && <label className="field"><span>Rain gauge</span><select value={gauge ?? ''} onChange={(e) => setGauge(Number(e.target.value))}>{gauges.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>}
      <label className="field"><span>Comment</span><textarea value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Optional" /></label>
      <PhotoCapture label="Photo of rain gauge (optional)" value={photo} onChange={setPhoto} />
      {error && <div className="error">{error}</div>}
      <button className="big-btn blue mt" onClick={async () => {
        const v = parseReading(mm);
        if (v === null || v > 500) return setError('Enter the rainfall in millimetres.');
        const id = uuid();
        const path = photo ? `${api.farmId()}/rainfall/${date}/${id}.jpg` : null;
        if (photo && path) await savePhoto(path, photo);
        const row = { id, farm_date: date, gauge_id: gauge, mm: v, comments: comments || null, photo_path: path };
        await enqueue({ kind: 'rainfall', payload: row });
        const local = (await cacheGet<Rainfall[]>('local-rain')) ?? [];
        await cacheSet('local-rain', [...local.filter((r) => r.farm_date >= addDays(saDate(), -14)), { ...row, source: 'app', void: false }]);
        setMm(String(v)); setDone(true);
      }}>SAVE RAINFALL</button>
    </>
  );
}

// ---------------------------------------------------------------------
// Problem report
// ---------------------------------------------------------------------
function ProblemEntry() {
  const { config, api } = useApp();
  const nav = useNavigate();
  const [cat, setCat] = useState<ProblemCategory | null>(null);
  const [block, setBlock] = useState<string>('');
  const [desc, setDesc] = useState('');
  const [serious, setSerious] = useState(false);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [done, setDone] = useState(false);
  const blocks = blocksOn(config.blocks, saDate());
  if (done) return <><div className="ok" style={{ padding: 20, fontSize: '1.2rem' }}>✓ Problem reported. Management will see it.</div><button className="big-btn white" onClick={() => nav(-1)}>Back</button></>;
  return (
    <>
      <Link to="/levy">← Back</Link>
      <h1 className="mt">Report a problem</h1>
      <div className="op-tiles mb">
        {(Object.keys(PROBLEM_LABELS) as ProblemCategory[]).map((k) => (
          <button key={k} className={'choice' + (cat === k ? ' on' : '')} style={{ margin: 0, minHeight: 64 }} onClick={() => setCat(k)}>{PROBLEM_LABELS[k]}</button>
        ))}
      </div>
      <label className="field"><span>Which block?</span>
        <select value={block} onChange={(e) => setBlock(e.target.value)}><option value="">Not block-specific / not sure</option>{blocks.map((b) => <option key={b.block_code} value={b.block_code}>{b.name} ({b.block_code})</option>)}</select></label>
      <PhotoCapture label="Take photo (optional)" value={photo} onChange={setPhoto} />
      <label className="field mt"><span>What happened?</span><textarea value={desc} onChange={(e) => setDesc(e.target.value)} /></label>
      <button className={'choice' + (serious ? ' on' : '')} onClick={() => setSerious(!serious)}>{serious ? '☑' : '☐'} SERIOUS — irrigation cannot continue properly</button>
      <button className="big-btn stop" style={{ minHeight: 90, fontSize: '1.4rem' }} disabled={!cat || (cat === 'other' && !desc.trim())} onClick={async () => {
        const id = uuid(); const today = saDate();
        const path = photo ? `${api.farmId()}/problems/${today}/${id}.jpg` : null;
        if (photo && path) await savePhoto(path, photo);
        const active = await cacheGet<Session>(ACTIVE);
        const row = { id, farm_date: today, block_code: block || null, category: cat!, description: desc || null, photo_paths: path ? [path] : [], severity: serious ? 3 : 2, session_id: active?.id ?? null, reported_at: new Date().toISOString() };
        await enqueue({ kind: 'problem', payload: row });
        const local = (await cacheGet<Problem[]>('local-problems')) ?? [];
        await cacheSet('local-problems', [...local.filter((p) => p.farm_date >= addDays(today, -14)), { ...row, status: 'reported' }]);
        setDone(true);
      }}>SEND PROBLEM REPORT</button>
    </>
  );
}

// ---------------------------------------------------------------------
// My submissions
// ---------------------------------------------------------------------
function History() {
  const { api, config } = useApp();
  const [rows, setRows] = useState<{ date: string; sessions: Session[] }[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  useEffect(() => {
    (async () => {
      const from = addDays(saDate(), -30); const to = saDate();
      const remote = (await cached('my-history', () => api.listSessions(from, to))).value ?? [];
      const local = await localSessions();
      const map = new Map(remote.map((s) => [s.id, s])); for (const l of local) if (!map.has(l.id)) map.set(l.id, l);
      const by = new Map<string, Session[]>();
      for (const s of map.values()) by.set(s.farm_date, [...(by.get(s.farm_date) ?? []), s]);
      setRows([...by.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([date, sessions]) => ({ date, sessions })));
      setOutbox(await listOutbox());
    })();
  }, [api]);
  return (
    <>
      <Link to="/levy">← Back</Link>
      <h1 className="mt">My submissions</h1>
      {outbox.length > 0 && (
        <div className="card"><h3>Waiting to send ({outbox.length})</h3>
          {outbox.map((o) => <div key={o.key} className="small">{o.failed ? '❌' : '⏳'} {o.label} · {fmtDate(o.createdAt)} {fmtTime(o.createdAt)}</div>)}</div>
      )}
      {rows.length === 0 && <p className="muted">No irrigation records in the last 30 days.</p>}
      {rows.map(({ date, sessions }) => {
        const f = dayFigures(date, sessions, { blocks: config.blocks, targets: config.targets });
        return (
          <Link key={date} to={`/levy/summary?date=${date}`} className="card" style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}>
            <div className="row between"><b>{fmtDate(date)}</b><span className="badge blue">{fmtNum(f.litres)} L</span></div>
            <div className="small muted">{f.sessions} session(s) · {f.blocksIrrigated} blocks · {fmtNum(f.litresPerTree, 2)} L/tree {f.inProgress && '· in progress'}</div>
          </Link>
        );
      })}
    </>
  );
}
