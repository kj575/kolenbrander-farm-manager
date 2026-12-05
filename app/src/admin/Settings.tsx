import { useState } from 'react';
import { useApp } from '../App';
import type { Block, FarmRole, Meter, MeterKind } from '../data/types';
import { blocksOn, targetOn } from '../lib/calc';
import { addDays, fmtDate, fmtDateTime, fmtNum, saDate, uuid, weekStart } from '../lib/format';
import { Photo, useAsync } from '../components/common';
import { ConnectionCheckCard, NotificationsCard } from '../components/Notifications';
import { DEFAULT_RULES, FEEL_LABELS } from '../lib/irrigationPlan';
import type { IrrigationRules } from '../data/types';

export function SettingsPage() {
  const { api, config, reloadConfig, profile } = useApp();
  const today = saDate();
  const ro = profile.role !== 'admin';
  const [farm, setFarm] = useState(config.farm);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const current = blocksOn(config.blocks, today);
  const t = targetOn(config.targets, today);
  const [tgt, setTgt] = useState({ effective_from: today, litres_per_tree: String(t?.litres_per_tree ?? 40), green_min_pct: String(t?.green_min_pct ?? 90), green_max_pct: String(t?.green_max_pct ?? 115), orange_min_pct: String(t?.orange_min_pct ?? 70), red_above_pct: String(t?.red_above_pct ?? 130), daily_limit_litres: String(t?.daily_limit_litres ?? ''), notes: '' });
  const alerts = config.settings.alerts ?? {};
  const [al, setAl] = useState(alerts);
  const defaults = config.settings.irrigation_defaults ?? { blocks_simultaneous: 2, minutes_per_block: 30 };
  const [def, setDef] = useState(defaults);
  const run = async (fn: () => Promise<void>, msg: string) => { setErr(null); setOk(null); try { await fn(); await reloadConfig(); setOk(msg); } catch (e: any) { setErr(e.message); } };
  const trees = current.reduce((s, b) => s + b.trees, 0);
  const ha = current.reduce((s, b) => s + Number(b.hectares), 0);

  return (
    <>
      <h1>Farm settings</h1>
      {ok && <div className="ok">{ok}</div>}{err && <div className="error">{err}</div>}
      <div className="card">
        <h3>Farm</h3>
        <div className="grid two">
          {(['name', 'location', 'tree_spacing', 'irrigation_system'] as const).map((k) => <label key={k} className="field"><span>{k.replace('_', ' ')}</span><input disabled={ro} value={(farm[k] as string) ?? ''} onChange={(e) => setFarm({ ...farm, [k]: e.target.value })} /></label>)}
          <label className="field"><span>Crop</span><input disabled value={farm.crop ?? ''} /></label>
          <label className="field"><span>Year planted</span><input disabled={ro} type="number" value={farm.year_planted ?? ''} onChange={(e) => setFarm({ ...farm, year_planted: Number(e.target.value) })} /></label>
        </div>
        <h3 className="mt">Registered employer details (payslips & statutory reports)</h3>
        <div className="grid two">
          {(['employer_name', 'employer_address', 'paye_reference', 'uif_reference', 'sdl_reference'] as const).map((k) => <label key={k} className="field"><span>{k.replace(/_/g, ' ')}</span><input disabled={ro} value={(farm[k] as string) ?? ''} onChange={(e) => setFarm({ ...farm, [k]: e.target.value })} /></label>)}
        </div>
        {!ro && <button className="btn" onClick={() => run(() => api.saveFarm(farm), 'Farm saved')}>Save farm</button>}
      </div>
      <PayrollPrivacyCard ro={ro} onSaved={(m) => run(async () => {}, m)} />
      <NotificationsCard />
      <ConnectionCheckCard />
      <IrrigationProgramCard ro={ro} />
      <LocationsCard ro={ro} />
      <ActivitiesCard ro={ro} />
      <StatutoryCard />
      <RegisterFarmCard />

      <div className="card">
        <h3>Blocks</h3>
        <p className="small muted">Current totals: <b>{fmtNum(trees)} trees</b>, <b>{fmtNum(ha, 2)} ha</b>, {current.length} blocks. {config.varieties.map((v) => `${v.name}: ${fmtNum(current.filter((b) => b.variety_id === v.id).reduce((s, b) => s + Number(b.hectares), 0), 2)} ha`).join(' · ')}.
          Changing trees or hectares creates a new version from a chosen date, so past days keep the figures that applied then.</p>
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Code</th><th>Name</th><th>Variety</th><th className="num">Hectares</th><th className="num">Trees</th><th>Since</th><th></th></tr></thead>
          <tbody>{current.map((b) => <BlockRow key={b.id} b={b} ro={ro} onSaved={() => run(async () => {}, 'Block saved')} />)}</tbody>
        </table></div>
        {!ro && <AddBlock onSaved={() => run(async () => {}, 'Block added')} next={current.length + 1} />}
        {current.some((b) => b.design_flow_lph) && <>
          <h3 className="mt">Irrigation layout</h3>
          <p className="small muted">From the irrigation design. FM360 uses the total design flow (litres per tree per hour) to turn the program's litres per tree into one time for all blocks.</p>
          <div className="table-wrap"><table className="data small">
            <thead><tr><th>Block</th><th>Shift</th><th>Program field</th><th className="num">Design flow</th><th className="num">Per tree</th><th className="num">Pressure</th></tr></thead>
            <tbody>{[...current].sort((a, b) => (a.shift_no ?? 99) - (b.shift_no ?? 99) || a.block_code.localeCompare(b.block_code)).map((b) => (
              <tr key={b.id}><td>{b.block_code}</td><td>{b.shift_no ?? '—'}</td><td>{b.field_code ?? '—'}</td><td className="num">{b.design_flow_lph ? `${fmtNum(b.design_flow_lph)} L/h` : '—'}</td>
                <td className="num">{b.design_flow_lph && b.trees ? `${fmtNum(b.design_flow_lph / b.trees, 1)} L/h` : '—'}</td><td className="num">{b.design_pressure_m ? `${b.design_pressure_m} m` : '—'}</td></tr>))}</tbody>
          </table></div>
        </>}
        <details className="mt"><summary className="small">Block history (all versions)</summary>
          <table className="data small"><tbody>{[...config.blocks].sort((a, b) => a.block_code.localeCompare(b.block_code) || a.effective_from.localeCompare(b.effective_from)).map((b) => <tr key={b.id}><td>{b.block_code}</td><td>{fmtDate(b.effective_from)} – {b.effective_to ? fmtDate(b.effective_to) : 'current'}</td><td className="num">{b.hectares} ha</td><td className="num">{b.trees} trees</td></tr>)}</tbody></table></details>
      </div>

      <div className="card">
        <h3>Irrigation target & traffic-light thresholds</h3>
        <p className="small muted">Current: <b>{t?.litres_per_tree} L/tree/day</b> = {fmtNum((t?.litres_per_tree ?? 0) * trees)} L for {fmtNum(trees)} trees, since {fmtDate(t?.effective_from)}. A new target applies from its start date only; historical performance never changes.</p>
        {!ro && <>
          <div className="grid">
            <label className="field"><span>Applies from</span><input type="date" value={tgt.effective_from} onChange={(e) => setTgt({ ...tgt, effective_from: e.target.value })} /></label>
            <label className="field"><span>Litres per tree per day</span><input value={tgt.litres_per_tree} onChange={(e) => setTgt({ ...tgt, litres_per_tree: e.target.value })} /></label>
            <label className="field"><span>Green from % of target</span><input value={tgt.green_min_pct} onChange={(e) => setTgt({ ...tgt, green_min_pct: e.target.value })} /></label>
            <label className="field"><span>Green up to %</span><input value={tgt.green_max_pct} onChange={(e) => setTgt({ ...tgt, green_max_pct: e.target.value })} /></label>
            <label className="field"><span>Red below %</span><input value={tgt.orange_min_pct} onChange={(e) => setTgt({ ...tgt, orange_min_pct: e.target.value })} /></label>
            <label className="field"><span>Red above %</span><input value={tgt.red_above_pct} onChange={(e) => setTgt({ ...tgt, red_above_pct: e.target.value })} /></label>
            <label className="field"><span>Daily limit (litres, optional)</span><input value={tgt.daily_limit_litres} onChange={(e) => setTgt({ ...tgt, daily_limit_litres: e.target.value })} /></label>
          </div>
          <button className="btn" onClick={() => run(() => api.addTarget({ effective_from: tgt.effective_from, litres_per_tree: Number(tgt.litres_per_tree), green_min_pct: Number(tgt.green_min_pct), green_max_pct: Number(tgt.green_max_pct), orange_min_pct: Number(tgt.orange_min_pct), red_above_pct: Number(tgt.red_above_pct), daily_limit_litres: tgt.daily_limit_litres ? Number(tgt.daily_limit_litres) : null, notes: tgt.notes || null }), 'New target saved')}>Add target from this date</button>
        </>}
        <table className="data small mt"><thead><tr><th>From</th><th className="num">L/tree</th><th className="num">Green</th><th className="num">Red below / above</th></tr></thead>
          <tbody>{[...config.targets].reverse().map((x) => <tr key={x.id}><td>{fmtDate(x.effective_from)}</td><td className="num">{x.litres_per_tree}</td><td className="num">{x.green_min_pct}–{x.green_max_pct}%</td><td className="num">{x.orange_min_pct}% / {x.red_above_pct}%</td></tr>)}</tbody></table>
      </div>

      <MetersCard ro={ro} onSaved={() => run(async () => {}, 'Meter saved')} />

      <div className="card">
        <h3>Operator defaults</h3>
        <div className="row"><label>Minutes per block <input type="number" disabled={ro} value={def.minutes_per_block} onChange={(e) => setDef({ ...def, minutes_per_block: Number(e.target.value) })} style={{ width: 90 }} /></label>
          <label>Blocks at the same time <input type="number" disabled={ro} value={def.blocks_simultaneous} onChange={(e) => setDef({ ...def, blocks_simultaneous: Number(e.target.value) })} style={{ width: 90 }} /></label>
          {!ro && <button className="btn" onClick={() => run(() => api.saveSetting('irrigation_defaults', def), 'Defaults saved')}>Save</button>}</div>
      </div>

      <div className="card">
        <h3>Alerts & notifications</h3>
        <div className="grid two">
          {Object.entries({ missing_report: 'Scheduled report not submitted', opening_mismatch: 'Opening ≠ previous closing', unusual_consumption: 'Unusually high/low consumption or limit exceeded', instruction_incomplete: 'Instruction not received/completed', missing_photo: 'Meter photo missing', open_problem: 'Leak or equipment problem reported', unsynced: 'Phone records not synchronised / rejected' }).map(([k, label]) => (
            <label key={k} className="small"><input type="checkbox" disabled={ro} checked={al.enabled?.[k] ?? true} onChange={(e) => setAl({ ...al, enabled: { ...al.enabled, [k]: e.target.checked } })} /> {label}</label>))}
        </div>
        <div className="row mt">
          <label className="small">Report due by (hour) <input type="number" disabled={ro} value={al.report_cutoff_hour ?? 18} onChange={(e) => setAl({ ...al, report_cutoff_hour: Number(e.target.value) })} style={{ width: 80 }} /></label>
          <label className="small">Reading mismatch tolerance m³ <input type="number" disabled={ro} value={al.opening_tolerance_m3 ?? 0.5} onChange={(e) => setAl({ ...al, opening_tolerance_m3: Number(e.target.value) })} style={{ width: 80 }} /></label>
          <label className="small">Unsynced after (hours) <input type="number" disabled={ro} value={al.unsynced_hours ?? 6} onChange={(e) => setAl({ ...al, unsynced_hours: Number(e.target.value) })} style={{ width: 80 }} /></label>
        </div>
        <h3 className="mt">Email notifications</h3>
        <div className="row">
          <label className="small"><input type="checkbox" disabled={ro} checked={!!al.email?.enabled} onChange={(e) => setAl({ ...al, email: { ...al.email, enabled: e.target.checked } })} /> Send email</label>
          <label className="small">To <input disabled={ro} value={(al.email?.recipients ?? []).join(', ')} onChange={(e) => setAl({ ...al, email: { ...al.email, recipients: e.target.value.split(',').map((s: string) => s.trim()).filter(Boolean) } })} style={{ width: 260 }} /></label>
          <label className="small">Minimum level <select disabled={ro} value={al.email?.min_severity ?? 'red'} onChange={(e) => setAl({ ...al, email: { ...al.email, min_severity: e.target.value } })} style={{ width: 130 }}><option value="red">Red only</option><option value="orange">Orange and red</option></select></label>
          <label className="small">Quiet hours <input type="number" disabled={ro} value={al.email?.quiet_start_hour ?? 20} onChange={(e) => setAl({ ...al, email: { ...al.email, quiet_start_hour: Number(e.target.value) } })} style={{ width: 64 }} />–<input type="number" disabled={ro} value={al.email?.quiet_end_hour ?? 6} onChange={(e) => setAl({ ...al, email: { ...al.email, quiet_end_hour: Number(e.target.value) } })} style={{ width: 64 }} /></label>
        </div>
        <p className="small muted">Emails are sent by the scheduled “daily-alerts” function (see docs/DEPLOYMENT.md). Each alert is emailed once.</p>
        {!ro && <button className="btn" onClick={() => run(() => api.saveSetting('alerts', al), 'Alert settings saved')}>Save alert settings</button>}
      </div>
    </>
  );
}

