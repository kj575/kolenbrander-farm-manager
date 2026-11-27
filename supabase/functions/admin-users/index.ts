// Creates a login for a new user. Only an active administrator may call it.
import { adminClient, caller, cors, json } from '../_shared/auth.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const me = await caller(req);
  if (!me || me.role !== 'admin') return json({ error: 'Only management can create users' }, 403);
  const { email, password, full_name, role } = await req.json();
  if (!email || !password || password.length < 8 || !full_name) return json({ error: 'Name, email and a password of at least 8 characters are required' }, 400);
  if (!['admin', 'operator', 'viewer'].includes(role)) return json({ error: 'Invalid role' }, 400);
  const admin = adminClient();
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name } });
  if (error) return json({ error: error.message }, 400);
  // The sign-up trigger created an inactive operator profile; set what management chose.
  const { error: e2 } = await admin.from('profiles').update({ full_name, role, active: true }).eq('id', data.user.id);
  if (e2) return json({ error: e2.message }, 400);
  return json({ id: data.user.id });
});
