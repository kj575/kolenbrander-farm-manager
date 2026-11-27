import { useState } from 'react';
import type { Api } from './data/api';

export function Login({ api }: { api: Api }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <div className="logo"><img src="/icon.svg" alt="" /><h1 style={{ color: 'var(--green)', letterSpacing: '.08em' }}>KOLENBRANDER</h1>
        <div className="muted">Farm Management · Irrigation</div></div>
      <form className="card" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try { window.history.replaceState(null, '', '/'); await api.signIn(email, password); } catch (err: any) { setError(navigator.onLine ? err.message : 'No internet. You need signal to sign in the first time.'); }
        finally { setBusy(false); }
      }}>
        <label className="field"><span>Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {error && <div className="error">{error}</div>}
        <button className="btn" style={{ width: '100%', padding: 14 }} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {api.mode === 'demo' && <p className="small muted mt">Demo accounts: <b>owner@demo</b> (management) or <b>levy@demo</b> (operator), password <b>demo1234</b>.</p>}
      </form>
    </div>
  );
}
