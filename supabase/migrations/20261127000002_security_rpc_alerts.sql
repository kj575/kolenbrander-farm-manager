-- =====================================================================
-- Row level security, operator RPCs, daily aggregation, alerts, storage
-- =====================================================================

-- ---------------------------------------------------------------------
-- Enable RLS on every table
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Read access for every active user; write access for admin only.
do $$
declare t text;
begin
  foreach t in array array['farm','varieties','blocks','irrigation_targets','app_settings','meters','rain_gauges',
                           'instructions','irrigation_sessions','session_blocks','daily_reports','rainfall','problems',
                           'instruction_acks','meter_readings','dams','dam_levels','abstraction_limits','harvests',
                           'input_applications','soil_moisture_readings','electricity_costs','profiles']
  loop
    execute format('create policy %I on %I for select to authenticated using (is_active_user())', t || '_read', t);
    execute format('create policy %I on %I for insert to authenticated with check (is_admin())', t || '_admin_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_admin()) with check (is_admin())', t || '_admin_upd', t);
  end loop;
  foreach t in array array['import_batches','import_messages','import_candidates','device_sync_status','audit_log']
  loop
    execute format('create policy %I on %I for select to authenticated using (is_admin())', t || '_admin_read', t);
  end loop;
  foreach t in array array['import_batches','import_messages','import_candidates']
  loop
    execute format('create policy %I on %I for insert to authenticated with check (is_admin())', t || '_admin_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_admin()) with check (is_admin())', t || '_admin_upd', t);
  end loop;
end $$;

-- Operator (Levy) write rights — insert only, own rows.
create policy rainfall_operator_ins on rainfall for insert to authenticated
  with check (is_operator() and recorded_by = auth.uid() and source = 'app' and not void);
create policy problems_operator_ins on problems for insert to authenticated
  with check (is_operator() and reported_by = auth.uid() and status = 'reported');
create policy acks_operator_ins on instruction_acks for insert to authenticated
  with check (is_operator() and user_id = auth.uid());
create policy acks_operator_upd on instruction_acks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy meter_readings_operator_ins on meter_readings for insert to authenticated
  with check (is_operator() and recorded_by = auth.uid());
create policy dam_levels_operator_ins on dam_levels for insert to authenticated
  with check (is_operator() and recorded_by = auth.uid());
create policy device_sync_own on device_sync_status for insert to authenticated
  with check (user_id = auth.uid());
create policy device_sync_own_upd on device_sync_status for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
-- Operators only see their own profile row beyond names (all active users can read names).

-- No DELETE policies exist anywhere: nothing can be deleted through the API.

-- ---------------------------------------------------------------------
-- submit_session — the single, idempotent, atomic write path used by the
-- phone for START and STOP (and re-sent safely after offline periods).
-- ---------------------------------------------------------------------
create or replace function submit_session(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p->>'id')::uuid;
  existing irrigation_sessions;
  b jsonb;
  v_admin boolean := is_admin();
