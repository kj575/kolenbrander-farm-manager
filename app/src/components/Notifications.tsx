// Phone notifications: "turn on" banner (Levy's home, dashboard) and the setup card (Farm settings).
import { useEffect, useState } from 'react';
import { useApp } from '../App';
import { enablePush, generatePushKeys, isIOS, pushState, refreshPush, type PushState } from '../lib/push';
import { fmtDateTime } from '../lib/format';

function usePushState() {
  const { api } = useApp();
  const [state, setState] = useState<PushState | null>(null);
  const reload = () => { pushState(api).then(setState).catch(() => setState('unsupported')); };
  useEffect(() => { reload(); refreshPush(api); }, [api]);
  return { state, reload };
}

const DISMISS = 'fm360-push-banner-dismissed';

export function NotifyBanner() {
  const { api } = useApp();
  const { state, reload } = usePushState();
  const [msg, setMsg] = useState<string | null>(null);
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(DISMISS) === '1'; } catch { return false; } });
  if (hidden || !state || !(state === 'off' || state === 'ios-needs-home-screen')) return null;
  const dismiss = () => { try { localStorage.setItem(DISMISS, '1'); } catch { /* private mode */ } setHidden(true); };
  return (
    <div className="card mb" data-testid="notify-banner" style={{ borderLeft: '6px solid var(--blue)' }}>
      <div className="row between"><b>🔔 Get notifications on this phone</b><button className="btn ghost small" onClick={dismiss}>Not now</button></div>
      {state === 'ios-needs-home-screen' ? (
        <p className="small" style={{ margin: '6px 0 0' }}>On iPhone: tap <b>Share</b> (the square with the arrow) → <b>Add to Home Screen</b>, then open FM360 from the home screen and tap this again.</p>
      ) : (
        <>
          <p className="small" style={{ margin: '6px 0' }}>Approvals, soil checks and fertiliser reminders arrive like a WhatsApp message.</p>
          <button className="btn blue" onClick={async () => { setMsg(null); try { await enablePush(api); reload(); } catch (e: any) { setMsg(e.message); } }}>Turn on notifications</button>
          {msg && <div className="error mt">{msg}</div>}
        </>
      )}
    </div>
  );
}

