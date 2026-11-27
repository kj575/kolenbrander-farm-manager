// POPIA retention: deletes attendance photographs older than each farm's
// configured retention period (Farm settings → Privacy). Schedule daily.
import { adminClient, json } from '../_shared/auth.ts';

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (secret && req.headers.get('x-cron-secret') !== secret) return json({ error: 'forbidden' }, 403);
  const db = adminClient();
  const { data: farms } = await db.from('farms').select('id').eq('active', true);
  let deleted = 0;
  for (const f of farms ?? []) {
    const { data: due } = await db.rpc('attendance_photos_due_for_purge', { p_farm: f.id });
    if (!due?.length) continue;
    const paths = [...new Set(due.map((d: any) => d.path))];
    for (let i = 0; i < paths.length; i += 100) await db.storage.from('farm-photos').remove(paths.slice(i, i + 100));
    await db.rpc('mark_attendance_photos_purged', { p_farm: f.id, p_sessions: [...new Set(due.map((d: any) => d.session_id))] });
    deleted += paths.length;
  }
  return json({ deleted });
});
