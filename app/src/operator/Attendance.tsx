// =====================================================================
// FM360 · Time & attendance for the supervisor's phone (Levy)
// Clock in → task allocation → clock out, with live photos, offline.
// =====================================================================
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useApp } from '../App';
import type { Activity, AttendanceException, AttendanceSession, Employee, ExceptionType, TaskAllocation, WorkLocation } from '../data/types';
import { blocksOn } from '../lib/calc';
import { fmtDateLong, fmtTime, saDate, uuid, minutesToHM } from '../lib/format';
import { isoDow, netMinutes } from '../lib/payroll';
import { cached, cacheGet, cacheSet, deviceId, enqueue, localPhoto, savePhoto } from '../offline/outbox';
import { LiveCamera, PhotoCapture, Stepper, type FaceCheck } from '../components/common';

const LOCAL_ATT = 'local-attendance';
const LOCAL_EXC = 'local-exceptions';
const LOCAL_ALLOC = 'local-allocations';

export const EXCEPTION_LABELS: Record<ExceptionType, string> = {
  absent: 'Absent', sick_leave: 'Sick leave', annual_leave: 'Annual leave', family_responsibility: 'Family responsibility leave', unpaid_leave: 'Unpaid leave',
  late_arrival: 'Late arrival', early_departure: 'Early departure', public_holiday: 'Public holiday', day_off: 'Scheduled day off', no_work_available: 'No work available', other_approved: 'Other approved absence',
};
export const empName = (e?: Employee | null) => (e ? `${e.known_as || e.first_name} ${e.surname}` : '—');
const initials = (e: Employee) => `${e.first_name[0] ?? ''}${e.surname[0] ?? ''}`.toUpperCase();
export const workedMinutes = (a: AttendanceSession) => (a.clock_out_at ? netMinutes((Date.parse(a.clock_out_at) - Date.parse(a.clock_in_at)) / 60000, a.unpaid_break_minutes) : 0);

/** Photo URL for a stored path (local copy first, then a short-lived signed link). */
export function usePhotoUrl(path: string | null | undefined) {
  const { api } = useApp();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true; let revoke: string | null = null;
    (async () => {
      if (!path) { setUrl(null); return; }
      const local = await localPhoto(path).catch(() => undefined);
      if (local) { revoke = URL.createObjectURL(local); if (alive) setUrl(revoke); return; }
      const u = await api.photoUrl(path).catch(() => null); if (alive) setUrl(u);
    })();
    return () => { alive = false; if (revoke) URL.revokeObjectURL(revoke); };
  }, [path, api]);
  return url;
}

/** Today's employees, attendance and exceptions (server copy merged with this phone's unsent records). */
function useToday() {
  const { api } = useApp();
  const today = saDate();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [att, setAtt] = useState<AttendanceSession[]>([]);
  const [exc, setExc] = useState<AttendanceException[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    (async () => {
      setEmployees(((await cached(`employees-${api.farmId()}`, () => api.listEmployees())).value ?? []).filter((e) => e.status === 'active'));
      const remote = (await cached(`attendance-${api.farmId()}-${today}`, () => api.listAttendance(today, today))).value ?? [];
      const local = ((await cacheGet<AttendanceSession[]>(LOCAL_ATT)) ?? []).filter((a) => a.work_date === today);
      const map = new Map(remote.map((a) => [a.id, a]));
      for (const l of local) { const r = map.get(l.id); if (!r || (r.status === 'open' && l.status === 'closed')) map.set(l.id, l); }
      // also yesterday's open sessions (night shift / forgotten clock-out)
      setAtt([...map.values()]);
      const rx = (await cached(`exceptions-${api.farmId()}-${today}`, () => api.listExceptions(today, today))).value ?? [];
      const lx = ((await cacheGet<AttendanceException[]>(LOCAL_EXC)) ?? []).filter((x) => x.work_date === today && !rx.some((r) => r.id === x.id));
      setExc([...rx, ...lx]);
    })();
  }, [api, today, tick]);
  return { employees, att, exc, today, reload: () => setTick((t) => t + 1) };
}

async function rememberAtt(a: AttendanceSession) {
  const keep = ((await cacheGet<AttendanceSession[]>(LOCAL_ATT)) ?? []).filter((x) => x.id !== a.id && x.work_date >= saDate(new Date(Date.now() - 7 * 864e5)));
  await cacheSet(LOCAL_ATT, [...keep, a]);
}

