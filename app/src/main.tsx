import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { createSupabaseApi } from './data/supabaseApi';
import { createDemoApi } from './data/demoApi';
import './styles.css';
import { registerSW } from 'virtual:pwa-register';

// Keep the app up to date: check for a new version when it opens, when it comes back to the
// screen and every 30 minutes; the new version loads itself (records are safe in the phone's outbox).
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const check = () => { if (navigator.onLine) reg.update().catch(() => undefined); };
    setInterval(check, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  },
});

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
const api = url && key ? createSupabaseApi(url, key) : createDemoApi();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App api={api} />
  </React.StrictMode>,
);
