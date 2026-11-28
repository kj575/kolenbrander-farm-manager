// Phone notifications (web push) on this device.
import type { Api } from '../data/api';

export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export type PushState = 'unsupported' | 'ios-needs-home-screen' | 'not-set-up' | 'blocked' | 'off' | 'on';

const b64urlToBytes = (s: string) => { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
const bytesToB64url = (b: ArrayBuffer | null) => { if (!b) return ''; let s = ''; for (const x of new Uint8Array(b)) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };

export async function pushState(api: Api): Promise<PushState> {
  if (!pushSupported()) return isIOS() && !isStandalone() ? 'ios-needs-home-screen' : 'unsupported';
  if (api.mode !== 'supabase') return 'not-set-up';
  const key = await api.pushPublicKey().catch(() => null);
  if (!key) return 'not-set-up';
  if (Notification.permission === 'denied') return 'blocked';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Asks permission (must be called from a tap) and registers this phone for the signed-in person. */
export async function enablePush(api: Api): Promise<void> {
  const key = await api.pushPublicKey();
  if (!key) throw new Error('Notifications are not set up yet (Farm settings → Phone notifications).');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications were not allowed. Allow them in the phone settings for FM360.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && bytesToB64url(sub.options.applicationServerKey) !== key) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(key) });
  await saveSub(api, sub);
}

async function saveSub(api: Api, sub: PushSubscription) {
  await api.savePushSubscription(sub.endpoint, bytesToB64url(sub.getKey('p256dh')), bytesToB64url(sub.getKey('auth')), navigator.userAgent);
}

/** On app start: if this phone already allows notifications, make sure it is linked to whoever is signed in now. */
export async function refreshPush(api: Api): Promise<void> {
  if (!pushSupported() || api.mode !== 'supabase' || Notification.permission !== 'granted') return;
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (sub) await saveSub(api, sub).catch(() => {});
}

/** Owner setup: new keys and secret, generated on this phone. The private key is shown once, never stored by FM360. */
export async function generatePushKeys(): Promise<{ publicKey: string; privateKey: string; secret: string }> {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const publicKey = bytesToB64url(await crypto.subtle.exportKey('raw', kp.publicKey));
  const privateKey = (await crypto.subtle.exportKey('jwk', kp.privateKey)).d!;
  const secret = bytesToB64url(crypto.getRandomValues(new Uint8Array(24)).buffer);
  return { publicKey, privateKey, secret };
}
