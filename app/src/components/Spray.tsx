// Crop protection: the advisor's spray program, tank-mix calculator and spray records.
// Used by management (Spray program page) and by Levy (Spraying screen, works offline).
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../App';
import type { SprayApplication, SprayProgram, SprayStep } from '../data/types';
import { blocksOn } from '../lib/calc';
import { addDays, fmtDate, fmtNum, saDate, uuid } from '../lib/format';
import { doseLabel, fmtQty, harvestFrom, mixFor, programStatus } from '../lib/spray';
import { cached, cacheGet, cacheSet, enqueue } from '../offline/outbox';

const LOCAL = 'local-sprays';

export function useSprayData() {
  const { api } = useApp();
  const [program, setProgram] = useState<SprayProgram | null | undefined>(undefined);
  const [apps, setApps] = useState<SprayApplication[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    (async () => {
      const today = saDate();
      const p = (await cached('spray-program', () => api.getSprayProgram())).value ?? null;
      const remote = (await cached('spray-apps', () => api.listSprayApplications(addDays(today, -400), today))).value ?? [];
      const local = (await cacheGet<SprayApplication[]>(LOCAL)) ?? [];
      setProgram(p); setApps([...local.filter((l) => !remote.some((r) => r.id === l.id)), ...remote]);
    })();
  }, [api, tick]);
  return { program, apps, reload: () => setTick((t) => t + 1) };
}

/** Choose blocks → area, water, tanks and product per tank; record the spray. */
export function SprayMix({ program, step, onSaved, compact }: { program: SprayProgram; step: SprayStep; onSaved: () => void; compact?: boolean }) {
  const { config, profile } = useApp();
  const today = saDate();
  const blocks = blocksOn(config.blocks, today);
  const [sel, setSel] = useState<string[]>(blocks.map((b) => b.block_code));
  const [tank, setTank] = useState<number>(config.settings.spray?.tank_litres ?? 1000);
  const [date, setDate] = useState(today);
  const [by, setBy] = useState(profile.full_name);
  const [wind, setWind] = useState('');
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const ha = Math.round(blocks.filter((b) => sel.includes(b.block_code)).reduce((t, b) => t + Number(b.hectares), 0) * 1000) / 1000;
  const mix = useMemo(() => mixFor(step, ha, program.water_l_per_ha, tank), [step, ha, program, tank]);
  const all = sel.length === blocks.length;

  const save = async () => {
    if (!sel.length) return setMsg('Choose the blocks that were sprayed.');
    const a: SprayApplication = { id: uuid(), step_id: step.id, applied_on: date, block_codes: sel, hectares: ha, water_litres: mix.water,
      products: mix.lines.map((l) => ({ trade_name: l.product.trade_name, quantity: l.total, unit: l.unit, phi_days: l.product.phi_days })),
      sprayed_by: by.trim() || null, wind: wind || null, notes: notes.trim() || null, photo_path: null };
    await enqueue({ kind: 'spray', payload: a });
    await cacheSet(LOCAL, [...((await cacheGet<SprayApplication[]>(LOCAL)) ?? []).filter((x) => x.applied_on >= addDays(today, -30)), a]);
    setMsg(null); onSaved();
  };

  return (
    <div data-testid="spray-mix">
      <div className="step">Blocks sprayed</div>
      <button className={'choice' + (all ? ' on' : '')} onClick={() => setSel(all ? [] : blocks.map((b) => b.block_code))}>{all ? '☑' : '☐'} ALL {blocks.length} BLOCKS ({fmtNum(blocks.reduce((t, b) => t + Number(b.hectares), 0), 2)} ha)</button>
      <div className="block-grid">
        {blocks.map((b) => { const on = sel.includes(b.block_code);
          return <button key={b.block_code} className={'block-chip' + (on ? ' on' : '')} onClick={() => setSel(on ? sel.filter((x) => x !== b.block_code) : [...sel, b.block_code])}>{b.block_code.replace(/^B0?/, '')}</button>; })}
      </div>
      <div className="row mt" style={{ alignItems: 'end' }}>
        <label className="field" style={{ flex: 1 }}><span>Tank size (L)</span><input type="number" min={100} step={100} value={tank} onChange={(e) => setTank(Math.max(0, Number(e.target.value) || 0))} /></label>
      </div>
      <div className="notice mt">
        <b>{fmtNum(ha, 2)} ha</b> × {fmtNum(program.water_l_per_ha)} L/ha = <b>{fmtNum(mix.water)} L water</b> →{' '}
        {mix.fullTanks} full tank{mix.fullTanks === 1 ? '' : 's'}{mix.lastTankLitres > 0 ? ` + ${fmtNum(mix.lastTankLitres)} L` : ''}
      </div>
      <table className="table small mt">
        <thead><tr><th>Product</th><th>Per {fmtNum(Math.min(tank, mix.water))} L tank</th><th>Total</th></tr></thead>
        <tbody>{mix.lines.map((l) => (
          <tr key={l.product.id}>
            <td><b>{l.product.trade_name}</b>{l.product.option_note && <span className="badge orange" style={{ marginLeft: 4 }}>{l.product.option_note}</span>}
              {!l.product.unit_confirmed && <span className="badge red" style={{ marginLeft: 4 }}>check dose</span>}
              {!compact && <div className="muted">{doseLabel(l.product)}</div>}</td>
            <td><b>{fmtQty(l.perTank, l.unit)}</b></td><td>{fmtQty(l.total, l.unit)}</td>
          </tr>))}</tbody>
      </table>
      {mix.lastTankLitres > 0 && <div className="small muted">Last tank ({fmtNum(mix.lastTankLitres)} L): use {Math.round((mix.lastTankLitres / tank) * 100)}% of the per-tank amounts.</div>}
      {!compact && <div className="small muted mt">Product cost: R {fmtNum(mix.costPerHa, 2)}/ha · R {fmtNum(mix.cost, 2)} for this area</div>}

      <div className="grid two mt">
        <label className="field"><span>Date sprayed</span><input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field"><span>Sprayed by</span><input value={by} onChange={(e) => setBy(e.target.value)} /></label>
        <label className="field"><span>Wind</span>
          <select value={wind} onChange={(e) => setWind(e.target.value)}>
            <option value="">—</option><option value="calm">Calm</option><option value="light">Light breeze</option><option value="moderate">Moderate</option><option value="strong">Strong (do not spray)</option>
          </select></label>
        <label className="field"><span>Notes</span><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="optional" /></label>
      </div>
      {msg && <div className="error mt">{msg}</div>}
      <button className={compact ? 'big-btn start' : 'btn mt'} onClick={save}>✓ Record spray done</button>
    </div>
  );
}

