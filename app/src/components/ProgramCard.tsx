// Today's irrigation program: the recommendation from the advisor's program
// (adjusted for rain and the auger check), management's one-tap approval,
// and what Levy sees.
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../App';
import type { DecisionPayload } from '../data/api';
import type { AugerCheck, IrrigationDecision, IrrigationField, ProgramWeek, Rainfall, Session } from '../data/types';
import { FEEL_LABELS, planDay, planNotes, type DayPlan } from '../lib/irrigationPlan';
import { addDays, fmtTime, weekStart } from '../lib/format';
import { cached, cacheGet } from '../offline/outbox';

interface PlanData { fields: IrrigationField[]; weeks: ProgramWeek[]; rain: Rainfall[]; augers: AugerCheck[]; sessions: Session[]; decision: IrrigationDecision | null }

/** Loads everything the recommendation needs (works offline from the last copy). */
export function useDayPlan(date: string, extraAugers: AugerCheck[] = []) {
  const { api, config } = useApp();
  const [data, setData] = useState<PlanData | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      const mon = weekStart(date);
      const get = async <T,>(k: string, fn: () => Promise<T>, empty: T) => (await cached(k, fn)).value ?? empty;
      const [fields, weeks, rain, augers, sessions, decisions] = await Promise.all([
        get('irr-fields', () => api.listFields(), [] as IrrigationField[]),
        get(`irr-program-${mon}`, () => api.listProgram(addDays(mon, -14), mon), [] as ProgramWeek[]),
        get(`irr-rain-${date}`, () => api.listRainfall(addDays(date, -2), date), [] as Rainfall[]),
        get(`irr-auger-${date}`, () => api.listAugerChecks(addDays(date, -7), date), [] as AugerCheck[]),
        get(`irr-sessions-${date}`, () => api.listSessions(addDays(date, -14), date), [] as Session[]),
        get(`irr-decision-${date}`, () => api.listDecisions(date, date), [] as IrrigationDecision[]),
      ]);
      if (live) setData({ fields, weeks, rain, augers, sessions, decision: decisions.find((d) => d.decision_date === date) ?? null });
    })();
    return () => { live = false; };
  }, [api, date, tick]);
  const plan = useMemo<DayPlan | null>(() => {
    if (!data || !data.fields.length) return null;
    const augers = [...extraAugers.filter((a) => !data.augers.some((b) => b.id === a.id)), ...data.augers];
    return planDay({ date, fields: data.fields, weeks: data.weeks, rain: data.rain, augers, sessions: data.sessions, blocks: config.blocks, rules: config.settings.irrigation_rules });
  }, [data, date, config, extraAugers]);
  return { plan, decision: data?.decision ?? null, loaded: !!data, reload: () => setTick((t) => t + 1) };
}

const pct = (f: number) => (f === 1 ? 'full program' : f === 0 ? 'no water' : `${Math.round(f * 100)}%`);

function FieldTable({ plan, litres, onLitres }: { plan: DayPlan; litres?: Record<string, number>; onLitres?: (code: string, v: number) => void }) {
  const lpm = (code: string) => { const f = plan.fields.find((x) => x.field_code === code)!; return f.minutes && f.litres_per_tree ? f.litres_per_tree / f.minutes : 0.5; };
  return (
    <table className="table small" style={{ marginTop: 6 }}>
      <thead><tr><th>Field</th><th>Program</th><th>Today</th><th>Minutes</th></tr></thead>
      <tbody>{plan.fields.map((f) => {
        const l = litres?.[f.field_code] ?? f.litres_per_tree;
        const mins = onLitres ? (l > 0 ? Math.max(5, Math.round(l / (lpm(f.field_code) || 0.5) / 5) * 5) : 0) : f.minutes;
        return (
          <tr key={f.field_code}>
            <td><b>{f.name}</b><div className="muted">{f.trees} trees{f.soil ? ` · soil ${FEEL_LABELS[f.soil].label.toLowerCase()}` : ''}</div></td>
            <td>{f.program_litres_event ?? '—'} L{f.times_per_week < 7 ? ` (${f.times_per_week}×/wk)` : ''}</td>
            <td>{onLitres
              ? <input type="number" step="0.5" min="0" value={l} style={{ width: 80 }} aria-label={`Litres per tree for ${f.name}`} onChange={(e) => onLitres(f.field_code, Math.max(0, Number(e.target.value) || 0))} />
              : f.irrigate_today ? <><b>{f.litres_per_tree} L</b> <span className="muted">({pct(f.factor)})</span></> : <b>No water</b>}</td>
            <td>{mins ? <b>{mins} min</b> : '—'}</td>
          </tr>);
      })}</tbody>
    </table>
  );
}

