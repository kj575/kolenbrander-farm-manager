-- FM360 – complete database setup (all migrations + starter data in one file).
-- Paste the whole file into Supabase → SQL Editor → New query → Run. Run it ONCE on a new, empty project.


-- ==================== migrations/20261127000001_platform_and_irrigation.sql ====================
-- =====================================================================
-- FM360 — Farm Manager 360 · "Complete Control. From Soil to Harvest."
-- Migration 1: multi-farm platform + irrigation module.
--
-- Tenancy model: every operational row carries farm_id. A user can belong
-- to several farms (farm_members) with a role per farm. Row-level security
-- isolates farms from each other; composite foreign keys (farm_id, id)
-- guarantee a record can never reference another farm's data.
-- Times are timestamptz (UTC); farm dates are the farm's local date.
-- =====================================================================
create extension if not exists pgcrypto;
create extension if not exists btree_gist;

create type farm_role as enum ('owner', 'manager', 'supervisor', 'viewer');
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
-- Platform: people, customers (organisations), farms, memberships
-- ---------------------------------------------------------------------
create table profiles (
  id                 uuid primary key references auth.users(id) on delete restrict,
  full_name          text not null,
  phone              text,
  is_platform_admin  boolean not null default false,   -- FM360 operator staff
  can_create_farms   boolean not null default false,   -- e.g. paying customers
  created_at         timestamptz not null default now()
);

create table subscription_plans (
  code         text primary key,                       -- 'founder', 'starter', 'pro' …
  name         text not null,
  max_farms    int,
  max_employees int,
  monthly_price_zar numeric(10,2),
  active       boolean not null default true
);

create table organisations (                           -- the paying customer / farm owner
  id                   uuid primary key default gen_random_uuid(),
  name                 text not null,
  plan_code            text references subscription_plans(code),
  subscription_status  text not null default 'active' check (subscription_status in ('trial','active','past_due','cancelled')),
  billing_email        text,
  created_at           timestamptz not null default now()
);

create table crops (                                   -- global crop catalogue
  id        serial primary key,
  code      text not null unique,
  name      text not null,
  category  text                                       -- 'nut', 'citrus', 'stone fruit' …
);

create table farms (
  id                uuid primary key default gen_random_uuid(),
  organisation_id   uuid not null references organisations(id),
  name              text not null,
  location          text,
  country           text not null default 'ZA',
  timezone          text not null default 'Africa/Johannesburg',
  primary_crop_id   int references crops(id),
  year_established  int,
  -- registered employer details (payslips, statutory reporting)
  employer_name     text,
  employer_address  text,
  paye_reference    text,
  uif_reference     text,
  sdl_reference     text,
  active            boolean not null default true,
  created_at        timestamptz not null default now()
);

create table farm_members (
  farm_id       uuid not null references farms(id),
  user_id       uuid not null references profiles(id),
  role          farm_role not null,
  can_view_pay  boolean not null default false,  -- confidential salary/bank data
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  primary key (farm_id, user_id)
);

-- ---------------------------------------------------------------------
-- Authorisation helpers (SECURITY DEFINER avoids recursive RLS)
-- ---------------------------------------------------------------------
create or replace function member_role(f uuid) returns farm_role
language sql stable security definer set search_path = public as $$
  select m.role from farm_members m join farms fa on fa.id = m.farm_id
   where m.farm_id = f and m.user_id = auth.uid() and m.active and fa.active
$$;
create or replace function is_farm_member(f uuid) returns boolean
language sql stable security definer set search_path = public as $$ select member_role(f) is not null $$;
create or replace function is_farm_manager(f uuid) returns boolean
language sql stable security definer set search_path = public as $$ select coalesce(member_role(f) in ('owner','manager'), false) $$;
create or replace function is_farm_capturer(f uuid) returns boolean
language sql stable security definer set search_path = public as $$ select coalesce(member_role(f) in ('owner','manager','supervisor'), false) $$;
create or replace function can_view_pay(f uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select m.role = 'owner' or (m.can_view_pay and m.role in ('owner','manager','supervisor','viewer'))
                     from farm_members m where m.farm_id = f and m.user_id = auth.uid() and m.active), false)
$$;
create or replace function is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_platform_admin from profiles where id = auth.uid()), false)
$$;
create or replace function is_service_role() returns boolean language sql stable as $$
  select coalesce(coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'role',
                  current_setting('request.jwt.claim.role', true)) = 'service_role', false)
$$;
create or replace function farm_today(f uuid) returns date language sql stable as $$
  select (now() at time zone coalesce((select timezone from farms where id = f), 'Africa/Johannesburg'))::date
$$;

-- ---------------------------------------------------------------------
-- Farm structure: varieties, orchards, blocks (effective-dated)
-- ---------------------------------------------------------------------
create table varieties (
  id       serial primary key,
  farm_id  uuid not null references farms(id),
  crop_id  int not null references crops(id),
  code     text not null,
  name     text not null,
  unique (farm_id, code)
);

create table orchards (
  id                uuid primary key default gen_random_uuid(),
  farm_id           uuid not null references farms(id),
  name              text not null,
  crop_id           int references crops(id),
  year_planted      int,
  tree_spacing      text,
  irrigation_system text,
  notes             text,
  unique (farm_id, id)
);

create table blocks (
  id              uuid primary key default gen_random_uuid(),
  farm_id         uuid not null references farms(id),
  orchard_id      uuid,
  block_code      text not null,
  name            text not null,
  variety_id      int references varieties(id),
  hectares        numeric(8,3) not null check (hectares > 0),
  trees           int not null check (trees >= 0),
  sort_order      int not null default 0,
  effective_from  date not null default '2000-01-01',
  effective_to    date,
  notes           text,
  created_at      timestamptz not null default now(),
  check (effective_to is null or effective_to >= effective_from),
  foreign key (farm_id, orchard_id) references orchards(farm_id, id)
);
create unique index blocks_one_current on blocks(farm_id, block_code) where effective_to is null;

create table irrigation_targets (
  id                  uuid primary key default gen_random_uuid(),
  farm_id             uuid not null references farms(id),
  effective_from      date not null,
  litres_per_tree     numeric(8,2) not null check (litres_per_tree >= 0),
  green_min_pct       numeric(6,2) not null default 90,
  green_max_pct       numeric(6,2) not null default 115,
  orange_min_pct      numeric(6,2) not null default 70,
  red_above_pct       numeric(6,2) not null default 130,
  daily_limit_litres  numeric(12,1),
  notes               text,
  created_by          uuid references profiles(id),
  created_at          timestamptz not null default now(),
  unique (farm_id, effective_from)
);

create table app_settings (
  farm_id     uuid not null references farms(id),
  key         text not null,
  value       jsonb not null,
  description text,
  updated_by  uuid references profiles(id),
  updated_at  timestamptz not null default now(),
  primary key (farm_id, key)
);

create table meters (
  id                uuid primary key default gen_random_uuid(),
  farm_id           uuid not null references farms(id),
  name              text not null,
  kind              meter_kind not null,
  unit              text not null default 'm3',
  serial_number     text,
  location          text,
  installed_on      date not null,
  removed_on        date,
  initial_reading   numeric(12,3) not null default 0,
  replaces_meter_id uuid references meters(id),
  is_primary        boolean not null default false,
  notes             text,
  created_at        timestamptz not null default now(),
  unique (farm_id, id)
);
create unique index meters_one_primary on meters(farm_id, kind) where is_primary and removed_on is null;

-- ---------------------------------------------------------------------
-- Irrigation instructions, sessions, reports, rainfall, problems
-- ---------------------------------------------------------------------
create table instructions (
  id                     uuid primary key default gen_random_uuid(),
  farm_id                uuid not null references farms(id),
  title                  text not null default 'Irrigation instruction',
  valid_from             date not null,
  valid_to               date not null,
  block_codes            text[] not null default '{}',
  minutes_per_block      int check (minutes_per_block is null or minutes_per_block between 0 and 600),
  blocks_simultaneous    int not null default 2 check (blocks_simultaneous between 1 and 50),
  target_litres_per_tree numeric(8,2),
  suspended              boolean not null default false,
  suspension_reason      text,
  checklist              text[] not null default '{}',
  special_notes          text,
  cancelled              boolean not null default false,
  created_by             uuid references profiles(id),
  created_at             timestamptz not null default now(),
  check (valid_to >= valid_from),
  unique (farm_id, id)
);

create table instruction_acks (
  farm_id         uuid not null,
  instruction_id  uuid not null,
  user_id         uuid not null references profiles(id),
  received_at     timestamptz not null default now(),
  completed_at    timestamptz,
  completion_note text,
  primary key (instruction_id, user_id),
  foreign key (farm_id, instruction_id) references instructions(farm_id, id)
);

create table irrigation_sessions (
  id                       uuid primary key,              -- generated on the phone (idempotent sync)
  farm_id                  uuid not null references farms(id),
  farm_date                date not null,
  meter_id                 uuid not null,
  instruction_id           uuid,
  started_at               timestamptz,
  ended_at                 timestamptz,
  opening_reading          numeric(12,3) not null check (opening_reading >= 0),
  closing_reading          numeric(12,3) check (closing_reading is null or closing_reading >= 0),
  opening_photo_path       text,
  closing_photo_path       text,
  opening_matches_previous boolean,
  blocks_simultaneous      int not null default 2 check (blocks_simultaneous between 1 and 50),
  interruption_minutes     int not null default 0 check (interruption_minutes >= 0),
  operating_minutes_override int check (operating_minutes_override is null or operating_minutes_override >= 0),
  comments                 text,
  status                   session_status not null default 'in_progress',
  source                   record_source not null default 'app',
  confidence               reading_confidence not null default 'confirmed',
  source_ref               text,
  target_litres_per_tree   numeric(8,2),
  operator_id              uuid references profiles(id),
  device_id                text,
  server_received_at       timestamptz not null default now(),
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  check (closing_reading is null or status = 'void' or closing_reading >= opening_reading),
  check (status <> 'completed' or closing_reading is not null),
  unique (farm_id, id),
  foreign key (farm_id, meter_id) references meters(farm_id, id),
  foreign key (farm_id, instruction_id) references instructions(farm_id, id)
);
create index irrigation_sessions_date on irrigation_sessions(farm_id, farm_date);

create table session_blocks (
  farm_id           uuid not null,
  session_id        uuid not null,
  block_code        text not null,
  planned_minutes   int check (planned_minutes is null or planned_minutes between 0 and 600),
  actual_minutes    int check (actual_minutes is null or actual_minutes between 0 and 600),
  completed         boolean not null default false,
  trees_snapshot    int,
  hectares_snapshot numeric(8,3),
  primary key (session_id, block_code),
  foreign key (farm_id, session_id) references irrigation_sessions(farm_id, id)
);

create table daily_reports (
  id                   uuid primary key,
  farm_id              uuid not null references farms(id),
  farm_date            date not null,
  status               report_status not null default 'draft',
  no_irrigation        boolean not null default false,
  no_irrigation_reason no_irrigation_reason,
  no_irrigation_note   text,
  comments             text,
  submitted_by         uuid references profiles(id),
  submitted_at         timestamptz,
  approved_by          uuid references profiles(id),
  approved_at          timestamptz,
  source               record_source not null default 'app',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (farm_id, farm_date),
  check (not no_irrigation or no_irrigation_reason is not null)
);

create table rain_gauges (
  id        serial primary key,
  farm_id   uuid not null references farms(id),
  name      text not null,
  location  text,
  active    boolean not null default true,
  unique (farm_id, name)
);

create table rainfall (
  id           uuid primary key,
  farm_id      uuid not null references farms(id),
  farm_date    date not null,
  gauge_id     int references rain_gauges(id),
  mm           numeric(6,1) not null check (mm >= 0 and mm < 1000),
  comments     text,
  photo_path   text,
  source       record_source not null default 'app',
  source_ref   text,
  void         boolean not null default false,
  recorded_by  uuid references profiles(id),
  created_at   timestamptz not null default now()
);
create unique index rainfall_one_per_gauge_day on rainfall(farm_id, farm_date, coalesce(gauge_id, 0)) where not void;

create table problems (
  id              uuid primary key,
  farm_id         uuid not null references farms(id),
  reported_at     timestamptz not null default now(),
  farm_date       date not null,
  block_code      text,
  category        problem_category not null,
  description     text,
  photo_paths     text[] not null default '{}',
  status          problem_status not null default 'reported',
  severity        int not null default 2 check (severity between 1 and 3),
  session_id      uuid references irrigation_sessions(id),
  reported_by     uuid references profiles(id),
  resolved_at     timestamptz,
  resolution_note text,
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Audit trail (all modules) and append-only / no-delete protection
-- ---------------------------------------------------------------------
create table audit_log (
  id             bigserial primary key,
  farm_id        uuid,
  table_name     text not null,
  record_id      text not null,
  action         text not null,              -- INSERT / UPDATE / CORRECTION / ACCESS / PURGE
  old_values     jsonb,
  new_values     jsonb,
  changed_fields text[],
  reason         text,
  changed_by     uuid,
  changed_at     timestamptz not null default now()
);
create index audit_log_record on audit_log(farm_id, table_name, record_id);

create or replace function audit_record_id(r jsonb) returns text language sql immutable as $$
  select coalesce(r->>'id', (r->>'session_id') || ':' || (r->>'block_code'),
                  (r->>'instruction_id') || ':' || (r->>'user_id'), (r->>'farm_id') || ':' || (r->>'key'),
                  r->>'employee_id', r->>'device_id', '?')
$$;

-- Fields never copied into the audit log (confidential: bank, ID, tax).
create or replace function audit_redact(r jsonb) returns jsonb language sql immutable as $$
  select r - array['id_number','passport_number','bank_account_number','bank_branch_code','tax_number','uif_number']
$$;

create or replace function audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_old jsonb; v_new jsonb; v_fields text[]; v_reason text;
begin
  v_reason := nullif(current_setting('app.correction_reason', true), '');
  if tg_op = 'INSERT' then
    v_new := to_jsonb(new);
    insert into audit_log(farm_id, table_name, record_id, action, new_values, changed_by, reason)
    values ((v_new->>'farm_id')::uuid, tg_table_name, audit_record_id(v_new), 'INSERT', audit_redact(v_new), auth.uid(), v_reason);
    return new;
  end if;
  v_old := to_jsonb(old); v_new := to_jsonb(new);
  select array_agg(k) into v_fields from jsonb_object_keys(v_new) k
   where k not in ('updated_at') and v_new->k is distinct from v_old->k;
  if v_fields is null then return new; end if;
  insert into audit_log(farm_id, table_name, record_id, action, old_values, new_values, changed_fields, changed_by, reason)
  values ((v_new->>'farm_id')::uuid, tg_table_name, audit_record_id(v_new),
          case when v_reason is null then 'UPDATE' else 'CORRECTION' end,
          audit_redact((select jsonb_object_agg(k, v_old->k) from unnest(v_fields) k)),
          audit_redact((select jsonb_object_agg(k, v_new->k) from unnest(v_fields) k)),
          v_fields, auth.uid(), v_reason);
  return new;
end $$;

create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create or replace function forbid_delete() returns trigger language plpgsql as $$
begin raise exception 'Records in % are permanent and cannot be deleted. Void the record instead.', tg_table_name; end $$;
create or replace function forbid_update() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name; end $$;
create trigger audit_log_no_update before update on audit_log for each row execute function forbid_update();

-- Helper to attach audit / no-delete triggers to a list of tables
create or replace function fm360_protect(tables text[], audit boolean default true, nodelete boolean default true) returns void
language plpgsql as $$
declare t text;
begin
  foreach t in array tables loop
    if audit then execute format('create trigger %I_audit after insert or update on %I for each row execute function audit_trigger()', t, t); end if;
    if nodelete then execute format('create trigger %I_no_delete before delete on %I for each row execute function forbid_delete()', t, t); end if;
  end loop;
end $$;

select fm360_protect(array['irrigation_sessions','session_blocks','daily_reports','rainfall','problems','instructions',
  'irrigation_targets','blocks','meters','farms','farm_members','organisations']);
select fm360_protect(array['app_settings','profiles','varieties','orchards'], true, false);
select fm360_protect(array['instruction_acks','audit_log'], false, true);
create trigger irrigation_sessions_touch before update on irrigation_sessions for each row execute function touch_updated_at();
create trigger daily_reports_touch before update on daily_reports for each row execute function touch_updated_at();
create trigger problems_touch before update on problems for each row execute function touch_updated_at();

-- ---------------------------------------------------------------------
-- History protection: snapshot target & block sizes onto records
-- ---------------------------------------------------------------------
create or replace function target_on(f uuid, d date) returns irrigation_targets language sql stable as $$
  select * from irrigation_targets where farm_id = f and effective_from <= d order by effective_from desc limit 1
$$;
create or replace function block_on(f uuid, code text, d date) returns blocks language sql stable as $$
  select * from blocks where farm_id = f and block_code = code and effective_from <= d
     and (effective_to is null or effective_to >= d) order by effective_from desc limit 1
$$;

create or replace function session_snapshot() returns trigger language plpgsql as $$
begin
  if new.target_litres_per_tree is null then
    new.target_litres_per_tree := coalesce(
      (select target_litres_per_tree from instructions where id = new.instruction_id),
      (target_on(new.farm_id, new.farm_date)).litres_per_tree);
  end if;
  return new;
end $$;
create trigger irrigation_sessions_snapshot before insert on irrigation_sessions for each row execute function session_snapshot();

create or replace function session_block_snapshot() returns trigger language plpgsql as $$
declare d date; b blocks;
begin
  select farm_date into d from irrigation_sessions where id = new.session_id;
  b := block_on(new.farm_id, new.block_code, d);
  if b.id is null then raise exception 'Unknown block % on %', new.block_code, d; end if;
  new.trees_snapshot := coalesce(new.trees_snapshot, b.trees);
  new.hectares_snapshot := coalesce(new.hectares_snapshot, b.hectares);
  return new;
end $$;
create trigger session_blocks_snapshot before insert on session_blocks for each row execute function session_block_snapshot();

-- ---------------------------------------------------------------------
-- Operator (supervisor) safety rules — enforced server-side
-- ---------------------------------------------------------------------
create or replace function operator_session_guard() returns trigger language plpgsql as $$
begin
  if is_farm_manager(new.farm_id) or is_service_role() then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status <> 'in_progress' then raise exception 'Completed sessions can only be corrected by management'; end if;
    if new.opening_reading is distinct from old.opening_reading or new.farm_date is distinct from old.farm_date
       or new.source is distinct from old.source or new.status = 'void' or new.farm_id <> old.farm_id then
      raise exception 'Operators cannot change the opening reading, date, source or void a session';
    end if;
  end if;
  if new.source <> 'app' or new.confidence <> 'confirmed' then raise exception 'Operators may only capture confirmed app records'; end if;
  new.operator_id := auth.uid();
  return new;
end $$;
create trigger irrigation_sessions_operator_guard before insert or update on irrigation_sessions
  for each row execute function operator_session_guard();

create or replace function operator_report_guard() returns trigger language plpgsql as $$
begin
  if is_farm_manager(new.farm_id) or is_service_role() then return new; end if;
  if tg_op = 'UPDATE' and old.status not in ('draft','submitted') then raise exception 'Approved reports can only be corrected by management'; end if;
  if new.status in ('approved','void') or new.approved_by is not null then raise exception 'Only management can approve or void reports'; end if;
  if new.source <> 'app' then raise exception 'Operators may only submit app reports'; end if;
  return new;
end $$;
create trigger daily_reports_operator_guard before insert or update on daily_reports for each row execute function operator_report_guard();

create or replace function session_reading_guard() returns trigger language plpgsql as $$
declare prev numeric;
begin
  if new.status = 'void' or is_farm_manager(new.farm_id) then return new; end if;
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
-- Offline device sync heartbeat
-- ---------------------------------------------------------------------
create table device_sync_status (
  device_id         text not null,
  farm_id           uuid not null references farms(id),
  user_id           uuid references profiles(id),
  pending_count     int not null default 0,
  failed_count      int not null default 0,
  oldest_pending_at timestamptz,
  last_sync_at      timestamptz not null default now(),
  app_version       text,
  primary key (farm_id, device_id)
);

-- ---------------------------------------------------------------------
-- Historical WhatsApp import staging
-- ---------------------------------------------------------------------
create table import_batches (
  id            uuid primary key default gen_random_uuid(),
  farm_id       uuid not null references farms(id),
  source_name   text not null,
  notes         text,
  message_count int,
  created_by    uuid references profiles(id),
  created_at    timestamptz not null default now()
);
create table import_messages (
  id              uuid primary key default gen_random_uuid(),
  farm_id         uuid not null references farms(id),
  batch_id        uuid not null references import_batches(id),
  line_no         int not null,
  sent_at_text    text not null,
  sent_at         timestamptz,
  sender          text,
  body            text not null,
  attachment      text,
  attachment_path text,
  unique (batch_id, line_no)
);
create table import_candidates (
  id                 uuid primary key default gen_random_uuid(),
  farm_id            uuid not null references farms(id),
  batch_id           uuid references import_batches(id),
  kind               text not null check (kind in ('irrigation','rainfall','instruction','problem')),
  farm_date          date,
  opening_reading    numeric(12,3),
  closing_reading    numeric(12,3),
  minutes_per_block  int,
  blocks_count       int,
  block_codes        text[],
  rainfall_mm        numeric(6,1),
  text_value         text,
  confidence         reading_confidence not null default 'unverified',
  issues             text[] not null default '{}',
  message_ids        uuid[] not null default '{}',
  photo_paths        text[] not null default '{}',
  source_ref         text,
  status             import_status not null default 'pending',
  reviewed_by        uuid references profiles(id),
  reviewed_at        timestamptz,
  review_note        text,
  imported_record_id uuid,
  created_at         timestamptz not null default now()
);

-- =====================================================================
-- Farm resources (Phase 3 — schema prepared, every table farm-scoped)
-- =====================================================================
create table meter_readings (
  id uuid primary key, farm_id uuid not null references farms(id), meter_id uuid not null,
  read_at timestamptz not null, reading numeric(12,3) not null, pump_hours numeric(10,2), photo_path text, comments text,
  recorded_by uuid references profiles(id), created_at timestamptz not null default now(),
  foreign key (farm_id, meter_id) references meters(farm_id, id)
);
create table dams (id serial primary key, farm_id uuid not null references farms(id), name text not null, capacity_m3 numeric(12,1), notes text, unique (farm_id, name));
create table dam_levels (id uuid primary key, farm_id uuid not null references farms(id), dam_id int not null references dams(id), measured_at timestamptz not null,
  level_pct numeric(5,1), level_m numeric(6,2), volume_m3 numeric(12,1), recorded_by uuid references profiles(id));
create table abstraction_limits (id serial primary key, farm_id uuid not null references farms(id), meter_id uuid references meters(id),
  period text not null check (period in ('day','month','year')), limit_m3 numeric(14,1) not null, effective_from date not null, reference text);
create table harvests (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), season int not null, block_code text,
  variety_id int references varieties(id), wet_kg numeric(12,1), dry_kg numeric(12,1), quality jsonb, notes text);
