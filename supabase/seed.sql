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
