-- =====================================================================
-- KOLENBRANDER FARM MANAGEMENT — core schema (Phase 1 + Phase 2)
-- PostgreSQL / Supabase.  All times stored as timestamptz (UTC) and
-- shown in Africa/Johannesburg.  "farm_date" is the local SA date.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------
create type user_role as enum ('admin', 'operator', 'viewer');
create type session_status as enum ('in_progress', 'completed', 'void');
create type record_source as enum ('app', 'manual_admin', 'whatsapp_import');
create type reading_confidence as enum ('confirmed', 'estimated', 'unverified');
create type report_status as enum ('draft', 'submitted', 'approved', 'void');
create type no_irrigation_reason as enum ('rainfall', 'maintenance', 'water_shortage', 'management_instruction', 'equipment_failure', 'other');
create type problem_category as enum ('blocked_mister', 'broken_mister', 'pipe_leak', 'low_pressure', 'pump_failure', 'electricity_failure', 'water_shortage', 'dam_level_low', 'meter_problem', 'other');
create type problem_status as enum ('reported', 'in_progress', 'resolved');
create type meter_kind as enum ('orchard_irrigation', 'river_abstraction', 'borehole', 'dam_transfer', 'other_supply');
create type import_status as enum ('pending', 'approved', 'rejected', 'duplicate');

-- ---------------------------------------------------------------------
-- Users / profiles  (linked 1:1 to Supabase auth.users)
-- ---------------------------------------------------------------------
create table profiles (
  id          uuid primary key references auth.users(id) on delete restrict,
  full_name   text not null,
  role        user_role not null default 'operator',
  active      boolean not null default true,
  phone       text,
  created_at  timestamptz not null default now()
);

-- Helper functions used by row-level security.  SECURITY DEFINER so they
-- can read profiles without recursive RLS evaluation.
create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin' and active);
$$;

create or replace function is_active_user() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and active);
$$;

create or replace function is_operator() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('operator','admin') and active);
$$;

-- True for server-side jobs that use the service-role key (scheduled alerts).
create or replace function is_service_role() returns boolean language sql stable as $$
  select coalesce(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
                  current_setting('request.jwt.claim.role', true)) = 'service_role', false)
$$;

-- Local South African date for a timestamp.
create or replace function sa_date(ts timestamptz) returns date
language sql immutable as $$ select (ts at time zone 'Africa/Johannesburg')::date $$;

-- ---------------------------------------------------------------------
-- Farm configuration
-- ---------------------------------------------------------------------
create table farm (
  id                 int primary key default 1 check (id = 1),   -- single farm row
  name               text not null,
  location           text,
  crop               text,
  year_planted       int,
  tree_spacing       text,
  irrigation_system  text,
  timezone           text not null default 'Africa/Johannesburg',
  updated_at         timestamptz not null default now()
);

create table varieties (
  id    serial primary key,
  code  text not null unique,         -- 'A4', '816'
  name  text not null
);

-- Blocks are versioned: a change to trees/hectares creates a new row with a
-- new effective_from date so that historical calculations use the values
-- that applied on that date.  block_code is the stable identity.
create table blocks (
  id              uuid primary key default gen_random_uuid(),
  block_code      text not null,                  -- 'B01' … 'B12'
  name            text not null,
  variety_id      int references varieties(id),
  hectares        numeric(8,3) not null check (hectares > 0),
  trees           int not null check (trees >= 0),
  sort_order      int not null default 0,
  effective_from  date not null default '2017-01-01',
  effective_to    date,                            -- null = current
  notes           text,
  created_at      timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from)
);
create unique index blocks_one_current on blocks(block_code) where effective_to is null;

