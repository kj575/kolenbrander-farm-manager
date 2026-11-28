-- =====================================================================
-- FM360 migration 8: phone notifications (web push).
-- The database decides who gets what; the app's Cloudflare function
-- (/api/push) encrypts and delivers. Messages:
--   • Levy saves a soil check            → management: "program ready to approve"
--   • management approves / skips        → Levy (and other managers): "go ahead: X min"
--   • Levy marks a fertiliser job done   → management
--   • every morning 05:30                → approval waiting / soil check / fertiliser this week
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

-- Background HTTP calls and the morning schedule (Supabase extensions; skipped where not available)
do $$ begin
  begin create extension if not exists pg_net; exception when others then raise notice 'pg_net not available: %', sqlerrm; end;
  begin create extension if not exists pg_cron; exception when others then raise notice 'pg_cron not available: %', sqlerrm; end;
end $$;

-- Delivery settings: readable only by the functions below (not exposed to the app)
create schema if not exists private;
revoke all on schema private from public;
create table if not exists private.push_config (
  id          int primary key default 1 check (id = 1),
  url         text not null,         -- https://<your app>/api/push
  secret      text not null,         -- same as PUSH_SECRET in Cloudflare
  public_key  text not null,         -- VAPID public key (also given to phones)
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);

-- One row per phone/browser that allows notifications
create table push_subscriptions (
  endpoint    text primary key,
  user_id     uuid not null references profiles(id),
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);
alter table push_subscriptions enable row level security;
create policy push_subscriptions_own on push_subscriptions for select to authenticated using (user_id = auth.uid());
create policy push_subscriptions_del on push_subscriptions for delete to authenticated using (user_id = auth.uid());

-- What was sent (for checking; members of the farm can read)
create table push_log (
  id          bigserial primary key,
  farm_id     uuid references farms(id),
  kind        text not null,
  title       text not null,
  body        text,
  recipients  int not null default 0,
  delivered_via text,                -- 'pg_net' or why it was not sent
  created_at  timestamptz not null default now()
);
alter table push_log enable row level security;
create policy push_log_read on push_log for select to authenticated using (farm_id is null or is_farm_member(farm_id));

-- Phone registers (or re-registers after a different person signs in on it)
create or replace function save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  insert into push_subscriptions(endpoint, user_id, p256dh, auth, user_agent)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent, last_seen = now();
end $$;

create or replace function push_public_key() returns text
language sql stable security definer set search_path = public as $$ select public_key from private.push_config where id = 1 $$;

-- Owner sets up delivery (values generated in the app's Farm settings)
create or replace function set_push_config(p_url text, p_secret text, p_public_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from farm_members where user_id = auth.uid() and role = 'owner' and active) then
    raise exception 'Only a farm owner can set up notifications'; end if;
  if p_url !~ '^https://' or length(p_secret) < 24 or length(p_public_key) < 80 then raise exception 'Invalid notification settings'; end if;
  insert into private.push_config(id, url, secret, public_key, updated_by) values (1, p_url, p_secret, p_public_key, auth.uid())
  on conflict (id) do update set url = excluded.url, secret = excluded.secret, public_key = excluded.public_key, updated_at = now(), updated_by = auth.uid();
end $$;

-- Core: send a notification to members of a farm with the given roles (or to one user)
create or replace function fm360_push(p_farm uuid, p_roles text[], p_kind text, p_title text, p_body text, p_url text,
                                      p_tag text default null, p_except uuid default null, p_user uuid default null) returns int
language plpgsql security definer set search_path = public as $$
declare cfg private.push_config; msgs jsonb; n int; via text;
begin
  select coalesce(jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth,
           'payload', jsonb_build_object('title', p_title, 'body', p_body, 'url', p_url, 'tag', coalesce(p_tag, p_kind)))), '[]'), count(*)
    into msgs, n
  from push_subscriptions s
  where (p_user is not null and s.user_id = p_user)
     or (p_user is null and s.user_id is distinct from p_except and exists (
          select 1 from farm_members m where m.farm_id = p_farm and m.user_id = s.user_id and m.active and m.role::text = any(p_roles)));
  select * into cfg from private.push_config where id = 1;
  if n = 0 then via := 'no phones registered';
  elsif cfg.url is null then via := 'not set up';
  elsif not exists (select 1 from pg_namespace where nspname = 'net') then via := 'pg_net not available';
  else
    execute 'select net.http_post(url := $1, body := $2, headers := $3)'
      using cfg.url, jsonb_build_object('messages', msgs), jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', cfg.secret);
    via := 'pg_net';
  end if;
  insert into push_log(farm_id, kind, title, body, recipients, delivered_via) values (p_farm, p_kind, p_title, p_body, n, via);
  return n;
exception when others then
  begin insert into push_log(farm_id, kind, title, body, recipients, delivered_via) values (p_farm, p_kind, p_title, p_body, 0, 'error: ' || sqlerrm); exception when others then null; end;
  return 0;
end $$;
revoke execute on function fm360_push(uuid, text[], text, text, text, text, text, uuid, uuid) from public, anon, authenticated;

create or replace function send_test_push() returns int
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  return fm360_push(null, '{}', 'test', '🔔 FM360 test', 'Notifications are working on this phone.', '/', 'test', null, auth.uid());
end $$;

create or replace function push_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'configured', exists (select 1 from private.push_config),
    'pg_net', exists (select 1 from pg_namespace where nspname = 'net'),
    'pg_cron', exists (select 1 from pg_namespace where nspname = 'cron'),
    'my_devices', (select count(*) from push_subscriptions where user_id = auth.uid()),
    'last', (select jsonb_build_object('title', title, 'recipients', recipients, 'via', delivered_via, 'at', created_at)
             from push_log where farm_id is null or is_farm_member(farm_id) order by id desc limit 1))
