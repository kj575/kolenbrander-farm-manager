// Adds a person to a farm: creates their FM360 login if needed and grants a
// farm role. Only the farm's owner/manager may call it; only the owner can
// grant ownership or confidential pay access (enforced again in the database).
import { adminClient, caller, cors, json } from '../_shared/auth.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const me = await caller(req);
  if (!me) return json({ error: 'Not signed in' }, 401);
  const { email, password, full_name, role, can_view_pay, farm_id } = await req.json();
  const admin = adminClient();
  const { data: mine } = await admin.from('farm_members').select('role, active').eq('farm_id', farm_id).eq('user_id', me.id).maybeSingle();
  if (!mine?.active || !['owner', 'manager'].includes(mine.role)) return json({ error: 'Only the farm owner or manager can add people' }, 403);
  if (!['owner', 'manager', 'supervisor', 'viewer'].includes(role)) return json({ error: 'Invalid role' }, 400);
  if ((role === 'owner' || can_view_pay) && mine.role !== 'owner') return json({ error: 'Only the farm owner can grant ownership or pay access' }, 403);
  if (!email || !full_name) return json({ error: 'Name and email are required' }, 400);

  // Existing FM360 user (e.g. works on several farms)? Otherwise create the login.
  let userId: string | null = null;
  const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  userId = list?.users.find((u) => u.email?.toLowerCase() === String(email).toLowerCase())?.id ?? null;
  if (!userId) {
    if (!password || password.length < 8) return json({ error: 'A password of at least 8 characters is required for a new login' }, 400);
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name } });
    if (error) return json({ error: error.message }, 400);
    userId = data.user.id;
  }
  const { error: e2 } = await admin.from('farm_members').upsert({ farm_id, user_id: userId, role, can_view_pay: !!can_view_pay, active: true });
  if (e2) return json({ error: e2.message }, 400);
  return json({ user_id: userId });
});
