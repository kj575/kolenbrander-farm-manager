// Cloudflare Pages Function: POST /api/push
// Called by the FM360 database (pg_net) with ready-made messages; delivers them as phone notifications.
// Environment variables (Cloudflare → Pages project → Settings → Variables and secrets):
//   PUSH_SECRET        shared secret, the same as saved in FM360 (Farm settings → Phone notifications)
//   VAPID_PUBLIC_KEY   from FM360's notification setup
//   VAPID_PRIVATE_KEY  from FM360's notification setup (keep secret)
import { sendPush, type PushMessage } from '../webpush';

interface Env { PUSH_SECRET?: string; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string }

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });

export const onRequestGet = ({ env }: { env: Env }) =>
  json({ ok: true, configured: !!(env.PUSH_SECRET && env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) });

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }) => {
  if (!env.PUSH_SECRET || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return json({ error: 'not configured' }, 503);
  if (request.headers.get('x-push-secret') !== env.PUSH_SECRET) return json({ error: 'forbidden' }, 403);
  const { messages } = (await request.json()) as { messages?: PushMessage[] };
  if (!Array.isArray(messages) || messages.length > 500) return json({ error: 'bad request' }, 400);
  const subject = new URL(request.url).origin;   // VAPID contact: this site
  const results = await Promise.all(messages.map(async (m) => {
    try { return { endpoint: m.endpoint, status: await sendPush(m, { publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!, subject }) }; }
    catch (e) { return { endpoint: m.endpoint, status: 0, error: String(e) }; }
  }));
  return json({ sent: results.filter((r) => r.status >= 200 && r.status < 300).length, gone: results.filter((r) => r.status === 404 || r.status === 410).map((r) => r.endpoint), results });
};