/** Management: whole program, status this season, records. */
export function SprayPage() {
  const { api, config, reloadConfig, profile } = useApp();
  const { program, apps, reload } = useSprayData();
  const [open, setOpen] = useState<number | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const today = saDate();
  if (program === undefined) return <div className="muted">Loading…</div>;
  if (!program) return <><h1>Spray program</h1><div className="card">No spray program loaded yet. Run database update 6 (see the deployment guide).</div></>;
  const st = programStatus(program, apps, today);
  const name = (id: number | null) => program.steps.find((s) => s.id === id)?.growth_stage ?? '—';
  const canEdit = profile.role === 'admin';

  return (
    <>
      <h1>Spray program</h1>
      <div className="muted mb">{program.name} · {program.season} · {fmtNum(program.water_l_per_ha)} L water per ha · {program.source}</div>
      {ok && <div className="ok">{ok}</div>}
      <div className="grid">
        <div className="kpi"><div className="label">Next spray</div><div className="value" style={{ fontSize: '1.2rem' }}>{st.next?.growth_stage ?? 'Program complete'}</div>
          {st.next?.planned_from && <div className="sub">planned from {fmtDate(st.next.planned_from)}</div>}</div>
        <div className="kpi"><div className="label">Sprays this season</div><div className="value">{st.steps.filter((s) => s.done.length).length} / {program.steps.length}</div><div className="sub">since 1 July</div></div>
        <div className="kpi"><div className="label">Harvest allowed from</div><div className="value" style={{ fontSize: '1.2rem' }}>{st.harvestFrom ? fmtDate(st.harvestFrom) : '—'}</div><div className="sub">longest withholding period of sprays done</div></div>
      </div>
      {st.unconfirmed.length > 0 && <div className="warn mt">Dose unit not clear in the spreadsheet for: <b>{st.unconfirmed.join(', ')}</b> (no price, so FM360 could not tell if the dose is per hectare or per 100 L). Shown as per hectare — please confirm with Martin.</div>}
      <p className="small muted">{program.notes}</p>

      {st.steps.map(({ step, done }, i) => {
        const m = mixFor(step, 1, program.water_l_per_ha, 1000);
        const isNext = st.next?.id === step.id;
        return (
          <div key={step.id} className="card mt" style={isNext ? { borderLeft: '6px solid var(--green)' } : undefined}>
            <div className="row between">
              <h3 style={{ margin: 0 }}>{i + 1}. {step.growth_stage} {isNext && <span className="badge green">next</span>}</h3>
              <div className="row">
                {done.length ? <span className="badge green">✓ Sprayed {fmtDate(done[0].applied_on)}</span> : <span className="badge">not yet this season</span>}
                <span className="small muted">R {fmtNum(m.costPerHa, 2)}/ha</span>
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="table small mt">
                <thead><tr><th>Product</th><th>Active ingredient</th><th>Group</th><th>Withholding</th><th>Target</th><th>Dose</th></tr></thead>
                <tbody>{step.products.map((p) => (
                  <tr key={p.id}><td><b>{p.trade_name}</b>{p.option_note && <div className="badge orange">{p.option_note}</div>}</td><td>{p.active_ingredient ?? '—'}</td>
                    <td>{p.moa_group ?? p.action ?? '—'}</td><td>{p.phi_days != null ? `${p.phi_days} days` : '—'}</td><td>{p.target}</td>
                    <td>{doseLabel(p)}{!p.unit_confirmed && <span className="badge red" style={{ marginLeft: 4 }}>check</span>}</td></tr>))}</tbody>
              </table>
            </div>
            <div className="row mt">
              {canEdit && <label className="small">Planned from <input type="date" value={step.planned_from ?? ''} style={{ width: 150 }}
                onChange={async (e) => { await api.saveSprayStep(step.id, { planned_from: e.target.value || null }); reload(); }} /></label>}
              <button className="btn small" onClick={() => setOpen(open === step.id ? null : step.id)}>{open === step.id ? 'Close' : '🧪 Mix & record'}</button>
            </div>
            {open === step.id && <div className="mt"><SprayMix program={program} step={step} onSaved={() => { setOpen(null); setOk(`${step.growth_stage} spray recorded.`); reload(); }} /></div>}
          </div>);
      })}

      <div className="card mt">
        <h3>Spray records</h3>
        {apps.length === 0 ? <div className="muted">No sprays recorded yet.</div> : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table small">
              <thead><tr><th>Date</th><th>Spray</th><th>Blocks</th><th>Area</th><th>Water</th><th>Products</th><th>Harvest from</th><th>By / wind</th></tr></thead>
              <tbody>{apps.map((a) => (
                <tr key={a.id}><td>{fmtDate(a.applied_on)}</td><td>{name(a.step_id)}</td>
                  <td>{a.block_codes.length === blocksOn(config.blocks, today).length ? 'All' : a.block_codes.map((c) => c.replace(/^B0?/, '')).join(', ')}</td>
                  <td>{fmtNum(a.hectares, 2)} ha</td><td>{fmtNum(a.water_litres)} L</td>
                  <td>{a.products.map((p) => `${p.trade_name} ${fmtQty(p.quantity, p.unit)}`).join(' · ')}</td>
                  <td>{harvestFrom(a) ? fmtDate(harvestFrom(a)!) : '—'}</td><td>{a.sprayed_by}{a.wind ? ` · ${a.wind}` : ''}</td></tr>))}</tbody>
            </table>
          </div>)}
      </div>
      {canEdit && <TankSetting onSaved={async () => { await reloadConfig(); }} current={config.settings.spray?.tank_litres ?? 1000} />}
    </>
  );
}