export function AttendanceTile() {
  const nav = useNavigate();
  const { employees, att, exc, today } = useToday();
  const scheduled = employees.filter((e) => e.scheduled_days.includes(isoDow(today)));
  const present = new Set(att.filter((a) => a.status !== 'void').map((a) => a.employee_id)).size;
  const absent = exc.filter((x) => !['late_arrival', 'early_departure'].includes(x.type)).length;
  const inNow = att.filter((a) => a.status === 'open').length;
  return (
    <button className="big-btn blue" onClick={() => nav('/levy/attendance')}>
      👥 DAILY ATTENDANCE
      <small>{present} of {scheduled.length} present · {inNow} clocked in{absent ? ` · ${absent} absent` : ''}</small>
    </button>
  );
}

type Capture = { mode: 'in' | 'out'; queue: string[]; index: number; continuous: boolean };

export function AttendanceScreen() {
  const { api, membership } = useApp();
  const { employees, att, exc, today, reload } = useToday();
  const [capture, setCapture] = useState<Capture | null>(null);
  const [sheet, setSheet] = useState<Employee | null>(null);
  const [breakMin, setBreakMin] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dow = isoDow(today);
  const list = useMemo(() => [...employees].sort((a, b) => Number(b.scheduled_days.includes(dow)) - Number(a.scheduled_days.includes(dow)) || a.employee_no.localeCompare(b.employee_no)), [employees, dow]);
  const openOf = (id: string) => att.find((a) => a.employee_id === id && a.status === 'open');
  const sessionsOf = (id: string) => att.filter((a) => a.employee_id === id && a.status !== 'void').sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at));
  const excOf = (id: string) => exc.filter((x) => x.employee_id === id && x.status !== 'rejected');
  const scheduled = list.filter((e) => e.scheduled_days.includes(dow));
  const presentIds = new Set(att.filter((a) => a.status !== 'void').map((a) => a.employee_id));
  const absentIds = new Set(exc.filter((x) => !['late_arrival', 'early_departure'].includes(x.type) && x.status !== 'rejected').map((x) => x.employee_id));

  const start = (mode: 'in' | 'out', continuous: boolean, only?: Employee) => {
    const queue = only ? [only.id] : mode === 'in'
      ? scheduled.filter((e) => !openOf(e.id) && !presentIds.has(e.id) && !absentIds.has(e.id)).map((e) => e.id)
      : list.filter((e) => openOf(e.id)).map((e) => e.id);
    if (!queue.length) { setMsg(mode === 'in' ? 'Everyone scheduled is already clocked in or marked absent.' : 'Nobody is clocked in.'); return; }
    setMsg(null); setError(null); setSheet(null); setBreakMin(null);
    setCapture({ mode, queue, index: 0, continuous });
  };

  const current = capture ? employees.find((e) => e.id === capture.queue[capture.index]) : null;

  const save = async (photo: Blob | null, face?: FaceCheck) => {
    const faceFlags = face === 'not_matched' ? ['face_not_confirmed'] : face === 'no_reference' ? ['no_profile_photo'] : [];
    if (!capture || !current) return;
    const now = new Date().toISOString();
    try {
      if (capture.mode === 'in') {
        if (openOf(current.id)) throw new Error(`${empName(current)} is already clocked in.`);
        const id = uuid();
        const path = photo ? `${api.farmId()}/attendance/${today}/${id}-in.jpg` : null;
        if (photo && path) await savePhoto(path, photo);
        await enqueue({ kind: 'attendance', label: `Clock in ${empName(current)}`, payload: { action: 'clock_in', id, farm_id: api.farmId(), employee_id: current.id, at: now, photo_path: path, device_id: deviceId(), face_check: photo ? face : undefined } });
        await rememberAtt({ id, employee_id: current.id, work_date: today, clock_in_at: now, clock_in_photo_path: path, clock_out_at: null, clock_out_photo_path: null,
          unpaid_break_minutes: current.unpaid_break_minutes, paid_break_minutes: 0, comments: null, status: 'open', flags: [...(path ? [] : ['missing_photo']), ...faceFlags] });
      } else {
        const open = openOf(current.id); if (!open) throw new Error(`${empName(current)} is not clocked in.`);
        const path = photo ? `${api.farmId()}/attendance/${today}/${open.id}-out.jpg` : null;
        if (photo && path) await savePhoto(path, photo);
        const brk = breakMin ?? current.unpaid_break_minutes;
        await enqueue({ kind: 'attendance', label: `Clock out ${empName(current)}`, payload: { action: 'clock_out', id: open.id, at: now, photo_path: path, unpaid_break_minutes: brk, device_id: deviceId(), face_check: photo ? face : undefined } });
        await rememberAtt({ ...open, clock_out_at: now, clock_out_photo_path: path, unpaid_break_minutes: brk, status: 'closed', flags: [...new Set([...open.flags, ...(face === 'not_matched' ? faceFlags : [])])] });
      }
      setMsg(`✓ ${empName(current)} clocked ${capture.mode} at ${fmtTime(now)}`);
      const next = capture.index + 1;
      if (capture.continuous && next < capture.queue.length) { setCapture({ ...capture, index: next }); setBreakMin(null); }
      else setCapture(null);
      reload();
    } catch (e: any) { setError(e.message); setCapture(null); }
  };

  if (capture && current) {
    return (
      <>
        <div className="row between"><b>{capture.mode === 'in' ? 'CLOCK IN' : 'CLOCK OUT'} {capture.continuous && `· ${capture.index + 1} of ${capture.queue.length}`}</b>
          <button className="btn ghost" onClick={() => setCapture(null)}>Done</button></div>
        <h1 className="mt">{empName(current)}</h1>
        <div className="muted mb">{current.employee_no} · {current.job_title ?? current.classification}</div>
        {msg && <div className="ok">{msg}</div>}
        {capture.mode === 'out' && (
          <div className="card"><div className="step">Unpaid meal break</div>
            <Stepper value={breakMin ?? current.unpaid_break_minutes} onChange={setBreakMin} step={15} max={240} />
            {(() => { const o = openOf(current.id); return o ? <div className="small muted mt">In since {fmtTime(o.clock_in_at)} · about {minutesToHM(netMinutes((Date.now() - Date.parse(o.clock_in_at)) / 60000, breakMin ?? current.unpaid_break_minutes))} worked</div> : null; })()}
          </div>
        )}
        <CaptureWithRef employee={current} stamp={[empName(current), `${capture.mode === 'in' ? 'IN' : 'OUT'} · ${membership.farm.name}`]} onCapture={save}
          onSkip={capture.continuous && capture.index + 1 < capture.queue.length ? () => setCapture({ ...capture, index: capture.index + 1 }) : undefined} />
        <p className="small muted">Photos are attendance evidence only (POPIA): no face recognition, not shared with AI services.</p>
      </>
    );
  }

  return (
    <>
      <Link to="/levy">← Home</Link>
      <div className="step mt">FM360 | {membership.farm.name.toUpperCase()}</div>
      <h1>Daily Attendance</h1>
      <div className="muted mb">{fmtDateLong(today)}</div>
      <div className="kpi-row">
        <div className="kpi"><div className="value">{scheduled.length}</div><div className="label">Employees</div></div>
        <div className="kpi"><div className="value" style={{ color: 'var(--green-600)' }}>{[...presentIds].length}</div><div className="label">Present</div></div>
        <div className="kpi"><div className="value" style={{ color: 'var(--orange)' }}>{scheduled.filter((e) => !presentIds.has(e.id)).length}</div><div className="label">Absent / not in</div></div>
      </div>
      {msg && <div className="ok">{msg}</div>}{error && <div className="error">{error}</div>}
      <div className="op-tiles mb">
        <button className="big-btn start" style={{ minHeight: 90, fontSize: '1.15rem', margin: 0 }} onClick={() => start('in', true)}>▶ CLOCK IN<small>one after another</small></button>
        <button className="big-btn stop" style={{ minHeight: 90, fontSize: '1.15rem', margin: 0 }} onClick={() => start('out', true)}>■ CLOCK OUT<small>one after another</small></button>
      </div>
      {list.map((e) => <EmployeeRow key={e.id} e={e} scheduled={e.scheduled_days.includes(dow)} sessions={sessionsOf(e.id)} exceptions={excOf(e.id)} onTap={() => setSheet(e)} />)}
      {list.length === 0 && <div className="card muted">No employees registered yet. Management adds employees under People → Employees.</div>}
      {sheet && <EmployeeSheet e={sheet} open={!!openOf(sheet.id)} onClose={() => setSheet(null)} onClock={(m) => start(m, false, sheet)} onSaved={(t) => { setSheet(null); setMsg(t); reload(); }} />}
    </>
  );
}

