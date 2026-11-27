-- =====================================================================
-- FM360 migration 2: row-level security, irrigation RPCs, aggregation,
-- alerts, photo storage, onboarding of users and farms.
-- =====================================================================

do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Farm-scoped tables: members read, managers write. (Nothing has a DELETE policy.)
do $$ declare t text; begin
  foreach t in array array['varieties','orchards','blocks','irrigation_targets','app_settings','meters','rain_gauges',
    'instructions','instruction_acks','irrigation_sessions','session_blocks','daily_reports','rainfall','problems',
    'meter_readings','dams','dam_levels','abstraction_limits','harvests','programmes','input_applications',
    'soil_moisture_readings','equipment','inventory_items','inventory_movements','electricity_costs']
  loop
    execute format('create policy %I on %I for select to authenticated using (is_farm_member(farm_id))', t || '_read', t);
    execute format('create policy %I on %I for insert to authenticated with check (is_farm_manager(farm_id))', t || '_mgr_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id))', t || '_mgr_upd', t);
  end loop;
  -- management-only tables
  foreach t in array array['import_batches','import_messages','import_candidates','device_sync_status','audit_log','financial_transactions'] loop
    execute format('create policy %I on %I for select to authenticated using (is_farm_manager(farm_id))', t || '_mgr_read', t);
  end loop;
  foreach t in array array['import_batches','import_messages','import_candidates','financial_transactions'] loop
    execute format('create policy %I on %I for insert to authenticated with check (is_farm_manager(farm_id))', t || '_mgr_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id))', t || '_mgr_upd', t);
  end loop;
end $$;

-- Supervisor (e.g. Levy) capture rights: insert-only, own rows
create policy rainfall_capture_ins on rainfall for insert to authenticated
  with check (is_farm_capturer(farm_id) and recorded_by = auth.uid() and source = 'app' and not void);
create policy problems_capture_ins on problems for insert to authenticated
  with check (is_farm_capturer(farm_id) and reported_by = auth.uid() and status = 'reported');
create policy acks_capture_ins on instruction_acks for insert to authenticated
  with check (is_farm_capturer(farm_id) and user_id = auth.uid());
create policy acks_capture_upd on instruction_acks for update to authenticated
  using (user_id = auth.uid() and is_farm_member(farm_id)) with check (user_id = auth.uid());
create policy meter_readings_capture_ins on meter_readings for insert to authenticated
  with check (is_farm_capturer(farm_id) and recorded_by = auth.uid());
create policy dam_levels_capture_ins on dam_levels for insert to authenticated
  with check (is_farm_capturer(farm_id) and recorded_by = auth.uid());
create policy device_sync_own_ins on device_sync_status for insert to authenticated
  with check (user_id = auth.uid() and is_farm_member(farm_id));
create policy device_sync_own_upd on device_sync_status for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and is_farm_member(farm_id));

-- Platform tables
create policy crops_read on crops for select to authenticated using (true);
create policy crops_admin on crops for all to authenticated using (is_platform_admin()) with check (is_platform_admin());
create policy plans_read on subscription_plans for select to authenticated using (true);
create policy farms_read on farms for select to authenticated using (is_farm_member(id) or is_platform_admin());
create policy farms_upd on farms for update to authenticated using (is_farm_manager(id)) with check (is_farm_manager(id));
create policy orgs_read on organisations for select to authenticated
  using (is_platform_admin() or exists (select 1 from farms f where f.organisation_id = organisations.id and is_farm_member(f.id)));
create policy orgs_upd on organisations for update to authenticated
  using (exists (select 1 from farms f where f.organisation_id = organisations.id and member_role(f.id) = 'owner'));
create policy members_read on farm_members for select to authenticated using (is_farm_member(farm_id));
create policy members_ins on farm_members for insert to authenticated with check (is_farm_manager(farm_id));
create policy members_upd on farm_members for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy profiles_read on profiles for select to authenticated using (
  id = auth.uid() or is_platform_admin() or exists (
    select 1 from farm_members a join farm_members b on a.farm_id = b.farm_id
     where a.user_id = auth.uid() and a.active and b.user_id = profiles.id));