/** Management: today's recommendation with Approve / Adjust / Skip. */
export function ProgramApprovalCard({ date }: { date: string }) {
  const { api, config, membership } = useApp();
  const { plan, decision, loaded, reload } = useDayPlan(date);
  const [mode, setMode] = useState<'view' | 'adjust'>('view');
  const [litres, setLitres] = useState<Record<string, number>>({});
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const canApprove = membership.role === 'owner' || membership.role === 'manager';
  if (!loaded) return null;
  if (!plan) return null;   // farm has no irrigation program loaded

  const simul = config.settings.irrigation_defaults?.blocks_simultaneous ?? 2;
  const submit = async (status: DecisionPayload['status']) => {
    setBusy(true); setErr(null);
    try {
      let fields = plan.fields.map((f) => ({ field_code: f.field_code, name: f.name, trees: f.trees, litres_per_tree: f.litres_per_tree, minutes: f.minutes }));
      if (status === 'adjusted') fields = fields.map((f) => {
        const l = litres[f.field_code] ?? f.litres_per_tree; const lpm = f.minutes && f.litres_per_tree ? f.litres_per_tree / f.minutes : 0.5;
        return { ...f, litres_per_tree: l, minutes: l > 0 ? Math.max(5, Math.round(l / lpm / 5) * 5) : 0 };
      });
      if (status === 'skipped') fields = fields.map((f) => ({ ...f, litres_per_tree: 0, minutes: 0 }));
      const on = fields.filter((f) => f.minutes > 0); const trees = on.reduce((t, f) => t + (f.trees || 1), 0);
      const lt = trees ? Math.round(on.reduce((t, f) => t + f.litres_per_tree * (f.trees || 1), 0) / trees * 10) / 10 : null;
      const mins = trees ? Math.round(on.reduce((t, f) => t + f.minutes * (f.trees || 1), 0) / trees / 5) * 5 : null;
      const notes = status === 'skipped' ? null : fields.map((f) => f.minutes ? `${f.name}: ${f.minutes} min (${f.litres_per_tree} L/tree)` : `${f.name}: no irrigation`).join(' · ');
      await api.approveIrrigationDecision({
        decision_date: date, status, title: status === 'skipped' ? 'No irrigation today' : 'Irrigation program (approved)',
        minutes_per_block: status === 'skipped' ? null : mins, blocks_simultaneous: simul, target_litres_per_tree: status === 'skipped' ? null : lt,
        special_notes: [notes, note.trim() || null].filter(Boolean).join(' — ') || null, note: note.trim() || null,
        proposal: plan, final: { fields, litres_per_tree: lt, minutes_per_block: mins },
      });
      setMode('view'); setNote(''); reload();
    } catch (e: any) { setErr(e.message ?? String(e)); } finally { setBusy(false); }
  };

  return (
    <div className="card mb" data-testid="program-card" style={{ borderLeft: `6px solid ${decision ? 'var(--green)' : 'var(--orange, #e69500)'}` }}>
      <div className="row between">
        <h3 style={{ margin: 0 }}>💧 Today’s irrigation program</h3>
        {decision ? <span className="badge green">{decision.status === 'skipped' ? 'Skip approved' : decision.status === 'adjusted' ? 'Adjusted & approved' : 'Approved'} {fmtTime(decision.approved_at)}</span>
          : <span className="badge orange">Waiting for your approval</span>}
      </div>
      {!plan.available ? <p className="muted">{plan.warnings[0]}</p> : (
        <>
          <p style={{ margin: '6px 0' }}>{plan.irrigate
            ? <>Program says <b>{plan.minutes_per_block} min per block</b> (about <b>{plan.litres_per_tree} L per tree</b>).</>
            : <><b>No irrigation needed today.</b></>}</p>
          <FieldTable plan={plan} litres={mode === 'adjust' ? litres : undefined} onLitres={mode === 'adjust' ? (c, v) => setLitres({ ...litres, [c]: v }) : undefined} />
          <ul className="small" style={{ paddingLeft: 18, margin: '6px 0' }}>
            {[...plan.reasons, ...plan.fields.flatMap((f) => f.reasons.map((r) => `${f.name}: ${r}`))].map((r, i) => <li key={i}>{r}</li>)}
          </ul>
          {plan.warnings.map((w, i) => <div key={i} className="small" style={{ color: 'var(--red)' }}>⚠ {w}</div>)}
          {decision && <p className="small muted">Levy has been told: {decision.status === 'skipped' ? 'no irrigation today' : `${decision.final?.minutes_per_block ?? '—'} min per block`}{decision.note ? ` — ${decision.note}` : ''}. Tapping again replaces it.</p>}
          {canApprove && (
            <>
              {mode === 'adjust' && <input className="mt" placeholder="Note for Levy (optional)" value={note} onChange={(e) => setNote(e.target.value)} />}
              <div className="row mt">
                {mode === 'view' ? <>
                  <button className="btn" disabled={busy} onClick={() => submit(plan.irrigate ? 'approved' : 'skipped')}>✓ {plan.irrigate ? 'Approve' : 'Approve no irrigation'}</button>
                  <button className="btn secondary" disabled={busy} onClick={() => { setLitres(Object.fromEntries(plan.fields.map((f) => [f.field_code, f.litres_per_tree || f.program_litres_event || 0]))); setMode('adjust'); }}>✎ Adjust</button>
                  {plan.irrigate && <button className="btn secondary" disabled={busy} onClick={() => submit('skipped')}>⛔ Skip today</button>}
                </> : <>
                  <button className="btn" disabled={busy} onClick={() => submit('adjusted')}>✓ Approve adjusted</button>
                  <button className="btn secondary" disabled={busy} onClick={() => setMode('view')}>Cancel</button>
                </>}
              </div>
            </>
          )}
          {err && <div className="error mt">{err}</div>}
        </>
      )}
    </div>
  );
}

