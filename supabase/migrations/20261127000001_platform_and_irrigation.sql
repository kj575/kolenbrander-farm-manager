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