/** Farm settings: status, this phone on/off, test, and (owner) the one-time setup. */
export function NotificationsCard() {
  const { api, membership } = useApp();
  const { state, reload } = usePushState();
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.pushStatus>> | null>(null);
  const [keys, setKeys] = useState<{ publicKey: string; privateKey: string; secret: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const loadStatus = () => api.pushStatus().then(setStatus).catch(() => setStatus(null));
  useEffect(() => { loadStatus(); }, [api]);
  const isOwner = membership.role === 'owner';
  const run = async (fn: () => Promise<void>) => { setErr(null); setMsg(null); try { await fn(); } catch (e: any) { setErr(e.message ?? String(e)); } };

  const setup = () => run(async () => {
    const k = await generatePushKeys();
    await api.setPushConfig(`${location.origin}/api/push`, k.secret, k.publicKey);
    setKeys(k); loadStatus(); reload();
  });

  return (
    <div className="card mt" data-testid="notifications-card">
      <h3>🔔 Phone notifications</h3>
      <p className="small muted">Management gets a message when Levy has done the soil check and every morning while the irrigation program waits for approval.
        Levy gets a message when it is approved (or skipped), and a 05:30 reminder for the soil check. Everyone gets the week's fertiliser on Monday and Thursday.</p>
      {api.mode !== 'supabase' && <div className="warn">Not available in demo mode.</div>}

      {status && !status.configured && (isOwner
        ? <div className="notice">Not set up yet. <button className="btn small" onClick={setup}>Set up notifications</button></div>
        : <div className="notice">Not set up yet — the farm owner can set it up here.</div>)}

      {keys && (
        <div className="warn mt" data-testid="push-keys">
          <b>One more step — copy these 3 values into Cloudflare</b> (dash.cloudflare.com → Workers & Pages → your FM360 project → Settings → Variables and Secrets → Add,
          type <b>Secret</b>, for <b>Production</b>). Then go to <b>Deployments</b> and <b>Retry deployment</b> on the latest one.
          {([['PUSH_SECRET', keys.secret], ['VAPID_PUBLIC_KEY', keys.publicKey], ['VAPID_PRIVATE_KEY', keys.privateKey]] as const).map(([name, v]) => (
            <div key={name} className="mt"><div className="small"><b>{name}</b></div>
              <div className="row"><input readOnly value={v} style={{ flex: 1, fontFamily: 'monospace', fontSize: '.8rem' }} onFocus={(e) => e.target.select()} />
                <button className="btn small secondary" onClick={() => navigator.clipboard?.writeText(v)}>Copy</button></div></div>))}
          <p className="small mt">The private key is shown only now and is not kept by FM360. If you lose it, tap Set up again and replace all 3 values.</p>
        </div>)}

      {status?.configured && (
        <div className="mt">
          <div className="small">This phone: <b>{state === 'on' ? 'notifications on ✓' : state === 'blocked' ? 'blocked in the phone settings' : state === 'ios-needs-home-screen' ? 'add FM360 to the Home Screen first' : state === 'unsupported' ? 'this browser cannot receive notifications' : 'off'}</b>
            {' · '}your registered phones: {status.my_devices}</div>
          {state === 'ios-needs-home-screen' && <p className="small">On iPhone: Share → <b>Add to Home Screen</b>, open FM360 from the home screen, then come back here.</p>}
          <div className="row mt">
            {(state === 'off' || state === 'on') && <button className="btn small" onClick={() => run(async () => { await enablePush(api); reload(); loadStatus(); setMsg('This phone will get notifications.'); })}>{state === 'on' ? 'Re-register this phone' : 'Turn on for this phone'}</button>}
            <button className="btn small secondary" onClick={() => run(async () => { const n = await api.sendTestPush(); setMsg(n ? `Test sent to ${n} phone(s) — it should arrive within a minute.` : 'No phone registered for you yet.'); setTimeout(loadStatus, 4000); })}>Send me a test</button>
            {isOwner && <button className="btn small ghost" onClick={setup}>Set up again (new keys)</button>}
          </div>
          {status.last && <div className="small muted mt">Last message: “{status.last.title}” to {status.last.recipients} phone(s), {fmtDateTime(status.last.at)} ({status.last.via === 'pg_net' ? 'sent' : status.last.via})</div>}
          {!status.pg_net && <div className="warn mt">The database cannot make web calls (pg_net). In Supabase: Database → Extensions → enable <b>pg_net</b>.</div>}
          {!status.pg_cron && <div className="warn mt">Morning reminders are off: in Supabase enable the <b>pg_cron</b> extension, then run database update 8 again.</div>}
          {isIOS() && <p className="small muted">iPhone needs iOS 16.4 or newer.</p>}
        </div>)}
      {msg && <div className="ok mt">{msg}</div>}{err && <div className="error mt">{err}</div>}
    </div>
  );
}

/** Farm settings: step-by-step check of the connection to the server, for when something says "Failed to fetch". */
export function ConnectionCheckCard() {
  const { api } = useApp();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.connectionCheck>> | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="card mt" data-testid="connection-check">
      <h3>🔧 Connection check</h3>
      <p className="small muted">If something says “Failed to fetch”, tap this and send a screenshot of the result.</p>
      <button className="btn small" disabled={busy} onClick={async () => { setBusy(true); try { setRows(await api.connectionCheck()); } finally { setBusy(false); } }}>{busy ? 'Checking…' : 'Check connection'}</button>
      {rows && (
        <table className="table small mt"><tbody>{rows.map((r) => (
          <tr key={r.step}><td>{r.ok ? '✅' : '❌'}</td><td><b>{r.step}</b></td><td style={{ color: r.ok ? undefined : 'var(--red)' }}>{r.detail}</td><td className="muted">{r.ms} ms</td></tr>))}
        </tbody></table>)}
    </div>
  );
}
