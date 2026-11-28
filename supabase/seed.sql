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