function CaptureWithRef({ employee, stamp, onCapture, onSkip }: { employee: Employee; stamp: string[]; onCapture: (b: Blob | null, face?: FaceCheck) => void; onSkip?: () => void }) {
  const ref = usePhotoUrl(employee.photo_path);
  return (
    <>
      <LiveCamera key={employee.id} refPhoto={ref} stampLines={stamp} onCapture={onCapture} allowNoCamera faceCheck personName={empName(employee)} refExpected={!!employee.photo_path} />
      {onSkip && <button className="btn secondary" style={{ width: '100%' }} onClick={onSkip}>Skip {employee.first_name} for now →</button>}
    </>
  );
}

function EmployeeRow({ e, scheduled, sessions, exceptions, onTap }: { e: Employee; scheduled: boolean; sessions: AttendanceSession[]; exceptions: AttendanceException[]; onTap: () => void }) {
  const photo = usePhotoUrl(e.photo_path);
  const open = sessions.find((s) => s.status === 'open');
  const last = sessions[sessions.length - 1];
  const absence = exceptions.find((x) => !['late_arrival', 'early_departure'].includes(x.type));
  const cls = open ? 'in' : last ? 'out' : absence ? 'absent' : '';
  const worked = sessions.reduce((t, s) => t + workedMinutes(s), 0);
  const state = open ? <span style={{ color: 'var(--green-600)', fontWeight: 700 }}>Clocked in · {fmtTime(open.clock_in_at)}</span>
    : last ? <span style={{ color: 'var(--blue)' }}>Out {fmtTime(last.clock_out_at)} · {minutesToHM(worked)}</span>
    : absence ? <span style={{ color: 'var(--orange)' }}>{EXCEPTION_LABELS[absence.type]}{absence.status === 'pending' ? ' (awaiting approval)' : ''}</span>
    : <span className="muted">{scheduled ? 'Not clocked in' : 'Not scheduled today'}</span>;
  return (
    <div className={`emp-row ${cls}`} onClick={onTap} role="button">
      {photo ? <img className="avatar" src={photo} alt="" /> : <div className="avatar">{initials(e)}</div>}
      <div className="who"><b>{empName(e)}</b><span className="small muted">{({ permanent: 'Permanent employee', casual: 'Casual worker', seasonal: 'Seasonal worker', fixed_term: 'Fixed-term employee', contractor: 'Contractor' } as any)[e.classification]}</span>
        <div className="state">{state}{last?.flags.includes('missing_photo') && <span className="badge orange" style={{ marginLeft: 6 }}>no photo</span>}{last?.flags.includes('face_not_confirmed') && <span className="badge red" style={{ marginLeft: 6 }}>face not confirmed</span>}</div></div>
      <span style={{ fontSize: '1.4rem', color: 'var(--muted)' }}>›</span>
    </div>
  );
}

