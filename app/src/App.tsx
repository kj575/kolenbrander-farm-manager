import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import type { Api } from './data/api';
import type { FarmConfig, Membership, Profile } from './data/types';
import { cacheDel, cached, onOutboxChange, outboxStatus, setOutboxFarm, startSync } from './offline/outbox';
import { OperatorRoutes } from './operator/OperatorApp';
import { AdminRoutes } from './admin/AdminApp';
import { Login } from './Login';

export const APP_VERSION = '2.2.0';

/** Rejects if a step takes too long, so a network/auth problem shows a message instead of endless 'Loading…'. */
function withTimeout<T>(p: Promise<T>, step: string, ms = 20000): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${step} took longer than ${ms / 1000} seconds`)), ms))]);
}
export const BRAND = { name: 'Farm Manager 360', short: 'FM360', slogan: 'Complete Control. From Soil to Harvest.' };

interface Ctx {
  api: Api; profile: Profile; membership: Membership; memberships: Membership[]; config: FarmConfig; reloadConfig: () => Promise<void>;
  switchFarm: (id: string) => void; canViewPay: boolean;
  sync: { pending: number; failed: number; online: boolean }; configFromCache: boolean;
}
const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => { const c = useContext(AppCtx); if (!c) throw new Error('no app context'); return c; };

/** Per-farm role → screen set. owner/manager = management, supervisor = operator (Levy), viewer = read-only management. */
const screenRole = (m: Membership): Profile['role'] => (m.role === 'owner' || m.role === 'manager' ? 'admin' : m.role === 'supervisor' ? 'operator' : 'viewer');

export default function App({ api }: { api: Api }) {
  const [user, setUser] = useState<Profile | null | undefined>(undefined);
  const [memberships, setMemberships] = useState<Membership[] | null>(null);
  const [farmId, setFarmId] = useState<string>(api.farmId());
  const [config, setConfig] = useState<FarmConfig | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [sync, setSync] = useState({ pending: 0, failed: 0, online: navigator.onLine });
  const [loadError, setLoadError] = useState<string | null>(null);

  const [startupError, setStartupError] = useState<string | null>(null);
  const loadUser = useCallback(async () => {
    setStartupError(null);
    let u: Profile | null;
    try { u = await withTimeout(api.currentProfile(), 'Checking your login'); }
    catch (e: any) { setStartupError(String(e?.message ?? e)); return; }
    setUser(u);
    if (!u) { setMemberships(null); return; }
    let ms: Membership[];
    try { ms = await withTimeout(api.myFarms(), 'Loading your farms'); }
    catch (e: any) { setStartupError(String(e?.message ?? e)); return; }
    setMemberships(ms);
    const pick = ms.find((m) => m.farm.id === api.farmId()) ?? ms[0];
    if (pick) { api.setFarm(pick.farm.id); setFarmId(pick.farm.id); }
  }, [api]);
  const reloadConfig = useCallback(async () => {
    if (!farmId) return;
    let detail = '';
    const r = await cached(`config-${farmId}`, () => withTimeout(api.getConfig(), 'Loading farm settings').catch((e) => { detail = String(e?.message ?? e); throw e; }));
    if (r.value) { setConfig(r.value); setFromCache(r.fromCache); setLoadError(null); }
    else setLoadError(`Could not load farm settings. ${detail || 'Connect to the internet once to download them.'}`);
  }, [api, farmId]);

  useEffect(() => { loadUser(); return api.onAuthChange(loadUser); }, [api, loadUser]);
  useEffect(() => { if (farmId && memberships?.length) { setOutboxFarm(farmId); setConfig(null); reloadConfig(); } }, [farmId, memberships, reloadConfig]);
  useEffect(() => {
    if (!memberships?.length) return;
    const stop = startSync(api, APP_VERSION);
    const refresh = async () => { const s = await outboxStatus(); setSync({ pending: s.pending, failed: s.failed, online: navigator.onLine }); };
    const off = onOutboxChange(refresh);
    window.addEventListener('online', refresh); window.addEventListener('offline', refresh);
    refresh();
    return () => { stop(); off(); window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); };
  }, [api, memberships]);

  if (startupError) return (
    <div className="login"><Brand small />
      <div className="error">FM360 could not start: {startupError}</div>
      <p className="small muted">Check the internet connection, then try again. If it keeps happening, send a screenshot of this message.</p>
      <div className="row"><button className="btn" onClick={() => window.location.reload()}>Try again</button>
        <button className="btn secondary" onClick={() => { try { localStorage.removeItem('fm360-auth'); } catch { /* ignore */ } api.signOut().finally(() => window.location.reload()); }}>Sign out and retry</button></div>
      <p className="small muted mt">Version {APP_VERSION}</p></div>
  );
  if (user === undefined || (user && memberships === null)) return <Splash text="Loading…" />;
  if (user === null) return <><DemoBanner api={api} /><Login api={api} /></>;
  if (!memberships!.length) return (
    <div className="login"><Brand /><div className="card"><h2>No farm access yet</h2>
      <p>Your FM360 login works, but no farm has given you access yet. Ask the farm owner or manager to add you under <b>Team & access</b>.</p>
      <button className="btn secondary" onClick={() => api.signOut()}>Sign out</button></div></div>
  );
  const membership = memberships!.find((m) => m.farm.id === farmId) ?? memberships![0];
  if (!config) return <Splash text={loadError ?? `Loading ${membership.farm.name}…`} error={!!loadError} />;

  const switchFarm = (id: string) => { api.setFarm(id); setFarmId(id); cacheDel('active-session'); window.history.replaceState(null, '', '/'); };
  const profile: Profile = { ...user!, role: screenRole(membership) };
  const ctx: Ctx = { api, profile, membership, memberships: memberships!, config, reloadConfig, switchFarm, canViewPay: membership.can_view_pay || membership.role === 'owner', sync, configFromCache: fromCache };
  return (
    <AppCtx.Provider value={ctx}>
      <BrowserRouter key={farmId}>
        <TopBar />
        <DemoBanner api={api} />
        <Routes>
          <Route path="/levy/*" element={<OperatorRoutes />} />
          <Route path="/admin/*" element={profile.role !== 'operator' ? <AdminRoutes /> : <Navigate to="/levy" />} />
          <Route path="*" element={<Navigate to={profile.role === 'operator' ? '/levy' : '/admin'} />} />
        </Routes>
      </BrowserRouter>
    </AppCtx.Provider>
  );
}

export function Brand({ small }: { small?: boolean }) {
  return (
    <div className="logo" style={small ? { marginBottom: 8 } : undefined}>
      <img src="/icon.svg" alt="" />
      <h1 className="brand-name">FM<span>360</span></h1>
      <div className="brand-full">FARM MANAGER 360</div>
      {!small && <div className="muted brand-slogan">{BRAND.slogan}</div>}
    </div>
  );
}

function Splash({ text, error }: { text: string; error?: boolean }) {
  return <div className="login"><Brand small />{error ? <div className="error">{text}</div> : <div className="muted" style={{ textAlign: 'center' }}>{text}</div>}
    <p className="small muted" style={{ textAlign: 'center', marginTop: 24 }}>Version {APP_VERSION}</p></div>;
}

function DemoBanner({ api }: { api: Api }) {
  if (api.mode !== 'demo') return null;
  return <div className="demo-banner">DEMO MODE — data is stored only in this browser, not in the permanent FM360 database. Connect Supabase to go live.</div>;
}

function TopBar() {
  const { profile, sync, api, membership, memberships, switchFarm } = useApp();
  const nav = useNavigate();
  const pill = !sync.online ? <span className="sync-pill warn">Offline{sync.pending ? ` · ${sync.pending} waiting` : ''}</span>
    : sync.failed ? <span className="sync-pill bad">{sync.failed} not accepted</span>
    : sync.pending ? <span className="sync-pill warn">Sending {sync.pending}…</span>
    : <span className="sync-pill">✓ Synced</span>;
  return (
    <header className="topbar">
      <div className="brand" onClick={() => nav('/')} style={{ cursor: 'pointer' }}>
        <span className="brand-mark">FM<b>360</b></span>
        {memberships.length > 1 ? (
          <select className="farm-switch" value={membership.farm.id} onClick={(e) => e.stopPropagation()} onChange={(e) => switchFarm(e.target.value)}>
            {memberships.map((m) => <option key={m.farm.id} value={m.farm.id}>{m.farm.name}</option>)}
          </select>
        ) : <small>{membership.farm.name.toUpperCase()}</small>}
      </div>
      <div className="spacer" />
      {pill}
      {(membership.role === 'owner' || membership.role === 'manager') && (
        <nav className="row small">
          <NavLink to="/admin" className="link" style={{ color: '#fff' }}>Manage</NavLink>
          <NavLink to="/levy" className="link" style={{ color: '#fff' }}>Field</NavLink>
        </nav>
      )}
      <button className="link" onClick={() => { if (!sync.pending || confirm('Some records are still waiting to be sent. They stay on this phone and are sent after you sign in again. Sign out?')) api.signOut(); }}>Sign out</button>
      <span className="sr-only">{profile.full_name}</span>
    </header>
  );
}