-- Effective-dated irrigation target (litres per tree per day) and
-- dashboard traffic-light thresholds.  Never edited in place by the app:
-- a new row is added with a later effective_from.
create table irrigation_targets (
  id                  uuid primary key default gen_random_uuid(),
  effective_from      date not null unique,
  litres_per_tree     numeric(8,2) not null check (litres_per_tree >= 0),
  green_min_pct       numeric(6,2) not null default 90,
  green_max_pct       numeric(6,2) not null default 115,
  orange_min_pct      numeric(6,2) not null default 70,
  red_above_pct       numeric(6,2) not null default 130,
  daily_limit_litres  numeric(12,1),               -- hard consumption limit alert
  notes               text,
  created_by          uuid references profiles(id),
  created_at          timestamptz not null default now()
);

-- Generic key/value settings (alert switches, rainfall factors, etc.)
create table app_settings (
  key         text primary key,
  value       jsonb not null,
  description text,
  updated_by  uuid references profiles(id),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Water meters (orchard meter kept separate from supply meters)
-- ---------------------------------------------------------------------
create table meters (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  kind              meter_kind not null,
  unit              text not null default 'm3',
  serial_number     text,
  location          text,
  installed_on      date not null,
  removed_on        date,
  initial_reading   numeric(12,3) not null default 0,
  replaces_meter_id uuid references meters(id),
  is_primary        boolean not null default false,   -- primary orchard irrigation meter
  notes             text,
  created_at        timestamptz not null default now()
);
create unique index meters_one_primary_orchard on meters(kind) where is_primary and removed_on is null;

-- ---------------------------------------------------------------------
-- Management irrigation instructions
-- ---------------------------------------------------------------------
create table instructions (
  id                    uuid primary key default gen_random_uuid(),
  title                 text not null default 'Irrigation instruction',
  valid_from            date not null,
  valid_to              date not null,
  block_codes           text[] not null default '{}',     -- empty = all blocks
  minutes_per_block     int check (minutes_per_block is null or minutes_per_block between 0 and 600),
  blocks_simultaneous   int not null default 2 check (blocks_simultaneous between 1 and 12),
  target_litres_per_tree numeric(8,2),                     -- override of standard target
  suspended             boolean not null default false,     -- e.g. after rainfall
  suspension_reason     text,
  checklist             text[] not null default '{}',
  special_notes         text,
  cancelled             boolean not null default false,
  created_by            uuid references profiles(id),
  created_at            timestamptz not null default now(),
  check (valid_to >= valid_from)
);

create table instruction_acks (
  instruction_id  uuid not null references instructions(id),
  user_id         uuid not null references profiles(id),
  received_at     timestamptz not null default now(),
  completed_at    timestamptz,
  completion_note text,
  primary key (instruction_id, user_id)
);

-- ---------------------------------------------------------------------
-- Irrigation sessions (one per START → STOP) and per-block detail
-- id is generated on the phone so offline re-sends are idempotent.
-- ---------------------------------------------------------------------
create table irrigation_sessions (
  id                      uuid primary key,
  farm_date               date not null,
  meter_id                uuid not null references meters(id),
  instruction_id          uuid references instructions(id),
  started_at              timestamptz,
  ended_at                timestamptz,
  opening_reading         numeric(12,3) not null check (opening_reading >= 0),
  closing_reading         numeric(12,3) check (closing_reading is null or closing_reading >= 0),
  opening_photo_path      text,
  closing_photo_path      text,
  opening_matches_previous boolean,        -- Levy confirmed meter equals previous closing
  blocks_simultaneous     int not null default 2 check (blocks_simultaneous between 1 and 12),
  interruption_minutes    int not null default 0 check (interruption_minutes >= 0),
  operating_minutes_override int check (operating_minutes_override is null or operating_minutes_override >= 0),
  comments                text,
  status                  session_status not null default 'in_progress',
  source                  record_source not null default 'app',
  confidence              reading_confidence not null default 'confirmed',
  source_ref              text,                 -- e.g. WhatsApp file + line
  -- Snapshots captured at the time of the record (protect history):
  target_litres_per_tree  numeric(8,2),
  operator_id             uuid references profiles(id),
  device_id               text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  check (closing_reading is null or status = 'void' or closing_reading >= opening_reading),
  check (status <> 'completed' or closing_reading is not null)
);
create index irrigation_sessions_date on irrigation_sessions(farm_date);

create table session_blocks (
  session_id        uuid not null references irrigation_sessions(id),
  block_code        text not null,
  planned_minutes   int check (planned_minutes is null or planned_minutes between 0 and 600),
  actual_minutes    int check (actual_minutes is null or actual_minutes between 0 and 600),
  completed         boolean not null default false,
  -- snapshot of block size on the irrigation date:
  trees_snapshot    int,
  hectares_snapshot numeric(8,3),
  primary key (session_id, block_code)
);

-- ---------------------------------------------------------------------
-- Daily report — one per farm_date. Combines all sessions of that day.
-- ---------------------------------------------------------------------
create table daily_reports (
  id                  uuid primary key,
  farm_date           date not null unique,
  status              report_status not null default 'draft',
  no_irrigation       boolean not null default false,
  no_irrigation_reason no_irrigation_reason,
  no_irrigation_note  text,
  comments            text,
  submitted_by        uuid references profiles(id),
  submitted_at        timestamptz,
  approved_by         uuid references profiles(id),
  approved_at         timestamptz,
  source              record_source not null default 'app',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  check (not no_irrigation or no_irrigation_reason is not null)
);

-- ---------------------------------------------------------------------
-- Rainfall register
-- ---------------------------------------------------------------------
create table rain_gauges (
  id        serial primary key,
  name      text not null unique,
  location  text,
  active    boolean not null default true
);

create table rainfall (
  id            uuid primary key,
  farm_date     date not null,
  gauge_id      int references rain_gauges(id),
  mm            numeric(6,1) not null check (mm >= 0 and mm < 1000),
  comments      text,
  photo_path    text,
  source        record_source not null default 'app',
  source_ref    text,
  void          boolean not null default false,
  recorded_by   uuid references profiles(id),
  created_at    timestamptz not null default now()
);
create unique index rainfall_one_per_gauge_day on rainfall(farm_date, coalesce(gauge_id, 0)) where not void;

-- ---------------------------------------------------------------------
-- Irrigation problems / maintenance register
-- ---------------------------------------------------------------------
create table problems (
  id            uuid primary key,
  reported_at   timestamptz not null default now(),
  farm_date     date not null,
  block_code    text,
  category      problem_category not null,
  description   text,
  photo_paths   text[] not null default '{}',
  status        problem_status not null default 'reported',
  severity      int not null default 2 check (severity between 1 and 3),   -- 3 = major
  session_id    uuid references irrigation_sessions(id),
  reported_by   uuid references profiles(id),
  resolved_at   timestamptz,
  resolution_note text,
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Audit trail of every change to permanent records
-- ---------------------------------------------------------------------
create table audit_log (
  id          bigserial primary key,
  table_name  text not null,
  record_id   text not null,
  action      text not null,              -- INSERT / UPDATE / CORRECTION
  old_values  jsonb,
  new_values  jsonb,
  changed_fields text[],
  reason      text,
  changed_by  uuid,
  changed_at  timestamptz not null default now()
);
create index audit_log_record on audit_log(table_name, record_id);

create or replace function audit_record_id(r jsonb) returns text language sql immutable as $$
  select coalesce(r->>'id', (r->>'session_id') || ':' || (r->>'block_code'),
                  (r->>'instruction_id') || ':' || (r->>'user_id'), r->>'key', r->>'device_id', '?')
$$;

create or replace function audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb; v_new jsonb; v_fields text[]; v_reason text;
begin
  v_reason := nullif(current_setting('app.correction_reason', true), '');
  if tg_op = 'INSERT' then
    insert into audit_log(table_name, record_id, action, new_values, changed_by, reason)
    values (tg_table_name, audit_record_id(to_jsonb(new)), 'INSERT', to_jsonb(new), auth.uid(), v_reason);
    return new;
  end if;
  v_old := to_jsonb(old); v_new := to_jsonb(new);
  select array_agg(k) into v_fields
    from jsonb_object_keys(v_new) k
   where k not in ('updated_at') and v_new->k is distinct from v_old->k;
  if v_fields is null then return new; end if;
  insert into audit_log(table_name, record_id, action, old_values, new_values, changed_fields, changed_by, reason)
  values (tg_table_name,
          audit_record_id(v_new),
          case when v_reason is null then 'UPDATE' else 'CORRECTION' end,
          (select jsonb_object_agg(k, v_old->k) from unnest(v_fields) k),
          (select jsonb_object_agg(k, v_new->k) from unnest(v_fields) k),
          v_fields, auth.uid(), v_reason);
  return new;
end $$;

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

do $$
declare t text;
begin
  foreach t in array array['irrigation_sessions','session_blocks','daily_reports','rainfall','problems',
                           'instructions','irrigation_targets','blocks','meters','farm','app_settings','profiles']
  loop
    execute format('create trigger %I_audit after insert or update on %I for each row execute function audit_trigger()', t, t);
  end loop;
  foreach t in array array['irrigation_sessions','daily_reports','problems']
  loop
    execute format('create trigger %I_touch before update on %I for each row execute function touch_updated_at()', t, t);
  end loop;
end $$;

-- Deletes are never allowed on permanent records — not even by admins via
-- the API.  Records are voided instead (status = 'void' / void = true).
create or replace function forbid_delete() returns trigger language plpgsql as $$
begin
  raise exception 'Records in % are permanent and cannot be deleted. Void the record instead.', tg_table_name;
end $$;

do $$
declare t text;
begin
  foreach t in array array['irrigation_sessions','session_blocks','daily_reports','rainfall','problems',
                           'instructions','instruction_acks','irrigation_targets','audit_log','meters','blocks']
  loop
    execute format('create trigger %I_no_delete before delete on %I for each row execute function forbid_delete()', t, t);
  end loop;
end $$;

-- Audit log rows are immutable.
create or replace function forbid_update() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_log_no_update before update on audit_log for each row execute function forbid_update();

-- ---------------------------------------------------------------------
-- Snapshot protection: when a session is created, record the target and
-- block sizes that applied on that farm_date.
-- ---------------------------------------------------------------------
create or replace function target_on(d date) returns irrigation_targets
language sql stable as $$
  select * from irrigation_targets where effective_from <= d order by effective_from desc limit 1
$$;

create or replace function block_on(code text, d date) returns blocks
language sql stable as $$
  select * from blocks
   where block_code = code and effective_from <= d and (effective_to is null or effective_to >= d)
   order by effective_from desc limit 1
$$;

create or replace function session_snapshot() returns trigger language plpgsql as $$
begin
  if new.target_litres_per_tree is null then
    new.target_litres_per_tree := coalesce(
      (select target_litres_per_tree from instructions where id = new.instruction_id),
      (target_on(new.farm_date)).litres_per_tree);
  end if;
  return new;
end $$;
create trigger irrigation_sessions_snapshot before insert on irrigation_sessions
  for each row execute function session_snapshot();

create or replace function session_block_snapshot() returns trigger language plpgsql as $$
declare d date; b blocks;
begin
  select farm_date into d from irrigation_sessions where id = new.session_id;
  b := block_on(new.block_code, d);
  if b.id is null then raise exception 'Unknown block % on %', new.block_code, d; end if;
  if new.trees_snapshot is null then new.trees_snapshot := b.trees; end if;
  if new.hectares_snapshot is null then new.hectares_snapshot := b.hectares; end if;
  return new;
end $$;
create trigger session_blocks_snapshot before insert on session_blocks
  for each row execute function session_block_snapshot();

-- ---------------------------------------------------------------------
-- Operator safety rules (enforced server-side, not just in the UI)
-- ---------------------------------------------------------------------
create or replace function operator_session_guard() returns trigger language plpgsql as $$
begin
  if is_admin() then return new; end if;
  -- Operators may only edit their own session while it is in progress, or
  -- complete it.  Once completed it is locked; corrections go via admin.
  if tg_op = 'UPDATE' then
    if old.status <> 'in_progress' then
      raise exception 'Completed sessions can only be corrected by management';
    end if;
    if new.opening_reading is distinct from old.opening_reading
       or new.farm_date is distinct from old.farm_date
       or new.source is distinct from old.source
       or new.status = 'void' then
      raise exception 'Operators cannot change the opening reading, date, source or void a session';
    end if;
  end if;
  if new.source <> 'app' or new.confidence <> 'confirmed' then
    raise exception 'Operators may only capture confirmed app records';
  end if;
  new.operator_id := auth.uid();
  return new;
end $$;
create trigger irrigation_sessions_operator_guard before insert or update on irrigation_sessions
  for each row execute function operator_session_guard();

create or replace function operator_report_guard() returns trigger language plpgsql as $$
begin
  if is_admin() then return new; end if;
  if tg_op = 'UPDATE' and old.status not in ('draft', 'submitted') then
    raise exception 'Approved reports can only be corrected by management';
  end if;
  if new.status in ('approved', 'void') or new.approved_by is not null then
    raise exception 'Only management can approve or void reports';
  end if;
  if new.source <> 'app' then raise exception 'Operators may only submit app reports'; end if;
  return new;
end $$;
create trigger daily_reports_operator_guard before insert or update on daily_reports
  for each row execute function operator_report_guard();

-- Opening reading must be >= the latest previous closing on the same meter
-- (warn-level mismatches are handled by alerts; a *lower* reading than a
-- previous closing on the same meter is rejected unless admin).
create or replace function session_reading_guard() returns trigger language plpgsql as $$
declare prev numeric;
begin
  if new.status = 'void' or is_admin() then return new; end if;
  select closing_reading into prev from irrigation_sessions
   where meter_id = new.meter_id and status = 'completed' and id <> new.id
     and coalesce(started_at, farm_date::timestamptz) <= coalesce(new.started_at, now())
   order by farm_date desc, started_at desc nulls last limit 1;
  if prev is not null and new.opening_reading < prev then
    raise exception 'Opening reading % is lower than the previous closing reading % on this meter. Check the meter or ask management (meter replacement?).', new.opening_reading, prev;
  end if;
  return new;
end $$;
create trigger irrigation_sessions_reading_guard before insert or update of opening_reading on irrigation_sessions
  for each row execute function session_reading_guard();

-- ---------------------------------------------------------------------
-- Admin correction RPC — every correction needs a reason and is audited
-- ---------------------------------------------------------------------
create or replace function apply_correction(p_table text, p_id uuid, p_changes jsonb, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  allowed_cols text[];
  k text; sets text := '';
begin
  if not is_admin() then raise exception 'Only management can correct records'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required for every correction'; end if;
  allowed_cols := case p_table
    when 'irrigation_sessions' then array['farm_date','started_at','ended_at','opening_reading','closing_reading',
         'blocks_simultaneous','interruption_minutes','operating_minutes_override','comments','status','confidence',
         'meter_id','target_litres_per_tree','opening_photo_path','closing_photo_path']
    when 'daily_reports' then array['status','no_irrigation','no_irrigation_reason','no_irrigation_note','comments']
    when 'rainfall' then array['farm_date','mm','gauge_id','comments','void']
    when 'problems' then array['category','block_code','description','status','severity','resolution_note']
    else null end;
  if allowed_cols is null then raise exception 'Table % cannot be corrected through this function', p_table; end if;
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

-- Correct one block line of a session (minutes etc.)
create or replace function correct_session_block(p_session uuid, p_block text, p_planned int, p_actual int, p_completed boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only management can correct records'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required for every correction'; end if;
  perform set_config('app.correction_reason', p_reason, true);
  insert into session_blocks(session_id, block_code, planned_minutes, actual_minutes, completed)
  values (p_session, p_block, p_planned, p_actual, p_completed)
  on conflict (session_id, block_code) do update
    set planned_minutes = excluded.planned_minutes, actual_minutes = excluded.actual_minutes, completed = excluded.completed;
  perform set_config('app.correction_reason', '', true);
end $$;

-- ---------------------------------------------------------------------
-- Offline device sync heartbeat (for "records not synchronised" alerts)
-- ---------------------------------------------------------------------
create table device_sync_status (
  device_id         text primary key,
  user_id           uuid references profiles(id),
  pending_count     int not null default 0,
  failed_count      int not null default 0,      -- records the server rejected (need management)
  oldest_pending_at timestamptz,
  last_sync_at      timestamptz not null default now(),
  app_version       text
);

-- ---------------------------------------------------------------------
-- Historical WhatsApp import staging
-- ---------------------------------------------------------------------
create table import_batches (
  id            uuid primary key default gen_random_uuid(),
  source_name   text not null,             -- e.g. 'WhatsApp Chat with Levy.txt'
  notes         text,
  message_count int,
  created_by    uuid references profiles(id),
  created_at    timestamptz not null default now()
);

create table import_messages (                -- original messages preserved verbatim
  id            uuid primary key default gen_random_uuid(),
  batch_id      uuid not null references import_batches(id),
  line_no       int not null,
  sent_at_text  text not null,              -- exactly as in the export
  sent_at       timestamptz,
  sender        text,
  body          text not null,
  attachment    text,                        -- referenced media filename
  attachment_path text,                      -- storage path once uploaded
  unique (batch_id, line_no)
);

create table import_candidates (
  id                uuid primary key default gen_random_uuid(),
  batch_id          uuid references import_batches(id),
  kind              text not null check (kind in ('irrigation','rainfall','instruction','problem')),
  farm_date         date,                    -- null = date unknown, must be confirmed
  opening_reading   numeric(12,3),
  closing_reading   numeric(12,3),
  minutes_per_block int,
  blocks_count      int,
  block_codes       text[],
  rainfall_mm       numeric(6,1),
  text_value        text,                    -- instruction/problem text
  confidence        reading_confidence not null default 'unverified',
  issues            text[] not null default '{}',
  message_ids       uuid[] not null default '{}',
  photo_paths       text[] not null default '{}',
  source_ref        text,
  status            import_status not null default 'pending',
  reviewed_by       uuid references profiles(id),
  reviewed_at       timestamptz,
  review_note       text,
  imported_record_id uuid,
  created_at        timestamptz not null default now()
);

-- Approve one irrigation candidate into the permanent database.
create or replace function approve_import_candidate(p_id uuid, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c import_candidates; v_session uuid := gen_random_uuid(); v_meter uuid; v_code text;
  v_codes text[];
begin
  if not is_admin() then raise exception 'Only management can approve imports'; end if;
  select * into c from import_candidates where id = p_id for update;
  if c.id is null then raise exception 'Candidate not found'; end if;
  if c.status <> 'pending' then raise exception 'Candidate already %', c.status; end if;
  if c.farm_date is null then raise exception 'Date must be confirmed before import'; end if;

  if c.kind = 'irrigation' then
    if c.opening_reading is null or c.closing_reading is null then
      raise exception 'Opening and closing readings are both required — missing readings are never invented';
    end if;
    if c.closing_reading < c.opening_reading then raise exception 'Closing reading is lower than opening reading'; end if;
    select id into v_meter from meters where kind = 'orchard_irrigation'
      and installed_on <= c.farm_date and (removed_on is null or removed_on >= c.farm_date)
      order by is_primary desc limit 1;
    if v_meter is null then raise exception 'No orchard meter installed on %', c.farm_date; end if;
    if exists (select 1 from irrigation_sessions s where s.meter_id = v_meter and s.status = 'completed'
                and s.opening_reading < c.closing_reading and s.closing_reading > c.opening_reading) then
      raise exception 'Meter range % – % overlaps an existing record (possible duplicate)', c.opening_reading, c.closing_reading;
    end if;
    insert into irrigation_sessions(id, farm_date, meter_id, opening_reading, closing_reading, status,
        source, confidence, source_ref, comments, opening_photo_path, closing_photo_path)
    values (v_session, c.farm_date, v_meter, c.opening_reading, c.closing_reading, 'completed',
        'whatsapp_import', c.confidence, c.source_ref, p_note, c.photo_paths[1], c.photo_paths[2]);
    v_codes := coalesce(nullif(c.block_codes, '{}'),
      case when c.blocks_count is null or c.blocks_count >= (select count(*) from blocks where effective_to is null)
           then (select array_agg(block_code order by sort_order) from blocks
                  where effective_from <= c.farm_date and (effective_to is null or effective_to >= c.farm_date))
           else null end);
    if v_codes is null then
      raise exception 'Blocks irrigated must be specified when not all blocks were irrigated';
    end if;
    foreach v_code in array v_codes loop
      insert into session_blocks(session_id, block_code, planned_minutes, actual_minutes, completed)
      values (v_session, v_code, c.minutes_per_block, c.minutes_per_block, true);
    end loop;
    insert into daily_reports(id, farm_date, status, source, approved_by, approved_at, comments)
    values (gen_random_uuid(), c.farm_date, 'approved', 'whatsapp_import', auth.uid(), now(), 'Imported from WhatsApp history')
    on conflict (farm_date) do nothing;
  elsif c.kind = 'rainfall' then
    if c.rainfall_mm is null then raise exception 'Rainfall amount missing'; end if;
    insert into rainfall(id, farm_date, mm, source, source_ref, comments)
    values (v_session, c.farm_date, c.rainfall_mm, 'whatsapp_import', c.source_ref, p_note);
  else
    raise exception 'Only irrigation and rainfall candidates create records; mark other kinds reviewed instead';
  end if;

  update import_candidates set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(),
         review_note = p_note, imported_record_id = v_session where id = p_id;
  return v_session;
end $$;

-- =====================================================================
-- PHASE 3 — water sources, production & inputs (schema prepared now)
-- =====================================================================
create table meter_readings (            -- supply meters: river, borehole, dam transfer
  id            uuid primary key,
  meter_id      uuid not null references meters(id),
  read_at       timestamptz not null,
  reading       numeric(12,3) not null,
  pump_hours    numeric(10,2),
  photo_path    text,
  comments      text,
  recorded_by   uuid references profiles(id),
  created_at    timestamptz not null default now()
);
create table dams (
  id                 serial primary key,
  name               text not null unique,
  capacity_m3        numeric(12,1),
  notes              text
);
create table dam_levels (
  id            uuid primary key,
  dam_id        int not null references dams(id),
  measured_at   timestamptz not null,
  level_pct     numeric(5,1),
  level_m       numeric(6,2),
  volume_m3     numeric(12,1),
  recorded_by   uuid references profiles(id)
);
create table abstraction_limits (
  id            serial primary key,
  meter_id      uuid references meters(id),
  period        text not null check (period in ('day','month','year')),
  limit_m3      numeric(14,1) not null,
  effective_from date not null,
  reference     text                      -- water use licence number
);
create table harvests (
  id            uuid primary key default gen_random_uuid(),
  season        int not null,             -- harvest year
  block_code    text,
  variety_id    int references varieties(id),
  wet_nis_kg    numeric(12,1),
  dry_nis_kg    numeric(12,1),
  kernel_recovery_pct numeric(5,2),
  unsound_pct   numeric(5,2),
  notes         text
);
create table input_applications (        -- fertiliser & foliar sprays
  id            uuid primary key default gen_random_uuid(),
  applied_on    date not null,
  kind          text not null check (kind in ('fertiliser','foliar_spray','other')),
  block_codes   text[] not null default '{}',
  product       text not null,
  rate          text,
  quantity      numeric(12,2),
  unit          text,
  notes         text
);
create table soil_moisture_readings (
  id            uuid primary key default gen_random_uuid(),
  read_at       timestamptz not null,
  block_code    text,
  depth_cm      int,
  value         numeric(8,2),
  unit          text,
  probe         text
);
create table electricity_costs (
  id            uuid primary key default gen_random_uuid(),
  period_start  date not null,
  period_end    date not null,
  kwh           numeric(12,1),
  cost_zar      numeric(12,2),
  meter_ref     text
);
