// Scheduled job (e.g. hourly via pg_cron): emails management about NEW alerts,
// respecting the alert switches, minimum severity and quiet hours set in the app.
// Requires RESEND_API_KEY and ALERT_FROM_EMAIL secrets. Each alert is sent once.
import { adminClient, json } from '../_shared/auth.ts';

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (secret && req.headers.get('x-cron-secret') !== secret) return json({ error: 'forbidden' }, 403);
  const db = adminClient();
  const { data: farms } = await db.from('farms').select('id, name, timezone').eq('active', true);
  let total = 0;
  for (const farm of farms ?? []) total += await notifyFarm(db, farm);
  return json({ sent: total });
});

async function notifyFarm(db: any, farm: { id: string; name: string; timezone: string }): Promise<number> {
  const { data: setting } = await db.from('app_settings').select('value').eq('farm_id', farm.id).eq('key', 'alerts').maybeSingle();
  const email = setting?.value?.email ?? {};
  if (!email.enabled || !email.recipients?.length) return 0;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: farm.timezone }).format(new Date()));
  const qs = email.quiet_start_hour ?? 20, qe = email.quiet_end_hour ?? 6;
  if (qs > qe ? hour >= qs || hour < qe : hour >= qs && hour < qe) return 0;
  const { data: alerts, error } = await db.rpc('current_alerts', { p_farm: farm.id, p_days: 14 });
  if (error) throw new Error(error.message);
  const wanted = (alerts ?? []).filter((a: any) => email.min_severity === 'orange' ? a.severity !== 'grey' : a.severity === 'red');
  const keyOf = (a: any) => `${farm.id}|${a.code}|${a.farm_date ?? ''}|${a.ref_id ?? ''}`;
  const { data: sent } = await db.from('alert_notifications').select('key').in('key', wanted.map(keyOf));
  const already = new Set((sent ?? []).map((s: any) => s.key));
  const fresh = wanted.filter((a: any) => !already.has(keyOf(a)));
  if (!fresh.length) return 0;

  const html = `<h2 style="color:#2b3034">FM<span style="color:#1677c9">360</span> · ${farm.name}</h2><p><i>Complete Control. From Soil to Harvest.</i></p><ul>${fresh.map((a: any) => `<li><b>${a.severity === 'red' ? '🔴' : '🟠'} ${a.farm_date ?? ''}</b> ${a.message}</li>`).join('')}</ul>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${Deno.env.get('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: Deno.env.get('ALERT_FROM_EMAIL'), to: email.recipients, subject: `FM360 · ${farm.name}: ${fresh.length} new alert(s)`, html }),
  });
  if (!res.ok) throw new Error(await res.text());
  await db.from('alert_notifications').insert(fresh.map((a: any) => ({ key: keyOf(a), farm_id: farm.id })));
  return fresh.length;
}