begin
  if not is_operator() then raise exception 'Not allowed'; end if;
  select * into existing from irrigation_sessions where id = v_id;

  if existing.id is not null and existing.status <> 'in_progress' and not v_admin then
    -- Already completed: an offline re-send of the same record is a no-op.
    return jsonb_build_object('id', v_id, 'status', existing.status, 'duplicate', true);
  end if;

  if existing.id is null then
    insert into irrigation_sessions(id, farm_date, meter_id, instruction_id, started_at, opening_reading,
        opening_photo_path, opening_matches_previous, blocks_simultaneous, comments, device_id, operator_id)
    values (v_id, (p->>'farm_date')::date, (p->>'meter_id')::uuid, nullif(p->>'instruction_id','')::uuid,
        (p->>'started_at')::timestamptz, (p->>'opening_reading')::numeric, p->>'opening_photo_path',
        (p->>'opening_matches_previous')::boolean, coalesce((p->>'blocks_simultaneous')::int, 2),
        p->>'comments', p->>'device_id', auth.uid());
  end if;

  -- per-block lines (planned at START, actual at STOP)
  for b in select * from jsonb_array_elements(coalesce(p->'blocks', '[]'::jsonb)) loop
    insert into session_blocks(session_id, block_code, planned_minutes, actual_minutes, completed)
    values (v_id, b->>'block_code', (b->>'planned_minutes')::int, (b->>'actual_minutes')::int,
            coalesce((b->>'completed')::boolean, false))
    on conflict (session_id, block_code) do update
      set planned_minutes = coalesce(excluded.planned_minutes, session_blocks.planned_minutes),
          actual_minutes  = excluded.actual_minutes,
          completed       = excluded.completed;
  end loop;

  if (p->>'closing_reading') is not null then
    update irrigation_sessions set
      closing_reading = (p->>'closing_reading')::numeric,
      closing_photo_path = coalesce(p->>'closing_photo_path', closing_photo_path),
      ended_at = coalesce((p->>'ended_at')::timestamptz, now()),
      blocks_simultaneous = coalesce((p->>'blocks_simultaneous')::int, blocks_simultaneous),
      interruption_minutes = coalesce((p->>'interruption_minutes')::int, 0),
      comments = coalesce(p->>'comments', comments),
      status = 'completed'
    where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'status', (select status from irrigation_sessions where id = v_id), 'duplicate', false);
end $$;

-- submit_daily_report — idempotent; one report per day.
create or replace function submit_daily_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d date := (p->>'farm_date')::date;
  existing daily_reports;
begin
  if not is_operator() then raise exception 'Not allowed'; end if;
  select * into existing from daily_reports where farm_date = d;
  if existing.id is not null and existing.status in ('approved','void') then
    return jsonb_build_object('id', existing.id, 'status', existing.status, 'duplicate', true);
  end if;
  if existing.id is null then
    insert into daily_reports(id, farm_date, status, no_irrigation, no_irrigation_reason, no_irrigation_note,
        comments, submitted_by, submitted_at)
    values ((p->>'id')::uuid, d, 'submitted', coalesce((p->>'no_irrigation')::boolean, false),
        nullif(p->>'no_irrigation_reason','')::no_irrigation_reason, p->>'no_irrigation_note',
        p->>'comments', auth.uid(), coalesce((p->>'submitted_at')::timestamptz, now()));
  else
    update daily_reports set status = 'submitted',
        no_irrigation = coalesce((p->>'no_irrigation')::boolean, false),
        no_irrigation_reason = nullif(p->>'no_irrigation_reason','')::no_irrigation_reason,
        no_irrigation_note = p->>'no_irrigation_note',
        comments = p->>'comments', submitted_by = auth.uid(),
        submitted_at = coalesce((p->>'submitted_at')::timestamptz, now())
    where id = existing.id;
  end if;
  return jsonb_build_object('farm_date', d, 'status', 'submitted');
end $$;

-- ---------------------------------------------------------------------
-- Daily aggregation (used by alerts and reports).
-- Water per day = sum over completed sessions of (closing - opening).
-- Each session is an independent meter interval, so multiple sessions
-- never double count. Trees counted once per block per day.
-- ---------------------------------------------------------------------
create or replace view v_daily_irrigation with (security_invoker = true) as
with s as (
  select s.* from irrigation_sessions s
  join meters m on m.id = s.meter_id and m.kind = 'orchard_irrigation'
  where s.status = 'completed'
), w as (
  select farm_date, count(*) sessions, sum(closing_reading - opening_reading) * 1000 as litres,
         max(target_litres_per_tree) target_lpt, bool_or(confidence <> 'confirmed') has_estimates
  from s group by farm_date
), b as (
  select s.farm_date, sb.block_code, max(sb.trees_snapshot) trees, max(sb.hectares_snapshot) ha
  from s join session_blocks sb on sb.session_id = s.id
  where sb.completed group by s.farm_date, sb.block_code
), bt as (
  select farm_date, count(*) blocks, sum(trees) trees, sum(ha) hectares from b group by farm_date
)
select w.farm_date, w.sessions, w.litres, bt.blocks, bt.trees, bt.hectares, w.target_lpt,
       bt.trees * w.target_lpt as target_litres,
       case when bt.trees * w.target_lpt > 0 then round(w.litres / (bt.trees * w.target_lpt) * 100, 2) end as pct_of_target,
       w.has_estimates