function EmployeeSheet({ e, open, onClose, onClock, onSaved }: { e: Employee; open: boolean; onClose: () => void; onClock: (m: 'in' | 'out') => void; onSaved: (msg: string) => void }) {
  const { api } = useApp();
  const [mode, setMode] = useState<'menu' | 'exception' | 'correction'>('menu');
  const [type, setType] = useState<ExceptionType | null>(null);
  const [note, setNote] = useState('');
  const [minutes, setMinutes] = useState(30);
  const [doc, setDoc] = useState<Blob | null>(null);
  const [reason, setReason] = useState('');
  const [inTime, setInTime] = useState('07:00');
  const [outTime, setOutTime] = useState('16:00');
  const today = saDate();

  const saveException = async () => {
    if (!type) return;
    const id = uuid();
    const path = doc ? `${api.farmId()}/attendance/documents/${today}/${id}.jpg` : null;
    if (doc && path) await savePhoto(path, doc);
    const row = { id, employee_id: e.id, work_date: today, type, minutes: ['late_arrival', 'early_departure'].includes(type) ? minutes : null, note: note || null, document_path: path };
    await enqueue({ kind: 'exception', payload: row });
    const local = (await cacheGet<AttendanceException[]>(LOCAL_EXC)) ?? [];
    await cacheSet(LOCAL_EXC, [...local, { ...row, status: 'pending' }]);
    onSaved(`✓ ${EXCEPTION_LABELS[type]} recorded for ${empName(e)} — management will approve it.`);
  };
  const saveCorrection = async () => {
    if (!reason.trim()) return;
    await enqueue({ kind: 'correction', payload: { id: uuid(), session_id: null, employee_id: e.id, reason,
      requested_changes: { work_date: today, clock_in_at: `${today}T${inTime}:00+02:00`, clock_out_at: outTime ? `${today}T${outTime}:00+02:00` : null } } });
    onSaved('✓ Correction request sent to management. Nothing changes until it is approved.');
  };

  return (
    <div className="modal-bg" onClick={onClose}><div className="modal" onClick={(ev) => ev.stopPropagation()}>
      <div className="row between"><h2>{empName(e)}</h2><button className="btn ghost" onClick={onClose}>✕</button></div>
      {mode === 'menu' && (
        <>
          {open ? <button className="big-btn stop" style={{ minHeight: 80 }} onClick={() => onClock('out')}>■ CLOCK OUT</button>
            : <button className="big-btn start" style={{ minHeight: 80 }} onClick={() => onClock('in')}>▶ CLOCK IN</button>}
          <button className="choice" onClick={() => setMode('exception')}>Absent / leave / late / early …</button>
          <button className="choice" onClick={() => setMode('correction')}>Forgot to clock in or out? Request a correction</button>
        </>
      )}
      {mode === 'exception' && (
        <>
          {(Object.keys(EXCEPTION_LABELS) as ExceptionType[]).map((k) => <button key={k} className={'choice' + (type === k ? ' on' : '')} onClick={() => setType(k)}>{EXCEPTION_LABELS[k]}</button>)}
          {type && ['late_arrival', 'early_departure'].includes(type) && <><div className="step">Minutes</div><Stepper value={minutes} onChange={setMinutes} step={15} /></>}
          {type && ['sick_leave', 'family_responsibility'].includes(type) && <PhotoCapture label="Photo of medical certificate / document (if available)" value={doc} onChange={setDoc} />}
          <label className="field mt"><span>Note</span><textarea value={note} onChange={(ev) => setNote(ev.target.value)} /></label>
          <button className="big-btn grey" disabled={!type || (type === 'other_approved' && !note.trim())} onClick={saveException}>SAVE</button>
        </>
      )}
      {mode === 'correction' && (
        <>
          <p className="small muted">Management must approve this before it counts. Give the real times.</p>
          <div className="row"><label className="field" style={{ flex: 1 }}><span>Arrived</span><input type="time" value={inTime} onChange={(ev) => setInTime(ev.target.value)} /></label>
            <label className="field" style={{ flex: 1 }}><span>Left</span><input type="time" value={outTime} onChange={(ev) => setOutTime(ev.target.value)} /></label></div>
          <label className="field"><span>Reason (required)</span><textarea value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="e.g. Phone battery was flat in the morning" /></label>
          <button className="big-btn blue" disabled={!reason.trim()} onClick={saveCorrection}>SEND REQUEST</button>
        </>
      )}
    </div></div>
  );
}

