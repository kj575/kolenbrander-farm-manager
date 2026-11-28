// Fertiliser program reminders (advisor's diary): what is due this week, overdue and coming up,
// with one average dose for the whole orchard. Used on the dashboard, Levy's home and its own page.
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../App';
import type { ProgramDone, ProgramItem } from '../data/types';
import { blocksOn } from '../lib/calc';
import { addDays, fmtDate, fmtNum, saDate, uuid } from '../lib/format';
import { averageProducts, KIND_LABEL, reminders, type ItemStatus } from '../lib/fertiliser';
import { cached, cacheGet, cacheSet, enqueue } from '../offline/outbox';

const LOCAL = 'local-program-done';

export function useFarmProgram() {
  const { api } = useApp();
  const [items, setItems] = useState<ProgramItem[] | undefined>(undefined);
  const [done, setDone] = useState<ProgramDone[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    (async () => {
      const today = saDate();
      const it = (await cached('farm-program', () => api.listProgramItems())).value ?? [];
      const remote = (await cached('farm-program-done', () => api.listProgramDone(addDays(today, -400), today))).value ?? [];
      const local = (await cacheGet<ProgramDone[]>(LOCAL)) ?? [];
      setItems(it); setDone([...local.filter((l) => !remote.some((r) => r.id === l.id)), ...remote]);
    })();
  }, [api, tick]);
  return { items, done, reload: () => setTick((t) => t + 1) };
}

function useOrchard() {
  const { config } = useApp();
  const b = blocksOn(config.blocks, saDate());
  return { hectares: b.reduce((t, x) => t + Number(x.hectares), 0), trees: b.reduce((t, x) => t + x.trees, 0) };
}

const qty = (kg: number) => (kg < 1 ? `${Math.round(kg * 1000)} g` : `${fmtNum(kg, kg < 10 ? 2 : 0)} kg`);

/** One program item: what to apply (average for all blocks), and "Done". */
export function ProgramItemCard({ s, onSaved, compact }: { s: ItemStatus; onSaved: () => void; compact?: boolean }) {
  const { profile } = useApp();
  const { hectares, trees } = useOrchard();
  const avg = useMemo(() => averageProducts(s.item, hectares, trees), [s.item, hectares, trees]);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(saDate());
  const [kg, setKg] = useState<Record<string, number>>({});
  const [by, setBy] = useState(profile.full_name);
  const [notes, setNotes] = useState('');
  const isManager = profile.role === 'admin';

  const save = async (status: 'done' | 'skipped') => {
    const d: ProgramDone = { id: uuid(), item_id: s.item.id, done_on: date, status, block_codes: [], done_by: by.trim() || null, notes: notes.trim() || null,
      products: status === 'done' ? avg.map((a) => ({ product: a.product, kg: kg[a.product] ?? a.totalKg })) : [] };
    await enqueue({ kind: 'program_done', payload: d, label: `${s.item.title} — ${status}` });
    await cacheSet(LOCAL, [...((await cacheGet<ProgramDone[]>(LOCAL)) ?? []).filter((x) => x.done_on >= addDays(saDate(), -60)), d]);
    setOpen(false); onSaved();
  };

  const tone = s.done ? 'var(--green)' : s.when === 'overdue' ? 'var(--red)' : s.when === 'this_week' ? 'var(--orange)' : 'var(--line)';
  return (
    <div className="card mt" style={{ borderLeft: `6px solid ${tone}` }} data-testid="program-item">
      <div className="row between">
        <div><div className="step">{KIND_LABEL[s.item.kind]} · week of {fmtDate(s.item.item_date)}</div><h3 style={{ margin: '2px 0' }}>{s.item.title}</h3></div>
        {s.done ? <span className="badge green">{s.done.status === 'skipped' ? 'Skipped' : '✓ Done'} {fmtDate(s.done.done_on)}</span>
          : s.when === 'overdue' ? <span className="badge red">Not done yet</span> : s.when === 'this_week' ? <span className="badge orange">This week</span>
          : s.when === 'upcoming' ? <span className="badge">Coming up</span> : null}
      </div>
      {avg.length > 0 && (
        <table className="table small mt">
          <thead><tr><th>Product</th><th>Per tree</th><th>All blocks ({fmtNum(hectares, 2)} ha)</th></tr></thead>
          <tbody>{avg.map((a) => (
            <tr key={a.product}><td><b>{a.product}</b>{!compact && <div className="muted">{fmtNum(a.kgPerHa, a.kgPerHa < 10 ? 2 : 1)} kg/ha (average of {a.fields} fields)</div>}</td>
              <td><b>{a.gPerTree >= 1000 ? `${fmtNum(a.gPerTree / 1000, 2)} kg` : `${fmtNum(a.gPerTree, a.gPerTree < 10 ? 1 : 0)} g`}</b></td>
              <td>{qty(a.totalKg)}{a.totalKg >= 25 ? ` (${fmtNum(a.bags50, 1)} × 50 kg bags)` : ''}</td></tr>))}</tbody>
        </table>)}
      {s.item.details && <p className="small" style={{ margin: '6px 0' }}>{s.item.details}</p>}
      {s.item.field_codes.length < 3 && <p className="small muted" style={{ margin: 0 }}>Advisor lists this for: {s.item.field_codes.map((c) => ({ MAC816: 'Mac-816', A4: 'Mac-A4', A4MID: 'Mac-A4 Middel' } as Record<string, string>)[c] ?? c).join(', ')}</p>}
      {!s.done && !open && <div className="row mt">
        <button className="btn small" onClick={() => { setKg(Object.fromEntries(avg.map((a) => [a.product, a.totalKg]))); setOpen(true); }}>✓ Mark done</button>
        {isManager && <button className="btn small secondary" onClick={() => save('skipped')}>Skip</button>}
      </div>}
      {open && (
        <div className="mt">
          {avg.map((a) => (
            <label key={a.product} className="field"><span>{a.product} used (kg)</span>
              <input type="number" step="any" min={0} value={kg[a.product] ?? ''} onChange={(e) => setKg({ ...kg, [a.product]: Number(e.target.value) || 0 })} /></label>))}
          <div className="grid two">
            <label className="field"><span>Date</span><input type="date" value={date} max={saDate()} onChange={(e) => setDate(e.target.value)} /></label>
            <label className="field"><span>Done by</span><input value={by} onChange={(e) => setBy(e.target.value)} /></label>
          </div>
          <input className="mt" placeholder="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <div className="row mt"><button className="btn" onClick={() => save('done')}>Save</button><button className="btn secondary" onClick={() => setOpen(false)}>Cancel</button></div>
        </div>)}
    </div>
  );
}