function BlockRow({ b, ro, onSaved }: { b: Block; ro: boolean; onSaved: () => void }) {
  const { api, config } = useApp();
  const [edit, setEdit] = useState(false);
  const [v, setV] = useState({ name: b.name, variety_id: b.variety_id, hectares: String(b.hectares), trees: String(b.trees), from: saDate() });
  if (!edit) return <tr><td>{b.block_code}</td><td>{b.name}</td><td>{config.varieties.find((x) => x.id === b.variety_id)?.name}</td><td className="num">{fmtNum(Number(b.hectares), 3)}</td><td className="num">{fmtNum(b.trees)}</td><td>{fmtDate(b.effective_from)}</td><td>{!ro && <button className="btn ghost small" onClick={() => setEdit(true)}>Edit</button>}</td></tr>;
  const sizeChanged = Number(v.hectares) !== Number(b.hectares) || Number(v.trees) !== b.trees;
  return (
    <tr><td>{b.block_code}</td><td><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></td>
      <td><select value={v.variety_id ?? ''} onChange={(e) => setV({ ...v, variety_id: Number(e.target.value) })}>{config.varieties.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></td>
      <td><input value={v.hectares} onChange={(e) => setV({ ...v, hectares: e.target.value })} style={{ width: 90 }} /></td><td><input value={v.trees} onChange={(e) => setV({ ...v, trees: e.target.value })} style={{ width: 90 }} /></td>
      <td>{sizeChanged && <><span className="small">New size from</span><input type="date" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} /></>}</td>
      <td><button className="btn small" onClick={async () => {
        if (sizeChanged) {
          if (v.from <= b.effective_from) return alert('The new size must start after ' + fmtDate(b.effective_from));
          await api.saveBlockVersion({ block_code: b.block_code, name: v.name, variety_id: v.variety_id, hectares: Number(v.hectares), trees: Number(v.trees), sort_order: b.sort_order, effective_from: v.from, notes: b.notes ?? null,
            field_code: b.field_code ?? null, design_flow_lph: b.design_flow_lph ?? null, design_pressure_m: b.design_pressure_m ?? null, laterals: b.laterals ?? null, shift_no: b.shift_no ?? null }, addDays(v.from, -1));
        } else await api.saveBlockVersion({ ...b, name: v.name, variety_id: v.variety_id }, null);
        setEdit(false); onSaved();
      }}>Save</button></td></tr>
  );
}

