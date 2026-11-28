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
