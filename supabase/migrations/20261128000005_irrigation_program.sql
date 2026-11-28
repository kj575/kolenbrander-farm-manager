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