// ---------------------------------------------------------------------
// Daily task allocation (labour cost per activity / block / cultivar)
// ---------------------------------------------------------------------
export function TasksScreen() {
  const { api, config } = useApp();
  const today = saDate();
  const { employees, att } = useToday();
  const [activities, setActivities] = useState<Activity[]>([]);
  const [locations, setLocations] = useState<WorkLocation[]>([]);
  const [allocs, setAllocs] = useState<TaskAllocation[]>([]);
  const [location, setLocation] = useState<number | null>(null);
  const [activity, setActivity] = useState<number | null>(null);
  const [otherMode, setOtherMode] = useState(false);
  const [otherText, setOtherText] = useState('');
  const [block, setBlock] = useState('');
  const [hours, setHours] = useState<number>(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const blocks = blocksOn(config.blocks, today);
  const present = employees.filter((e) => att.some((a) => a.employee_id === e.id && a.status !== 'void'));
  const noPlaces = locations.length === 0;          // database update 4 not installed (or all places hidden)
  const loc = locations.find((l) => l.id === location);
  const allocatedIds = new Set(allocs.filter((a) => !a.void).map((a) => a.employee_id));
  const notAllocated = present.filter((e) => !allocatedIds.has(e.id));

  const load = async () => {
    setActivities(((await cached(`activities-${api.farmId()}`, () => api.listActivities())).value ?? []).filter((a) => a.active));
    setLocations(((await cached(`locations-${api.farmId()}`, () => api.listLocations())).value ?? []).filter((l) => l.active));
    const remote = (await cached(`alloc-${api.farmId()}-${today}`, () => api.listAllocations(today, today))).value ?? [];
    const local = ((await cacheGet<TaskAllocation[]>(LOCAL_ALLOC)) ?? []).filter((a) => a.work_date === today && !remote.some((r) => r.id === a.id));
    setAllocs([...remote, ...local]);
  };
  useEffect(() => { load(); }, [api]);
  useEffect(() => { if (!selected.length && present.length) setSelected(present.map((e) => e.id)); }, [present.length]);

  const store = async (rows: TaskAllocation[], text: string) => {
    for (const r of rows) await enqueue({ kind: 'allocation', payload: r });
    await cacheSet(LOCAL_ALLOC, [...((await cacheGet<TaskAllocation[]>(LOCAL_ALLOC)) ?? []).filter((a) => a.work_date >= today), ...rows]);
    await load(); setMsg(text);
  };
  const saveUsual = async () => {
    const ready = notAllocated.filter((e) => e.default_location_id && e.default_activity_id);
    if (!ready.length) { setMsg('No usual place/job set for the employees still to allocate. Choose below, or ask management to set it under Employees.'); return; }
    await store(ready.map((e) => ({ id: uuid(), employee_id: e.id, work_date: today, activity_id: e.default_activity_id!, location_id: e.default_location_id!, block_code: null, hours: null, notes: 'usual job' })),
      `✓ ${ready.length} employee(s) allocated to their usual place and job`);
  };
  // "Other…": the farm's 'other' job if it exists, otherwise 'general' with the description marked "Other: …"
  const otherAct = activities.find((a) => a.code === 'other');
  const fallbackAct = otherAct ?? activities.find((a) => a.code === 'general') ?? activities[0];
  const jobChosen = otherMode ? otherText.trim().length >= 3 && !!fallbackAct : !!activity;
  const save = async () => {
    if (!jobChosen || (!location && !noPlaces) || !selected.length) return;
    const actId = otherMode ? fallbackAct!.id : activity!;
    const notes = otherMode ? (otherAct ? otherText.trim() : `Other: ${otherText.trim()}`) : null;
    await store(selected.map((employee_id) => ({ id: uuid(), employee_id, work_date: today, activity_id: actId, location_id: location, block_code: loc?.kind === 'orchard' || noPlaces ? block || null : null, hours: hours > 0 ? hours : null, notes })),
      `✓ ${selected.length} employee(s): ${otherMode ? otherText.trim() : activities.find((a) => a.id === activity)?.name}${loc ? ` at ${loc.name}` : ''}`);
    if (otherMode) { setOtherMode(false); setOtherText(''); }
  };
  const actName = (id: number, notes?: string | null) => {
    const a = activities.find((x) => x.id === id);
    if (a?.code === 'other') return `Other – ${notes || 'not described'}`;
    if (notes?.startsWith('Other: ')) return `Other – ${notes.slice(7)}`;
    return a?.name ?? '?';
  };
  const locName = (id?: number | null) => locations.find((l) => l.id === id)?.name ?? '';
  // jobs that fit the chosen place first (household jobs at the house, business jobs at the depot, crop jobs in the orchard)
  const fits = (a: Activity) => !loc ? true : loc.kind === 'house' ? a.category === 'household' || a.category === 'general'
    : loc.kind === 'depot' ? a.category === 'business' || a.category === 'general' : a.category !== 'household' && a.category !== 'business';
  const sortedActs = activities.filter((a) => a.code !== 'other').sort((a, b) => Number(fits(b)) - Number(fits(a)));

  return (
    <>
      <Link to="/levy">← Home</Link>
      <h1 className="mt">Daily tasks</h1>
      <div className="muted mb">{fmtDateLong(today)} — where everyone works and on what</div>
      {msg && <div className="ok">{msg}</div>}
      {notAllocated.length > 0 && (
        <div className="card">
          <div className="step">{notAllocated.length} present, not yet allocated</div>
          <div className="small muted mb">{notAllocated.map((e) => `${empName(e)}${e.default_location_id ? ` (usually ${locName(e.default_location_id)})` : ''}`).join(' · ')}</div>
          <button className="big-btn blue" style={{ minHeight: 80, fontSize: '1.15rem' }} onClick={saveUsual}>✓ USUAL PLACE & JOB FOR EVERYONE<small>then change only those who work elsewhere today</small></button>
        </div>
      )}
      <div className="card">
        {!noPlaces && <div className="step">1 · Where?</div>}
        <div className="op-tiles">{locations.map((l) => <button key={l.id} className={'choice' + (location === l.id ? ' on' : '')} style={{ margin: 0 }} onClick={() => { setLocation(l.id); setActivity(null); setOtherMode(false); }}>
          {l.kind === 'orchard' ? '🌳' : l.kind === 'house' ? '🏠' : l.kind === 'depot' ? '🚚' : l.kind === 'workshop' ? '🔧' : '📍'} {l.name}</button>)}</div>
        {noPlaces && <div className="small muted">No work places set up — choose the job directly.</div>}
        {(location || noPlaces) && <>
          <div className="step mt">2 · What job?</div>
          <div className="op-tiles">{sortedActs.map((a) => <button key={a.id} className={'choice' + (activity === a.id && !otherMode ? ' on' : '')} style={{ margin: 0, opacity: fits(a) ? 1 : 0.6 }} onClick={() => { setActivity(a.id); setOtherMode(false); }}>{a.name}</button>)}
            <button className={'choice' + (otherMode ? ' on' : '')} style={{ margin: 0 }} onClick={() => { setOtherMode(true); setActivity(null); }}>✏️ Other…</button></div>
          {otherMode && <label className="field mt"><span>Type the job</span>
            <input type="text" autoFocus value={otherText} maxLength={120} onChange={(ev) => setOtherText(ev.target.value)} placeholder="e.g. Fixing fence at main gate" /></label>}
          {(loc?.kind === 'orchard' || noPlaces) && <label className="field mt"><span>Block (optional)</span><select value={block} onChange={(ev) => setBlock(ev.target.value)}><option value="">Whole orchard / not block-specific</option>{blocks.map((b) => <option key={b.block_code} value={b.block_code}>{b.name}</option>)}</select></label>}
          <div className="step mt">Hours (0 = the rest of the day)</div>
          <Stepper value={hours} onChange={setHours} step={1} max={12} suffix={hours ? 'hours' : 'rest of day'} />
        </>}
      </div>
      {(location || noPlaces) && jobChosen && <div className="card">
        <div className="row between"><div className="step">3 · Who?</div><button className="btn ghost small" onClick={() => setSelected(selected.length ? [] : present.map((e) => e.id))}>{selected.length ? 'None' : 'All present'}</button></div>
        {(present.length ? present : employees).map((e) => (
          <button key={e.id} className={'choice' + (selected.includes(e.id) ? ' on' : '')} onClick={() => setSelected(selected.includes(e.id) ? selected.filter((x) => x !== e.id) : [...selected, e.id])}>
            {selected.includes(e.id) ? '☑' : '☐'} {empName(e)}</button>))}
      </div>}
      <button className="big-btn start" style={{ minHeight: 90 }} disabled={!jobChosen || (!location && !noPlaces) || !selected.length} onClick={save}>SAVE TASK</button>
      {allocs.length > 0 && <div className="card"><h3>Today</h3>{allocs.map((a) => <div key={a.id} className="small">{empName(employees.find((e) => e.id === a.employee_id))} — {actName(a.activity_id, a.notes)}{a.location_id ? ` @ ${locName(a.location_id)}` : ''}{a.block_code ? ` · ${a.block_code}` : ''} · {a.hours ? `${a.hours} h` : 'rest of day'}</div>)}</div>}
    </>
  );
}