from w left join bt using (farm_date);

-- ---------------------------------------------------------------------
-- Alerts (configurable via app_settings 'alerts')
-- ---------------------------------------------------------------------
create or replace function current_alerts(p_days int default 14)
returns table(code text, severity text, farm_date date, message text, ref_id text)
language plpgsql stable security definer set search_path = public as $$
declare
  cfg jsonb := coalesce((select value from app_settings where key = 'alerts'), '{}'::jsonb);
  en jsonb := coalesce(cfg->'enabled', '{}'::jsonb);
  today date := sa_date(now());
  cutoff_hour int := coalesce((cfg->>'report_cutoff_hour')::int, 18);
  tol numeric := coalesce((cfg->>'opening_tolerance_m3')::numeric, 0.5);
  unsync_h int := coalesce((cfg->>'unsynced_hours')::int, 6);
  last_day date;
begin
  if not (is_admin() or is_service_role()) then raise exception 'Only management can view alerts'; end if;
  last_day := case when extract(hour from now() at time zone 'Africa/Johannesburg') >= cutoff_hour then today else today - 1 end;

  -- 1. Missing scheduled reports
  if coalesce((en->>'missing_report')::boolean, true) then
    return query
    select 'missing_report', 'red', d::date,
           'No irrigation report for ' || to_char(d, 'DD Mon YYYY') || ' (irrigation was scheduled)', i.id::text
      from generate_series(today - p_days, last_day, interval '1 day') d
      join instructions i on d::date between i.valid_from and i.valid_to and not i.cancelled and not i.suspended
     where not exists (select 1 from daily_reports r where r.farm_date = d::date and r.status <> 'void')
       and not exists (select 1 from irrigation_sessions s where s.farm_date = d::date and s.status = 'completed');
  end if;

  -- 2. Opening reading does not match previous closing (unaccounted water)
  if coalesce((en->>'opening_mismatch')::boolean, true) then
    return query
    with x as (
      select s.id, s.farm_date, s.opening_reading,
             lag(s.closing_reading) over (partition by s.meter_id order by s.opening_reading, s.farm_date) prev_close
        from irrigation_sessions s where s.status = 'completed'
    )
    select 'opening_mismatch', case when abs(opening_reading - prev_close) > tol * 10 then 'red' else 'orange' end,
           x.farm_date,
           'Opening ' || opening_reading || ' m³ ≠ previous closing ' || prev_close || ' m³ (difference '
             || round(opening_reading - prev_close, 3) || ' m³ unaccounted)', x.id::text
      from x where prev_close is not null and abs(opening_reading - prev_close) > tol
       and x.farm_date >= today - p_days;
  end if;

  -- 3. Unusual consumption vs target / limits (rain or instruction reductions are
  --    already reflected in the target, suspended days are excluded)
  if coalesce((en->>'unusual_consumption')::boolean, true) then
    return query
    select 'unusual_consumption',
           case when v.pct_of_target < t.orange_min_pct or v.pct_of_target > t.red_above_pct then 'red' else 'orange' end,
           v.farm_date,
           'Water applied ' || round(v.litres) || ' L = ' || v.pct_of_target || '% of target', null::text
      from v_daily_irrigation v, lateral (select * from target_on(v.farm_date)) t
     where v.farm_date >= today - p_days
       and (v.pct_of_target < t.green_min_pct or v.pct_of_target > t.green_max_pct)
       and not exists (select 1 from instructions i where v.farm_date between i.valid_from and i.valid_to
                        and i.suspended and not i.cancelled);
    return query
    select 'limit_exceeded', 'red', v.farm_date,
           'Daily consumption ' || round(v.litres) || ' L exceeds the limit of ' || t.daily_limit_litres || ' L', null::text
      from v_daily_irrigation v, lateral (select * from target_on(v.farm_date)) t
     where v.farm_date >= today - p_days and t.daily_limit_litres is not null and v.litres > t.daily_limit_litres;
  end if;

  -- 4. Instructions not received / not completed
  if coalesce((en->>'instruction_incomplete')::boolean, true) then
    return query
    select 'instruction_not_received', 'orange', i.valid_from, 'Instruction "' || i.title || '" not yet acknowledged', i.id::text
      from instructions i
     where not i.cancelled and i.valid_from <= today and i.valid_to >= today - p_days
       and not exists (select 1 from instruction_acks a where a.instruction_id = i.id);
    return query
    select 'instruction_incomplete', 'orange', i.valid_to, 'Instruction "' || i.title || '" not confirmed as completed', i.id::text
      from instructions i
     where not i.cancelled and not i.suspended and i.valid_to < today and i.valid_to >= today - p_days
       and not exists (select 1 from instruction_acks a where a.instruction_id = i.id and a.completed_at is not null);
  end if;

  -- 5. Missing meter photos
  if coalesce((en->>'missing_photo')::boolean, true) then
    return query
    select 'missing_photo', 'orange', s.farm_date,
           'Meter photo missing (' || concat_ws(' & ', case when s.opening_photo_path is null then 'opening' end,
                                                     case when s.closing_photo_path is null then 'closing' end) || ')', s.id::text
      from irrigation_sessions s
     where s.status = 'completed' and s.source = 'app' and s.farm_date >= today - p_days
       and (s.opening_photo_path is null or s.closing_photo_path is null);
  end if;

  -- 6. Open problems (leaks, equipment)
  if coalesce((en->>'open_problem')::boolean, true) then
    return query
    select 'open_problem', case when p.severity >= 3 or p.category in ('pump_failure','electricity_failure','water_shortage') then 'red' else 'orange' end,
           p.farm_date, initcap(replace(p.category::text, '_', ' ')) || coalesce(' – block ' || p.block_code, '') || coalesce(': ' || p.description, ''), p.id::text
      from problems p where p.status <> 'resolved';
  end if;

  -- 7. Offline records not synchronised
  if coalesce((en->>'unsynced')::boolean, true) then
    return query
    select 'unsynced', 'orange', sa_date(d.oldest_pending_at),
           d.pending_count || ' record(s) on a phone not yet synchronised since ' || to_char(d.oldest_pending_at at time zone 'Africa/Johannesburg', 'DD Mon HH24:MI'),
           d.device_id
      from device_sync_status d
     where d.pending_count > 0 and d.oldest_pending_at < now() - make_interval(hours => unsync_h);
    return query
    select 'sync_rejected', 'red', sa_date(d.last_sync_at),
           d.failed_count || ' record(s) from a phone were rejected by the server (e.g. closing lower than opening). Review with the operator.',
           d.device_id
      from device_sync_status d where d.failed_count > 0;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Photo storage — private bucket, readable by active users only.
-- Uploads allowed for operators; files are never overwritten or deleted.
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('farm-photos', 'farm-photos', false)
on conflict (id) do nothing;

create policy farm_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'farm-photos' and public.is_active_user());
create policy farm_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'farm-photos' and public.is_operator());

-- ---------------------------------------------------------------------
-- New auth users get an INACTIVE operator profile.  They can see nothing
-- until management activates them (User management screen), so an
-- accidental public sign-up never exposes farm data.  The role is never
-- taken from user-supplied metadata.
-- ---------------------------------------------------------------------
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, full_name, role, active)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), 'operator', false)
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

grant execute on function submit_session(jsonb), submit_daily_report(jsonb), apply_correction(text, uuid, jsonb, text),
  correct_session_block(uuid, text, int, int, boolean, text), approve_import_candidate(uuid, text), current_alerts(int)
  to authenticated;
revoke execute on function submit_session(jsonb), submit_daily_report(jsonb), apply_correction(text, uuid, jsonb, text),
  correct_session_block(uuid, text, int, int, boolean, text), approve_import_candidate(uuid, text), current_alerts(int)
  from anon, public;