create policy profiles_upd_own on profiles for update to authenticated using (id = auth.uid())
  with check (id = auth.uid());

-- Users cannot raise their own platform privileges; only owners grant ownership or pay access.
create or replace function profile_guard() returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and not (is_platform_admin() or is_service_role()) and
     (new.is_platform_admin is distinct from old.is_platform_admin or new.can_create_farms is distinct from old.can_create_farms) then
    raise exception 'Not allowed to change platform privileges';
  end if;
  return new;
end $$;
create trigger profiles_guard before update on profiles for each row execute function profile_guard();

create or replace function member_guard() returns trigger language plpgsql as $$
begin
  if is_service_role() or is_platform_admin() then return new; end if;
  if member_role(new.farm_id) <> 'owner' and (new.role = 'owner' or new.can_view_pay
       or (tg_op = 'UPDATE' and (old.role = 'owner' or old.can_view_pay is distinct from new.can_view_pay))) then
    raise exception 'Only the farm owner can grant ownership or access to confidential pay information';
  end if;
  if tg_op = 'UPDATE' and old.user_id = auth.uid() and (new.role <> old.role or not new.active) then
    raise exception 'You cannot change your own role or deactivate yourself';
  end if;
  return new;
end $$;
create trigger farm_members_guard before insert or update on farm_members for each row execute function member_guard();