function AddBlock({ next, onSaved }: { next: number; onSaved: () => void }) {
  const { api, config } = useApp();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ code: `B${String(next).padStart(2, '0')}`, name: `Block ${next}`, variety_id: config.varieties[0]?.id ?? null, hectares: '', trees: '', from: saDate() });
  if (!open) return <button className="btn secondary small mt" onClick={() => setOpen(true)}>+ Add block</button>;
  return (
    <div className="row mt"><input value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} style={{ width: 80 }} /><input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} style={{ width: 140 }} />
      <select value={v.variety_id ?? ''} onChange={(e) => setV({ ...v, variety_id: Number(e.target.value) })} style={{ width: 100 }}>{config.varieties.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      <input placeholder="ha" value={v.hectares} onChange={(e) => setV({ ...v, hectares: e.target.value })} style={{ width: 80 }} /><input placeholder="trees" value={v.trees} onChange={(e) => setV({ ...v, trees: e.target.value })} style={{ width: 80 }} />
      <input type="date" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} style={{ width: 160 }} />
      <button className="btn small" onClick={async () => { await api.saveBlockVersion({ block_code: v.code, name: v.name, variety_id: v.variety_id, hectares: Number(v.hectares), trees: Number(v.trees), sort_order: next, effective_from: v.from, notes: null }, null); setOpen(false); onSaved(); }}>Add</button></div>
  );
}

