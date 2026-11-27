import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router-dom';
import type { Api } from './data/api';
import type { FarmConfig, Profile } from './data/types';
import { cached, onOutboxChange, outboxStatus, startSync } from './offline/outbox';
import { OperatorRoutes } from './operator/OperatorApp';
import { AdminRoutes } from './admin/AdminApp';
import { Login } from './Login';

export const APP_VERSION = '1.0.0';

interface Ctx {
  api: Api; profile: Profile; config: FarmConfig; reloadConfig: () => Promise<void>;
  sync: { pending: number; failed: number; online: boolean }; configFromCache: boolean;
}
const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => { const c = useContext(AppCtx); if (!c) throw new Error('no app context'); return c; };

export default function App({ api }: { api: Api }) {
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const [config, setConfig] = useState<FarmConfig | null>(null);
  const [fromCache, setFromCache] = useState(false);
  const [sync, setSync] = useState({ pending: 0, failed: 0, online: navigator.onLine });
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadProfile = useCallback(async () => setProfile(await api.currentProfile().catch(() => null)), [api]);
  const reloadConfig = useCallback(async () => {
    const r = await cached('config', () => api.getConfig());
    if (r.value) { setConfig(r.value); setFromCache(r.fromCache); setLoadError(null); }
    else setLoadError('Could not load farm settings. Connect to the internet once to download them.');
  }, [api]);

  useEffect(() => { loadProfile(); return api.onAuthChange(loadProfile); }, [api, loadProfile]);
  useEffect(() => { if (profile?.active) reloadConfig(); }, [profile, reloadConfig]);
  useEffect(() => {
    if (!profile?.active) return;
    const stop = startSync(api, APP_VERSION);
    const refresh = async () => { const s = await outboxStatus(); setSync({ pending: s.pending, failed: s.failed, online: navigator.onLine }); };
    const off = onOutboxChange(refresh);
    const net = () => refresh();
    window.addEventListener('online', net); window.addEventListener('offline', net);
    refresh();
    return () => { stop(); off(); window.removeEventListener('online', net); window.removeEventListener('offline', net); };
  }, [api, profile]);

  if (profile === undefined) return <div className="login muted">Loading…</div>;
  if (profile === null) return <><DemoBanner api={api} /><Login api={api} /></>;
  if (!profile.active) return (
    <div className="login"><div className="card"><h2>Account not yet activated</h2>
      <p>Your account exists but management has not activated it yet. Ask the farm owner to activate it under <b>Users</b>.</p>
      <button className="btn secondary" onClick={() => api.signOut()}>Sign out</button></div></div>
  );
  if (!config) return <div className="login">{loadError ? <div className="error">{loadError}</div> : <span className="muted">Loading farm…</span>}</div>;

  const ctx: Ctx = { api, profile, config, reloadConfig, sync, configFromCache: fromCache };
  return (
    <AppCtx.Provider value={ctx}>
      <BrowserRouter>
        <TopBar />
        <DemoBanner api={api} />
        <Routes>
          <Route path="/levy/*" element={<OperatorRoutes />} />
          <Route path="/admin/*" element={profile.role === 'admin' || profile.role === 'viewer' ? <AdminRoutes /> : <Navigate to="/levy" />} />
          <Route path="*" element={<Navigate to={profile.role === 'operator' ? '/levy' : '/admin'} />} />
        </Routes>
      </BrowserRouter>
    </AppCtx.Provider>
  );
}

function DemoBanner({ api }: { api: Api }) {
  if (api.mode !== 'demo') return null;
  return <div className="demo-banner">DEMO MODE — data is stored only in this browser, not in the permanent farm database. Connect Supabase to go live.</div>;
}

function TopBar() {
  const { profile, sync, api } = useApp();
  const nav = useNavigate();
  const pill = !sync.online
    ? <span className="sync-pill warn">Offline{sync.pending ? ` · ${sync.pending} waiting` : ''}</span>
    : sync.failed ? <span className="sync-pill bad">{sync.failed} not accepted</span>
    : sync.pending ? <span className="sync-pill warn">Sending {sync.pending}…</span>
    : <span className="sync-pill">✓ Synced</span>;
  return (
    <header className="topbar">
      <div className="brand" onClick={() => nav('/')} style={{ cursor: 'pointer' }}>KOLENBRANDER<small>Farm Management | Irrigation</small></div>
      <div className="spacer" />
      {pill}
      {profile.role === 'admin' && (
        <nav className="row small">
          <NavLink to="/admin" className="link" style={{ color: '#fff' }}>Manage</NavLink>
          <NavLink to="/levy" className="link" style={{ color: '#fff' }}>Operator</NavLink>
        </nav>
      )}
      <button className="link" onClick={() => { if (!sync.pending || confirm('Some records are still waiting to be sent. Signing out keeps them on this phone, but they are only sent after you sign in again. Sign out?')) api.signOut(); }}>Sign out</button>
    </header>
  );
}