-- ---------------------------------------------------------------------
-- Onboarding: create a farm (caller becomes owner) — basis for future
-- self-service subscriptions.
-- ---------------------------------------------------------------------
create or replace function create_farm(p_name text, p_organisation uuid default null, p_org_name text default null,
                                       p_crop_code text default null, p_location text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_org uuid := p_organisation; v_farm uuid;
begin
  if not (is_platform_admin() or (select can_create_farms from profiles where id = auth.uid())
          or (v_org is not null and exists (select 1 from farms f where f.organisation_id = v_org and member_role(f.id) = 'owner'))) then
    raise exception 'Your account is not allowed to register farms';
  end if;
  if v_org is null then
    insert into organisations(name, plan_code) values (coalesce(p_org_name, p_name), null) returning id into v_org;
  end if;
  insert into farms(organisation_id, name, location, primary_crop_id)
  values (v_org, p_name, p_location, (select id from crops where code = p_crop_code)) returning id into v_farm;
  insert into farm_members(farm_id, user_id, role, can_view_pay) values (v_farm, auth.uid(), 'owner', true);
  perform seed_farm_defaults(v_farm);
  return v_farm;
end $$;

-- Default settings every new farm starts with (all editable per farm)
create or replace function seed_farm_defaults(f uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into app_settings(farm_id, key, value, description) values
  (f, 'alerts', '{"enabled": {"missing_report": true, "opening_mismatch": true, "unusual_consumption": true, "instruction_incomplete": true,
     "missing_photo": true, "open_problem": true, "unsynced": true, "attendance": true, "payroll": true},
     "report_cutoff_hour": 18, "opening_tolerance_m3": 0.5, "unsynced_hours": 6,
     "email": {"enabled": false, "recipients": [], "min_severity": "red", "quiet_start_hour": 20, "quiet_end_hour": 6}}', 'Alert switches and thresholds'),
  (f, 'rainfall', '{"effective_rainfall_pct": null, "approved_by": null, "approved_on": null}', 'Effective rainfall (management approval required)'),
  (f, 'irrigation_defaults', '{"blocks_simultaneous": 2, "minutes_per_block": 30}', 'Defaults for the operator screen'),
  (f, 'privacy', '{"attendance_photo_retention_days": 1095, "location_capture": false,
     "privacy_notice": "Attendance photographs are taken only to prove who clocked in and out, for wage calculation and labour-law record keeping (BCEA s31). They are seen only by authorised farm management and supervisors, are not used for facial recognition, are not sent to AI services, and are deleted after the retention period."}', 'POPIA settings'),
  (f, 'payroll', '{"week_starts": 1, "default_unpaid_break_minutes": 60, "late_after": "07:15", "early_before": "16:00",
     "unusual_clock_in_before": "05:00", "unusual_clock_out_after": "20:00", "max_shift_hours": 14}', 'Payroll and attendance rules')
  on conflict do nothing;
end $$;

-- ---------------------------------------------------------------------
-- Irrigation write path for the phone (idempotent, atomic)
-- ---------------------------------------------------------------------
create or replace function submit_session(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p->>'id')::uuid; v_farm uuid := (p->>'farm_id')::uuid;
  existing irrigation_sessions; b jsonb;
begin
  select * into existing from irrigation_sessions where id = v_id;
  if existing.id is not null then v_farm := existing.farm_id; end if;
  if v_farm is null or not is_farm_capturer(v_farm) then raise exception 'Not allowed'; end if;
  if existing.id is not null and existing.status <> 'in_progress' and not is_farm_manager(v_farm) then
    return jsonb_build_object('id', v_id, 'status', existing.status, 'duplicate', true);
  end if;
  if existing.id is null then
    insert into irrigation_sessions(id, farm_id, farm_date, meter_id, instruction_id, started_at, opening_reading,
        opening_photo_path, opening_matches_previous, blocks_simultaneous, comments, device_id, operator_id)
    values (v_id, v_farm, (p->>'farm_date')::date, (p->>'meter_id')::uuid, nullif(p->>'instruction_id','')::uuid,
        (p->>'started_at')::timestamptz, (p->>'opening_reading')::numeric, p->>'opening_photo_path',
        (p->>'opening_matches_previous')::boolean, coalesce((p->>'blocks_simultaneous')::int, 2),
        p->>'comments', p->>'device_id', auth.uid());
  end if;
  for b in select * from jsonb_array_elements(coalesce(p->'blocks', '[]'::jsonb)) loop
    insert into session_blocks(farm_id, session_id, block_code, planned_minutes, actual_minutes, completed)
    values (v_farm, v_id, b->>'block_code', (b->>'planned_minutes')::int, (b->>'actual_minutes')::int, coalesce((b->>'completed')::boolean, false))
    on conflict (session_id, block_code) do update
      set planned_minutes = coalesce(excluded.planned_minutes, session_blocks.planned_minutes),
          actual_minutes = excluded.actual_minutes, completed = excluded.completed;
  end loop;
  if (p->>'closing_reading') is not null then
    update irrigation_sessions set
      closing_reading = (p->>'closing_reading')::numeric,
      closing_photo_path = coalesce(p->>'closing_photo_path', closing_photo_path),
      ended_at = coalesce((p->>'ended_at')::timestamptz, now()),
      blocks_simultaneous = coalesce((p->>'blocks_simultaneous')::int, blocks_simultaneous),
      interruption_minutes = coalesce((p->>'interruption_minutes')::int, 0),
      comments = coalesce(p->>'comments', comments), status = 'completed'
    where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'status', (select status from irrigation_sessions where id = v_id), 'duplicate', false);
end $$;