/** Dashboard / Levy: this week's reminders (plus overdue and the next two weeks). */
export function ProgramReminders({ compact }: { compact?: boolean }) {
  const { items, done, reload } = useFarmProgram();
  if (!items || !items.length) return null;
  const r = reminders(items, done, saDate());
  const show = r.filter((x) => x.when === 'overdue' || x.when === 'this_week' || (x.when === 'upcoming' && !compact));
  const open = show.filter((x) => !x.done).length;
  if (!show.length) return null;
  return (
    <div className="mb" data-testid="program-reminders">
      <h3 style={{ marginBottom: 0 }}>🌱 Fertiliser & orchard tasks {open > 0 && <span className="badge orange">{open} to do</span>}</h3>
      <div className="small muted">From the Agriwiz program · same amount on all blocks (average of the fields)</div>
      {show.map((s) => <ProgramItemCard key={s.item.id} s={s} compact={compact} onSaved={reload} />)}
    </div>
  );
}

/** Management: the whole season's program. */
export function FertiliserPage() {
  const { items, done, reload } = useFarmProgram();
  const [filter, setFilter] = useState<'all' | 'fertiliser' | 'foliar' | 'task'>('all');
  const [earlier, setEarlier] = useState(false);
  if (items === undefined) return <div className="muted">Loading…</div>;
  if (!items.length) return <><h1>Fertiliser program</h1><div className="card">No program loaded yet. Run database update 7.</div></>;
  const from = addDays(saDate(), -35);
  const all = reminders(items, done, saDate()).filter((x) => filter === 'all' || x.item.kind === filter || (filter === 'fertiliser' && x.item.kind === 'soil'));
  const hidden = all.filter((x) => x.item.item_date < from).length;
  const r = earlier ? all : all.filter((x) => x.item.item_date >= from);
  const months = [...new Set(r.map((x) => x.item.item_date.slice(0, 7)))];
  return (
    <>
      <h1>Fertiliser program</h1>
      <div className="muted mb">{items[0].source} · FM360 gives the average of Mac-816, Mac-A4 Middel and Mac-A4 to all blocks</div>
      <div className="row mb">{(['all', 'fertiliser', 'foliar', 'task'] as const).map((f) => (
        <button key={f} className={'btn small ' + (filter === f ? '' : 'secondary')} onClick={() => setFilter(f)}>{f === 'all' ? 'Everything' : KIND_LABEL[f]}</button>))}</div>
      {hidden > 0 && <button className="btn small secondary" onClick={() => setEarlier(!earlier)}>{earlier ? 'Hide earlier weeks' : `Show ${hidden} earlier items`}</button>}
      {months.map((m) => (
        <div key={m}>
          <h2 className="mt">{new Date(m + '-01T12:00:00Z').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })}</h2>
          {r.filter((x) => x.item.item_date.startsWith(m)).map((s) => <ProgramItemCard key={s.item.id} s={s} onSaved={reload} />)}
        </div>))}
    </>
  );
}