function TankSetting({ current, onSaved }: { current: number; onSaved: () => Promise<void> }) {
  const { api } = useApp();
  const [v, setV] = useState(current);
  return (
    <div className="card mt row">
      <label className="field" style={{ flex: 1 }}><span>Usual spray tank size (L)</span><input type="number" min={100} step={100} value={v} onChange={(e) => setV(Number(e.target.value) || 0)} /></label>
      <button className="btn" onClick={async () => { await api.saveSetting('spray', { tank_litres: v }); await onSaved(); }}>Save</button>
    </div>
  );
}

/** Levy: the next spray's mix per tank, and record it. */
export function SprayScreen({ onBack }: { onBack: () => void }) {
  const { program, apps, reload } = useSprayData();
  const [stepId, setStepId] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  if (program === undefined) return <div className="muted">Loading…</div>;
  if (!program) return <><button className="btn secondary small mb" onClick={onBack}>← Back</button><div className="card">No spray program yet. Ask management.</div></>;
  const st = programStatus(program, apps, saDate());
  const step = program.steps.find((s) => s.id === (stepId ?? st.next?.id)) ?? null;
  return (
    <>
      <button className="btn secondary small mb" onClick={onBack}>← Back</button>
      <h1>🧪 Spraying</h1>
      {saved && <div className="ok">✓ Spray recorded. Thank you.</div>}
      <div className="card">
        <div className="step">Which spray?</div>
        <select value={step?.id ?? ''} onChange={(e) => setStepId(Number(e.target.value))}>
          {program.steps.map((s, i) => <option key={s.id} value={s.id}>{i + 1}. {s.growth_stage}{s.id === st.next?.id ? ' (next)' : ''}{st.steps.find((x) => x.step.id === s.id)?.done.length ? ' ✓' : ''}</option>)}
        </select>
      </div>
      {step && <div className="card"><SprayMix compact program={program} step={step} onSaved={() => { setSaved(true); reload(); window.scrollTo(0, 0); }} /></div>}
    </>
  );
}