/** Levy: what the program says and whether management has approved it. */
export function LevyProgramCard({ onAuger, approvedInstructionId }: { onAuger: () => void; approvedInstructionId?: (id: string | null) => void }) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' });
  const [local, setLocal] = useState<AugerCheck[]>([]);
  useEffect(() => { cacheGet<AugerCheck[]>('local-augers').then((l) => setLocal((l ?? []).filter((c) => c.check_date === today))); }, [today]);
  const { plan, decision, loaded } = useDayPlan(today, local);
  useEffect(() => { approvedInstructionId?.(decision?.instruction_id ?? null); }, [decision, approvedInstructionId]);
  if (!loaded || !plan || !plan.available) return null;
  const checkedToday = plan.fields.some((f) => f.soil) && plan.warnings.every((w) => !w.startsWith('No auger'));
  return (
    <div className="card mb" data-testid="levy-program" style={{ borderLeft: `6px solid ${decision ? 'var(--green)' : 'var(--orange, #e69500)'}` }}>
      <div className="step">Irrigation program (advisor)</div>
      {decision ? (
        <h2 style={{ margin: '4px 0' }}>{decision.status === 'skipped' ? '⛔ No irrigation today — approved' : '✅ Approved — go ahead'}</h2>
      ) : (
        <h2 style={{ margin: '4px 0' }}>⏳ Waiting for approval</h2>
      )}
      {!decision && <p style={{ margin: '4px 0' }}>{plan.irrigate ? <>Program says about <b>{plan.minutes_per_block} min per block</b>.</> : <>Program says <b>no irrigation</b> today.</>} Management will approve it on their phone; the instruction then appears below.</p>}
      {!decision && plan.irrigate && <p className="small muted" style={{ margin: '4px 0' }}>{planNotes(plan)}</p>}
      <button className={'btn ' + (checkedToday ? 'secondary' : 'blue')} style={{ width: '100%', padding: 12 }} onClick={onAuger}>
        🖐 {checkedToday ? 'Soil checked today — check again' : 'Do the soil check (auger)'}
      </button>
    </div>
  );
}