const KIND_LABEL: Record<MeterKind, string> = { orchard_irrigation: 'Orchard irrigation (water applied to trees)', river_abstraction: 'River water pumped', borehole: 'Borehole water pumped', dam_transfer: 'Transfer between dams', other_supply: 'Other supply' };

function MetersCard({ ro, onSaved }: { ro: boolean; onSaved: () => void }) {
  const { api, config } = useApp();
  const [m, setM] = useState<Partial<Meter> | null>(null);
  const [replace, setReplace] = useState<Meter | null>(null);
  const [r, setR] = useState({ date: saDate(), finalOld: '', startNew: '0', name: 'Replacement orchard meter', serial: '' });
  return (
    <div className="card">
      <h3>Water meters</h3>
      <p className="small muted">The orchard irrigation meter measures water applied to the trees. Supply meters (river, borehole, dam transfers) are recorded separately and never added to irrigation totals. A replaced meter keeps its history; consumption is never calculated across two meters.</p>
      <table className="data"><thead><tr><th>Meter</th><th>Type</th><th>Installed</th><th>Removed</th><th></th></tr></thead>
        <tbody>{config.meters.map((x) => <tr key={x.id}><td>{x.name} {x.is_primary && <span className="badge green">primary</span>}<div className="small muted">{x.serial_number}</div></td><td className="small">{KIND_LABEL[x.kind]}</td><td>{fmtDate(x.installed_on)}</td><td>{x.removed_on ? fmtDate(x.removed_on) : '—'}</td>
          <td>{!ro && !x.removed_on && x.kind === 'orchard_irrigation' && <button className="btn ghost small" onClick={() => setReplace(x)}>Replace meter</button>}</td></tr>)}</tbody></table>
      {!ro && !m && <button className="btn secondary small mt" onClick={() => setM({ kind: 'river_abstraction', installed_on: saDate(), name: '' })}>+ Add supply meter</button>}
      {m && <div className="row mt"><input placeholder="Name" value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} style={{ width: 200 }} />
        <select value={m.kind} onChange={(e) => setM({ ...m, kind: e.target.value as MeterKind })} style={{ width: 240 }}>{(Object.keys(KIND_LABEL) as MeterKind[]).filter((k) => k !== 'orchard_irrigation').map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
        <input type="date" value={m.installed_on} onChange={(e) => setM({ ...m, installed_on: e.target.value })} style={{ width: 160 }} />
        <button className="btn small" onClick={async () => { await api.saveMeter({ ...(m as any), unit: 'm3', initial_reading: 0, is_primary: false }); setM(null); onSaved(); }}>Save</button></div>}
      {replace && (
        <div className="card mt" style={{ borderColor: 'var(--orange)' }}>
          <h3>Replace {replace.name}</h3>
          <div className="row"><label className="small">Date of replacement<br /><input type="date" value={r.date} onChange={(e) => setR({ ...r, date: e.target.value })} /></label>
            <label className="small">New meter name<br /><input value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} /></label>
            <label className="small">Serial<br /><input value={r.serial} onChange={(e) => setR({ ...r, serial: e.target.value })} /></label>
            <label className="small">New meter starting reading<br /><input value={r.startNew} onChange={(e) => setR({ ...r, startNew: e.target.value })} /></label></div>
          <div className="row mt"><button className="btn" onClick={async () => {
            await api.saveMeter({ id: replace.id, name: replace.name, kind: replace.kind, installed_on: replace.installed_on, removed_on: addDays(r.date, -1) >= replace.installed_on ? addDays(r.date, -1) : r.date, is_primary: false });
            await api.saveMeter({ name: r.name, kind: 'orchard_irrigation', installed_on: r.date, initial_reading: Number(r.startNew), serial_number: r.serial || null, is_primary: true, replaces_meter_id: replace.id, unit: 'm3' } as any);
            setReplace(null); onSaved();
          }}>Confirm replacement</button><button className="btn secondary" onClick={() => setReplace(null)}>Cancel</button></div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
export function UsersPage() {
  const { api, membership } = useApp();
  const members = useAsync(() => api.listMembers(), [api]);
  const [n, setN] = useState({ email: '', password: '', full_name: '', role: 'supervisor' as FarmRole, pay: false });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const isOwner = membership.role === 'owner';
  if (!['owner', 'manager'].includes(membership.role)) return <div className="card">Only the farm owner or manager can manage access.</div>;
  const ROLE: Record<FarmRole, string> = { owner: 'Owner (everything)', manager: 'Manager', supervisor: 'Supervisor (field capture, e.g. Levy)', viewer: 'Viewer (read-only)' };
  const change = async (userId: string, ch: any) => { setErr(null); try { await api.updateMember(userId, ch); members.reload(); } catch (e: any) { setErr(e.message); } };
  return (
    <>
      <h1>Team & access — {membership.farm.name}</h1>
      <p className="small muted">Access is per farm: a person can have a different role on each farm they work on. Pay access (wages, salaries, bank and ID details) is granted separately and only by the owner.</p>
      {err && <div className="error">{err}</div>}
      <div className="card"><div className="table-wrap"><table className="data">
        <thead><tr><th>Name</th><th>Role on this farm</th><th>Pay access</th><th>Status</th><th></th></tr></thead>
        <tbody>{(members.data ?? []).map((m) => <tr key={m.user_id}><td>{m.full_name ?? m.user_id.slice(0, 8)}</td>
          <td><select value={m.role} disabled={!isOwner && m.role === 'owner'} onChange={(e) => change(m.user_id, { role: e.target.value })} style={{ width: 260 }}>{(Object.keys(ROLE) as FarmRole[]).filter((r) => isOwner || r !== 'owner').map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></td>
          <td><input type="checkbox" disabled={!isOwner || m.role === 'owner'} checked={m.can_view_pay || m.role === 'owner'} onChange={(e) => change(m.user_id, { can_view_pay: e.target.checked })} /></td>
          <td>{m.active ? <span className="badge green">active</span> : <span className="badge orange">inactive</span>}</td>
          <td><button className="btn ghost small" onClick={() => change(m.user_id, { active: !m.active })}>{m.active ? 'Remove access' : 'Restore access'}</button></td></tr>)}</tbody>
      </table></div></div>
      <div className="card"><h3>Add a person to this farm</h3>
        <div className="grid two">
          <label className="field"><span>Full name</span><input value={n.full_name} onChange={(e) => setN({ ...n, full_name: e.target.value })} /></label>
          <label className="field"><span>Email (login name)</span><input value={n.email} onChange={(e) => setN({ ...n, email: e.target.value })} placeholder="levy@yourfarm.co.za" /></label>
          <label className="field"><span>Password for a new login (min 8) — not needed if they already use FM360</span><input value={n.password} onChange={(e) => setN({ ...n, password: e.target.value })} /></label>
          <label className="field"><span>Role</span><select value={n.role} onChange={(e) => setN({ ...n, role: e.target.value as FarmRole })}>{(Object.keys(ROLE) as FarmRole[]).filter((r) => isOwner || r !== 'owner').map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></label>
        </div>
        {isOwner && <label className="small"><input type="checkbox" checked={n.pay} onChange={(e) => setN({ ...n, pay: e.target.checked })} /> Allow access to confidential pay information</label>}
        {err && <div className="error">{err}</div>}{msg && <div className="ok">{msg}</div>}
        <div className="mt"><button className="btn" onClick={async () => { setErr(null); setMsg(null); try { await api.createUser(n.email.trim(), n.password, n.full_name.trim(), n.role, n.pay); setMsg(`${n.full_name} now has ${n.role} access to ${membership.farm.name}.`); setN({ email: '', password: '', full_name: '', role: 'supervisor', pay: false }); members.reload(); } catch (e: any) { setErr(e.message); } }}>Add person</button></div>
      </div>
      <SyncDevices />
    </>
  );
}

function PayrollPrivacyCard({ ro, onSaved }: { ro: boolean; onSaved: (m: string) => void }) {
  const { api, config } = useApp();
  const [p, setP] = useState(config.settings.payroll ?? {});
  const [pr, setPr] = useState(config.settings.privacy ?? {});
  return (
    <div className="card">
      <h3>Payroll & attendance rules</h3>
      <div className="grid">
        <label className="field"><span>SDL liable</span><select disabled={ro} value={p.sdl_liable ?? 'auto'} onChange={(e) => setP({ ...p, sdl_liable: e.target.value })}><option value="auto">Automatic (above R500,000 annual payroll)</option><option value="yes">Yes — registered for SDL</option><option value="no">No — exempt</option></select></label>
        <label className="field"><span>Flag clock-in before</span><input type="time" disabled={ro} value={p.unusual_clock_in_before ?? '05:00'} onChange={(e) => setP({ ...p, unusual_clock_in_before: e.target.value })} /></label>
        <label className="field"><span>Flag clock-out after</span><input type="time" disabled={ro} value={p.unusual_clock_out_after ?? '20:00'} onChange={(e) => setP({ ...p, unusual_clock_out_after: e.target.value })} /></label>
        <label className="field"><span>Flag shifts longer than (hours)</span><input type="number" disabled={ro} value={p.max_shift_hours ?? 14} onChange={(e) => setP({ ...p, max_shift_hours: Number(e.target.value) })} /></label>
      </div>
      {!ro && <button className="btn" onClick={async () => { await api.saveSetting('payroll', p); onSaved('Payroll rules saved'); }}>Save payroll rules</button>}
      <h3 className="mt">Privacy (POPIA)</h3>
      <div className="grid two">
        <label className="field"><span>Delete attendance photos after (days)</span><input type="number" disabled={ro} value={pr.attendance_photo_retention_days ?? 1095} onChange={(e) => setPr({ ...pr, attendance_photo_retention_days: Number(e.target.value) })} /></label>
        <label className="field"><span>Capture GPS location with attendance</span><select disabled={ro} value={pr.location_capture ? 'yes' : 'no'} onChange={(e) => setPr({ ...pr, location_capture: e.target.value === 'yes' })}><option value="no">No (default)</option><option value="yes">Yes — only if justified and employees are informed</option></select></label>
      </div>
      <label className="field"><span>Privacy notice shown to employees</span><textarea disabled={ro} value={pr.privacy_notice ?? ''} onChange={(e) => setPr({ ...pr, privacy_notice: e.target.value })} /></label>
      <p className="small muted">Default retention is 3 years (BCEA s31 requires time records to be kept for 3 years). Photos are deleted automatically by the scheduled purge job; the attendance record itself is kept.</p>
      {!ro && <button className="btn" onClick={async () => { await api.saveSetting('privacy', pr); onSaved('Privacy settings saved'); }}>Save privacy settings</button>}
    </div>
  );
}

const CC_LABEL: Record<string, string> = { farm: 'Farm (production cost)', household: 'Household (private)', other_business: 'Other business' };
const RULE_LABELS: [keyof IrrigationRules, string][] = [
  ['skip_rain_mm_48h', 'Skip irrigation after this much rain in 2 days (mm)'], ['reduce_rain_mm_48h', 'Reduce irrigation after this much rain in 2 days (mm)'],
  ['reduce_factor', 'Reduced amount (0.5 = half)'], ['auger_moist', 'Root zone MOIST → share of program'], ['auger_wet', 'Root zone WET → share of program'],
  ['auger_valid_days', 'An auger check counts for (days)'], ['emitter_lph', 'Dripper / emitter flow (L per hour)'], ['tree_area_m2', 'Area per tree (m², for rain → litres)'],
];

/** The advisor's irrigation program, the decision rules, and recent auger checks. */
function IrrigationProgramCard({ ro }: { ro: boolean }) {
  const { api, config, reloadConfig } = useApp();
  const today = saDate(); const mon = weekStart(today);
  const data = useAsync(async () => {
    const [fields, weeks, augers, decisions] = await Promise.all([api.listFields(), api.listProgram(addDays(mon, -7), addDays(mon, 7 * 8)), api.listAugerChecks(addDays(today, -14), today), api.listDecisions(addDays(today, -14), today)]);
    return { fields, weeks, augers, decisions };
  }, [api]);
  const [rules, setRules] = useState<IrrigationRules>({ ...DEFAULT_RULES, ...(config.settings.irrigation_rules ?? {}) });
  const [msg, setMsg] = useState<string | null>(null);
  if (!data.data || !data.data.fields.length) return null;
  const { fields, weeks, augers, decisions } = data.data;
  const starts = [...new Set(weeks.map((w) => w.week_start))].sort();
  const name = (c: string | null) => fields.find((f) => f.code === c)?.name ?? 'Whole orchard';
  return (
    <div className="card mt">
      <h3>Irrigation program (advisor)</h3>
      <p className="small muted">FM360 works out the daily water from this program, the rain gauge and Levy’s auger check. You approve it with one tap on the dashboard; Levy then sees it as his instruction.
        Source: {weeks[0]?.source ?? '—'}. All blocks get the same time: the tree-weighted average of the fields, turned into minutes with the design flow of the irrigation system.</p>
      <div style={{ overflowX: 'auto' }}>
        <table className="table small">
          <thead><tr><th>Week of</th>{fields.map((f) => <th key={f.code}>{f.name}<div className="muted">{f.trees} trees · {fmtNum(f.hectares, 2)} ha</div></th>)}</tr></thead>
          <tbody>{starts.map((st) => (
            <tr key={st} style={st === mon ? { background: 'var(--green-100)' } : undefined}>
              <td>{fmtDate(st)}{st === mon && ' (this week)'}</td>
              {fields.map((f) => { const w = weeks.find((x) => x.week_start === st && x.field_code === f.code);
                return <td key={f.code}>{w ? <>{w.minutes_excl_rain} min · {w.litres_excl_rain} L/day{w.times_per_week < 7 ? ` · ${w.times_per_week}×/wk` : ''}</> : '—'}</td>; })}
            </tr>))}</tbody>
        </table>
      </div>

      <h3 className="mt">Decision rules</h3>
      <div className="grid two">
        {RULE_LABELS.map(([k, label]) => (
          <label key={k} className="field"><span>{label}</span>
            <input disabled={ro} type="number" step="any" value={rules[k]} onChange={(e) => setRules({ ...rules, [k]: Number(e.target.value) })} /></label>))}
      </div>
      {!ro && <button className="btn mt" onClick={async () => { await api.saveSetting('irrigation_rules', rules); await reloadConfig(); setMsg('Rules saved.'); }}>Save rules</button>}
      {msg && <span className="ok" style={{ marginLeft: 8 }}>{msg}</span>}

      <h3 className="mt">Soil checks (last 14 days)</h3>
      {augers.length === 0 ? <div className="muted">No auger checks yet.</div> : (
        <table className="table small"><thead><tr><th>When</th><th>Field</th><th>0–20</th><th>20–40</th><th>40–60</th><th>Photo</th><th>Notes</th></tr></thead>
          <tbody>{augers.map((a) => (
            <tr key={a.id}><td>{fmtDateTime(a.checked_at)}</td><td>{name(a.field_code)}</td>
              {(['depth_0_20', 'depth_20_40', 'depth_40_60'] as const).map((k) => <td key={k}>{a[k] ? FEEL_LABELS[a[k]!].label : '—'}</td>)}
              <td><Photo path={a.photo_path} />{a.video_path && <VideoLink path={a.video_path} />}</td><td>{a.notes}</td></tr>))}</tbody></table>
      )}
      <h3 className="mt">Approvals (last 14 days)</h3>
      {decisions.length === 0 ? <div className="muted">None yet.</div> : (
        <table className="table small"><thead><tr><th>Day</th><th>Decision</th><th>Minutes per block</th><th>L/tree</th><th>Note</th></tr></thead>
          <tbody>{decisions.map((d) => <tr key={d.id}><td>{fmtDate(d.decision_date)}</td><td>{d.status}</td><td>{d.final?.minutes_per_block ?? '—'}</td><td>{d.final?.litres_per_tree ?? '—'}</td><td>{d.note}</td></tr>)}</tbody></table>
      )}
    </div>
  );
}

function VideoLink({ path }: { path: string }) {
  const { api } = useApp();
  return <button className="btn small secondary" onClick={async () => { const u = await api.photoUrl(path); if (u) window.open(u, '_blank'); }}>🎥 Video</button>;
}

function LocationsCard({ ro }: { ro: boolean }) {
  const { api } = useApp();
  const locs = useAsync(() => api.listLocations(), [api]);
  const [n, setN] = useState({ name: '', kind: 'other', cost_centre: 'farm' });
  const [err, setErr] = useState<string | null>(null);
  const save = async (l: any) => { setErr(null); try { await api.saveLocation(l); locs.reload(); } catch (e: any) { setErr(e.message); } };
  return (
    <div className="card"><h3>Work places</h3>
      <p className="small muted">Where employees work. The cost type keeps labour at your house or another business out of the farm's production cost.</p>
      <table className="data"><thead><tr><th>Place</th><th>Type</th><th>Cost</th><th></th></tr></thead>
        <tbody>{(locs.data ?? []).map((l) => <tr key={l.id} style={{ opacity: l.active ? 1 : 0.5 }}><td>{l.name}</td><td>{l.kind}</td>
          <td>{ro ? CC_LABEL[l.cost_centre] : <select value={l.cost_centre} onChange={(e) => save({ id: l.id, name: l.name, cost_centre: e.target.value })} style={{ width: 200 }}>{Object.entries(CC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}</td>
          <td>{!ro && <button className="btn ghost small" onClick={() => save({ id: l.id, name: l.name, active: !l.active })}>{l.active ? 'Hide' : 'Show'}</button>}</td></tr>)}</tbody></table>
      {!ro && <div className="row mt"><input placeholder="New place, e.g. MTS depot" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} style={{ width: 200 }} />
        <select value={n.kind} onChange={(e) => setN({ ...n, kind: e.target.value })} style={{ width: 130 }}>{['orchard', 'house', 'depot', 'workshop', 'office', 'other'].map((k) => <option key={k} value={k}>{k}</option>)}</select>
        <select value={n.cost_centre} onChange={(e) => setN({ ...n, cost_centre: e.target.value })} style={{ width: 200 }}>{Object.entries(CC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className="btn small" onClick={async () => { if (!n.name.trim()) return; await save({ ...n, sort_order: (locs.data?.length ?? 0) + 1 }); setN({ name: '', kind: 'other', cost_centre: 'farm' }); }}>Add</button></div>}
      {err && <div className="error">{err}</div>}
    </div>
  );
}

function ActivitiesCard({ ro }: { ro: boolean }) {
  const { api } = useApp();
  const acts = useAsync(() => api.listActivities(), [api]);
  const [name, setName] = useState('');
  const [cat, setCat] = useState<'crop' | 'general' | 'household' | 'business' | 'other'>('crop');
  return (
    <div className="card"><h3>Jobs (for daily tasks & labour cost)</h3>
      <p className="small muted">If a job is missing, the supervisor can choose "Other…" and type it. Typed jobs appear in Labour cost as "Other – …"; add frequent ones here as permanent jobs.</p>
      <div className="row">{(acts.data ?? []).map((a) => <span key={a.id} className={'badge ' + (a.active ? 'green' : '')} style={{ cursor: ro ? 'default' : 'pointer' }} onClick={async () => { if (ro) return; await api.saveActivity({ ...a, active: !a.active }); acts.reload(); }}>{a.name}{a.active ? '' : ' (off)'}</span>)}</div>
      {!ro && <div className="row mt"><input placeholder="New job, e.g. Pruning" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 220 }} />
        <select value={cat} onChange={(e) => setCat(e.target.value as any)} style={{ width: 160 }}><option value="crop">Crop / orchard work</option><option value="general">General</option><option value="household">Household</option><option value="business">Other business</option><option value="other">Other</option></select>
        <button className="btn small" onClick={async () => { if (!name.trim()) return; await api.saveActivity({ code: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'), name, category: cat }); setName(''); acts.reload(); }}>Add</button></div>}
    </div>
  );
}

function StatutoryCard() {
  const { api } = useApp();
  const rules = useAsync(() => api.listStatutoryRules(), [api]);
  return (
    <div className="card"><h3>Statutory rules in use (South Africa)</h3>
      <p className="small muted">Effective-dated: payroll for any period uses the rules that applied then. Rules marked "verify" must be checked against official sources (SARS, Department of Employment and Labour). Updated centrally by the FM360 platform administrator.</p>
      <table className="data small"><thead><tr><th>Rule</th><th>From</th><th>Value</th><th>Source</th><th></th></tr></thead>
        <tbody>{(rules.data ?? []).map((r) => <tr key={r.key + r.effective_from}><td>{r.key.replace('_', ' ')}</td><td>{fmtDate(r.effective_from)}</td>
          <td style={{ maxWidth: 380 }}>{r.key === 'paye' ? `${r.value.tax_year}: ${r.value.brackets.length} brackets, primary rebate R${fmtNum(r.value.rebates.primary)}` : r.key === 'minimum_wage' ? `R${r.value.hourly}/hour` : r.key === 'uif' ? `${r.value.employee_rate * 100}% + ${r.value.employer_rate * 100}%, ceiling R${fmtNum(r.value.monthly_ceiling)}/month` : Object.entries(r.value).slice(0, 4).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join('; ')}</td>
          <td className="small">{r.source}</td><td>{r.verified ? <span className="badge green">verified</span> : <span className="badge orange">verify</span>}</td></tr>)}</tbody></table>
    </div>
  );
}

function RegisterFarmCard() {
  const { api, switchFarm } = useApp();
  const [name, setName] = useState(''); const [crop, setCrop] = useState('macadamia'); const [loc, setLoc] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="card"><h3>Register another farm on FM360</h3>
      <p className="small muted">Each farm has its own blocks, employees, records and settings; data is strictly separated. You become the owner of the new farm.</p>
      <div className="row"><input placeholder="Farm name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: 220 }} />
        <select value={crop} onChange={(e) => setCrop(e.target.value)} style={{ width: 160 }}>{['macadamia', 'pecan', 'avocado', 'citrus', 'mango', 'litchi', 'banana', 'other'].map((c) => <option key={c} value={c}>{c}</option>)}</select>
        <input placeholder="Location" value={loc} onChange={(e) => setLoc(e.target.value)} style={{ width: 200 }} />
        <button className="btn secondary" onClick={async () => { setErr(null); try { const id = await api.createFarm(name, crop, loc); switchFarm(id); window.location.reload(); } catch (e: any) { setErr(e.message); } }}>Register farm</button></div>
      {err && <div className="error">{err}</div>}
    </div>
  );
}

function SyncDevices() {
  const { api } = useApp();
  const d = useAsync(() => api.deviceStatuses(), [api]);
  const users = useAsync(() => api.listProfiles(), [api]);
  return (
    <div className="card"><h3>Phones & synchronisation</h3>
      <table className="data"><thead><tr><th>User</th><th>Last contact</th><th className="num">Waiting</th><th className="num">Rejected</th><th>Version</th></tr></thead>
        <tbody>{(d.data ?? []).map((x) => <tr key={x.device_id}><td>{users.data?.find((u) => u.id === x.user_id)?.full_name ?? '—'}<div className="small muted">{x.device_id.slice(0, 8)}</div></td><td>{fmtDateTime(x.last_sync_at)}</td><td className="num">{x.pending_count}</td><td className="num">{x.failed_count}</td><td>{x.app_version}</td></tr>)}</tbody></table>
    </div>
  );
}

// ---------------------------------------------------------------------
export function AuditPage() {
  const { api } = useApp();
  const log = useAsync(() => api.listAudit(500), [api]);
  const users = useAsync(() => api.listProfiles(), [api]);
  const [onlyCorr, setOnlyCorr] = useState(true);
  const rows = (log.data ?? []).filter((a) => !onlyCorr || a.action === 'CORRECTION');
  const show = (o: any) => (o ? Object.entries(o).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('; ') : '');
  return (
    <>
      <h1>Audit trail</h1>
      <div className="tabs"><button className={onlyCorr ? 'on' : ''} onClick={() => setOnlyCorr(true)}>Corrections</button><button className={!onlyCorr ? 'on' : ''} onClick={() => setOnlyCorr(false)}>All changes</button></div>
      <div className="card"><div className="table-wrap"><table className="data">
        <thead><tr><th>When</th><th>Who</th><th>Record</th><th>Original value</th><th>New value</th><th>Reason</th></tr></thead>
        <tbody>{rows.map((a) => <tr key={a.id}><td className="nowrap">{fmtDateTime(a.changed_at)}</td><td>{users.data?.find((u) => u.id === a.changed_by)?.full_name ?? (a.changed_by ? a.changed_by.slice(0, 8) : 'system')}</td>
          <td className="small">{a.table_name}<br />{a.action}</td><td className="small">{a.action === 'INSERT' ? '' : show(a.old_values)}</td><td className="small">{a.action === 'INSERT' ? 'created' : show(a.new_values)}</td><td className="small">{a.reason}</td></tr>)}</tbody>
      </table></div>{rows.length === 0 && <div className="muted">No entries.</div>}</div>
    </>
  );
}

// ---------------------------------------------------------------------
export function WaterSourcesPage() {
  const { api, config, profile } = useApp();
  const supply = config.meters.filter((m) => m.kind !== 'orchard_irrigation');
  const readings = useAsync(() => api.listMeterReadings(), [api]);
  const [f, setF] = useState({ meter: supply[0]?.id ?? '', reading: '', hours: '', comments: '' });
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <h1>Water sources</h1>
      <div className="notice">Water pumped from the river or boreholes into storage is <b>not</b> water applied to the trees. These meters are kept completely separate from the orchard irrigation meter, ready for a full farm water balance.</div>
      {supply.length === 0 ? <div className="card">No supply meters yet. Add river, borehole or dam-transfer meters under <b>Farm settings → Water meters</b>.</div> : (
        <div className="card"><h3>Record a supply meter reading</h3>
          <div className="row"><select value={f.meter} onChange={(e) => setF({ ...f, meter: e.target.value })} style={{ width: 220 }}>{supply.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
            <input placeholder="Reading m³" value={f.reading} onChange={(e) => setF({ ...f, reading: e.target.value })} style={{ width: 130 }} />
            <input placeholder="Pump hours meter" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} style={{ width: 150 }} />
            <input placeholder="Comment" value={f.comments} onChange={(e) => setF({ ...f, comments: e.target.value })} style={{ flex: 1, minWidth: 140 }} />
            <button className="btn" disabled={profile.role === 'viewer'} onClick={async () => { setErr(null); try { await api.addMeterReading({ id: uuid(), meter_id: f.meter, read_at: new Date().toISOString(), reading: Number(f.reading), pump_hours: f.hours ? Number(f.hours) : null, comments: f.comments || null }); setF({ ...f, reading: '', hours: '', comments: '' }); readings.reload(); } catch (e: any) { setErr(e.message); } }}>Save</button></div>
          {err && <div className="error">{err}</div>}</div>
      )}
      {supply.map((m) => { const rs = (readings.data ?? []).filter((r) => r.meter_id === m.id).sort((a, b) => b.read_at.localeCompare(a.read_at)); return (
        <div key={m.id} className="card"><h3>{m.name}</h3><div className="small muted mb">{KIND_LABEL[m.kind]}</div>
          <table className="data"><thead><tr><th>Read at</th><th className="num">Reading m³</th><th className="num">Since previous m³</th><th className="num">Pump hours</th><th>Comment</th></tr></thead>
            <tbody>{rs.map((r, i) => <tr key={r.id}><td>{fmtDateTime(r.read_at)}</td><td className="num">{fmtNum(r.reading, 1)}</td><td className="num">{rs[i + 1] ? fmtNum(r.reading - rs[i + 1].reading, 1) : '—'}</td><td className="num">{r.pump_hours ?? ''}</td><td className="small">{r.comments}</td></tr>)}</tbody></table></div>
      ); })}
      <div className="card small muted">Prepared for Phase 3 in the database: dam levels, abstraction limits, harvests per block, A4 vs 816 production, nut quality, fertiliser and foliar sprays, soil moisture and electricity costs.</div>
    </>
  );
}