$$;

revoke execute on function save_push_subscription(text, text, text, text) from public, anon;
revoke execute on function set_push_config(text, text, text) from public, anon;
revoke execute on function send_test_push() from public, anon;
revoke execute on function push_status() from public, anon;
revoke execute on function push_public_key() from public, anon;
grant execute on function save_push_subscription(text, text, text, text), set_push_config(text, text, text), send_test_push(), push_status(), push_public_key() to authenticated;

-- ---------------------------------------------------------------------
-- Events
-- ---------------------------------------------------------------------
create or replace function fm360_feel(t text) returns text language sql immutable as $$
  select case t when 'dry' then 'dry' when 'slightly_moist' then 'slightly moist' when 'moist' then 'moist' when 'wet' then 'wet' else '—' end $$;

create or replace function push_on_auger() returns trigger language plpgsql security definer set search_path = public as $$
declare fname text;
begin
  select name into fname from irrigation_fields where farm_id = new.farm_id and code = new.field_code;
  perform fm360_push(new.farm_id, array['owner', 'manager'], 'auger', '🖐 Soil check done',
    coalesce(fname, 'Orchard') || ': ' || fm360_feel(new.depth_20_40) || ' at 20–40 cm, ' || fm360_feel(new.depth_40_60) || ' at 40–60 cm. Today''s irrigation program is ready to approve.',
    '/admin', 'program-' || new.check_date);
  return new;
end $$;
create trigger push_on_auger after insert on auger_checks for each row execute function push_on_auger();

create or replace function push_on_decision() returns trigger language plpgsql security definer set search_path = public as $$
declare mins text := new.final->>'minutes_per_block'; lt text := new.final->>'litres_per_tree';
begin
  perform fm360_push(new.farm_id, array['supervisor', 'owner', 'manager'], 'decision',
    case when new.status = 'skipped' then '⛔ No irrigation today' else '✅ Irrigation approved — go ahead' end,
    case when new.status = 'skipped' then coalesce(new.note, 'Management decided not to irrigate today.')
         else 'All blocks ' || coalesce(mins, '?') || ' min (about ' || coalesce(lt, '?') || ' L per tree).' || coalesce(' ' || new.note, '') end,
    '/', 'decision-' || new.decision_date, new.approved_by);
  return new;
end $$;
create trigger push_on_decision after insert or update of status, final, note on irrigation_decisions for each row execute function push_on_decision();

create or replace function push_on_program_done() returns trigger language plpgsql security definer set search_path = public as $$
declare t text; who text;
begin
  if member_role(new.farm_id) in ('owner', 'manager') then return new; end if;   -- only tell management what Levy did
  select title into t from farm_program_items where id = new.item_id;
  select full_name into who from profiles where id = new.recorded_by;
  perform fm360_push(new.farm_id, array['owner', 'manager'], 'program_done', '🌱 ' || coalesce(t, 'Program task') || (case when new.status = 'skipped' then ' skipped' else ' done' end),
    coalesce(who, 'Supervisor') || ' recorded it on ' || to_char(new.done_on, 'DD Mon') || '.', '/admin/fertiliser', 'program-done-' || new.item_id);
  return new;
end $$;
create trigger push_on_program_done after insert on farm_program_done for each row execute function push_on_program_done();

-- Morning reminders (05:30 farm time; scheduled below)
create or replace function fm360_morning_push() returns int language plpgsql security definer set search_path = public as $$
declare f record; d date; mon date; titles text; n int := 0;
begin
  for f in select id, timezone from farms where active loop
    d := (now() at time zone f.timezone)::date; mon := date_trunc('week', d)::date;
    if exists (select 1 from irrigation_fields where farm_id = f.id and active) then
      if not exists (select 1 from irrigation_decisions where farm_id = f.id and decision_date = d) then
        n := n + fm360_push(f.id, array['owner', 'manager'], 'morning_approval', '💧 Irrigation program waiting',
          'Today''s irrigation program is ready for your approval in FM360.', '/admin', 'program-' || d);
      end if;
      if not exists (select 1 from auger_checks where farm_id = f.id and check_date = d) then
        n := n + fm360_push(f.id, array['supervisor'], 'morning_auger', '🖐 Soil check',
          'Good morning! Please do the soil check with the auger before irrigating.', '/levy/auger', 'auger-' || d);
      end if;
    end if;
    if extract(isodow from d) in (1, 4) then   -- Monday and Thursday
      select string_agg(i.title, ', ' order by i.item_date) into titles from farm_program_items i
      where i.farm_id = f.id and i.active and i.kind in ('fertiliser', 'soil', 'foliar')
        and i.item_date between mon - 28 and mon + 6
        and not exists (select 1 from farm_program_done x where x.item_id = i.id);
      if titles is not null then
        n := n + fm360_push(f.id, array['owner', 'manager', 'supervisor'], 'fertiliser', '🌱 Fertiliser this week', titles || ' — open FM360 for the amounts.', '/', 'fert-' || mon);
      end if;
    end if;
  end loop;
  return n;
end $$;
revoke execute on function fm360_morning_push() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'fm360-morning-push';
    perform cron.schedule('fm360-morning-push', '30 3 * * *', 'select public.fm360_morning_push()');   -- 03:30 UTC = 05:30 South Africa
  end if;
exception when others then raise notice 'Morning reminders not scheduled: %', sqlerrm;
end $$;

select jsonb_build_object('pg_net', exists (select 1 from pg_namespace where nspname = 'net'),
                          'pg_cron', exists (select 1 from pg_namespace where nspname = 'cron'),
                          'morning_job', exists (select 1 from pg_namespace where nspname = 'cron') ) as notifications_ready;