create table programmes (                         -- fertiliser / spray / pruning programmes
  id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), kind text not null,
  name text not null, season int, crop_id int references crops(id), plan jsonb not null default '[]', active boolean not null default true);
create table input_applications (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), programme_id uuid references programmes(id),
  applied_on date not null, kind text not null, block_codes text[] not null default '{}', product text not null, rate text, quantity numeric(12,2), unit text, notes text);
create table soil_moisture_readings (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), read_at timestamptz not null,
  block_code text, depth_cm int, value numeric(8,2), unit text, probe text);
create table equipment (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), name text not null, kind text,
  serial_number text, purchased_on date, status text not null default 'in_use', notes text);
create table inventory_items (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), name text not null,
  category text, unit text not null, reorder_level numeric(12,2), unique (farm_id, name));
create table inventory_movements (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), item_id uuid not null references inventory_items(id),
  moved_at timestamptz not null default now(), quantity numeric(12,2) not null, unit_cost_zar numeric(12,2), reason text, reference text, recorded_by uuid references profiles(id));
create table financial_transactions (           -- farm-specific financial reporting
  id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), occurred_on date not null,
  category text not null, description text, amount_zar numeric(14,2) not null, block_code text, activity_code text, source text, source_id uuid);
create table electricity_costs (id uuid primary key default gen_random_uuid(), farm_id uuid not null references farms(id), period_start date not null,
  period_end date not null, kwh numeric(12,1), cost_zar numeric(12,2), meter_ref text);

-- ==================== migrations/20261127000002_security_rpc_alerts.sql ====================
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

-- ==================== migrations/20261127000003_hr_attendance_payroll.sql ====================
-- =====================================================================
-- FM360 migration 3: Time & attendance, HR, leave and payroll.
--
-- Principles
--  * Attendance is captured by a supervisor (e.g. Levy) with a live photo;
--    the phone's capture time AND the server receipt time are stored.
--  * Attendance can't be deleted or silently changed: corrections need a
--    reason and management approval, and are audited.
--  * Confidential data (ID, bank, tax, pay rates, payroll) is visible only
--    to users with pay access (can_view_pay), and access is logged.
--  * Payroll arithmetic is done by the deterministic FM360 payroll engine;
--    the database stores inputs + results, enforces the approval workflow,
--    locks approved/finalised runs and prevents duplicate payment.
--  * Statutory rules are effective-dated so later legal changes never
--    alter completed payroll.
-- =====================================================================
create type employment_class as enum ('permanent', 'casual', 'seasonal', 'fixed_term', 'contractor');
create type employee_status as enum ('active', 'suspended', 'terminated');
create type pay_basis as enum ('hourly', 'daily', 'monthly');
create type pay_frequency as enum ('daily', 'weekly', 'fortnightly', 'monthly');
create type attendance_status as enum ('open', 'closed', 'void');
create type exception_type as enum ('absent', 'sick_leave', 'annual_leave', 'family_responsibility', 'unpaid_leave', 'late_arrival',
  'early_departure', 'public_holiday', 'day_off', 'no_work_available', 'other_approved');
create type approval_status as enum ('pending', 'approved', 'rejected');
create type leave_type as enum ('annual', 'sick', 'family_responsibility', 'unpaid', 'maternity', 'parental', 'other');
create type payroll_status as enum ('draft', 'awaiting_verification', 'awaiting_approval', 'approved', 'paid', 'finalised');
create type payroll_item_kind as enum ('bonus', 'allowance', 'reimbursement', 'deduction', 'advance', 'advance_recovery', 'adjustment');

-- ---------------------------------------------------------------------
-- Employee register
-- ---------------------------------------------------------------------
create table employees (
  id                       uuid primary key default gen_random_uuid(),
  farm_id                  uuid not null references farms(id),
  employee_no              text not null,
  first_name               text not null,
  surname                  text not null,
  known_as                 text,
  photo_path               text,                     -- registered profile photo (for manual verification)
  job_title                text,
  classification           employment_class not null default 'permanent',
  status                   employee_status not null default 'active',
  start_date               date not null,
  end_date                 date,
  contact_phone            text,
  emergency_contact_name   text,
  emergency_contact_phone  text,
  scheduled_days           int[] not null default '{1,2,3,4,5}',   -- ISO weekday 1=Mon … 7=Sun
  ordinarily_works_sunday  boolean not null default false,
  normal_hours_per_day     numeric(4,2) not null default 9,
  unpaid_break_minutes     int not null default 60,
  user_id                  uuid references profiles(id),           -- if the employee also logs in (e.g. Levy)
  created_at               timestamptz not null default now(),
  unique (farm_id, employee_no),
  unique (farm_id, id)
);

-- Confidential personal & banking details: pay access only, read via a logged RPC.
create table employee_confidential (
  employee_id          uuid primary key,
  farm_id              uuid not null,
  id_number            text,
  passport_number      text,
  date_of_birth        date,
  tax_number           text,
  uif_number           text,
  bank_name            text,
  bank_account_holder  text,
  bank_account_number  text,
  bank_branch_code     text,
  bank_account_type    text,
  contract_path        text,
  id_document_path     text,
  notes                text,
  updated_at           timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Employment terms & pay, effective-dated (salary/rate increase history)
create table employee_terms (
  id                      uuid primary key default gen_random_uuid(),
  farm_id                 uuid not null,
  employee_id             uuid not null,
  effective_from          date not null,
  pay_basis               pay_basis not null,
  pay_frequency           pay_frequency not null,
  hourly_rate             numeric(10,2),
  daily_rate              numeric(10,2),
  monthly_salary          numeric(12,2),
  ordinary_hours_per_week numeric(5,2) not null default 45,
  annual_leave_days       numeric(5,2) not null default 15,   -- working days per annual leave cycle (BCEA: 21 consecutive days)
  uif_applicable          boolean not null default true,      -- false only for genuinely exempt cases (e.g. < 24 h/month), recorded with reason
  paye_applicable         boolean not null default true,
  exemption_reason        text,
  notes                   text,
  created_by              uuid references profiles(id),
  created_at              timestamptz not null default now(),
  unique (employee_id, effective_from),
  foreign key (farm_id, employee_id) references employees(farm_id, id),
  check ((pay_basis = 'hourly' and hourly_rate is not null) or (pay_basis = 'daily' and daily_rate is not null)
      or (pay_basis = 'monthly' and monthly_salary is not null)),
  check (uif_applicable or exemption_reason is not null)
);

-- Recurring allowances / deductions / once-off items (bonus, advance…)
create table payroll_items (
  id                uuid primary key default gen_random_uuid(),
  farm_id           uuid not null,
  employee_id       uuid not null,
  kind              payroll_item_kind not null,
  description       text not null,
  amount            numeric(12,2) not null check (amount >= 0),
  taxable           boolean not null default true,
  item_date         date not null,                -- included in the run whose period contains this date
  recurring         boolean not null default false,
  recurring_until   date,
  consent_reference text,                         -- written consent / court order for deductions (BCEA s34)
  applied_run_id    uuid,                         -- set when a finalised run used a once-off item
  approved_by       uuid references profiles(id),
  created_by        uuid references profiles(id),
  created_at        timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id),
  check (kind not in ('deduction','advance_recovery') or consent_reference is not null)
);

-- ---------------------------------------------------------------------
-- Statutory rules (global, effective-dated, editable by platform admin)
-- ---------------------------------------------------------------------
create table statutory_rules (
  id              serial primary key,
  country         text not null default 'ZA',
  key             text not null,
  effective_from  date not null,
  value           jsonb not null,
  source          text,
  verified        boolean not null default false,
  notes           text,
  unique (country, key, effective_from)
);
create table public_holidays (
  id        serial primary key,
  country   text not null default 'ZA',
  farm_id   uuid references farms(id),          -- null = national
  holiday   date not null,
  name      text not null,
  unique (country, farm_id, holiday)
);

-- ---------------------------------------------------------------------
-- Attendance (one row per clock-in → clock-out; several per day allowed)
-- ---------------------------------------------------------------------
create table attendance_sessions (
  id                     uuid primary key,             -- generated on the phone (idempotent offline sync)
  farm_id                uuid not null,
  employee_id            uuid not null,
  work_date              date not null,
  clock_in_at            timestamptz not null,         -- time captured on the phone
  clock_in_received_at   timestamptz not null default now(),   -- time the server received it
  clock_in_photo_path    text,
  clock_in_by            uuid references profiles(id),
  clock_in_lat           numeric(9,6),
  clock_in_lng           numeric(9,6),
  clock_out_at           timestamptz,
  clock_out_received_at  timestamptz,
  clock_out_photo_path   text,
  clock_out_by           uuid references profiles(id),
  clock_out_lat          numeric(9,6),
  clock_out_lng          numeric(9,6),
  unpaid_break_minutes   int not null default 0 check (unpaid_break_minutes >= 0),
  paid_break_minutes     int not null default 0 check (paid_break_minutes >= 0),
  comments               text,
  status                 attendance_status not null default 'open',
  source                 record_source not null default 'app',
  device_id              text,
  flags                  text[] not null default '{}',   -- 'missing_photo', 'unusual_time', 'late_sync' …
  created_at             timestamptz not null default now(),
  check (clock_out_at is null or clock_out_at > clock_in_at),
  check (status <> 'closed' or clock_out_at is not null),
  unique (farm_id, id),
  foreign key (farm_id, employee_id) references employees(farm_id, id),
  -- the same employee can never be clocked in twice at the same time
  exclude using gist (employee_id with =, tstzrange(clock_in_at, coalesce(clock_out_at, 'infinity'::timestamptz)) with &&) where (status <> 'void')
);
create unique index attendance_one_open on attendance_sessions(employee_id) where status = 'open';
create index attendance_date on attendance_sessions(farm_id, work_date);

create table attendance_exceptions (
  id             uuid primary key,
  farm_id        uuid not null,
  employee_id    uuid not null,
  work_date      date not null,
  type           exception_type not null,
  minutes        int,                         -- late arrival / early departure
  note           text,
  document_path  text,                        -- e.g. medical certificate
  recorded_by    uuid references profiles(id),
  status         approval_status not null default 'pending',
  decided_by     uuid references profiles(id),
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);
create unique index attendance_exception_once on attendance_exceptions(employee_id, work_date, type) where status <> 'rejected';