create or replace function submit_daily_report(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_farm uuid := (p->>'farm_id')::uuid; d date := (p->>'farm_date')::date; existing daily_reports;
begin
  if v_farm is null or not is_farm_capturer(v_farm) then raise exception 'Not allowed'; end if;
  select * into existing from daily_reports where farm_id = v_farm and farm_date = d;
  if existing.id is not null and existing.status in ('approved','void') then
    return jsonb_build_object('id', existing.id, 'status', existing.status, 'duplicate', true);
  end if;
  if existing.id is null then
    insert into daily_reports(id, farm_id, farm_date, status, no_irrigation, no_irrigation_reason, no_irrigation_note, comments, submitted_by, submitted_at)
    values ((p->>'id')::uuid, v_farm, d, 'submitted', coalesce((p->>'no_irrigation')::boolean, false),
      nullif(p->>'no_irrigation_reason','')::no_irrigation_reason, p->>'no_irrigation_note', p->>'comments', auth.uid(),
      coalesce((p->>'submitted_at')::timestamptz, now()));
  else
    update daily_reports set status = 'submitted', no_irrigation = coalesce((p->>'no_irrigation')::boolean, false),
      no_irrigation_reason = nullif(p->>'no_irrigation_reason','')::no_irrigation_reason, no_irrigation_note = p->>'no_irrigation_note',
      comments = p->>'comments', submitted_by = auth.uid(), submitted_at = coalesce((p->>'submitted_at')::timestamptz, now())
    where id = existing.id;
  end if;
  return jsonb_build_object('farm_date', d, 'status', 'submitted');
end $$;

-- ---------------------------------------------------------------------
-- Management corrections (reason required, audited)
-- ---------------------------------------------------------------------
create or replace function apply_correction(p_table text, p_id uuid, p_changes jsonb, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare allowed_cols text[]; k text; sets text := ''; v_farm uuid;
begin
  if p_table not in ('irrigation_sessions','daily_reports','rainfall','problems') then
    raise exception 'Table % cannot be corrected through this function', p_table;
  end if;
  execute format('select farm_id from %I where id = $1', p_table) into v_farm using p_id;
  if v_farm is null then raise exception 'Record not found'; end if;
  if not is_farm_manager(v_farm) then raise exception 'Only management can correct records'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required for every correction'; end if;
  allowed_cols := case p_table
    when 'irrigation_sessions' then array['farm_date','started_at','ended_at','opening_reading','closing_reading','blocks_simultaneous',
      'interruption_minutes','operating_minutes_override','comments','status','confidence','meter_id','target_litres_per_tree','opening_photo_path','closing_photo_path']
    when 'daily_reports' then array['status','no_irrigation','no_irrigation_reason','no_irrigation_note','comments']
    when 'rainfall' then array['farm_date','mm','gauge_id','comments','void']
    when 'problems' then array['category','block_code','description','status','severity','resolution_note'] end;
  for k in select jsonb_object_keys(p_changes) loop
    if not k = any(allowed_cols) then raise exception 'Field % cannot be corrected', k; end if;
    sets := sets || case when sets = '' then '' else ', ' end
         || format('%I = (jsonb_populate_record(null::%I, %L::jsonb)).%I', k, p_table, jsonb_build_object(k, p_changes->k), k);
  end loop;
  if sets = '' then raise exception 'No changes supplied'; end if;
  perform set_config('app.correction_reason', p_reason, true);
  execute format('update %I set %s where id = %L', p_table, sets, p_id);
  perform set_config('app.correction_reason', '', true);
end $$;

create or replace function correct_session_block(p_session uuid, p_block text, p_planned int, p_actual int, p_completed boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from irrigation_sessions where id = p_session;
  if not is_farm_manager(v_farm) then raise exception 'Only management can correct records'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required for every correction'; end if;
  perform set_config('app.correction_reason', p_reason, true);
  insert into session_blocks(farm_id, session_id, block_code, planned_minutes, actual_minutes, completed)
  values (v_farm, p_session, p_block, p_planned, p_actual, p_completed)
  on conflict (session_id, block_code) do update
    set planned_minutes = excluded.planned_minutes, actual_minutes = excluded.actual_minutes, completed = excluded.completed;
  perform set_config('app.correction_reason', '', true);
end $$;

-- ---------------------------------------------------------------------
-- Approve a historical import candidate into the permanent records
-- ---------------------------------------------------------------------
create or replace function approve_import_candidate(p_id uuid, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c import_candidates; v_rec uuid := gen_random_uuid(); v_meter uuid; v_code text; v_codes text[];
begin
  select * into c from import_candidates where id = p_id for update;
  if c.id is null then raise exception 'Candidate not found'; end if;
  if not is_farm_manager(c.farm_id) then raise exception 'Only management can approve imports'; end if;
  if c.status <> 'pending' then raise exception 'Candidate already %', c.status; end if;
  if c.farm_date is null then raise exception 'Date must be confirmed before import'; end if;
  if c.kind = 'irrigation' then
    if c.opening_reading is null or c.closing_reading is null then
      raise exception 'Opening and closing readings are both required — missing readings are never invented';
    end if;
    if c.closing_reading < c.opening_reading then raise exception 'Closing reading is lower than opening reading'; end if;
    select id into v_meter from meters where farm_id = c.farm_id and kind = 'orchard_irrigation'
      and installed_on <= c.farm_date and (removed_on is null or removed_on >= c.farm_date) order by is_primary desc limit 1;
    if v_meter is null then raise exception 'No orchard meter installed on %', c.farm_date; end if;
    if exists (select 1 from irrigation_sessions s where s.meter_id = v_meter and s.status = 'completed'
                and s.opening_reading < c.closing_reading and s.closing_reading > c.opening_reading) then
      raise exception 'Meter range % – % overlaps an existing record (possible duplicate)', c.opening_reading, c.closing_reading;
    end if;
    insert into irrigation_sessions(id, farm_id, farm_date, meter_id, opening_reading, closing_reading, status, source, confidence,
        source_ref, comments, opening_photo_path, closing_photo_path)
    values (v_rec, c.farm_id, c.farm_date, v_meter, c.opening_reading, c.closing_reading, 'completed', 'whatsapp_import', c.confidence,
        c.source_ref, p_note, c.photo_paths[1], c.photo_paths[2]);
    v_codes := coalesce(nullif(c.block_codes, '{}'),
      case when c.blocks_count is null or c.blocks_count >= (select count(*) from blocks where farm_id = c.farm_id and effective_to is null)
           then (select array_agg(block_code order by sort_order) from blocks where farm_id = c.farm_id
                   and effective_from <= c.farm_date and (effective_to is null or effective_to >= c.farm_date)) end);
    if v_codes is null then raise exception 'Blocks irrigated must be specified when not all blocks were irrigated'; end if;
    foreach v_code in array v_codes loop
      insert into session_blocks(farm_id, session_id, block_code, planned_minutes, actual_minutes, completed)
      values (c.farm_id, v_rec, v_code, c.minutes_per_block, c.minutes_per_block, true);
    end loop;
    insert into daily_reports(id, farm_id, farm_date, status, source, approved_by, approved_at, comments)
    values (gen_random_uuid(), c.farm_id, c.farm_date, 'approved', 'whatsapp_import', auth.uid(), now(), 'Imported from WhatsApp history')
    on conflict (farm_id, farm_date) do nothing;
  elsif c.kind = 'rainfall' then
    if c.rainfall_mm is null then raise exception 'Rainfall amount missing'; end if;
    insert into rainfall(id, farm_id, farm_date, mm, source, source_ref, comments)
    values (v_rec, c.farm_id, c.farm_date, c.rainfall_mm, 'whatsapp_import', c.source_ref, p_note);
  else
    raise exception 'Only irrigation and rainfall candidates create records; mark other kinds reviewed instead';
  end if;
  update import_candidates set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), review_note = p_note,
         imported_record_id = v_rec where id = p_id;
  return v_rec;
end $$;

-- ---------------------------------------------------------------------
-- Daily aggregation per farm (alerts, reports)
-- ---------------------------------------------------------------------
create or replace view v_daily_irrigation with (security_invoker = true) as
with s as (
  select s.* from irrigation_sessions s join meters m on m.id = s.meter_id and m.kind = 'orchard_irrigation' where s.status = 'completed'
), w as (
  select farm_id, farm_date, count(*) sessions, sum(closing_reading - opening_reading) * 1000 as litres,
         max(target_litres_per_tree) target_lpt, bool_or(confidence <> 'confirmed') has_estimates
    from s group by farm_id, farm_date
), b as (
  select s.farm_id, s.farm_date, sb.block_code, max(sb.trees_snapshot) trees, max(sb.hectares_snapshot) ha
    from s join session_blocks sb on sb.session_id = s.id where sb.completed group by s.farm_id, s.farm_date, sb.block_code
), bt as (
  select farm_id, farm_date, count(*) blocks, sum(trees) trees, sum(ha) hectares from b group by farm_id, farm_date
)
select w.farm_id, w.farm_date, w.sessions, w.litres, bt.blocks, bt.trees, bt.hectares, w.target_lpt,
       bt.trees * w.target_lpt as target_litres,
       case when bt.trees * w.target_lpt > 0 then round(w.litres / (bt.trees * w.target_lpt) * 100, 2) end as pct_of_target,
       w.has_estimates
from w left join bt using (farm_id, farm_date);

-- ---------------------------------------------------------------------
-- Irrigation alerts for one farm (HR alerts are added in migration 3)
-- ---------------------------------------------------------------------
create or replace function irrigation_alerts(p_farm uuid, p_days int default 14)
returns table(code text, severity text, farm_date date, message text, ref_id text)
language plpgsql stable security definer set search_path = public as $$
declare
  cfg jsonb := coalesce((select value from app_settings where farm_id = p_farm and key = 'alerts'), '{}'::jsonb);
  en jsonb := coalesce(cfg->'enabled', '{}'::jsonb);
  tz text := coalesce((select timezone from farms where id = p_farm), 'Africa/Johannesburg');
  today date := farm_today(p_farm);
  tol numeric := coalesce((cfg->>'opening_tolerance_m3')::numeric, 0.5);
  unsync_h int := coalesce((cfg->>'unsynced_hours')::int, 6);
  last_day date;
begin
  last_day := case when extract(hour from now() at time zone tz) >= coalesce((cfg->>'report_cutoff_hour')::int, 18) then today else today - 1 end;
  if coalesce((en->>'missing_report')::boolean, true) then
    return query select 'missing_report', 'red', d::date, 'No irrigation report for ' || to_char(d, 'DD Mon YYYY') || ' (irrigation was scheduled)', i.id::text
      from generate_series(today - p_days, last_day, interval '1 day') d
      join instructions i on i.farm_id = p_farm and d::date between i.valid_from and i.valid_to and not i.cancelled and not i.suspended
     where not exists (select 1 from daily_reports r where r.farm_id = p_farm and r.farm_date = d::date and r.status <> 'void')
       and not exists (select 1 from irrigation_sessions s where s.farm_id = p_farm and s.farm_date = d::date and s.status = 'completed');
  end if;
  if coalesce((en->>'opening_mismatch')::boolean, true) then
    return query with x as (
      select s.id, s.farm_date, s.opening_reading,
             lag(s.closing_reading) over (partition by s.meter_id order by s.opening_reading, s.farm_date) prev_close
        from irrigation_sessions s where s.farm_id = p_farm and s.status = 'completed')
    select 'opening_mismatch', case when abs(opening_reading - prev_close) > tol * 10 then 'red' else 'orange' end, x.farm_date,
           'Opening ' || opening_reading || ' m³ ≠ previous closing ' || prev_close || ' m³ (difference ' || round(opening_reading - prev_close, 3) || ' m³ unaccounted)', x.id::text
      from x where prev_close is not null and abs(opening_reading - prev_close) > tol and x.farm_date >= today - p_days;
  end if;
  if coalesce((en->>'unusual_consumption')::boolean, true) then
    return query select 'unusual_consumption', case when v.pct_of_target < t.orange_min_pct or v.pct_of_target > t.red_above_pct then 'red' else 'orange' end,
           v.farm_date, 'Water applied ' || round(v.litres) || ' L = ' || v.pct_of_target || '% of target', null::text
      from v_daily_irrigation v, lateral (select * from target_on(p_farm, v.farm_date)) t
     where v.farm_id = p_farm and v.farm_date >= today - p_days and (v.pct_of_target < t.green_min_pct or v.pct_of_target > t.green_max_pct)
       and not exists (select 1 from instructions i where i.farm_id = p_farm and v.farm_date between i.valid_from and i.valid_to and i.suspended and not i.cancelled);
    return query select 'limit_exceeded', 'red', v.farm_date, 'Daily consumption ' || round(v.litres) || ' L exceeds the limit of ' || t.daily_limit_litres || ' L', null::text
      from v_daily_irrigation v, lateral (select * from target_on(p_farm, v.farm_date)) t
     where v.farm_id = p_farm and v.farm_date >= today - p_days and t.daily_limit_litres is not null and v.litres > t.daily_limit_litres;
  end if;
  if coalesce((en->>'instruction_incomplete')::boolean, true) then
    return query select 'instruction_not_received', 'orange', i.valid_from, 'Instruction "' || i.title || '" not yet acknowledged', i.id::text
      from instructions i where i.farm_id = p_farm and not i.cancelled and i.valid_from <= today and i.valid_to >= today - p_days
       and not exists (select 1 from instruction_acks a where a.instruction_id = i.id);
    return query select 'instruction_incomplete', 'orange', i.valid_to, 'Instruction "' || i.title || '" not confirmed as completed', i.id::text
      from instructions i where i.farm_id = p_farm and not i.cancelled and not i.suspended and i.valid_to < today and i.valid_to >= today - p_days
       and not exists (select 1 from instruction_acks a where a.instruction_id = i.id and a.completed_at is not null);
  end if;
  if coalesce((en->>'missing_photo')::boolean, true) then
    return query select 'missing_photo', 'orange', s.farm_date, 'Meter photo missing (' || concat_ws(' & ', case when s.opening_photo_path is null then 'opening' end,
           case when s.closing_photo_path is null then 'closing' end) || ')', s.id::text
      from irrigation_sessions s where s.farm_id = p_farm and s.status = 'completed' and s.source = 'app' and s.farm_date >= today - p_days
       and (s.opening_photo_path is null or s.closing_photo_path is null);
  end if;
  if coalesce((en->>'open_problem')::boolean, true) then
    return query select 'open_problem', case when p.severity >= 3 or p.category in ('pump_failure','electricity_failure','water_shortage') then 'red' else 'orange' end,
           p.farm_date, initcap(replace(p.category::text, '_', ' ')) || coalesce(' – block ' || p.block_code, '') || coalesce(': ' || p.description, ''), p.id::text
      from problems p where p.farm_id = p_farm and p.status <> 'resolved';
  end if;
  if coalesce((en->>'unsynced')::boolean, true) then
    return query select 'unsynced', 'orange', (d.oldest_pending_at at time zone tz)::date,
           d.pending_count || ' record(s) on a phone not yet synchronised since ' || to_char(d.oldest_pending_at at time zone tz, 'DD Mon HH24:MI'), d.device_id
      from device_sync_status d where d.farm_id = p_farm and d.pending_count > 0 and d.oldest_pending_at < now() - make_interval(hours => unsync_h);
    return query select 'sync_rejected', 'red', (d.last_sync_at at time zone tz)::date,
           d.failed_count || ' record(s) from a phone were rejected by the server. Review with the supervisor.', d.device_id
      from device_sync_status d where d.farm_id = p_farm and d.failed_count > 0;
  end if;
end $$;

create table alert_notifications (
  key      text primary key,
  farm_id  uuid not null references farms(id),
  sent_at  timestamptz not null default now()
);
alter table alert_notifications enable row level security;
create policy alert_notifications_read on alert_notifications for select to authenticated using (is_farm_manager(farm_id));

-- ---------------------------------------------------------------------
-- Photo storage: private bucket, first folder = farm id.
--   <farm>/irrigation|rainfall|problems|imports/…  members read, capturers write
--   <farm>/attendance/…, <farm>/employees/…       capturers & management only
--   <farm>/hr-private/…  (ID documents, contracts) confidential pay access only
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public) values ('farm-photos', 'farm-photos', false) on conflict (id) do nothing;

create or replace function storage_farm(name text) returns uuid language sql immutable as $$
  select case when split_part(name, '/', 1) ~ '^[0-9a-f-]{36}$' then split_part(name, '/', 1)::uuid end
$$;
create policy fm360_photos_read on storage.objects for select to authenticated using (
  bucket_id = 'farm-photos' and case split_part(name, '/', 2)
    when 'hr-private' then public.can_view_pay(public.storage_farm(name))
    when 'attendance' then public.is_farm_capturer(public.storage_farm(name))
    when 'employees'  then public.is_farm_capturer(public.storage_farm(name))
    else public.is_farm_member(public.storage_farm(name)) end);
create policy fm360_photos_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'farm-photos' and case split_part(name, '/', 2)
    when 'hr-private' then public.can_view_pay(public.storage_farm(name))
    else public.is_farm_capturer(public.storage_farm(name)) end);

-- ---------------------------------------------------------------------
-- New logins get a profile only; access is granted per farm by its managers.
-- ---------------------------------------------------------------------
create or replace function handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, full_name) values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();