create table attendance_corrections (
  id                 uuid primary key default gen_random_uuid(),
  farm_id            uuid not null,
  session_id         uuid,                    -- null = request to ADD a missing session
  employee_id        uuid not null,
  requested_changes  jsonb not null,          -- {clock_in_at, clock_out_at, unpaid_break_minutes, paid_break_minutes, status, work_date}
  reason             text not null check (length(trim(reason)) > 0),
  requested_by       uuid references profiles(id),
  requested_at       timestamptz not null default now(),
  status             approval_status not null default 'pending',
  decided_by         uuid references profiles(id),
  decided_at         timestamptz,
  decision_note      text,
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Activities & labour allocation (cost per activity / block / cultivar)
create table activities (
  id       serial primary key,
  farm_id  uuid not null references farms(id),
  code     text not null,
  name     text not null,
  active   boolean not null default true,
  unique (farm_id, code)
);
create table task_allocations (
  id           uuid primary key,
  farm_id      uuid not null,
  employee_id  uuid not null,
  work_date    date not null,
  activity_id  int not null references activities(id),
  block_code   text,
  hours        numeric(5,2) check (hours is null or hours > 0),   -- null = the rest of the paid day
  notes        text,
  captured_by  uuid references profiles(id),
  void         boolean not null default false,
  created_at   timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Leave
create table leave_requests (
  id            uuid primary key default gen_random_uuid(),
  farm_id       uuid not null,
  employee_id   uuid not null,
  leave_type    leave_type not null,
  start_date    date not null,
  end_date      date not null,
  days          numeric(5,2) not null check (days > 0),
  reason        text,
  document_path text,
  status        approval_status not null default 'pending',
  requested_by  uuid references profiles(id),
  decided_by    uuid references profiles(id),
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  check (end_date >= start_date),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);
create table leave_adjustments (                -- opening balances / corrections
  id           uuid primary key default gen_random_uuid(),
  farm_id      uuid not null,
  employee_id  uuid not null,
  leave_type   leave_type not null,
  days         numeric(6,2) not null,
  as_of        date not null,
  reason       text not null,
  created_by   uuid references profiles(id),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- ---------------------------------------------------------------------
-- Payroll runs, lines (calculated by the FM360 engine), approvals
-- ---------------------------------------------------------------------
create table payroll_runs (
  id                  uuid primary key default gen_random_uuid(),
  farm_id             uuid not null references farms(id),
  name                text not null,
  frequency           pay_frequency not null,
  period_start        date not null,
  period_end          date not null,
  employee_filter     text not null default 'all',
  status              payroll_status not null default 'draft',
  totals              jsonb not null default '{}',
  engine_version      text not null,
  issues_count        int not null default 0,
  notes               text,
  created_by          uuid references profiles(id),
  created_at          timestamptz not null default now(),
  verified_by uuid references profiles(id), verified_at timestamptz,
  approved_by uuid references profiles(id), approved_at timestamptz,
  paid_by     uuid references profiles(id), paid_at     timestamptz,
  payment_reference   text,
  payment_proof_path  text,
  finalised_by uuid references profiles(id), finalised_at timestamptz,
  check (period_end >= period_start),
  unique (farm_id, id)
);
create table payroll_lines (
  id                 uuid primary key default gen_random_uuid(),
  farm_id            uuid not null,
  run_id             uuid not null,
  employee_id        uuid not null,
  inputs             jsonb not null,          -- snapshot: terms, hours, items, statutory rules used
  result             jsonb not null,          -- every calculated amount (see payroll engine)
  gross              numeric(12,2) not null,
  total_deductions   numeric(12,2) not null,
  net                numeric(12,2) not null,
  employer_cost      numeric(12,2) not null,
  issues             text[] not null default '{}',
  bank_reference     text,
  unique (run_id, employee_id),
  foreign key (farm_id, run_id) references payroll_runs(farm_id, id),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Access log for confidential employee data (POPIA accountability)
create table data_access_log (
  id           bigserial primary key,
  farm_id      uuid not null,
  user_id      uuid,
  subject      text not null,                -- e.g. 'employee_confidential'
  subject_id   text,
  purpose      text,
  accessed_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Protection: audit + no delete
-- ---------------------------------------------------------------------
select fm360_protect(array['employees','employee_confidential','employee_terms','payroll_items','attendance_sessions',
  'attendance_exceptions','attendance_corrections','task_allocations','leave_requests','leave_adjustments','payroll_runs','statutory_rules']);
select fm360_protect(array['payroll_lines'], true, false);   -- lines are replaced while a run is a draft (see guard)
select fm360_protect(array['data_access_log'], false, true);
create trigger data_access_log_no_update before update on data_access_log for each row execute function forbid_update();
create trigger confidential_touch before update on employee_confidential for each row execute function touch_updated_at();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['employees','employee_confidential','employee_terms','payroll_items','statutory_rules','public_holidays',
    'attendance_sessions','attendance_exceptions','attendance_corrections','activities','task_allocations','leave_requests',
    'leave_adjustments','payroll_runs','payroll_lines','data_access_log'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Non-confidential HR data: farm members can read; managers write.
create policy employees_read on employees for select to authenticated using (is_farm_member(farm_id));
create policy employees_ins on employees for insert to authenticated with check (is_farm_manager(farm_id));
create policy employees_upd on employees for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy activities_read on activities for select to authenticated using (is_farm_member(farm_id));
create policy activities_write on activities for all to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy attendance_read on attendance_sessions for select to authenticated using (is_farm_capturer(farm_id) or (is_farm_member(farm_id) and can_view_pay(farm_id)));
create policy exceptions_read on attendance_exceptions for select to authenticated using (is_farm_capturer(farm_id));
create policy exceptions_ins on attendance_exceptions for insert to authenticated
  with check (is_farm_capturer(farm_id) and recorded_by = auth.uid() and status = 'pending');
create policy exceptions_upd on attendance_exceptions for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy corrections_read on attendance_corrections for select to authenticated using (is_farm_capturer(farm_id));
create policy corrections_ins on attendance_corrections for insert to authenticated
  with check (is_farm_capturer(farm_id) and requested_by = auth.uid() and status = 'pending');
create policy allocations_read on task_allocations for select to authenticated using (is_farm_member(farm_id));
create policy allocations_ins on task_allocations for insert to authenticated with check (is_farm_capturer(farm_id) and captured_by = auth.uid());
create policy allocations_upd on task_allocations for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy leave_read on leave_requests for select to authenticated using (is_farm_capturer(farm_id));
create policy leave_ins on leave_requests for insert to authenticated with check (is_farm_capturer(farm_id) and requested_by = auth.uid() and status = 'pending');
create policy leave_upd on leave_requests for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy holidays_read on public_holidays for select to authenticated using (farm_id is null or is_farm_member(farm_id));
create policy holidays_write on public_holidays for insert to authenticated with check ((farm_id is null and is_platform_admin()) or is_farm_manager(farm_id));
create policy statutory_read on statutory_rules for select to authenticated using (true);
create policy statutory_write on statutory_rules for insert to authenticated with check (is_platform_admin());
create policy statutory_upd on statutory_rules for update to authenticated using (is_platform_admin()) with check (is_platform_admin());

-- Confidential: pay access only. (employee_confidential has NO select policy: read via get_employee_confidential(), which logs access.)
create policy confidential_ins on employee_confidential for insert to authenticated with check (can_view_pay(farm_id) and is_farm_manager(farm_id));
create policy confidential_upd on employee_confidential for update to authenticated using (can_view_pay(farm_id) and is_farm_manager(farm_id)) with check (can_view_pay(farm_id));
do $$ declare t text; begin
  foreach t in array array['employee_terms','payroll_items','leave_adjustments','payroll_runs','payroll_lines'] loop
    execute format('create policy %I on %I for select to authenticated using (can_view_pay(farm_id))', t || '_pay_read', t);
    execute format('create policy %I on %I for insert to authenticated with check (can_view_pay(farm_id) and is_farm_manager(farm_id))', t || '_pay_ins', t);
    execute format('create policy %I on %I for update to authenticated using (can_view_pay(farm_id) and is_farm_manager(farm_id)) with check (can_view_pay(farm_id))', t || '_pay_upd', t);
  end loop;
end $$;
create policy access_log_read on data_access_log for select to authenticated using (member_role(farm_id) = 'owner');

create or replace function get_employee_confidential(p_employee uuid, p_purpose text default 'view')
returns setof employee_confidential language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from employees where id = p_employee;
  if not can_view_pay(v_farm) then raise exception 'You do not have access to confidential employee information'; end if;
  insert into data_access_log(farm_id, user_id, subject, subject_id, purpose) values (v_farm, auth.uid(), 'employee_confidential', p_employee::text, p_purpose);
  return query select * from employee_confidential where employee_id = p_employee;
end $$;

-- Bulk read for payroll/bank files (logged once per call)
create or replace function get_farm_bank_details(p_farm uuid, p_purpose text)
returns table(employee_id uuid, bank_name text, bank_account_holder text, bank_account_number text, bank_branch_code text,
              bank_account_type text, tax_number text, uif_number text, id_number text, date_of_birth date)
language plpgsql security definer set search_path = public as $$
begin
  if not (can_view_pay(p_farm) and is_farm_manager(p_farm)) then raise exception 'Not allowed'; end if;
  insert into data_access_log(farm_id, user_id, subject, subject_id, purpose) values (p_farm, auth.uid(), 'bank_details', null, p_purpose);
  return query select c.employee_id, c.bank_name, c.bank_account_holder, c.bank_account_number, c.bank_branch_code, c.bank_account_type,
                      c.tax_number, c.uif_number, c.id_number, c.date_of_birth from employee_confidential c where c.farm_id = p_farm;
end $$;

-- ---------------------------------------------------------------------
-- Attendance capture from the phone (idempotent; works after offline periods)
-- ---------------------------------------------------------------------
create or replace function submit_attendance(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p->>'id')::uuid; v_farm uuid := (p->>'farm_id')::uuid; s attendance_sessions; e employees;
  v_flags text[] := '{}'; cfg jsonb; tz text; v_in timestamptz; v_out timestamptz;
begin
  select * into s from attendance_sessions where id = v_id;
  if s.id is not null then v_farm := s.farm_id; end if;
  if v_farm is null or not is_farm_capturer(v_farm) then raise exception 'Not allowed'; end if;
  cfg := coalesce((select value from app_settings where farm_id = v_farm and key = 'payroll'), '{}');
  tz := coalesce((select timezone from farms where id = v_farm), 'Africa/Johannesburg');

  if p->>'action' = 'clock_in' then
    if s.id is not null then return jsonb_build_object('id', v_id, 'duplicate', true); end if;
    select * into e from employees where id = (p->>'employee_id')::uuid and farm_id = v_farm;
    if e.id is null or e.status <> 'active' then raise exception 'Employee is not active on this farm'; end if;
    v_in := (p->>'at')::timestamptz;
    if v_in > now() + interval '10 minutes' then raise exception 'Clock-in time is in the future'; end if;
    if exists (select 1 from attendance_sessions where employee_id = e.id and status = 'open') then
      raise exception '% % is already clocked in (since %). Clock out first.', e.first_name, e.surname,
        (select to_char(clock_in_at at time zone tz, 'DD Mon HH24:MI') from attendance_sessions where employee_id = e.id and status = 'open');
    end if;
    if exists (select 1 from attendance_sessions where employee_id = e.id and status <> 'void'
                and tstzrange(clock_in_at, coalesce(clock_out_at, 'infinity')) @> v_in) then
      raise exception 'This time overlaps an existing attendance record for % %', e.first_name, e.surname;
    end if;
    if p->>'photo_path' is null then v_flags := array_append(v_flags, 'missing_photo'); end if;
    if (v_in at time zone tz)::time < coalesce((cfg->>'unusual_clock_in_before')::time, '05:00') then v_flags := array_append(v_flags, 'unusual_time'); end if;
    if now() - v_in > interval '12 hours' then v_flags := array_append(v_flags, 'late_sync'); end if;
    insert into attendance_sessions(id, farm_id, employee_id, work_date, clock_in_at, clock_in_photo_path, clock_in_by, clock_in_lat, clock_in_lng,
                                    unpaid_break_minutes, device_id, flags)
    values (v_id, v_farm, e.id, (v_in at time zone tz)::date, v_in, p->>'photo_path', auth.uid(), (p->>'lat')::numeric, (p->>'lng')::numeric,
            e.unpaid_break_minutes, p->>'device_id', v_flags);
    return jsonb_build_object('id', v_id, 'duplicate', false);
  elsif p->>'action' = 'clock_out' then
    if s.id is null then raise exception 'Clock-in record not found (sync the clock-in first)'; end if;
    if s.status <> 'open' then return jsonb_build_object('id', v_id, 'duplicate', true); end if;
    v_out := (p->>'at')::timestamptz;
    if v_out > now() + interval '10 minutes' then raise exception 'Clock-out time is in the future'; end if;
    if v_out <= s.clock_in_at then raise exception 'Clock-out must be after clock-in'; end if;
    v_flags := s.flags;
    if p->>'photo_path' is null then v_flags := array_append(array_remove(v_flags, 'missing_photo'), 'missing_photo'); end if;
    if (v_out at time zone tz)::time > coalesce((cfg->>'unusual_clock_out_after')::time, '20:00')
       or v_out - s.clock_in_at > make_interval(hours => coalesce((cfg->>'max_shift_hours')::int, 14)) then
      v_flags := array_append(array_remove(v_flags, 'unusual_time'), 'unusual_time');
    end if;
    update attendance_sessions set clock_out_at = v_out, clock_out_received_at = now(), clock_out_photo_path = p->>'photo_path',
      clock_out_by = auth.uid(), clock_out_lat = (p->>'lat')::numeric, clock_out_lng = (p->>'lng')::numeric,
      unpaid_break_minutes = coalesce((p->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      paid_break_minutes = coalesce((p->>'paid_break_minutes')::int, paid_break_minutes),
      comments = coalesce(p->>'comments', comments), status = 'closed', flags = v_flags
    where id = v_id;
    return jsonb_build_object('id', v_id, 'duplicate', false);
  end if;
  raise exception 'Unknown attendance action';
end $$;

-- Supervisors may not edit attendance rows directly; only these functions or management corrections.
create or replace function attendance_guard() returns trigger language plpgsql as $$
begin
  if current_setting('app.correction_reason', true) is not null and current_setting('app.correction_reason', true) <> '' then return new; end if;
  if tg_op = 'UPDATE' and old.status <> 'open' and not is_service_role() then
    raise exception 'Closed attendance can only be changed through an approved correction';
  end if;
  return new;
end $$;
create trigger attendance_sessions_guard before update on attendance_sessions for each row execute function attendance_guard();

-- Management decides a correction request (or creates & approves one directly)
create or replace function decide_attendance_correction(p_id uuid, p_approve boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare c attendance_corrections; ch jsonb; tz text;
begin
  select * into c from attendance_corrections where id = p_id for update;
  if c.id is null then raise exception 'Correction not found'; end if;
  if not is_farm_manager(c.farm_id) then raise exception 'Only management can approve attendance corrections'; end if;
  if c.status <> 'pending' then raise exception 'Correction already %', c.status; end if;
  update attendance_corrections set status = case when p_approve then 'approved' else 'rejected' end::approval_status,
         decided_by = auth.uid(), decided_at = now(), decision_note = p_note where id = p_id;
  if not p_approve then return; end if;
  ch := c.requested_changes;
  tz := coalesce((select timezone from farms where id = c.farm_id), 'Africa/Johannesburg');
  perform set_config('app.correction_reason', c.reason || coalesce(' — approved: ' || p_note, ''), true);
  if c.session_id is null then
    insert into attendance_sessions(id, farm_id, employee_id, work_date, clock_in_at, clock_out_at, unpaid_break_minutes, paid_break_minutes,
                                    status, source, clock_in_by, comments, flags)
    values (gen_random_uuid(), c.farm_id, c.employee_id, coalesce((ch->>'work_date')::date, ((ch->>'clock_in_at')::timestamptz at time zone tz)::date),
            (ch->>'clock_in_at')::timestamptz, (ch->>'clock_out_at')::timestamptz, coalesce((ch->>'unpaid_break_minutes')::int, 0),
            coalesce((ch->>'paid_break_minutes')::int, 0), case when ch->>'clock_out_at' is null then 'open' else 'closed' end::attendance_status,
            'manual_admin', c.requested_by, 'Added by approved correction: ' || c.reason, '{manual_entry}');
  else
    update attendance_sessions set
      clock_in_at = coalesce((ch->>'clock_in_at')::timestamptz, clock_in_at),
      clock_out_at = case when ch ? 'clock_out_at' then (ch->>'clock_out_at')::timestamptz else clock_out_at end,
      unpaid_break_minutes = coalesce((ch->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      paid_break_minutes = coalesce((ch->>'paid_break_minutes')::int, paid_break_minutes),
      work_date = coalesce((ch->>'work_date')::date, work_date),
      status = coalesce((ch->>'status')::attendance_status,
                 case when (case when ch ? 'clock_out_at' then (ch->>'clock_out_at')::timestamptz else clock_out_at end) is not null
                      and status = 'open' then 'closed'::attendance_status else status end),
      flags = array_append(array_remove(flags, 'corrected'), 'corrected')
    where id = c.session_id and farm_id = c.farm_id;
  end if;
  perform set_config('app.correction_reason', '', true);
end $$;

create or replace function correct_attendance(p_session uuid, p_employee uuid, p_changes jsonb, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_farm uuid; v_id uuid;
begin
  select farm_id into v_farm from employees where id = p_employee;
  if not is_farm_manager(v_farm) then raise exception 'Only management can correct attendance'; end if;
  insert into attendance_corrections(farm_id, session_id, employee_id, requested_changes, reason, requested_by)
  values (v_farm, p_session, p_employee, p_changes, p_reason, auth.uid()) returning id into v_id;
  perform decide_attendance_correction(v_id, true, 'Entered by management');
  return v_id;
end $$;

create or replace function decide_exception(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from attendance_exceptions where id = p_id;
  if not is_farm_manager(v_farm) then raise exception 'Only management can approve'; end if;
  update attendance_exceptions set status = case when p_approve then 'approved' else 'rejected' end::approval_status,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
end $$;

create or replace function decide_leave(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from leave_requests where id = p_id;
  if not is_farm_manager(v_farm) then raise exception 'Only management can approve leave'; end if;
  update leave_requests set status = case when p_approve then 'approved' else 'rejected' end::approval_status,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Payroll workflow
-- ---------------------------------------------------------------------
create or replace function payroll_lock_guard() returns trigger language plpgsql as $$
declare st payroll_status;
begin
  select status into st from payroll_runs where id = coalesce(new.run_id, old.run_id);
  if st in ('approved','paid','finalised') and not is_service_role() then
    raise exception 'Payroll run is % and locked. Make an auditable adjustment in the next run instead.', st;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger payroll_lines_lock before insert or update or delete on payroll_lines for each row execute function payroll_lock_guard();

create or replace function payroll_run_guard() returns trigger language plpgsql as $$
begin
  if old.status in ('approved','paid','finalised') and (new.period_start <> old.period_start or new.period_end <> old.period_end
      or new.frequency <> old.frequency or new.totals <> old.totals or new.employee_filter <> old.employee_filter) then
    raise exception 'Approved payroll cannot be changed';
  end if;
  return new;
end $$;
create trigger payroll_runs_guard before update on payroll_runs for each row execute function payroll_run_guard();

-- Save (create or recalculate) a draft run with its lines. Engine output only.
create or replace function save_payroll_run(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_farm uuid := (p->>'farm_id')::uuid; v_id uuid := coalesce((p->>'id')::uuid, gen_random_uuid()); r payroll_runs; l jsonb;
begin
  if not (can_view_pay(v_farm) and is_farm_manager(v_farm)) then raise exception 'Only authorised management can prepare payroll'; end if;
  select * into r from payroll_runs where id = v_id;
  if r.id is not null and r.status not in ('draft','awaiting_verification','awaiting_approval') then raise exception 'Payroll run is % and locked', r.status; end if;
  if r.id is null then
    insert into payroll_runs(id, farm_id, name, frequency, period_start, period_end, employee_filter, totals, engine_version, issues_count, notes, created_by)
    values (v_id, v_farm, p->>'name', (p->>'frequency')::pay_frequency, (p->>'period_start')::date, (p->>'period_end')::date,
            coalesce(p->>'employee_filter','all'), coalesce(p->'totals','{}'), p->>'engine_version', coalesce((p->>'issues_count')::int, 0), p->>'notes', auth.uid());
  else
    update payroll_runs set totals = coalesce(p->'totals','{}'), engine_version = p->>'engine_version', issues_count = coalesce((p->>'issues_count')::int, 0),
           status = 'draft', notes = coalesce(p->>'notes', notes) where id = v_id;
    delete from payroll_lines where run_id = v_id;
  end if;
  for l in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
    insert into payroll_lines(farm_id, run_id, employee_id, inputs, result, gross, total_deductions, net, employer_cost, issues, bank_reference)
    values (v_farm, v_id, (l->>'employee_id')::uuid, l->'inputs', l->'result', (l->>'gross')::numeric, (l->>'total_deductions')::numeric,
            (l->>'net')::numeric, (l->>'employer_cost')::numeric, case when jsonb_typeof(l->'issues') = 'array' then array(select jsonb_array_elements_text(l->'issues')) else '{}'::text[] end, l->>'bank_reference');
  end loop;
  return v_id;
end $$;

-- Move a run through: draft → awaiting_verification → awaiting_approval → approved → paid → finalised
create or replace function set_payroll_status(p_run uuid, p_status payroll_status, p_reference text default null, p_proof_path text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r payroll_runs; nxt payroll_status[];
begin
  select * into r from payroll_runs where id = p_run for update;
  if r.id is null then raise exception 'Payroll run not found'; end if;
  if not (can_view_pay(r.farm_id) and is_farm_manager(r.farm_id)) then raise exception 'Only authorised management can change payroll status'; end if;
  nxt := case r.status
    when 'draft' then array['awaiting_verification','awaiting_approval']::payroll_status[]
    when 'awaiting_verification' then array['awaiting_approval','draft']::payroll_status[]
    when 'awaiting_approval' then array['approved','draft']::payroll_status[]
    when 'approved' then array['paid']::payroll_status[]
    when 'paid' then array['finalised']::payroll_status[]
    else array[]::payroll_status[] end;
  if not p_status = any(nxt) then raise exception 'Cannot move payroll from % to %', r.status, p_status; end if;
  if p_status = 'approved' then
    if r.issues_count > 0 then raise exception 'Resolve the % flagged payroll issue(s) before approval (recalculate after fixing)', r.issues_count; end if;
    -- duplicate payment prevention: same employee in another approved/paid/finalised run with an overlapping period
    if exists (select 1 from payroll_lines a join payroll_lines b on a.employee_id = b.employee_id and b.run_id <> a.run_id
                 join payroll_runs o on o.id = b.run_id
                where a.run_id = p_run and o.status in ('approved','paid','finalised')
                  and daterange(o.period_start, o.period_end, '[]') && daterange(r.period_start, r.period_end, '[]')) then
      raise exception 'Duplicate payment prevented: an employee in this run is already in another approved run for an overlapping period';
    end if;
    update payroll_runs set status = p_status, approved_by = auth.uid(), approved_at = now() where id = p_run;
  elsif p_status = 'paid' then
    update payroll_runs set status = p_status, paid_by = auth.uid(), paid_at = now(),
      payment_reference = coalesce(p_reference, payment_reference), payment_proof_path = coalesce(p_proof_path, payment_proof_path) where id = p_run;
  elsif p_status = 'finalised' then
    update payroll_runs set status = p_status, finalised_by = auth.uid(), finalised_at = now() where id = p_run;
    update payroll_items set applied_run_id = p_run
     where farm_id = r.farm_id and not recurring and applied_run_id is null and item_date between r.period_start and r.period_end
       and employee_id in (select employee_id from payroll_lines where run_id = p_run);
  elsif p_status = 'awaiting_verification' then
    update payroll_runs set status = p_status where id = p_run;
  elsif p_status = 'awaiting_approval' then
    update payroll_runs set status = p_status, verified_by = auth.uid(), verified_at = now() where id = p_run;
  else
    update payroll_runs set status = p_status where id = p_run;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Attendance & payroll alerts, combined alert feed
-- ---------------------------------------------------------------------
create or replace function hr_alerts(p_farm uuid, p_days int default 14)
returns table(code text, severity text, farm_date date, message text, ref_id text)
language plpgsql stable security definer set search_path = public as $$
declare today date := farm_today(p_farm); tz text := coalesce((select timezone from farms where id = p_farm), 'Africa/Johannesburg');
  en jsonb := coalesce((select value->'enabled' from app_settings where farm_id = p_farm and key = 'alerts'), '{}');
begin
  if not coalesce((en->>'attendance')::boolean, true) then return; end if;
  return query select 'missing_clock_out', case when a.work_date < today then 'red' else 'orange' end, a.work_date,
         e.first_name || ' ' || e.surname || ' clocked in at ' || to_char(a.clock_in_at at time zone tz, 'HH24:MI') || ' but has no clock-out', a.id::text
    from attendance_sessions a join employees e on e.id = a.employee_id
   where a.farm_id = p_farm and a.status = 'open' and (a.work_date < today or a.clock_in_at < now() - interval '13 hours');
  return query select 'unexplained_absence', 'orange', d::date, e.first_name || ' ' || e.surname || ' was scheduled but has no attendance or approved absence', e.id::text
    from generate_series(today - p_days, today - 1, interval '1 day') d
    join employees e on e.farm_id = p_farm and e.status = 'active' and e.start_date <= d::date and extract(isodow from d)::int = any(e.scheduled_days)
   where not exists (select 1 from attendance_sessions a where a.employee_id = e.id and a.work_date = d::date and a.status <> 'void')
     and not exists (select 1 from attendance_exceptions x where x.employee_id = e.id and x.work_date = d::date and x.status <> 'rejected'
                       and x.type not in ('late_arrival','early_departure'))
     and not exists (select 1 from leave_requests l where l.employee_id = e.id and l.status = 'approved' and d::date between l.start_date and l.end_date)
     and not exists (select 1 from public_holidays h where h.holiday = d::date and (h.farm_id is null or h.farm_id = p_farm));
  return query select 'attendance_flag', 'orange', a.work_date, e.first_name || ' ' || e.surname || ': ' || array_to_string(a.flags, ', '), a.id::text
    from attendance_sessions a join employees e on e.id = a.employee_id
   where a.farm_id = p_farm and a.work_date >= today - p_days and a.status <> 'void'
     and a.flags && array['missing_photo','unusual_time','late_sync'];
  return query select 'pending_correction', 'orange', c.requested_at::date, 'Attendance correction awaiting approval: ' || c.reason, c.id::text
    from attendance_corrections c where c.farm_id = p_farm and c.status = 'pending';
  return query select 'pending_leave', 'grey', l.start_date, 'Leave application awaiting approval (' || l.leave_type || ', ' || l.days || ' days)', l.id::text
    from leave_requests l where l.farm_id = p_farm and l.status = 'pending';
  return query select 'pending_exception', 'grey', x.work_date, 'Absence record awaiting approval (' || replace(x.type::text, '_', ' ') || ')', x.id::text
    from attendance_exceptions x where x.farm_id = p_farm and x.status = 'pending' and x.type not in ('late_arrival','early_departure');
end $$;

create or replace function current_alerts(p_farm uuid, p_days int default 14)
returns table(code text, severity text, farm_date date, message text, ref_id text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (is_farm_manager(p_farm) or is_service_role()) then raise exception 'Only management can view alerts'; end if;
  return query select * from irrigation_alerts(p_farm, p_days);
  return query select * from hr_alerts(p_farm, p_days);
end $$;

-- ---------------------------------------------------------------------
-- POPIA: purge attendance photos after the farm's retention period
-- (called by the scheduled purge job with the service role)
-- ---------------------------------------------------------------------
create or replace function attendance_photos_due_for_purge(p_farm uuid) returns table(session_id uuid, path text)
language sql stable security definer set search_path = public as $$
  select a.id, p from attendance_sessions a,
       lateral unnest(array[a.clock_in_photo_path, a.clock_out_photo_path]) p
   where a.farm_id = p_farm and p is not null
     and a.work_date < farm_today(p_farm) - coalesce((select (value->>'attendance_photo_retention_days')::int from app_settings
                                                   where farm_id = p_farm and key = 'privacy'), 1095)
$$;
create or replace function mark_attendance_photos_purged(p_farm uuid, p_sessions uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_service_role() then raise exception 'Service role only'; end if;
  perform set_config('app.correction_reason', 'Photo deleted after POPIA retention period', true);
  update attendance_sessions set clock_in_photo_path = null, clock_out_photo_path = null,
         flags = array_append(array_remove(flags, 'photo_purged'), 'photo_purged')
   where farm_id = p_farm and id = any(p_sessions);
  perform set_config('app.correction_reason', '', true);
end $$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
do $$ declare f text; begin
  foreach f in array array['submit_session(jsonb)','submit_daily_report(jsonb)','apply_correction(text,uuid,jsonb,text)',
    'correct_session_block(uuid,text,int,int,boolean,text)','approve_import_candidate(uuid,text)','current_alerts(uuid,int)',
    'create_farm(text,uuid,text,text,text)','submit_attendance(jsonb)','decide_attendance_correction(uuid,boolean,text)',
    'correct_attendance(uuid,uuid,jsonb,text)','decide_exception(uuid,boolean)','decide_leave(uuid,boolean)','save_payroll_run(jsonb)',
    'set_payroll_status(uuid,payroll_status,text,text)','get_employee_confidential(uuid,text)','get_farm_bank_details(uuid,text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['seed_farm_defaults(uuid)','irrigation_alerts(uuid,int)','hr_alerts(uuid,int)',
    'attendance_photos_due_for_purge(uuid)','mark_attendance_photos_purged(uuid,uuid[])','fm360_protect(text[],boolean,boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- ==================== migrations/20261128000004_work_locations.sql ====================
-- =====================================================================
-- FM360 migration 4: work locations (where an employee works) and
-- cost centres, so labour at e.g. the owner's house or a depot is kept
-- separate from crop production cost.
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

create table work_locations (
  id           serial primary key,
  farm_id      uuid not null references farms(id),
  name         text not null,
  kind         text not null default 'other' check (kind in ('orchard', 'house', 'depot', 'workshop', 'office', 'other')),
  cost_centre  text not null default 'farm' check (cost_centre in ('farm', 'household', 'other_business')),
  active       boolean not null default true,
  sort_order   int not null default 0,
  unique (farm_id, name),
  unique (farm_id, id)
);
alter table work_locations enable row level security;
create policy work_locations_read on work_locations for select to authenticated using (is_farm_member(farm_id));
create policy work_locations_ins on work_locations for insert to authenticated with check (is_farm_manager(farm_id));
create policy work_locations_upd on work_locations for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
select fm360_protect(array['work_locations']);

-- Activities can also be grouped (crop work, household, transport …) — informational.
alter table activities add column if not exists category text not null default 'crop'
  check (category in ('crop', 'general', 'household', 'business', 'other'));
alter table activities add constraint activities_farm_id_id_key unique (farm_id, id);

-- Where a task was done
alter table task_allocations add column location_id int;
alter table task_allocations add constraint task_allocations_location_fk foreign key (farm_id, location_id) references work_locations(farm_id, id);
alter table task_allocations add constraint task_allocations_activity_fk foreign key (farm_id, activity_id) references activities(farm_id, id);

-- Each employee's usual place and job (pre-selected for the supervisor)
alter table employees add column default_location_id int;
alter table employees add column default_activity_id int;
alter table employees add constraint employees_default_location_fk foreign key (farm_id, default_location_id) references work_locations(farm_id, id);
alter table employees add constraint employees_default_activity_fk foreign key (farm_id, default_activity_id) references activities(farm_id, id);

-- New farms start with one work location (the farm itself)
create or replace function seed_farm_locations(f uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into work_locations(farm_id, name, kind, cost_centre, sort_order)
  values (f, 'Main farm', 'orchard', 'farm', 1) on conflict do nothing;
  insert into activities(farm_id, code, name, category) values
    (f, 'general', 'General farm work', 'general'), (f, 'other', 'Other (type it in)', 'other') on conflict do nothing;
end $$;
revoke execute on function seed_farm_locations(uuid) from public, anon, authenticated;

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
  perform seed_farm_locations(v_farm);
  return v_farm;
end $$;

-- Farm Kolenbrander: its work locations and non-orchard jobs
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) then return; end if;
  insert into work_locations(farm_id, name, kind, cost_centre, sort_order) values
    (f, 'Macadamia orchard', 'orchard', 'farm', 1),
    (f, 'Farm yard & sheds', 'workshop', 'farm', 2),
    (f, 'Owner''s house', 'house', 'household', 3),
    (f, 'MTS depot', 'depot', 'other_business', 4)
  on conflict do nothing;
  insert into activities(farm_id, code, name, category) values
    (f, 'domestic', 'Domestic / garden work', 'household'),
    (f, 'depot_work', 'Depot work', 'business'),
    (f, 'driving', 'Driving / transport', 'business'),
    (f, 'maintenance', 'Maintenance & repairs', 'general'),
    (f, 'other', 'Other (type it in)', 'other')
  on conflict do nothing;
  update activities set category = 'general' where farm_id = f and code in ('general', 'pump_maintenance', 'dam_maintenance');
end $$;

-- ==================== migrations/20261128000005_irrigation_program.sql ====================
-- =====================================================================
-- FM360 migration 5: irrigation program (e.g. Agriwiz weekly diary),
-- irrigation fields, hand-auger soil-moisture checks, and the daily
-- irrigation decision that management approves with one tap.
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

-- Irrigation fields (an advisor's "field" = one cultivar / program unit; several valves/blocks per field)
create table irrigation_fields (
  id             serial primary key,
  farm_id        uuid not null references farms(id),
  code           text not null,
  name           text not null,
  variety_code   text,
  hectares       numeric(8,3),
  trees          int,                         -- as in the advisor's report (blocks remain the source for trees per block)
  emitter_lph    numeric(6,2) not null default 30,
  emitters_per_tree numeric(4,2) not null default 1,
  reservoir_l_per_tree numeric(6,1),          -- easily available water per tree (advisor)
  root_depth_cm  int,
  sort_order     int not null default 0,
  active         boolean not null default true,
  unique (farm_id, code)
);
alter table blocks add column if not exists field_code text;
alter table farms add column if not exists also_known_as text;   -- set once the valve layout is known

-- Weekly program per field (week starts Monday). "Excluding rain" is the trees' need;
-- "including rain" is the advisor's estimate using long-term average rain.
create table irrigation_program_weeks (
  id                 serial primary key,
  farm_id            uuid not null references farms(id),
  field_code         text not null,
  week_start         date not null,
  minutes_excl_rain  int not null check (minutes_excl_rain >= 0),
  litres_excl_rain   numeric(6,1) not null check (litres_excl_rain >= 0),   -- litres per tree per DAY
  times_per_week     int not null default 7 check (times_per_week between 1 and 7),
  minutes_incl_rain  int,
  litres_incl_rain   numeric(6,1),
  rain_sufficient    boolean not null default false,
  source             text,
  unique (farm_id, field_code, week_start),
  foreign key (farm_id, field_code) references irrigation_fields(farm_id, code)
);

-- Hand-auger soil moisture checks (feel method) per field/block and depth
create table auger_checks (
  id            uuid primary key,
  farm_id       uuid not null references farms(id),
  check_date    date not null,
  checked_at    timestamptz not null default now(),
  field_code    text,
  block_code    text,
  depth_0_20    text check (depth_0_20 in ('dry', 'slightly_moist', 'moist', 'wet')),
  depth_20_40   text check (depth_20_40 in ('dry', 'slightly_moist', 'moist', 'wet')),
  depth_40_60   text check (depth_40_60 in ('dry', 'slightly_moist', 'moist', 'wet')),
  photo_path    text,
  video_path    text,
  notes         text,
  recorded_by   uuid references profiles(id),
  created_at    timestamptz not null default now()
);
create index auger_checks_date on auger_checks(farm_id, check_date);

-- Daily decision: what the program/engine proposed, what management approved, the resulting instruction
create table irrigation_decisions (
  id               uuid primary key default gen_random_uuid(),
  farm_id          uuid not null references farms(id),
  decision_date    date not null,
  status           text not null check (status in ('approved', 'adjusted', 'skipped')),
  proposal         jsonb not null,           -- engine output incl. reasons (snapshot)
  final            jsonb not null,           -- per field: litres per tree, minutes, irrigate yes/no
  note             text,
  instruction_id   uuid,
  approved_by      uuid references profiles(id),
  approved_at      timestamptz not null default now(),
  unique (farm_id, decision_date),
  foreign key (farm_id, instruction_id) references instructions(farm_id, id)
);

do $$ declare t text; begin
  foreach t in array array['irrigation_fields','irrigation_program_weeks','auger_checks','irrigation_decisions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (is_farm_member(farm_id))', t || '_read', t);
  end loop;
  foreach t in array array['irrigation_fields','irrigation_program_weeks'] loop
    execute format('create policy %I on %I for insert to authenticated with check (is_farm_manager(farm_id))', t || '_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id))', t || '_upd', t);
  end loop;
end $$;
create policy auger_checks_ins on auger_checks for insert to authenticated with check (is_farm_capturer(farm_id) and recorded_by = auth.uid());
select fm360_protect(array['irrigation_fields','irrigation_program_weeks','auger_checks','irrigation_decisions']);

-- One tap: management approves (or adjusts / skips) today's program. Creates the instruction Levy sees.
create or replace function approve_irrigation_decision(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_farm uuid := (p->>'farm_id')::uuid; d date := (p->>'decision_date')::date; v_instr uuid; v_status text := p->>'status'; v_existing irrigation_decisions;
begin
  if not is_farm_manager(v_farm) then raise exception 'Only management can approve the irrigation program'; end if;
  if v_status not in ('approved', 'adjusted', 'skipped') then raise exception 'Invalid status'; end if;
  select * into v_existing from irrigation_decisions where farm_id = v_farm and decision_date = d;
  if v_existing.id is not null and v_existing.instruction_id is not null then
    update instructions set cancelled = true where id = v_existing.instruction_id;   -- replaced by the new decision (audited)
  end if;
  insert into instructions(farm_id, title, valid_from, valid_to, block_codes, minutes_per_block, blocks_simultaneous, target_litres_per_tree,
                           suspended, suspension_reason, checklist, special_notes, created_by)
  values (v_farm, coalesce(p->>'title', 'Irrigation program'), d, d, '{}', nullif(p->>'minutes_per_block', '')::int,
          coalesce((p->>'blocks_simultaneous')::int, 2), nullif(p->>'target_litres_per_tree', '')::numeric,
          v_status = 'skipped', case when v_status = 'skipped' then coalesce(p->>'note', 'No irrigation today (approved by management)') end,
          coalesce(array(select jsonb_array_elements_text(p->'checklist')), '{}'), p->>'special_notes', auth.uid())
  returning id into v_instr;
  insert into irrigation_decisions(farm_id, decision_date, status, proposal, final, note, instruction_id, approved_by)
  values (v_farm, d, v_status, coalesce(p->'proposal', '{}'), coalesce(p->'final', '{}'), p->>'note', v_instr, auth.uid())
  on conflict (farm_id, decision_date) do update set status = excluded.status, proposal = excluded.proposal, final = excluded.final,
     note = excluded.note, instruction_id = excluded.instruction_id, approved_by = excluded.approved_by, approved_at = now();
  return v_instr;
end $$;
revoke execute on function approve_irrigation_decision(jsonb) from public, anon;
grant execute on function approve_irrigation_decision(jsonb) to authenticated;

-- Default decision rules (editable in Farm settings)
insert into app_settings(farm_id, key, value, description)
select id, 'irrigation_rules', '{"emitter_lph": 30, "skip_rain_mm_48h": 15, "reduce_rain_mm_48h": 6, "reduce_factor": 0.5,
  "auger_wet": 0, "auger_moist": 0.5, "auger_slightly_moist": 1, "auger_dry": 1, "auger_valid_days": 2, "tree_area_m2": 32}'::jsonb,
  'How the daily irrigation recommendation is worked out'
from farms on conflict do nothing;

-- Farm Kolenbrander (also known as Goue Kransvallei Boerdery): fields and the 2026/27 Agriwiz program
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) then return; end if;
  update farms set also_known_as = 'Goue Kransvallei Boerdery' where id = f and also_known_as is null;
  insert into irrigation_fields(farm_id, code, name, variety_code, hectares, trees, emitter_lph, reservoir_l_per_tree, root_depth_cm, sort_order) values
    (f, 'MAC816', 'Mac-816', '816', 2.60, 813, 30, 50.6, 60, 1),
    (f, 'A4MID', 'Mac-A4 Middel', 'A4', 3.40, 1063, 30, 50.6, 60, 2),
    (f, 'A4', 'Mac-A4', 'A4', 3.84, 1200, 30, 50.8, 60, 3)
  on conflict do nothing;
  insert into irrigation_program_weeks(farm_id, week_start, field_code, minutes_excl_rain, litres_excl_rain, times_per_week,
                                       minutes_incl_rain, litres_incl_rain, rain_sufficient, source)
  select f, w::date, fc, m, l, t, im, il, rs, 'Agriwiz diary 2026/27 (report 17 Feb 2026)'
  from (values
    ('2026-01-26','MAC816',92,46,7,null,null,true),
    ('2026-01-26','A4',101,50.6,7,null,null,true),
    ('2026-01-26','A4MID',89,44.7,7,null,null,true),
    ('2026-02-02','MAC816',92,46.1,7,null,null,true),
    ('2026-02-02','A4',101,50.6,7,null,null,true),
    ('2026-02-02','A4MID',89,44.6,7,null,null,true),
    ('2026-02-09','MAC816',92,46,7,null,null,true),
    ('2026-02-09','A4',101,50.7,7,null,null,true),
    ('2026-02-09','A4MID',89,44.7,7,null,null,true),
    ('2026-02-16','MAC816',90,45.1,7,null,null,true),
    ('2026-02-16','A4',99,49.5,7,null,null,true),
    ('2026-02-16','A4MID',87,43.7,7,null,null,true),
    ('2026-02-23','MAC816',86,43,7,null,null,true),
    ('2026-02-23','A4',94,47.2,7,null,null,true),
    ('2026-02-23','A4MID',83,41.7,7,null,null,true),
    ('2026-03-02','MAC816',82,40.9,7,null,null,true),
    ('2026-03-02','A4',90,44.9,7,null,null,true),
    ('2026-03-02','A4MID',79,39.7,7,null,null,true),
    ('2026-03-09','MAC816',80,39.9,7,null,null,true),
    ('2026-03-09','A4',87,43.8,7,null,null,true),
    ('2026-03-09','A4MID',77,38.6,7,null,null,true),
    ('2026-03-16','MAC816',80,39.9,7,null,null,true),
    ('2026-03-16','A4',87,43.8,7,null,null,true),
    ('2026-03-16','A4MID',77,38.7,7,null,null,true),
    ('2026-03-23','MAC816',77,38.6,7,null,null,true),
    ('2026-03-23','A4',85,42.4,7,null,null,true),
    ('2026-03-23','A4MID',75,37.4,7,null,null,true),
    ('2026-03-30','MAC816',72,36,7,null,null,true),
    ('2026-03-30','A4',79,39.5,7,null,null,true),
    ('2026-03-30','A4MID',70,35,7,null,null,true),
    ('2026-04-06','MAC816',67,33.5,7,18,9.1,false),
    ('2026-04-06','A4',73,36.7,7,15,7.57,false),
    ('2026-04-06','A4MID',65,32.4,7,13,6.7,false),
    ('2026-04-13','MAC816',64,32.1,7,28,13.9,false),
    ('2026-04-13','A4',70,35.3,7,27,13.4,false),
    ('2026-04-13','A4MID',62,31.2,7,24,11.9,false),
    ('2026-04-20','MAC816',63,31.5,7,33,16.3,false),
    ('2026-04-20','A4',69,34.6,7,33,16.4,false),
    ('2026-04-20','A4MID',61,30.5,7,29,14.4,false),
    ('2026-04-27','MAC816',60,30.2,7,48,24.1,false),
    ('2026-04-27','A4',66,33.1,7,52,25.8,false),
    ('2026-04-27','A4MID',58,29.3,7,46,22.8,false),
    ('2026-05-04','MAC816',58,28.9,7,58,28.9,false),
    ('2026-05-04','A4',63,31.7,7,63,31.7,false),
    ('2026-05-04','A4MID',56,28,7,56,28,false),
    ('2026-05-11','MAC816',56,28.3,7,56,28.3,false),
    ('2026-05-11','A4',62,31,7,62,31,false),
    ('2026-05-11','A4MID',55,27.4,7,55,27.4,false),
    ('2026-05-18','MAC816',56,27.8,7,56,27.8,false),
    ('2026-05-18','A4',61,30.5,7,61,30.5,false),
    ('2026-05-18','A4MID',54,27,7,54,27,false),
    ('2026-05-25','MAC816',54,26.9,7,54,26.9,false),
    ('2026-05-25','A4',59,29.5,7,59,29.5,false),
    ('2026-05-25','A4MID',91,26.1,4,91,26.1,false),
    ('2026-06-01','MAC816',91,26.1,4,91,26.1,false),
    ('2026-06-01','A4',57,28.5,7,57,28.5,false),
    ('2026-06-01','A4MID',88,25.2,4,88,25.2,false),
    ('2026-06-08','MAC816',89,25.6,4,89,25.6,false),
    ('2026-06-08','A4',56,28.1,7,56,28.1,false),
    ('2026-06-08','A4MID',87,24.8,4,87,24.8,false),
    ('2026-06-15','MAC816',92,26.2,4,92,26.2,false),
    ('2026-06-15','A4',57,28.7,7,57,28.7,false),
    ('2026-06-15','A4MID',89,25.4,4,89,25.4,false),
    ('2026-06-22','MAC816',55,27.4,7,55,27.4,false),
    ('2026-06-22','A4',60,30,7,60,30,false),
    ('2026-06-22','A4MID',53,26.5,7,53,26.5,false),
    ('2026-06-29','MAC816',57,28.6,7,57,28.6,false),
    ('2026-06-29','A4',62,31.3,7,62,31.3,false),
    ('2026-06-29','A4MID',55,27.7,7,55,27.7,false),
    ('2026-07-06','MAC816',58,29.2,7,58,29.2,false),
    ('2026-07-06','A4',64,32,7,64,32,false),
    ('2026-07-06','A4MID',57,28.3,7,57,28.3,false),
    ('2026-07-13','MAC816',58,29.3,7,58,29.3,false),
    ('2026-07-13','A4',64,32,7,64,32,false),
    ('2026-07-13','A4MID',57,28.3,7,57,28.3,false),
    ('2026-07-20','MAC816',60,30.3,7,60,30.3,false),
    ('2026-07-20','A4',66,33.1,7,66,33.1,false),
    ('2026-07-20','A4MID',59,29.4,7,59,29.4,false),
    ('2026-07-27','MAC816',65,32.4,7,65,32.4,false),
    ('2026-07-27','A4',71,35.4,7,71,35.4,false),
    ('2026-07-27','A4MID',63,31.4,7,63,31.4,false),
    ('2026-08-03','MAC816',69,34.5,7,69,34.5,false),
    ('2026-08-03','A4',75,37.7,7,75,37.7,false),
    ('2026-08-03','A4MID',67,33.4,7,67,33.4,false),
    ('2026-08-10','MAC816',71,35.6,7,71,35.6,false),
    ('2026-08-10','A4',78,38.9,7,78,38.9,false),
    ('2026-08-10','A4MID',69,34.4,7,69,34.4,false),
    ('2026-08-17','MAC816',71,35.6,7,71,35.6,false),
    ('2026-08-17','A4',78,38.9,7,78,38.9,false),
    ('2026-08-17','A4MID',69,34.5,7,69,34.5,false),
    ('2026-08-24','MAC816',74,36.9,7,74,36.9,false),
    ('2026-08-24','A4',81,40.4,7,81,40.4,false),
    ('2026-08-24','A4MID',71,35.8,7,71,35.8,false),
    ('2026-08-31','MAC816',79,39.5,7,73,36.4,false),
    ('2026-08-31','A4',86,43.2,7,79,39.5,false),
    ('2026-08-31','A4MID',76,38.3,7,70,35,false),
    ('2026-09-07','MAC816',84,42.2,7,59,29.7,false),
    ('2026-09-07','A4',92,46,7,62,31.2,false),
    ('2026-09-07','A4MID',81,40.8,7,55,27.6,false),
    ('2026-09-14','MAC816',87,43.4,7,56,27.8,false),
    ('2026-09-14','A4',95,47.4,7,58,28.8,false),
    ('2026-09-14','A4MID',84,42,7,51,25.6,false),
    ('2026-09-21','MAC816',87,43.7,7,44,21.8,false),
    ('2026-09-21','A4',95,47.7,7,43,21.6,false),
    ('2026-09-21','A4MID',84,42.3,7,38,19.2,false),
    ('2026-09-28','MAC816',88,44.1,7,19,9.69,false),
    ('2026-09-28','A4',96,48.1,7,14,7.16,false),
    ('2026-09-28','A4MID',85,42.6,7,13,6.34,false),
    ('2026-10-05','MAC816',89,44.5,7,null,null,true),
    ('2026-10-05','A4',97,48.6,7,null,null,true),
    ('2026-10-05','A4MID',86,43.1,7,null,null,true),
    ('2026-10-12','MAC816',89,44.7,7,null,null,true),
    ('2026-10-12','A4',97,48.8,7,null,null,true),
    ('2026-10-12','A4MID',86,43.3,7,null,null,true),
    ('2026-10-19','MAC816',90,45.1,7,null,null,true),
    ('2026-10-19','A4',98,49.2,7,null,null,true),
    ('2026-10-19','A4MID',87,43.6,7,null,null,true),
    ('2026-10-26','MAC816',91,45.6,7,null,null,true),
    ('2026-10-26','A4',99,49.7,7,null,null,true),
    ('2026-10-26','A4MID',88,44.2,7,null,null,true),
    ('2026-11-02','MAC816',92,46.2,7,null,null,true),
    ('2026-11-02','A4',101,50.4,7,null,null,true),
    ('2026-11-02','A4MID',89,44.7,7,null,null,true),
    ('2026-11-09','MAC816',93,46.6,7,null,null,true),
    ('2026-11-09','A4',101,50.8,7,null,null,true),
    ('2026-11-09','A4MID',90,45.1,7,null,null,true),
    ('2026-11-16','MAC816',93,46.6,7,null,null,true),
    ('2026-11-16','A4',101,50.8,7,null,null,true),
    ('2026-11-16','A4MID',90,45.1,7,null,null,true),
    ('2026-11-23','MAC816',94,46.9,7,null,null,true),
    ('2026-11-23','A4',102,51.1,7,null,null,true),
    ('2026-11-23','A4MID',91,45.4,7,null,null,true),
    ('2026-11-30','MAC816',95,47.4,7,null,null,true),
    ('2026-11-30','A4',103,51.7,7,null,null,true),
    ('2026-11-30','A4MID',92,45.8,7,null,null,true),
    ('2026-12-07','MAC816',96,48,7,null,null,true),
    ('2026-12-07','A4',104,52.2,7,null,null,true),
    ('2026-12-07','A4MID',93,46.4,7,null,null,true),
    ('2026-12-14','MAC816',96,48.2,7,null,null,true),
    ('2026-12-14','A4',105,52.5,7,null,null,true),
    ('2026-12-14','A4MID',93,46.6,7,null,null,true),
    ('2026-12-21','MAC816',97,48.3,7,null,null,true),
    ('2026-12-21','A4',105,52.6,7,null,null,true),
    ('2026-12-21','A4MID',93,46.7,7,null,null,true),
    ('2026-12-28','MAC816',97,48.4,7,null,null,true),
    ('2026-12-28','A4',105,52.7,7,null,null,true),
    ('2026-12-28','A4MID',93,46.8,7,null,null,true),
    ('2027-01-04','MAC816',97,48.6,7,null,null,true),
    ('2027-01-04','A4',106,52.9,7,null,null,true),
    ('2027-01-04','A4MID',94,46.9,7,null,null,true),
    ('2027-01-11','MAC816',97,48.7,7,null,null,true),
    ('2027-01-11','A4',106,52.9,7,null,null,true),
    ('2027-01-11','A4MID',94,47.1,7,null,null,true),
    ('2027-01-18','MAC816',97,48.7,7,null,null,true),
    ('2027-01-18','A4',106,53,7,null,null,true),
    ('2027-01-18','A4MID',94,47,7,null,null,true)
  ) x(w, fc, m, l, t, im, il, rs)
  on conflict do nothing;
end $$;

-- ==================== migrations/20261128000006_layout_and_spray.sql ====================
-- =====================================================================
-- FM360 migration 6: irrigation layout per block (design flow, shifts,
-- link to the advisor's fields), per-block minutes in instructions, and
-- the crop-protection spray program with spray records.
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

alter table blocks add column if not exists design_flow_lph numeric(10,1);    -- block flow from the irrigation design (L/h)
alter table blocks add column if not exists design_pressure_m numeric(5,1);
alter table blocks add column if not exists laterals int;
alter table blocks add column if not exists shift_no int;                     -- blocks with the same shift run together

-- Minutes per block for the day (block_code → minutes); null = minutes_per_block for all
alter table instructions add column if not exists block_minutes jsonb;

create or replace function approve_irrigation_decision(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_farm uuid := (p->>'farm_id')::uuid; d date := (p->>'decision_date')::date; v_instr uuid; v_status text := p->>'status'; v_existing irrigation_decisions;
begin
  if not is_farm_manager(v_farm) then raise exception 'Only management can approve the irrigation program'; end if;
  if v_status not in ('approved', 'adjusted', 'skipped') then raise exception 'Invalid status'; end if;
  select * into v_existing from irrigation_decisions where farm_id = v_farm and decision_date = d;
  if v_existing.id is not null and v_existing.instruction_id is not null then
    update instructions set cancelled = true where id = v_existing.instruction_id;   -- replaced by the new decision (audited)
  end if;
  insert into instructions(farm_id, title, valid_from, valid_to, block_codes, minutes_per_block, block_minutes, blocks_simultaneous, target_litres_per_tree,
                           suspended, suspension_reason, checklist, special_notes, created_by)
  values (v_farm, coalesce(p->>'title', 'Irrigation program'), d, d,
          coalesce(array(select jsonb_array_elements_text(p->'block_codes')), '{}'), nullif(p->>'minutes_per_block', '')::int,
          case when jsonb_typeof(p->'block_minutes') = 'object' then p->'block_minutes' end,
          coalesce((p->>'blocks_simultaneous')::int, 2), nullif(p->>'target_litres_per_tree', '')::numeric,
          v_status = 'skipped', case when v_status = 'skipped' then coalesce(p->>'note', 'No irrigation today (approved by management)') end,
          coalesce(array(select jsonb_array_elements_text(p->'checklist')), '{}'), p->>'special_notes', auth.uid())
  returning id into v_instr;
  insert into irrigation_decisions(farm_id, decision_date, status, proposal, final, note, instruction_id, approved_by)
  values (v_farm, d, v_status, coalesce(p->'proposal', '{}'), coalesce(p->'final', '{}'), p->>'note', v_instr, auth.uid())
  on conflict (farm_id, decision_date) do update set status = excluded.status, proposal = excluded.proposal, final = excluded.final,
     note = excluded.note, instruction_id = excluded.instruction_id, approved_by = excluded.approved_by, approved_at = now();
  return v_instr;
end $$;
revoke execute on function approve_irrigation_decision(jsonb) from public, anon;
grant execute on function approve_irrigation_decision(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- Crop protection: spray program (from the advisor) and spray records
-- ---------------------------------------------------------------------
create table spray_programs (
  id              serial primary key,
  farm_id         uuid not null references farms(id),
  name            text not null,
  season          text,
  water_l_per_ha  numeric(8,1) not null default 2000,
  source          text,
  notes           text,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (farm_id, id)
);
create table spray_steps (
  id              serial primary key,
  farm_id         uuid not null references farms(id),
  program_id      int not null,
  step_no         int not null,
  growth_stage    text not null,
  planned_from    date,                       -- set by management each season (optional)
  notes           text,
  unique (farm_id, id),
  unique (program_id, step_no),
  foreign key (farm_id, program_id) references spray_programs(farm_id, id)
);
create table spray_step_products (
  id              serial primary key,
  farm_id         uuid not null references farms(id),
  step_id         int not null,
  sort_order      int not null default 0,
  active_ingredient text,
  trade_name      text not null,
  moa_group       text,                       -- IRAC / FRAC group
  phi_days        int,                        -- withholding period before harvest (days)
  action          text,                       -- contact / systemic / bio / adjuvant (as given)
  target          text,
  dose            numeric(10,4) not null check (dose >= 0),
  dose_unit       text not null check (dose_unit in ('per_100l', 'per_ha')),
  unit_confirmed  boolean not null default false,
  price_per_unit  numeric(10,2),
  option_note     text,                       -- e.g. "OR Copper Spray"
  foreign key (farm_id, step_id) references spray_steps(farm_id, id)
);
create table spray_applications (
  id              uuid primary key,
  farm_id         uuid not null references farms(id),
  step_id         int,
  applied_on      date not null,
  block_codes     text[] not null default '{}',
  hectares        numeric(8,3),
  water_litres    numeric(10,1),
  products        jsonb not null default '[]',   -- [{trade_name, quantity, unit, phi_days}]
  sprayed_by      text,
  wind            text,
  notes           text,
  photo_path      text,
  recorded_by     uuid references profiles(id),
  created_at      timestamptz not null default now(),
  foreign key (farm_id, step_id) references spray_steps(farm_id, id)
);
create index spray_applications_date on spray_applications(farm_id, applied_on);

do $$ declare t text; begin
  foreach t in array array['spray_programs','spray_steps','spray_step_products','spray_applications'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (is_farm_member(farm_id))', t || '_read', t);
  end loop;
  foreach t in array array['spray_programs','spray_steps','spray_step_products'] loop
    execute format('create policy %I on %I for insert to authenticated with check (is_farm_manager(farm_id))', t || '_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id))', t || '_upd', t);
  end loop;
end $$;
create policy spray_applications_ins on spray_applications for insert to authenticated with check (is_farm_capturer(farm_id) and recorded_by = auth.uid());
select fm360_protect(array['spray_programs','spray_steps','spray_step_products','spray_applications']);

insert into app_settings(farm_id, key, value, description)
select id, 'spray', '{"tank_litres": 1000}'::jsonb, 'Spray tank size for mixing instructions' from farms on conflict do nothing;

-- Farm Kolenbrander: real block layout (Mabili Irrigation design / layout, 10.24 ha, 8 m × 4 m, S-360 micro-sprinklers)
-- Trees per block = block area share of the farm's 3,120 trees (correct per block in Farm settings when counted).
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001'; p int;
begin
  if not exists (select 1 from farms where id = f) or not exists (select 1 from blocks where farm_id = f) then return; end if;
  update blocks b set hectares = x.ha, trees = x.trees, design_flow_lph = x.flow, design_pressure_m = x.pres, laterals = x.lats, shift_no = x.shift,
         field_code = x.field, variety_id = (select id from varieties v where v.farm_id = f and v.code = x.variety),
         notes = 'Design: ' || x.flow || ' L/h at ' || x.pres || ' m, ' || x.lats || ' laterals (Mabili Irrigation layout)'
  from (values ('B01',1.10,335,23049.6,15.0,17,1,'MAC816','816'), ('B02',0.96,293,19005.3,15.0,12,2,'MAC816','816'),
               ('B03',0.96,293,18348.5,15.0,12,3,'MAC816','816'),     ('B04',0.96,293,18713.0,15.0,12,4,'A4MID','A4'),
               ('B05',0.96,293,18408.8,15.0,12,5,'A4MID','A4'),     ('B06',0.53,161,11554.1,16.0,8,2,'MAC816','816'),
               ('B07',0.70,213,14284.1,16.0,9,3,'MAC816','816'),   ('B08',0.87,265,18655.0,16.0,13,4,'A4MID','A4'),
               ('B09',1.11,338,23362.1,16.0,15,5,'A4MID','A4'),  ('B10',0.64,195,12819.9,16.0,12,6,'A4','A4'),
               ('B11',0.71,216,14219.0,16.0,8,6,'A4','A4'), ('B12',0.74,225,15254.3,16.0,8,6,'A4','A4'))
       x(code, ha, trees, flow, pres, lats, shift, field, variety)
  where b.farm_id = f and b.block_code = x.code and b.effective_to is null and b.design_flow_lph is null;

  if exists (select 1 from spray_programs where farm_id = f) then return; end if;
  insert into spray_programs(farm_id, name, season, water_l_per_ha, source, notes)
  values (f, 'Macadamia Master Spray Program (Master Generic)', '2026/27', 2000, 'Martin (Venchem) — Macadamia_Master_Spray_Program_2026-2027.xlsx',
          'Doses as in the spreadsheet. Units worked out from its costing: most products per 100 L spray water, soil/bio products per hectare. Confirm units marked "check" with Martin.')
  returning id into p;
  insert into spray_steps(farm_id, program_id, step_no, growth_stage)
  select distinct f, p, s, g from (values     (1, 'Pre-Season', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Kelp - Root Development', 0.5, 'per_ha', true, 112.5, null),
    (1, 'Pre-Season', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Root Flush', 0.5, 'per_ha', true, 112.5, null),
    (2, 'Pre Flower - Clean Up Spray', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 3, 'Acetamaprid & Pyriproxyfen', 'Trivor', null, null, 'C & S', 'Pre Season Clean up Spray', 0.05, 'per_100l', true, 430, null),
    (2, 'Pre Flower - Clean Up Spray', 4, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Flower/Pre-Fruit Set', 0.75, 'per_ha', true, 307, null),
    (2, 'Pre Flower - Clean Up Spray', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 1, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Blossom Blight & Rats Tail', 0.75, 'per_ha', true, 307, null),
    (3, 'Flowering', 2, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, 'OR Copper Spray'),
    (3, 'Flowering', 3, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (3, 'Flowering', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 5, 'BT, BeaVB, PM, Met', 'LeptiBac WP', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (4, 'Early Fruit Set', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug + Thrips', 0.005, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug + Thrips', 0.002, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (4, 'Early Fruit Set', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 5, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (4, 'Early Fruit Set', 6, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 2.8, 'per_ha', true, 265, null),
    (4, 'Early Fruit Set', 7, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 8, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (5, 'Early Maturity', 1, 'Acetamaprid & Novaluron', 'Cormoran', '4A/15', 84, 'C&S', 'Stinkbug,Thrips, MNB & FCM', 0.075, 'per_100l', true, 550, null),
    (5, 'Early Maturity', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (5, 'Early Maturity', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C & S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (5, 'Early Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (5, 'Early Maturity', 5, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (5, 'Early Maturity', 6, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (5, 'Early Maturity', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (5, 'Early Maturity', 8, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (5, 'Early Maturity', 9, 'BT, BeaVB, PM, Met', 'Leptibac WS', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (5, 'Early Maturity', 10, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (6, 'Fruit Development', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug,Thrips, MNB', 0.075, 'per_100l', true, 230, null),
    (6, 'Fruit Development', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (6, 'Fruit Development', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C&S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (6, 'Fruit Development', 4, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 1.9, 'per_ha', true, 265, null),
    (6, 'Fruit Development', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (6, 'Fruit Development', 6, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (6, 'Fruit Development', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (7, 'Fruit Development', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug,Thrips, MNB, FCM', 0.005, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug,Thrips, MNB, FCM', 0.002, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (7, 'Fruit Development', 4, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (7, 'Fruit Development', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (7, 'Fruit Development', 6, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (8, 'Fruit Maturity', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug', 0.075, 'per_100l', true, 230, null),
    (8, 'Fruit Maturity', 2, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (8, 'Fruit Maturity', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (8, 'Fruit Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (8, 'Fruit Maturity', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (9, 'Fruit Maturity', 1, 'Bifentrin', 'Ramba/Tempes 100 EC', null, null, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 196, null),
    (9, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Droplet deposition enhancer', 0.05, 'per_100l', true, 21, null),
    (10, 'Fruit Maturity', 1, null, 'Bulldock 125 SC', '3', 14, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 950, null),
    (10, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null)) v(s, g, n, ai, tn, grp, phi, act, tgt, dose, unit, conf, price, opt);
  insert into spray_step_products(farm_id, step_id, sort_order, active_ingredient, trade_name, moa_group, phi_days, action, target, dose, dose_unit, unit_confirmed, price_per_unit, option_note)
  select f, (select id from spray_steps st where st.program_id = p and st.step_no = v.s), n, ai, tn, grp, phi, act, tgt, dose, unit, conf, price, opt
  from (values     (1, 'Pre-Season', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Kelp - Root Development', 0.5, 'per_ha', true, 112.5, null),
    (1, 'Pre-Season', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Root Flush', 0.5, 'per_ha', true, 112.5, null),
    (2, 'Pre Flower - Clean Up Spray', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 3, 'Acetamaprid & Pyriproxyfen', 'Trivor', null, null, 'C & S', 'Pre Season Clean up Spray', 0.05, 'per_100l', true, 430, null),
    (2, 'Pre Flower - Clean Up Spray', 4, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Flower/Pre-Fruit Set', 0.75, 'per_ha', true, 307, null),
    (2, 'Pre Flower - Clean Up Spray', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 1, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Blossom Blight & Rats Tail', 0.75, 'per_ha', true, 307, null),
    (3, 'Flowering', 2, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, 'OR Copper Spray'),
    (3, 'Flowering', 3, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (3, 'Flowering', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 5, 'BT, BeaVB, PM, Met', 'LeptiBac WP', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (4, 'Early Fruit Set', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug + Thrips', 0.005, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug + Thrips', 0.002, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (4, 'Early Fruit Set', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 5, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (4, 'Early Fruit Set', 6, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 2.8, 'per_ha', true, 265, null),
    (4, 'Early Fruit Set', 7, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 8, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (5, 'Early Maturity', 1, 'Acetamaprid & Novaluron', 'Cormoran', '4A/15', 84, 'C&S', 'Stinkbug,Thrips, MNB & FCM', 0.075, 'per_100l', true, 550, null),
    (5, 'Early Maturity', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (5, 'Early Maturity', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C & S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (5, 'Early Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (5, 'Early Maturity', 5, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (5, 'Early Maturity', 6, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (5, 'Early Maturity', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (5, 'Early Maturity', 8, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (5, 'Early Maturity', 9, 'BT, BeaVB, PM, Met', 'Leptibac WS', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (5, 'Early Maturity', 10, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (6, 'Fruit Development', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug,Thrips, MNB', 0.075, 'per_100l', true, 230, null),
    (6, 'Fruit Development', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (6, 'Fruit Development', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C&S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (6, 'Fruit Development', 4, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 1.9, 'per_ha', true, 265, null),
    (6, 'Fruit Development', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (6, 'Fruit Development', 6, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (6, 'Fruit Development', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (7, 'Fruit Development', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug,Thrips, MNB, FCM', 0.005, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug,Thrips, MNB, FCM', 0.002, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (7, 'Fruit Development', 4, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (7, 'Fruit Development', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (7, 'Fruit Development', 6, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (8, 'Fruit Maturity', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug', 0.075, 'per_100l', true, 230, null),
    (8, 'Fruit Maturity', 2, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (8, 'Fruit Maturity', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (8, 'Fruit Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (8, 'Fruit Maturity', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (9, 'Fruit Maturity', 1, 'Bifentrin', 'Ramba/Tempes 100 EC', null, null, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 196, null),
    (9, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Droplet deposition enhancer', 0.05, 'per_100l', true, 21, null),
    (10, 'Fruit Maturity', 1, null, 'Bulldock 125 SC', '3', 14, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 950, null),
    (10, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null)) v(s, g, n, ai, tn, grp, phi, act, tgt, dose, unit, conf, price, opt);
end $$;

-- ==================== migrations/20261128000007_fertiliser_program.sql ====================
-- =====================================================================
-- FM360 migration 7: the advisor's fertiliser program, foliar feeding and
-- orchard tasks (reminders), and records of what was done.
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

create table farm_program_items (
  id           serial primary key,
  farm_id      uuid not null references farms(id),
  item_date    date not null,                 -- week the advisor plans it
  kind         text not null check (kind in ('fertiliser', 'foliar', 'soil', 'task')),
  title        text not null,
  details      text,
  field_codes  text[] not null default '{}',  -- advisor fields it applies to
  sort_order   int not null default 0,
  source       text,
  active       boolean not null default true,
  unique (farm_id, id)
);
create index farm_program_items_date on farm_program_items(farm_id, item_date);

-- Amounts per advisor field; FM360 gives the average over the fields to the whole orchard
create table farm_program_products (
  id           serial primary key,
  farm_id      uuid not null references farms(id),
  item_id      int not null,
  sort_order   int not null default 0,
  product      text not null,
  field_code   text not null,
  kg_per_ha    numeric(10,3) not null check (kg_per_ha >= 0),
  g_per_plant  numeric(10,3),
  foreign key (farm_id, item_id) references farm_program_items(farm_id, id)
);

create table farm_program_done (
  id           uuid primary key,
  farm_id      uuid not null references farms(id),
  item_id      int not null,
  done_on      date not null,
  status       text not null default 'done' check (status in ('done', 'skipped')),
  products     jsonb not null default '[]',   -- [{product, kg}] actually applied
  block_codes  text[] not null default '{}',
  done_by      text,
  notes        text,
  recorded_by  uuid references profiles(id),
  created_at   timestamptz not null default now(),
  foreign key (farm_id, item_id) references farm_program_items(farm_id, id)
);

do $$ declare t text; begin
  foreach t in array array['farm_program_items','farm_program_products','farm_program_done'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I for select to authenticated using (is_farm_member(farm_id))', t || '_read', t);
  end loop;
  foreach t in array array['farm_program_items','farm_program_products'] loop
    execute format('create policy %I on %I for insert to authenticated with check (is_farm_manager(farm_id))', t || '_ins', t);
    execute format('create policy %I on %I for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id))', t || '_upd', t);
  end loop;
end $$;
create policy farm_program_done_ins on farm_program_done for insert to authenticated with check (is_farm_capturer(farm_id) and recorded_by = auth.uid());
select fm360_protect(array['farm_program_items','farm_program_products','farm_program_done']);

-- Farm Kolenbrander: Agriwiz 2026/27 fertiliser, foliar feeding and orchard tasks (diary, report 17 Feb 2026)
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) or exists (select 1 from farm_program_items where farm_id = f) then return; end if;
  create temp table _fi(n int, d date, k text, t text, det text, fs text[]) on commit drop;
  insert into _fi values
    (1,'2026-01-26','task','Follow-up pruning','Remove water-shoots and thin re-growth.','{MAC816,A4,A4MID}'),
    (2,'2026-01-26','foliar','Copper EDTA with insecticide','Spray 500 g/ha Copper EDTA chelate with the insecticide when spraying in this period.','{MAC816}'),
    (3,'2026-02-09','foliar','Foliar spray on late summer flush','Mix into 100 L water: 150 ml Kelpak / Eclomax / Kel-P-Max; 150 g Solubor; 150 ml Zinc Nitrate.','{MAC816,A4,A4MID}'),
    (4,'2026-03-02','task','Phytophthora: treat trunk wounds','Treat the lower 30–40 cm of trunks with 50% diluted Hygrophos (A4 Middel: Fighter 350) stem paint with Eco blue dye. Paint actively bleeding wounds with: 500 g Mancozeb, 500 g copper oxychloride, 250 ml wood glue, 2 L tree paint / PVA.','{MAC816,A4,A4MID}'),
    (5,'2026-03-16','soil','Soil correction: gypsum','Apply the recommended gypsum (soil amelioration table): Mac-816 1.336 t/ha, Mac-A4 1.327 t/ha, Mac-A4 Middel 0.868 t/ha. Agriwiz plans it in March (A4 Middel) and June (816, A4).','{MAC816,A4,A4MID}'),
    (6,'2026-03-23','task','Test nuts for maturity','Test nuts weekly for maturity.','{MAC816,A4,A4MID}'),
    (7,'2026-04-13','task','Strip harvest','Strip harvest nuts when ready.','{MAC816,A4,A4MID}'),
    (8,'2026-04-20','foliar','Foliar spray MKP 1%','Foliar spray MKP at 1% (1 kg per 100 L water).','{A4MID}'),
    (9,'2026-04-27','fertiliser','Post-harvest fertiliser','LAN, Supers, potassium sulphate and Solubor. Prune after harvest when it cools off (not before early May).','{MAC816,A4,A4MID}'),
    (10,'2026-05-11','foliar','Foliar spray KNO3 1%','Potassium nitrate at 1% (1 kg per 100 L) when harvesting is finished. Trees not under moisture stress; below 25°C.','{MAC816,A4,A4MID}'),
    (11,'2026-05-18','task','Complete after-harvest pruning',null,'{MAC816,A4,A4MID}'),
    (12,'2026-05-25','task','Irrigation system evaluation and maintenance',null,'{MAC816,A4,A4MID}'),
    (13,'2026-06-29','fertiliser','Pre-flowering fertiliser','LAN and EcoGRL Ca.','{MAC816,A4,A4MID}'),
    (14,'2026-06-29','foliar','Copper oxychloride on flower panicles','Copper oxychloride 200 g per 100 L water when flower panicles become visible (5 mm). Spray below 25°C. (A4 Middel also CuSO4 3.66 kg/ha in the week of 6 July.)','{MAC816,A4,A4MID}'),
    (15,'2026-07-06','task','Bring in beehives','Introduce beehives when flowers are 20% open.','{MAC816,A4,A4MID}'),
    (16,'2026-07-13','task','Skirting, height control and access pruning','If required.','{MAC816,A4,A4MID}'),
    (17,'2026-07-20','task','Water management critical until end of December',null,'{MAC816,A4,A4MID}'),
    (18,'2026-07-27','foliar','Foliar spray: panicles 50% expanded','Mix into 100 L water: 150 ml zinc nitrate; 150 g Solubor; 150 ml Kelpak / Eclomax / Kel-P-Max. (A4 Middel: K, Zinc and Boron "to Perform" at label rate + 150 ml Kelpak.) Spray below 28°C.','{MAC816,A4,A4MID}'),
    (19,'2026-08-24','foliar','Foliar spray: florets about to open','Mix into 100 L water: 150 ml zinc nitrate; 150 g Solubor; 150 ml Kelpak / Eclomax / Kel-P-Max. (A4 Middel, week of 17 Aug: "Flower Power" at label rate + 150 ml Kelpak.)','{MAC816,A4,A4MID}'),
    (20,'2026-08-31','fertiliser','Flowering / fruit-set fertiliser','LAN, potassium sulphate, Solubor, zinc sulphate and sodium molybdate.','{MAC816,A4,A4MID}'),
    (21,'2026-09-14','foliar','Foliar spray calcium on 2–5 mm nuts','150 ml Kelpak per 100 L and 1% calcium nitrate (or Calcinator at label rate) on 2–5 mm nuts, below 28°C.','{A4MID}'),
    (22,'2026-10-05','fertiliser','Potassium at start of fruit drop','Apply K at the start of physiological fruit drop.','{MAC816,A4,A4MID}'),
    (23,'2026-11-02','fertiliser','Nitrogen','LAN.','{MAC816,A4,A4MID}'),
    (24,'2026-11-09','task','Annual soil, leaf and water analysis',null,'{MAC816,A4,A4MID}'),
    (25,'2026-11-09','task','Phytophthora check','Phosphonate stem painting on trees with Phytophthora symptoms. Treat yellow trees with a soil application of iron chelate.','{A4MID}'),
    (26,'2026-11-16','foliar','Foliar spray with nut-borer spray','Mix into 100 L water: KNO3 400 g; MKP 250 g. Spray with the nut borer applications, below 28°C.','{A4MID}'),
    (27,'2026-11-23','fertiliser','Potassium (nut fill)','Potassium sulphate. Agriwiz: Mac-816 in the week of 23 Nov, Mac-A4 and Mac-A4 Middel in the week of 30 Nov — given once for all blocks.','{MAC816,A4,A4MID}'),
    (28,'2026-11-30','task','Water-shoot control',null,'{MAC816,A4,A4MID}'),
    (29,'2026-12-28','task','Measure canopy radius','Measure the canopy radius of an average tree per block.','{MAC816,A4,A4MID}'),
    (30,'2027-01-11','fertiliser','Summer fertiliser','LAN, Solubor and zinc sulphate. Follow-up pruning: break out most water-shoots.','{MAC816,A4,A4MID}'),
    (31,'2027-01-18','foliar','Foliar spray on late summer flush','Mix into 100 L water: 150 ml Kelpak; 150 g Flobor; 200 ml zinc nitrate. Below 28°C.','{A4MID}');
  create temp table _fp(n int, s int, p text, fc text, kg numeric, g numeric) on commit drop;
  insert into _fp values
    (5,1,'Gypsum','MAC816',1336,null),
    (5,1,'Gypsum','A4',1327,null),
    (5,1,'Gypsum','A4MID',868,null),
    (9,1,'LAN (28% N)','MAC816',36.8,118),
    (9,1,'LAN (28% N)','A4',46.1,148),
    (9,1,'LAN (28% N)','A4MID',43.1,138),
    (9,2,'Supers','MAC816',130,415),
    (9,2,'Supers','A4',93.6,299),
    (9,2,'Supers','A4MID',119,380),
    (9,3,'K2SO4 (42% K)','MAC816',53.3,170),
    (9,3,'K2SO4 (42% K)','A4',47.8,153),
    (9,3,'K2SO4 (42% K)','A4MID',61.8,198),
    (9,4,'Solubor (20% B)','MAC816',2.02,6.46),
    (9,4,'Solubor (20% B)','A4',1.99,6.36),
    (9,4,'Solubor (20% B)','A4MID',1.89,6.04),
    (13,1,'LAN (28% N)','MAC816',55.2,177),
    (13,1,'LAN (28% N)','A4',69.2,221),
    (13,1,'LAN (28% N)','A4MID',64.7,207),
    (13,2,'EcoGRL Ca','MAC816',17.3,55.2),
    (13,2,'EcoGRL Ca','A4',54.5,174),
    (13,2,'EcoGRL Ca','A4MID',65.5,210),
    (20,1,'LAN (28% N)','MAC816',36.8,118),
    (20,1,'LAN (28% N)','A4',46.1,148),
    (20,1,'LAN (28% N)','A4MID',43.1,138),
    (20,2,'K2SO4 (42% K)','MAC816',58.1,186),
    (20,2,'K2SO4 (42% K)','A4',48.3,155),
    (20,2,'K2SO4 (42% K)','A4MID',62.4,200),
    (20,3,'Solubor (20% B)','MAC816',2.02,6.46),
    (20,3,'Solubor (20% B)','A4',1.99,6.36),
    (20,3,'Solubor (20% B)','A4MID',1.89,6.04),
    (20,4,'ZnSO4 (21% Zn)','MAC816',8.02,25.7),
    (20,4,'ZnSO4 (21% Zn)','A4',7.49,24),
    (20,4,'ZnSO4 (21% Zn)','A4MID',6.86,21.9),
    (20,5,'Sodium molybdate (NaMo)','MAC816',0.046,0.147),
    (20,5,'Sodium molybdate (NaMo)','A4',0.103,0.33),
    (20,5,'Sodium molybdate (NaMo)','A4MID',0.091,0.291),
    (22,1,'K2SO4 (42% K)','MAC816',62.6,200),
    (22,1,'K2SO4 (42% K)','A4',54.0,173),
    (22,1,'K2SO4 (42% K)','A4MID',69.9,224),
    (23,1,'LAN (28% N)','MAC816',36.8,118),
    (23,1,'LAN (28% N)','A4',46.1,148),
    (23,1,'LAN (28% N)','A4MID',43.1,138),
    (27,1,'K2SO4 (42% K)','MAC816',107,341),
    (27,1,'K2SO4 (42% K)','A4',95.7,306),
    (27,1,'K2SO4 (42% K)','A4MID',124,396),
    (30,1,'LAN (28% N)','MAC816',18.4,58.8),
    (30,1,'LAN (28% N)','A4',23.1,73.8),
    (30,1,'LAN (28% N)','A4MID',21.6,69),
    (30,2,'Solubor (20% B)','MAC816',2.02,6.46),
    (30,2,'Solubor (20% B)','A4',1.99,6.36),
    (30,2,'Solubor (20% B)','A4MID',1.89,6.04),
    (30,3,'ZnSO4 (21% Zn)','MAC816',8.02,25.7),
    (30,3,'ZnSO4 (21% Zn)','A4',7.49,24),
    (30,3,'ZnSO4 (21% Zn)','A4MID',6.86,21.9);
  insert into farm_program_items(farm_id, item_date, kind, title, details, field_codes, sort_order, source)
  select f, d, k, t, det, fs, n, 'Agriwiz diary 2026/27 (report 17 Feb 2026)' from _fi;
  insert into farm_program_products(farm_id, item_id, sort_order, product, field_code, kg_per_ha, g_per_plant)
  select f, (select id from farm_program_items i where i.farm_id = f and i.sort_order = _fp.n), s, p, fc, kg, g from _fp;
end $$;

-- ==================== migrations/20261128000008_phone_notifications.sql ====================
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

-- ==================== migrations/20261205000009_face_check.sql ====================
-- =====================================================================
-- FM360 migration 9: "Face matches" check at clock-in / clock-out.
-- The supervisor compares the live photo with the employee's profile photo
-- and ticks whether the face matches. No facial recognition: a person
-- decides, and management sees anything not confirmed.
-- Safe to run once on an existing FM360 database (Supabase SQL Editor).
-- =====================================================================

alter table attendance_sessions add column if not exists clock_in_face_check text check (clock_in_face_check in ('match', 'not_matched', 'no_reference'));
alter table attendance_sessions add column if not exists clock_out_face_check text check (clock_out_face_check in ('match', 'not_matched', 'no_reference'));

create or replace function submit_attendance(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p->>'id')::uuid; v_farm uuid := (p->>'farm_id')::uuid; s attendance_sessions; e employees;
  v_flags text[] := '{}'; cfg jsonb; tz text; v_in timestamptz; v_out timestamptz;
  v_face text := nullif(p->>'face_check', '');   -- supervisor's check: match / not_matched / no_reference (older app versions: null)
begin
  select * into s from attendance_sessions where id = v_id;
  if s.id is not null then v_farm := s.farm_id; end if;
  if v_farm is null or not is_farm_capturer(v_farm) then raise exception 'Not allowed'; end if;
  if v_face is not null and v_face not in ('match', 'not_matched', 'no_reference') then raise exception 'Invalid face check'; end if;
  cfg := coalesce((select value from app_settings where farm_id = v_farm and key = 'payroll'), '{}');
  tz := coalesce((select timezone from farms where id = v_farm), 'Africa/Johannesburg');

  if p->>'action' = 'clock_in' then
    if s.id is not null then return jsonb_build_object('id', v_id, 'duplicate', true); end if;
    select * into e from employees where id = (p->>'employee_id')::uuid and farm_id = v_farm;
    if e.id is null or e.status <> 'active' then raise exception 'Employee is not active on this farm'; end if;
    v_in := (p->>'at')::timestamptz;
    if v_in > now() + interval '10 minutes' then raise exception 'Clock-in time is in the future'; end if;
    if exists (select 1 from attendance_sessions where employee_id = e.id and status = 'open') then
      raise exception '% % is already clocked in (since %). Clock out first.', e.first_name, e.surname,
        (select to_char(clock_in_at at time zone tz, 'DD Mon HH24:MI') from attendance_sessions where employee_id = e.id and status = 'open');
    end if;
    if exists (select 1 from attendance_sessions where employee_id = e.id and status <> 'void'
                and tstzrange(clock_in_at, coalesce(clock_out_at, 'infinity')) @> v_in) then
      raise exception 'This time overlaps an existing attendance record for % %', e.first_name, e.surname;
    end if;
    if p->>'photo_path' is null then v_flags := array_append(v_flags, 'missing_photo'); end if;
    if (v_in at time zone tz)::time < coalesce((cfg->>'unusual_clock_in_before')::time, '05:00') then v_flags := array_append(v_flags, 'unusual_time'); end if;
    if now() - v_in > interval '12 hours' then v_flags := array_append(v_flags, 'late_sync'); end if;
    if v_face = 'not_matched' then v_flags := array_append(v_flags, 'face_not_confirmed'); end if;
    if v_face = 'no_reference' then v_flags := array_append(v_flags, 'no_profile_photo'); end if;
    insert into attendance_sessions(id, farm_id, employee_id, work_date, clock_in_at, clock_in_photo_path, clock_in_by, clock_in_lat, clock_in_lng,
                                    unpaid_break_minutes, device_id, flags, clock_in_face_check)
    values (v_id, v_farm, e.id, (v_in at time zone tz)::date, v_in, p->>'photo_path', auth.uid(), (p->>'lat')::numeric, (p->>'lng')::numeric,
            e.unpaid_break_minutes, p->>'device_id', v_flags, v_face);
    return jsonb_build_object('id', v_id, 'duplicate', false);
  elsif p->>'action' = 'clock_out' then
    if s.id is null then raise exception 'Clock-in record not found (sync the clock-in first)'; end if;
    if s.status <> 'open' then return jsonb_build_object('id', v_id, 'duplicate', true); end if;
    v_out := (p->>'at')::timestamptz;
    if v_out > now() + interval '10 minutes' then raise exception 'Clock-out time is in the future'; end if;
    if v_out <= s.clock_in_at then raise exception 'Clock-out must be after clock-in'; end if;
    v_flags := s.flags;
    if p->>'photo_path' is null then v_flags := array_append(array_remove(v_flags, 'missing_photo'), 'missing_photo'); end if;
    if v_face = 'not_matched' then v_flags := array_append(array_remove(v_flags, 'face_not_confirmed'), 'face_not_confirmed'); end if;
    if (v_out at time zone tz)::time > coalesce((cfg->>'unusual_clock_out_after')::time, '20:00')
       or v_out - s.clock_in_at > make_interval(hours => coalesce((cfg->>'max_shift_hours')::int, 14)) then
      v_flags := array_append(array_remove(v_flags, 'unusual_time'), 'unusual_time');
    end if;
    update attendance_sessions set clock_out_at = v_out, clock_out_received_at = now(), clock_out_photo_path = p->>'photo_path',
      clock_out_by = auth.uid(), clock_out_lat = (p->>'lat')::numeric, clock_out_lng = (p->>'lng')::numeric,
      unpaid_break_minutes = coalesce((p->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      paid_break_minutes = coalesce((p->>'paid_break_minutes')::int, paid_break_minutes),
      comments = coalesce(p->>'comments', comments), status = 'closed', flags = v_flags, clock_out_face_check = v_face
    where id = v_id;
    return jsonb_build_object('id', v_id, 'duplicate', false);
  end if;
  raise exception 'Unknown attendance action';
end $$;


select 'face check ready' as status;

-- ==================== seed.sql ====================
-- =====================================================================
-- FM360 seed: platform catalogue, statutory rules (ZA), and the first
-- registered farm — Farm Kolenbrander. Everything is editable later.
-- =====================================================================

insert into crops (code, name, category) values
  ('macadamia', 'Macadamia', 'nut'), ('pecan', 'Pecan', 'nut'), ('avocado', 'Avocado', 'subtropical'),
  ('citrus', 'Citrus', 'citrus'), ('mango', 'Mango', 'subtropical'), ('litchi', 'Litchi', 'subtropical'),
  ('banana', 'Banana', 'subtropical'), ('other', 'Other', null)
on conflict do nothing;

insert into subscription_plans (code, name, max_farms, max_employees, monthly_price_zar) values
  ('founder', 'Founder (first farm, no charge)', null, null, 0)
on conflict do nothing;

-- ---------------------------------------------------------------------
-- Statutory rules — South Africa (effective-dated; history never changes)
-- 'verified' = checked against an official source when entered.
-- ---------------------------------------------------------------------
insert into statutory_rules (country, key, effective_from, value, source, verified, notes) values
('ZA', 'minimum_wage', '2025-03-01', '{"hourly": 28.79}', 'National Minimum Wage Act; gov.za', true, null),
('ZA', 'minimum_wage', '2026-03-01', '{"hourly": 30.23}', 'Minister of Employment and Labour, 3 Feb 2026 (gov.za / SAnews)', true, 'Applies to farm workers'),
('ZA', 'uif', '2021-06-01', '{"employee_rate": 0.01, "employer_rate": 0.01, "monthly_ceiling": 17712}', 'UIF Contributions Act; SARS', true,
   'Ceiling unchanged since 1 June 2021 (confirmed for 2026)'),
('ZA', 'sdl', '2000-04-01', '{"rate": 0.01, "annual_payroll_threshold": 500000}', 'Skills Development Levies Act', false,
   'Employers with annual payroll ≤ R500,000 are exempt. Verify with SARS.'),
('ZA', 'paye', '2025-03-01', '{"tax_year": "2025/26",
   "brackets": [[0, 237100, 0, 0.18], [237101, 370500, 42678, 0.26], [370501, 512800, 77362, 0.31], [512801, 673000, 121475, 0.36],
                [673001, 857900, 179147, 0.39], [857901, 1817000, 251258, 0.41], [1817001, null, 644489, 0.45]],
   "rebates": {"primary": 17235, "secondary": 9444, "tertiary": 3145},
   "periods_per_year": {"daily": 365, "weekly": 52, "fortnightly": 26, "monthly": 12}}', 'SARS 2025/26 tables', false, 'Verify against SARS'),
('ZA', 'paye', '2026-03-01', '{"tax_year": "2026/27",
   "brackets": [[0, 245100, 0, 0.18], [245101, 383100, 44118, 0.26], [383101, 530200, 79998, 0.31], [530201, 695800, 125599, 0.36],
                [695801, 887000, 185215, 0.39], [887001, 1878600, 259783, 0.41], [1878601, null, 666339, 0.45]],
   "rebates": {"primary": 17820, "secondary": 9765, "tertiary": 3249},
   "periods_per_year": {"daily": 365, "weekly": 52, "fortnightly": 26, "monthly": 12}}',
   'Published 2026/27 figures (secondary sources): R245,100 / R383,100 / R887,000 (base R259,783) / R1,878,600 and rebates; the R530,200 and R695,800 cut-offs are the values consistent with the published R259,783 base',
   false, 'MUST be verified against the official SARS 2026/27 tables before paying salaries'),
('ZA', 'working_time', '2019-01-01', '{"ordinary_week_hours": 45, "ordinary_day_hours_5day": 9, "ordinary_day_hours_6day": 8,
   "overtime_multiplier": 1.5, "overtime_max_week": 10, "overtime_max_day": 3,
   "sunday_multiplier": 2.0, "sunday_multiplier_if_ordinary": 1.5, "public_holiday_multiplier": 2.0,
   "min_paid_hours_per_day": 4, "night_start": "18:00", "night_end": "06:00", "night_allowance_per_hour": 0,
   "meal_interval_after_hours": 5, "meal_interval_minutes": 60}',
   'Basic Conditions of Employment Act ss 9–18 and s 9A (minimum 4 hours paid per day worked)', false,
   'Check farm-sector rules / collective agreements (e.g. overtime limits) and set the night-work allowance'),
('ZA', 'leave', '2019-01-01', '{"annual_days_5day": 15, "annual_days_6day": 18, "annual_alt_days_worked_per_day": 17,
   "sick_days_cycle_5day": 30, "sick_days_cycle_6day": 36, "sick_cycle_months": 36, "sick_first6m_days_worked_per_day": 26,
   "family_responsibility_days": 3, "family_min_months": 4, "family_min_days_per_week": 4}', 'BCEA ss 20–27', false, null)
on conflict do nothing;

insert into public_holidays (country, farm_id, holiday, name) values
('ZA', null, '2026-01-01', 'New Year''s Day'), ('ZA', null, '2026-03-21', 'Human Rights Day'), ('ZA', null, '2026-04-03', 'Good Friday'),
('ZA', null, '2026-04-06', 'Family Day'), ('ZA', null, '2026-04-27', 'Freedom Day'), ('ZA', null, '2026-05-01', 'Workers'' Day'),
('ZA', null, '2026-06-16', 'Youth Day'), ('ZA', null, '2026-08-10', 'Women''s Day (observed)'), ('ZA', null, '2026-09-24', 'Heritage Day'),
('ZA', null, '2026-12-16', 'Day of Reconciliation'), ('ZA', null, '2026-12-25', 'Christmas Day'), ('ZA', null, '2026-12-26', 'Day of Goodwill'),
('ZA', null, '2027-01-01', 'New Year''s Day'), ('ZA', null, '2027-03-22', 'Human Rights Day (observed)'), ('ZA', null, '2027-03-26', 'Good Friday'),
('ZA', null, '2027-03-29', 'Family Day'), ('ZA', null, '2027-04-27', 'Freedom Day'), ('ZA', null, '2027-05-01', 'Workers'' Day'),
('ZA', null, '2027-06-16', 'Youth Day'), ('ZA', null, '2027-08-09', 'Women''s Day'), ('ZA', null, '2027-09-24', 'Heritage Day'),
('ZA', null, '2027-12-16', 'Day of Reconciliation'), ('ZA', null, '2027-12-25', 'Christmas Day'), ('ZA', null, '2027-12-27', 'Day of Goodwill (observed)')
on conflict do nothing;

-- ---------------------------------------------------------------------
-- First registered farm: Farm Kolenbrander
-- ---------------------------------------------------------------------
insert into organisations (id, name, plan_code) values ('0f360000-0000-4000-8000-000000000001', 'Kolenbrander', 'founder') on conflict do nothing;

insert into farms (id, organisation_id, name, location, primary_crop_id, year_established, employer_name)
values ('0f360000-0000-4000-8000-00000000f001', '0f360000-0000-4000-8000-000000000001', 'Farm Kolenbrander',
        'Mbombela, Mpumalanga, South Africa', (select id from crops where code = 'macadamia'), 2017, 'Farm Kolenbrander')
on conflict do nothing;

do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001'; o uuid := gen_random_uuid();
begin
  if exists (select 1 from blocks where farm_id = f) then return; end if;
  perform seed_farm_defaults(f);
  insert into varieties (farm_id, crop_id, code, name) values
    (f, (select id from crops where code = 'macadamia'), 'A4', 'A4'), (f, (select id from crops where code = 'macadamia'), '816', '816');
  insert into orchards (id, farm_id, name, crop_id, year_planted, tree_spacing, irrigation_system)
  values (o, f, 'Macadamia orchard', (select id from crops where code = 'macadamia'), 2017, '4 m × 8 m', 'Micro-sprinklers / misters');
  -- 12 blocks. PLACEHOLDER split adding up to the confirmed totals (10 ha, 3,120 trees; A4 7 ha / 816 3 ha).
  -- Replace with the real per-block figures in Farm settings → Blocks.
  insert into blocks (farm_id, orchard_id, block_code, name, variety_id, hectares, trees, sort_order, effective_from)
  select f, o, code, 'Block ' || n, (select id from varieties where farm_id = f and code = v), ha, trees, n, '2017-01-01'
  from (values (1,'B01','A4',0.875,273),(2,'B02','A4',0.875,273),(3,'B03','A4',0.875,273),(4,'B04','A4',0.875,273),
               (5,'B05','A4',0.875,273),(6,'B06','A4',0.875,273),(7,'B07','A4',0.875,273),(8,'B08','A4',0.875,273),
               (9,'B09','816',0.750,234),(10,'B10','816',0.750,234),(11,'B11','816',0.750,234),(12,'B12','816',0.750,234)) x(n, code, v, ha, trees);
  insert into irrigation_targets (farm_id, effective_from, litres_per_tree, notes)
  values (f, '2017-01-01', 40, 'Initial daily irrigation target: 40 L/tree (124,800 L for 3,120 trees)');
  insert into meters (farm_id, name, kind, installed_on, initial_reading, is_primary, notes)
  values (f, 'Main orchard irrigation meter', 'orchard_irrigation', '2017-01-01', 0, true, 'Main register shows m³; small dials show fractions of a m³');
  insert into rain_gauges (farm_id, name, location) values (f, 'Main rain gauge', 'Farm yard');
  insert into activities (farm_id, code, name) values
    (f,'irrigation','Irrigation'),(f,'fertiliser','Fertiliser application'),(f,'foliar_spray','Foliar spraying'),
    (f,'chemical_spray','Chemical spraying'),(f,'weed_control','Weed control'),(f,'harvesting','Harvesting'),
    (f,'orchard_maintenance','Orchard maintenance'),(f,'pump_maintenance','Pump maintenance'),(f,'dam_maintenance','Dam maintenance'),
    (f,'general','General farm work');

  -- Provisional historical readings: PENDING review only (not permanent records).
  insert into import_batches (id, farm_id, source_name, notes) values ('00000000-0000-0000-0000-000000002026', f,
    'Provisional readings from earlier irrigation discussions', 'Verify each against the WhatsApp export before approval.');
  insert into import_candidates (farm_id, batch_id, kind, farm_date, opening_reading, closing_reading, minutes_per_block, confidence, issues, source_ref)
  select f, '00000000-0000-0000-0000-000000002026', 'irrigation', d::date, o2, c, m, 'unverified',
         array_remove(array['Provisional – verify against original message and photo',
           case when m is null then 'Minutes per block unconfirmed' end, case when d is null then 'Date must be confirmed' end,
           'Number of blocks irrigated not stated'], null), 'Management provisional list (Nov 2026)'
  from (values ('2026-01-29', 8486, 8619, null), ('2026-01-30', 8619, 8754, null), ('2026-09-03', 14800, 15001, 60), ('2026-09-04', 15001, 15142, 40),
               ('2026-09-21', 16176, 16315, null), ('2026-10-06', 16887, 17022, 40), ('2026-10-12', 17494, 17608, 40), ('2026-10-13', 17608, 17729, 40),
               ('2026-10-14', 17729, 17840, 40), ('2026-10-22', 19034, 19198, 60), ('2026-11-06', 19926, 20056, 45), ('2026-11-19', 20730, 20819, 30),
               (null, 19809, 19926, 40)) x(d, o2, c, m);
end $$;

-- Work locations & non-orchard jobs for Farm Kolenbrander (also added by migration 4 on existing databases)
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) then return; end if;
  insert into work_locations(farm_id, name, kind, cost_centre, sort_order) values
    (f, 'Macadamia orchard', 'orchard', 'farm', 1), (f, 'Farm yard & sheds', 'workshop', 'farm', 2),
    (f, 'Owner''s house', 'house', 'household', 3), (f, 'MTS depot', 'depot', 'other_business', 4)
  on conflict do nothing;
  insert into activities(farm_id, code, name, category) values
    (f, 'domestic', 'Domestic / garden work', 'household'), (f, 'depot_work', 'Depot work', 'business'),
    (f, 'driving', 'Driving / transport', 'business'), (f, 'maintenance', 'Maintenance & repairs', 'general'),
    (f, 'other', 'Other (type it in)', 'other')
  on conflict do nothing;
  update activities set category = 'general' where farm_id = f and code in ('general', 'pump_maintenance', 'dam_maintenance');
end $$;


-- Irrigation fields and the 2026/27 Agriwiz program (also added by migration 5 on existing databases)
-- Farm Kolenbrander (also known as Goue Kransvallei Boerdery): fields and the 2026/27 Agriwiz program
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) then return; end if;
  update farms set also_known_as = 'Goue Kransvallei Boerdery' where id = f and also_known_as is null;
  insert into irrigation_fields(farm_id, code, name, variety_code, hectares, trees, emitter_lph, reservoir_l_per_tree, root_depth_cm, sort_order) values
    (f, 'MAC816', 'Mac-816', '816', 2.60, 813, 30, 50.6, 60, 1),
    (f, 'A4MID', 'Mac-A4 Middel', 'A4', 3.40, 1063, 30, 50.6, 60, 2),
    (f, 'A4', 'Mac-A4', 'A4', 3.84, 1200, 30, 50.8, 60, 3)
  on conflict do nothing;
  insert into irrigation_program_weeks(farm_id, week_start, field_code, minutes_excl_rain, litres_excl_rain, times_per_week,
                                       minutes_incl_rain, litres_incl_rain, rain_sufficient, source)
  select f, w::date, fc, m, l, t, im, il, rs, 'Agriwiz diary 2026/27 (report 17 Feb 2026)'
  from (values
    ('2026-01-26','MAC816',92,46,7,null,null,true),
    ('2026-01-26','A4',101,50.6,7,null,null,true),
    ('2026-01-26','A4MID',89,44.7,7,null,null,true),
    ('2026-02-02','MAC816',92,46.1,7,null,null,true),
    ('2026-02-02','A4',101,50.6,7,null,null,true),
    ('2026-02-02','A4MID',89,44.6,7,null,null,true),
    ('2026-02-09','MAC816',92,46,7,null,null,true),
    ('2026-02-09','A4',101,50.7,7,null,null,true),
    ('2026-02-09','A4MID',89,44.7,7,null,null,true),
    ('2026-02-16','MAC816',90,45.1,7,null,null,true),
    ('2026-02-16','A4',99,49.5,7,null,null,true),
    ('2026-02-16','A4MID',87,43.7,7,null,null,true),
    ('2026-02-23','MAC816',86,43,7,null,null,true),
    ('2026-02-23','A4',94,47.2,7,null,null,true),
    ('2026-02-23','A4MID',83,41.7,7,null,null,true),
    ('2026-03-02','MAC816',82,40.9,7,null,null,true),
    ('2026-03-02','A4',90,44.9,7,null,null,true),
    ('2026-03-02','A4MID',79,39.7,7,null,null,true),
    ('2026-03-09','MAC816',80,39.9,7,null,null,true),
    ('2026-03-09','A4',87,43.8,7,null,null,true),
    ('2026-03-09','A4MID',77,38.6,7,null,null,true),
    ('2026-03-16','MAC816',80,39.9,7,null,null,true),
    ('2026-03-16','A4',87,43.8,7,null,null,true),
    ('2026-03-16','A4MID',77,38.7,7,null,null,true),
    ('2026-03-23','MAC816',77,38.6,7,null,null,true),
    ('2026-03-23','A4',85,42.4,7,null,null,true),
    ('2026-03-23','A4MID',75,37.4,7,null,null,true),
    ('2026-03-30','MAC816',72,36,7,null,null,true),
    ('2026-03-30','A4',79,39.5,7,null,null,true),
    ('2026-03-30','A4MID',70,35,7,null,null,true),
    ('2026-04-06','MAC816',67,33.5,7,18,9.1,false),
    ('2026-04-06','A4',73,36.7,7,15,7.57,false),
    ('2026-04-06','A4MID',65,32.4,7,13,6.7,false),
    ('2026-04-13','MAC816',64,32.1,7,28,13.9,false),
    ('2026-04-13','A4',70,35.3,7,27,13.4,false),
    ('2026-04-13','A4MID',62,31.2,7,24,11.9,false),
    ('2026-04-20','MAC816',63,31.5,7,33,16.3,false),
    ('2026-04-20','A4',69,34.6,7,33,16.4,false),
    ('2026-04-20','A4MID',61,30.5,7,29,14.4,false),
    ('2026-04-27','MAC816',60,30.2,7,48,24.1,false),
    ('2026-04-27','A4',66,33.1,7,52,25.8,false),
    ('2026-04-27','A4MID',58,29.3,7,46,22.8,false),
    ('2026-05-04','MAC816',58,28.9,7,58,28.9,false),
    ('2026-05-04','A4',63,31.7,7,63,31.7,false),
    ('2026-05-04','A4MID',56,28,7,56,28,false),
    ('2026-05-11','MAC816',56,28.3,7,56,28.3,false),
    ('2026-05-11','A4',62,31,7,62,31,false),
    ('2026-05-11','A4MID',55,27.4,7,55,27.4,false),
    ('2026-05-18','MAC816',56,27.8,7,56,27.8,false),
    ('2026-05-18','A4',61,30.5,7,61,30.5,false),
    ('2026-05-18','A4MID',54,27,7,54,27,false),
    ('2026-05-25','MAC816',54,26.9,7,54,26.9,false),
    ('2026-05-25','A4',59,29.5,7,59,29.5,false),
    ('2026-05-25','A4MID',91,26.1,4,91,26.1,false),
    ('2026-06-01','MAC816',91,26.1,4,91,26.1,false),
    ('2026-06-01','A4',57,28.5,7,57,28.5,false),
    ('2026-06-01','A4MID',88,25.2,4,88,25.2,false),
    ('2026-06-08','MAC816',89,25.6,4,89,25.6,false),
    ('2026-06-08','A4',56,28.1,7,56,28.1,false),
    ('2026-06-08','A4MID',87,24.8,4,87,24.8,false),
    ('2026-06-15','MAC816',92,26.2,4,92,26.2,false),
    ('2026-06-15','A4',57,28.7,7,57,28.7,false),
    ('2026-06-15','A4MID',89,25.4,4,89,25.4,false),
    ('2026-06-22','MAC816',55,27.4,7,55,27.4,false),
    ('2026-06-22','A4',60,30,7,60,30,false),
    ('2026-06-22','A4MID',53,26.5,7,53,26.5,false),
    ('2026-06-29','MAC816',57,28.6,7,57,28.6,false),
    ('2026-06-29','A4',62,31.3,7,62,31.3,false),
    ('2026-06-29','A4MID',55,27.7,7,55,27.7,false),
    ('2026-07-06','MAC816',58,29.2,7,58,29.2,false),
    ('2026-07-06','A4',64,32,7,64,32,false),
    ('2026-07-06','A4MID',57,28.3,7,57,28.3,false),
    ('2026-07-13','MAC816',58,29.3,7,58,29.3,false),
    ('2026-07-13','A4',64,32,7,64,32,false),
    ('2026-07-13','A4MID',57,28.3,7,57,28.3,false),
    ('2026-07-20','MAC816',60,30.3,7,60,30.3,false),
    ('2026-07-20','A4',66,33.1,7,66,33.1,false),
    ('2026-07-20','A4MID',59,29.4,7,59,29.4,false),
    ('2026-07-27','MAC816',65,32.4,7,65,32.4,false),
    ('2026-07-27','A4',71,35.4,7,71,35.4,false),
    ('2026-07-27','A4MID',63,31.4,7,63,31.4,false),
    ('2026-08-03','MAC816',69,34.5,7,69,34.5,false),
    ('2026-08-03','A4',75,37.7,7,75,37.7,false),
    ('2026-08-03','A4MID',67,33.4,7,67,33.4,false),
    ('2026-08-10','MAC816',71,35.6,7,71,35.6,false),
    ('2026-08-10','A4',78,38.9,7,78,38.9,false),
    ('2026-08-10','A4MID',69,34.4,7,69,34.4,false),
    ('2026-08-17','MAC816',71,35.6,7,71,35.6,false),
    ('2026-08-17','A4',78,38.9,7,78,38.9,false),
    ('2026-08-17','A4MID',69,34.5,7,69,34.5,false),
    ('2026-08-24','MAC816',74,36.9,7,74,36.9,false),
    ('2026-08-24','A4',81,40.4,7,81,40.4,false),
    ('2026-08-24','A4MID',71,35.8,7,71,35.8,false),
    ('2026-08-31','MAC816',79,39.5,7,73,36.4,false),
    ('2026-08-31','A4',86,43.2,7,79,39.5,false),
    ('2026-08-31','A4MID',76,38.3,7,70,35,false),
    ('2026-09-07','MAC816',84,42.2,7,59,29.7,false),
    ('2026-09-07','A4',92,46,7,62,31.2,false),
    ('2026-09-07','A4MID',81,40.8,7,55,27.6,false),
    ('2026-09-14','MAC816',87,43.4,7,56,27.8,false),
    ('2026-09-14','A4',95,47.4,7,58,28.8,false),
    ('2026-09-14','A4MID',84,42,7,51,25.6,false),
    ('2026-09-21','MAC816',87,43.7,7,44,21.8,false),
    ('2026-09-21','A4',95,47.7,7,43,21.6,false),
    ('2026-09-21','A4MID',84,42.3,7,38,19.2,false),
    ('2026-09-28','MAC816',88,44.1,7,19,9.69,false),
    ('2026-09-28','A4',96,48.1,7,14,7.16,false),
    ('2026-09-28','A4MID',85,42.6,7,13,6.34,false),
    ('2026-10-05','MAC816',89,44.5,7,null,null,true),
    ('2026-10-05','A4',97,48.6,7,null,null,true),
    ('2026-10-05','A4MID',86,43.1,7,null,null,true),
    ('2026-10-12','MAC816',89,44.7,7,null,null,true),
    ('2026-10-12','A4',97,48.8,7,null,null,true),
    ('2026-10-12','A4MID',86,43.3,7,null,null,true),
    ('2026-10-19','MAC816',90,45.1,7,null,null,true),
    ('2026-10-19','A4',98,49.2,7,null,null,true),
    ('2026-10-19','A4MID',87,43.6,7,null,null,true),
    ('2026-10-26','MAC816',91,45.6,7,null,null,true),
    ('2026-10-26','A4',99,49.7,7,null,null,true),
    ('2026-10-26','A4MID',88,44.2,7,null,null,true),
    ('2026-11-02','MAC816',92,46.2,7,null,null,true),
    ('2026-11-02','A4',101,50.4,7,null,null,true),
    ('2026-11-02','A4MID',89,44.7,7,null,null,true),
    ('2026-11-09','MAC816',93,46.6,7,null,null,true),
    ('2026-11-09','A4',101,50.8,7,null,null,true),
    ('2026-11-09','A4MID',90,45.1,7,null,null,true),
    ('2026-11-16','MAC816',93,46.6,7,null,null,true),
    ('2026-11-16','A4',101,50.8,7,null,null,true),
    ('2026-11-16','A4MID',90,45.1,7,null,null,true),
    ('2026-11-23','MAC816',94,46.9,7,null,null,true),
    ('2026-11-23','A4',102,51.1,7,null,null,true),
    ('2026-11-23','A4MID',91,45.4,7,null,null,true),
    ('2026-11-30','MAC816',95,47.4,7,null,null,true),
    ('2026-11-30','A4',103,51.7,7,null,null,true),
    ('2026-11-30','A4MID',92,45.8,7,null,null,true),
    ('2026-12-07','MAC816',96,48,7,null,null,true),
    ('2026-12-07','A4',104,52.2,7,null,null,true),
    ('2026-12-07','A4MID',93,46.4,7,null,null,true),
    ('2026-12-14','MAC816',96,48.2,7,null,null,true),
    ('2026-12-14','A4',105,52.5,7,null,null,true),
    ('2026-12-14','A4MID',93,46.6,7,null,null,true),
    ('2026-12-21','MAC816',97,48.3,7,null,null,true),
    ('2026-12-21','A4',105,52.6,7,null,null,true),
    ('2026-12-21','A4MID',93,46.7,7,null,null,true),
    ('2026-12-28','MAC816',97,48.4,7,null,null,true),
    ('2026-12-28','A4',105,52.7,7,null,null,true),
    ('2026-12-28','A4MID',93,46.8,7,null,null,true),
    ('2027-01-04','MAC816',97,48.6,7,null,null,true),
    ('2027-01-04','A4',106,52.9,7,null,null,true),
    ('2027-01-04','A4MID',94,46.9,7,null,null,true),
    ('2027-01-11','MAC816',97,48.7,7,null,null,true),
    ('2027-01-11','A4',106,52.9,7,null,null,true),
    ('2027-01-11','A4MID',94,47.1,7,null,null,true),
    ('2027-01-18','MAC816',97,48.7,7,null,null,true),
    ('2027-01-18','A4',106,53,7,null,null,true),
    ('2027-01-18','A4MID',94,47,7,null,null,true)
  ) x(w, fc, m, l, t, im, il, rs)
  on conflict do nothing;
end $$;

insert into app_settings(farm_id, key, value, description)
select id, 'irrigation_rules', '{"emitter_lph": 30, "skip_rain_mm_48h": 15, "reduce_rain_mm_48h": 6, "reduce_factor": 0.5,
  "auger_wet": 0, "auger_moist": 0.5, "auger_slightly_moist": 1, "auger_dry": 1, "auger_valid_days": 2, "tree_area_m2": 32}'::jsonb,
  'How the daily irrigation recommendation is worked out'
from farms on conflict do nothing;


-- Block layout and spray program (also added by migration 6 on existing databases)
insert into app_settings(farm_id, key, value, description)
select id, 'spray', '{"tank_litres": 1000}'::jsonb, 'Spray tank size for mixing instructions' from farms on conflict do nothing;

-- Farm Kolenbrander: real block layout (Mabili Irrigation design / layout, 10.24 ha, 8 m × 4 m, S-360 micro-sprinklers)
-- Trees per block = block area share of the farm's 3,120 trees (correct per block in Farm settings when counted).
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001'; p int;
begin
  if not exists (select 1 from farms where id = f) or not exists (select 1 from blocks where farm_id = f) then return; end if;
  update blocks b set hectares = x.ha, trees = x.trees, design_flow_lph = x.flow, design_pressure_m = x.pres, laterals = x.lats, shift_no = x.shift,
         field_code = x.field, variety_id = (select id from varieties v where v.farm_id = f and v.code = x.variety),
         notes = 'Design: ' || x.flow || ' L/h at ' || x.pres || ' m, ' || x.lats || ' laterals (Mabili Irrigation layout)'
  from (values ('B01',1.10,335,23049.6,15.0,17,1,'MAC816','816'), ('B02',0.96,293,19005.3,15.0,12,2,'MAC816','816'),
               ('B03',0.96,293,18348.5,15.0,12,3,'MAC816','816'),     ('B04',0.96,293,18713.0,15.0,12,4,'A4MID','A4'),
               ('B05',0.96,293,18408.8,15.0,12,5,'A4MID','A4'),     ('B06',0.53,161,11554.1,16.0,8,2,'MAC816','816'),
               ('B07',0.70,213,14284.1,16.0,9,3,'MAC816','816'),   ('B08',0.87,265,18655.0,16.0,13,4,'A4MID','A4'),
               ('B09',1.11,338,23362.1,16.0,15,5,'A4MID','A4'),  ('B10',0.64,195,12819.9,16.0,12,6,'A4','A4'),
               ('B11',0.71,216,14219.0,16.0,8,6,'A4','A4'), ('B12',0.74,225,15254.3,16.0,8,6,'A4','A4'))
       x(code, ha, trees, flow, pres, lats, shift, field, variety)
  where b.farm_id = f and b.block_code = x.code and b.effective_to is null and b.design_flow_lph is null;

  if exists (select 1 from spray_programs where farm_id = f) then return; end if;
  insert into spray_programs(farm_id, name, season, water_l_per_ha, source, notes)
  values (f, 'Macadamia Master Spray Program (Master Generic)', '2026/27', 2000, 'Martin (Venchem) — Macadamia_Master_Spray_Program_2026-2027.xlsx',
          'Doses as in the spreadsheet. Units worked out from its costing: most products per 100 L spray water, soil/bio products per hectare. Confirm units marked "check" with Martin.')
  returning id into p;
  insert into spray_steps(farm_id, program_id, step_no, growth_stage)
  select distinct f, p, s, g from (values     (1, 'Pre-Season', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Kelp - Root Development', 0.5, 'per_ha', true, 112.5, null),
    (1, 'Pre-Season', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Root Flush', 0.5, 'per_ha', true, 112.5, null),
    (2, 'Pre Flower - Clean Up Spray', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 3, 'Acetamaprid & Pyriproxyfen', 'Trivor', null, null, 'C & S', 'Pre Season Clean up Spray', 0.05, 'per_100l', true, 430, null),
    (2, 'Pre Flower - Clean Up Spray', 4, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Flower/Pre-Fruit Set', 0.75, 'per_ha', true, 307, null),
    (2, 'Pre Flower - Clean Up Spray', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 1, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Blossom Blight & Rats Tail', 0.75, 'per_ha', true, 307, null),
    (3, 'Flowering', 2, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, 'OR Copper Spray'),
    (3, 'Flowering', 3, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (3, 'Flowering', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 5, 'BT, BeaVB, PM, Met', 'LeptiBac WP', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (4, 'Early Fruit Set', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug + Thrips', 0.005, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug + Thrips', 0.002, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (4, 'Early Fruit Set', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 5, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (4, 'Early Fruit Set', 6, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 2.8, 'per_ha', true, 265, null),
    (4, 'Early Fruit Set', 7, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 8, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (5, 'Early Maturity', 1, 'Acetamaprid & Novaluron', 'Cormoran', '4A/15', 84, 'C&S', 'Stinkbug,Thrips, MNB & FCM', 0.075, 'per_100l', true, 550, null),
    (5, 'Early Maturity', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (5, 'Early Maturity', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C & S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (5, 'Early Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (5, 'Early Maturity', 5, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (5, 'Early Maturity', 6, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (5, 'Early Maturity', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (5, 'Early Maturity', 8, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (5, 'Early Maturity', 9, 'BT, BeaVB, PM, Met', 'Leptibac WS', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (5, 'Early Maturity', 10, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (6, 'Fruit Development', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug,Thrips, MNB', 0.075, 'per_100l', true, 230, null),
    (6, 'Fruit Development', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (6, 'Fruit Development', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C&S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (6, 'Fruit Development', 4, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 1.9, 'per_ha', true, 265, null),
    (6, 'Fruit Development', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (6, 'Fruit Development', 6, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (6, 'Fruit Development', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (7, 'Fruit Development', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug,Thrips, MNB, FCM', 0.005, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug,Thrips, MNB, FCM', 0.002, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (7, 'Fruit Development', 4, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (7, 'Fruit Development', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (7, 'Fruit Development', 6, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (8, 'Fruit Maturity', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug', 0.075, 'per_100l', true, 230, null),
    (8, 'Fruit Maturity', 2, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (8, 'Fruit Maturity', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (8, 'Fruit Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (8, 'Fruit Maturity', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (9, 'Fruit Maturity', 1, 'Bifentrin', 'Ramba/Tempes 100 EC', null, null, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 196, null),
    (9, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Droplet deposition enhancer', 0.05, 'per_100l', true, 21, null),
    (10, 'Fruit Maturity', 1, null, 'Bulldock 125 SC', '3', 14, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 950, null),
    (10, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null)) v(s, g, n, ai, tn, grp, phi, act, tgt, dose, unit, conf, price, opt);
  insert into spray_step_products(farm_id, step_id, sort_order, active_ingredient, trade_name, moa_group, phi_days, action, target, dose, dose_unit, unit_confirmed, price_per_unit, option_note)
  select f, (select id from spray_steps st where st.program_id = p and st.step_no = v.s), n, ai, tn, grp, phi, act, tgt, dose, unit, conf, price, opt
  from (values     (1, 'Pre-Season', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Kelp - Root Development', 0.5, 'per_ha', true, 112.5, null),
    (1, 'Pre-Season', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 1, 'Kelp', 'Liquimax DS', null, null, 'BioS', 'Root Flush', 0.5, 'per_ha', true, 112.5, null),
    (2, 'Pre Flower - Clean Up Spray', 2, 'Microbiology', 'Goliath WS', null, null, 'BioS', 'Phytophthora Control & Root Health', 0.25, 'per_ha', false, 0, null),
    (2, 'Pre Flower - Clean Up Spray', 3, 'Acetamaprid & Pyriproxyfen', 'Trivor', null, null, 'C & S', 'Pre Season Clean up Spray', 0.05, 'per_100l', true, 430, null),
    (2, 'Pre Flower - Clean Up Spray', 4, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Flower/Pre-Fruit Set', 0.75, 'per_ha', true, 307, null),
    (2, 'Pre Flower - Clean Up Spray', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 1, 'Azoxystrobin & Difenoconazole', 'Dapper 325SC', null, null, 'S', 'Blossom Blight & Rats Tail', 0.75, 'per_ha', true, 307, null),
    (3, 'Flowering', 2, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, 'OR Copper Spray'),
    (3, 'Flowering', 3, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (3, 'Flowering', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (3, 'Flowering', 5, 'BT, BeaVB, PM, Met', 'LeptiBac WP', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (4, 'Early Fruit Set', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug + Thrips', 0.005, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug + Thrips', 0.002, 'per_100l', true, 1500, null),
    (4, 'Early Fruit Set', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (4, 'Early Fruit Set', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 5, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (4, 'Early Fruit Set', 6, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 2.8, 'per_ha', true, 265, null),
    (4, 'Early Fruit Set', 7, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (4, 'Early Fruit Set', 8, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (5, 'Early Maturity', 1, 'Acetamaprid & Novaluron', 'Cormoran', '4A/15', 84, 'C&S', 'Stinkbug,Thrips, MNB & FCM', 0.075, 'per_100l', true, 550, null),
    (5, 'Early Maturity', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (5, 'Early Maturity', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C & S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (5, 'Early Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (5, 'Early Maturity', 5, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (5, 'Early Maturity', 6, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (5, 'Early Maturity', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (5, 'Early Maturity', 8, 'Potassium Phoshate', 'Mariphos/Hygrophos', null, null, 'C & S', 'Phytophthora', 12, 'per_ha', false, 0, null),
    (5, 'Early Maturity', 9, 'BT, BeaVB, PM, Met', 'Leptibac WS', null, null, 'BioP', 'Biological - Soil Application', 1, 'per_ha', true, 675, null),
    (5, 'Early Maturity', 10, 'Trissolcus', 'Greenshield', null, null, 'BioP', 'Biological - Stink Bug application', 1, 'per_ha', true, 275, null),
    (6, 'Fruit Development', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug,Thrips, MNB', 0.075, 'per_100l', true, 230, null),
    (6, 'Fruit Development', 2, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (6, 'Fruit Development', 3, 'Methoxyfenozide', 'Marksman/Chimera', '18', 14, 'C&S', 'MNB, FCM', 0.06, 'per_100l', true, 275, null),
    (6, 'Fruit Development', 4, 'Thiamethoxam', 'Thiatox 250 WDG', '4A', 93, 'S', 'Stinkbug (+ Thrips)', 1.9, 'per_ha', true, 265, null),
    (6, 'Fruit Development', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (6, 'Fruit Development', 6, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (6, 'Fruit Development', 7, null, 'Adhere Extra', null, null, 'Adj', 'Sticker', 0.02, 'per_100l', true, 375, null),
    (7, 'Fruit Development', 1, 'Clothianidin', 'Samurai 20 SC', '4A', 56, 'S', 'Stinkbug,Thrips, MNB, FCM', 0.005, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 2, 'Esfenvalerate', 'Sumi-Alpha', '3C', 56, 'C', 'Stinkbug,Thrips, MNB, FCM', 0.002, 'per_100l', true, 1500, null),
    (7, 'Fruit Development', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (7, 'Fruit Development', 4, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (7, 'Fruit Development', 5, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (7, 'Fruit Development', 6, 'Boscalid & Pyraclostrobin', 'Bostrin/Prevent', 'F 11 & 7', null, 'S', 'Fungus Husk Rot', 0.8, 'per_ha', true, 1065, null),
    (8, 'Fruit Maturity', 1, 'Acephate', 'Acephate', '1B', 35, 'C', 'Stinkbug', 0.075, 'per_100l', true, 230, null),
    (8, 'Fruit Maturity', 2, 'Emamectin Benzoate', 'Emperor 50 WG', null, null, 'S', 'MNB & FCM', 0.036, 'per_100l', true, 450, null),
    (8, 'Fruit Maturity', 3, '3 x Bacillus Thurengensis', 'BT3', null, null, 'BioP', 'MNB & FCM', 0.1, 'per_ha', true, 1250, null),
    (8, 'Fruit Maturity', 4, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null),
    (8, 'Fruit Maturity', 5, 'Copper Hydroxide 538', 'Cu Protect 538', null, null, 'C', 'Fungus Husk Rot', 0.15, 'per_100l', true, 188, null),
    (9, 'Fruit Maturity', 1, 'Bifentrin', 'Ramba/Tempes 100 EC', null, null, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 196, null),
    (9, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Droplet deposition enhancer', 0.05, 'per_100l', true, 21, null),
    (10, 'Fruit Maturity', 1, null, 'Bulldock 125 SC', '3', 14, 'C', 'Late Stinkbug', 0.006, 'per_100l', true, 950, null),
    (10, 'Fruit Maturity', 2, null, 'Bio Buffer 5', null, null, 'Adj', 'Lower spray water pH', 0.05, 'per_100l', true, 21, null)) v(s, g, n, ai, tn, grp, phi, act, tgt, dose, unit, conf, price, opt);
end $$;


-- Fertiliser program (also added by migration 7 on existing databases)
-- Farm Kolenbrander: Agriwiz 2026/27 fertiliser, foliar feeding and orchard tasks (diary, report 17 Feb 2026)
do $$
declare f uuid := '0f360000-0000-4000-8000-00000000f001';
begin
  if not exists (select 1 from farms where id = f) or exists (select 1 from farm_program_items where farm_id = f) then return; end if;
  create temp table _fi(n int, d date, k text, t text, det text, fs text[]) on commit drop;
  insert into _fi values
    (1,'2026-01-26','task','Follow-up pruning','Remove water-shoots and thin re-growth.','{MAC816,A4,A4MID}'),
    (2,'2026-01-26','foliar','Copper EDTA with insecticide','Spray 500 g/ha Copper EDTA chelate with the insecticide when spraying in this period.','{MAC816}'),
    (3,'2026-02-09','foliar','Foliar spray on late summer flush','Mix into 100 L water: 150 ml Kelpak / Eclomax / Kel-P-Max; 150 g Solubor; 150 ml Zinc Nitrate.','{MAC816,A4,A4MID}'),
    (4,'2026-03-02','task','Phytophthora: treat trunk wounds','Treat the lower 30–40 cm of trunks with 50% diluted Hygrophos (A4 Middel: Fighter 350) stem paint with Eco blue dye. Paint actively bleeding wounds with: 500 g Mancozeb, 500 g copper oxychloride, 250 ml wood glue, 2 L tree paint / PVA.','{MAC816,A4,A4MID}'),
    (5,'2026-03-16','soil','Soil correction: gypsum','Apply the recommended gypsum (soil amelioration table): Mac-816 1.336 t/ha, Mac-A4 1.327 t/ha, Mac-A4 Middel 0.868 t/ha. Agriwiz plans it in March (A4 Middel) and June (816, A4).','{MAC816,A4,A4MID}'),
    (6,'2026-03-23','task','Test nuts for maturity','Test nuts weekly for maturity.','{MAC816,A4,A4MID}'),
    (7,'2026-04-13','task','Strip harvest','Strip harvest nuts when ready.','{MAC816,A4,A4MID}'),
    (8,'2026-04-20','foliar','Foliar spray MKP 1%','Foliar spray MKP at 1% (1 kg per 100 L water).','{A4MID}'),
    (9,'2026-04-27','fertiliser','Post-harvest fertiliser','LAN, Supers, potassium sulphate and Solubor. Prune after harvest when it cools off (not before early May).','{MAC816,A4,A4MID}'),
    (10,'2026-05-11','foliar','Foliar spray KNO3 1%','Potassium nitrate at 1% (1 kg per 100 L) when harvesting is finished. Trees not under moisture stress; below 25°C.','{MAC816,A4,A4MID}'),
    (11,'2026-05-18','task','Complete after-harvest pruning',null,'{MAC816,A4,A4MID}'),
    (12,'2026-05-25','task','Irrigation system evaluation and maintenance',null,'{MAC816,A4,A4MID}'),
    (13,'2026-06-29','fertiliser','Pre-flowering fertiliser','LAN and EcoGRL Ca.','{MAC816,A4,A4MID}'),
    (14,'2026-06-29','foliar','Copper oxychloride on flower panicles','Copper oxychloride 200 g per 100 L water when flower panicles become visible (5 mm). Spray below 25°C. (A4 Middel also CuSO4 3.66 kg/ha in the week of 6 July.)','{MAC816,A4,A4MID}'),
    (15,'2026-07-06','task','Bring in beehives','Introduce beehives when flowers are 20% open.','{MAC816,A4,A4MID}'),
    (16,'2026-07-13','task','Skirting, height control and access pruning','If required.','{MAC816,A4,A4MID}'),
    (17,'2026-07-20','task','Water management critical until end of December',null,'{MAC816,A4,A4MID}'),
    (18,'2026-07-27','foliar','Foliar spray: panicles 50% expanded','Mix into 100 L water: 150 ml zinc nitrate; 150 g Solubor; 150 ml Kelpak / Eclomax / Kel-P-Max. (A4 Middel: K, Zinc and Boron "to Perform" at label rate + 150 ml Kelpak.) Spray below 28°C.','{MAC816,A4,A4MID}'),
    (19,'2026-08-24','foliar','Foliar spray: florets about to open','Mix into 100 L water: 150 ml zinc nitrate; 150 g Solubor; 150 ml Kelpak / Eclomax / Kel-P-Max. (A4 Middel, week of 17 Aug: "Flower Power" at label rate + 150 ml Kelpak.)','{MAC816,A4,A4MID}'),
    (20,'2026-08-31','fertiliser','Flowering / fruit-set fertiliser','LAN, potassium sulphate, Solubor, zinc sulphate and sodium molybdate.','{MAC816,A4,A4MID}'),
    (21,'2026-09-14','foliar','Foliar spray calcium on 2–5 mm nuts','150 ml Kelpak per 100 L and 1% calcium nitrate (or Calcinator at label rate) on 2–5 mm nuts, below 28°C.','{A4MID}'),
    (22,'2026-10-05','fertiliser','Potassium at start of fruit drop','Apply K at the start of physiological fruit drop.','{MAC816,A4,A4MID}'),
    (23,'2026-11-02','fertiliser','Nitrogen','LAN.','{MAC816,A4,A4MID}'),
    (24,'2026-11-09','task','Annual soil, leaf and water analysis',null,'{MAC816,A4,A4MID}'),
    (25,'2026-11-09','task','Phytophthora check','Phosphonate stem painting on trees with Phytophthora symptoms. Treat yellow trees with a soil application of iron chelate.','{A4MID}'),
    (26,'2026-11-16','foliar','Foliar spray with nut-borer spray','Mix into 100 L water: KNO3 400 g; MKP 250 g. Spray with the nut borer applications, below 28°C.','{A4MID}'),
    (27,'2026-11-23','fertiliser','Potassium (nut fill)','Potassium sulphate. Agriwiz: Mac-816 in the week of 23 Nov, Mac-A4 and Mac-A4 Middel in the week of 30 Nov — given once for all blocks.','{MAC816,A4,A4MID}'),
    (28,'2026-11-30','task','Water-shoot control',null,'{MAC816,A4,A4MID}'),
    (29,'2026-12-28','task','Measure canopy radius','Measure the canopy radius of an average tree per block.','{MAC816,A4,A4MID}'),
    (30,'2027-01-11','fertiliser','Summer fertiliser','LAN, Solubor and zinc sulphate. Follow-up pruning: break out most water-shoots.','{MAC816,A4,A4MID}'),
    (31,'2027-01-18','foliar','Foliar spray on late summer flush','Mix into 100 L water: 150 ml Kelpak; 150 g Flobor; 200 ml zinc nitrate. Below 28°C.','{A4MID}');
  create temp table _fp(n int, s int, p text, fc text, kg numeric, g numeric) on commit drop;
  insert into _fp values
    (5,1,'Gypsum','MAC816',1336,null),
    (5,1,'Gypsum','A4',1327,null),
    (5,1,'Gypsum','A4MID',868,null),
    (9,1,'LAN (28% N)','MAC816',36.8,118),
    (9,1,'LAN (28% N)','A4',46.1,148),
    (9,1,'LAN (28% N)','A4MID',43.1,138),
    (9,2,'Supers','MAC816',130,415),
    (9,2,'Supers','A4',93.6,299),
    (9,2,'Supers','A4MID',119,380),
    (9,3,'K2SO4 (42% K)','MAC816',53.3,170),
    (9,3,'K2SO4 (42% K)','A4',47.8,153),
    (9,3,'K2SO4 (42% K)','A4MID',61.8,198),
    (9,4,'Solubor (20% B)','MAC816',2.02,6.46),
    (9,4,'Solubor (20% B)','A4',1.99,6.36),
    (9,4,'Solubor (20% B)','A4MID',1.89,6.04),
    (13,1,'LAN (28% N)','MAC816',55.2,177),
    (13,1,'LAN (28% N)','A4',69.2,221),
    (13,1,'LAN (28% N)','A4MID',64.7,207),
    (13,2,'EcoGRL Ca','MAC816',17.3,55.2),
    (13,2,'EcoGRL Ca','A4',54.5,174),
    (13,2,'EcoGRL Ca','A4MID',65.5,210),
    (20,1,'LAN (28% N)','MAC816',36.8,118),
    (20,1,'LAN (28% N)','A4',46.1,148),
    (20,1,'LAN (28% N)','A4MID',43.1,138),
    (20,2,'K2SO4 (42% K)','MAC816',58.1,186),
    (20,2,'K2SO4 (42% K)','A4',48.3,155),
    (20,2,'K2SO4 (42% K)','A4MID',62.4,200),
    (20,3,'Solubor (20% B)','MAC816',2.02,6.46),
    (20,3,'Solubor (20% B)','A4',1.99,6.36),
    (20,3,'Solubor (20% B)','A4MID',1.89,6.04),
    (20,4,'ZnSO4 (21% Zn)','MAC816',8.02,25.7),
    (20,4,'ZnSO4 (21% Zn)','A4',7.49,24),
    (20,4,'ZnSO4 (21% Zn)','A4MID',6.86,21.9),
    (20,5,'Sodium molybdate (NaMo)','MAC816',0.046,0.147),
    (20,5,'Sodium molybdate (NaMo)','A4',0.103,0.33),
    (20,5,'Sodium molybdate (NaMo)','A4MID',0.091,0.291),
    (22,1,'K2SO4 (42% K)','MAC816',62.6,200),
    (22,1,'K2SO4 (42% K)','A4',54.0,173),
    (22,1,'K2SO4 (42% K)','A4MID',69.9,224),
    (23,1,'LAN (28% N)','MAC816',36.8,118),
    (23,1,'LAN (28% N)','A4',46.1,148),
    (23,1,'LAN (28% N)','A4MID',43.1,138),
    (27,1,'K2SO4 (42% K)','MAC816',107,341),
    (27,1,'K2SO4 (42% K)','A4',95.7,306),
    (27,1,'K2SO4 (42% K)','A4MID',124,396),
    (30,1,'LAN (28% N)','MAC816',18.4,58.8),
    (30,1,'LAN (28% N)','A4',23.1,73.8),
    (30,1,'LAN (28% N)','A4MID',21.6,69),
    (30,2,'Solubor (20% B)','MAC816',2.02,6.46),
    (30,2,'Solubor (20% B)','A4',1.99,6.36),
    (30,2,'Solubor (20% B)','A4MID',1.89,6.04),
    (30,3,'ZnSO4 (21% Zn)','MAC816',8.02,25.7),
    (30,3,'ZnSO4 (21% Zn)','A4',7.49,24),
    (30,3,'ZnSO4 (21% Zn)','A4MID',6.86,21.9);
  insert into farm_program_items(farm_id, item_date, kind, title, details, field_codes, sort_order, source)
  select f, d, k, t, det, fs, n, 'Agriwiz diary 2026/27 (report 17 Feb 2026)' from _fi;
  insert into farm_program_products(farm_id, item_id, sort_order, product, field_code, kg_per_ha, g_per_plant)
  select f, (select id from farm_program_items i where i.farm_id = f and i.sort_order = _fp.n), s, p, fc, kg, g from _fp;
end $$;
