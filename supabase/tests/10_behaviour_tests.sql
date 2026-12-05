-- =====================================================================
-- FM360 behaviour tests (plain PostgreSQL + Supabase stubs).
-- Farm separation, irrigation calculations & rules, attendance, payroll.
-- =====================================================================
\set ON_ERROR_STOP 1
\o /dev/null
set client_min_messages = warning;

create or replace function pg_temp.expect_error(sql text, fragment text) returns void language plpgsql as $$
begin
  begin execute sql;
  exception when others then
    if position(lower(fragment) in lower(sqlerrm)) = 0 then raise exception 'Expected error containing "%" but got "%"', fragment, sqlerrm; end if;
    return;
  end;
  raise exception 'Expected an error containing "%" but statement succeeded: %', fragment, sql;
end $$;
grant execute on function pg_temp.expect_error(text, text) to authenticated;

insert into auth.users(id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'owner@example.com'), ('b0000000-0000-0000-0000-000000000002', 'levy@example.com'),
  ('c0000000-0000-0000-0000-000000000003', 'stranger@example.com'), ('d0000000-0000-0000-0000-000000000004', 'other@example.com');
update profiles set can_create_farms = true where id = 'd0000000-0000-0000-0000-000000000004';
insert into farm_members(farm_id, user_id, role, can_view_pay) values
  ('0f360000-0000-4000-8000-00000000f001', 'a0000000-0000-0000-0000-000000000001', 'owner', true),
  ('0f360000-0000-4000-8000-00000000f001', 'b0000000-0000-0000-0000-000000000002', 'supervisor', false);

create temp table ids as select '0f360000-0000-4000-8000-00000000f001'::uuid farm,
  (select id from meters where farm_id = '0f360000-0000-4000-8000-00000000f001' and is_primary) meter;
grant select on ids to authenticated;
create temp table other (farm uuid);
grant select, insert on other to authenticated;
set role authenticated;

-- MULTI-FARM: another owner registers a farm; data strictly separated
set request.jwt.claim.sub = 'd0000000-0000-0000-0000-000000000004';
insert into other select create_farm('Other Farm', null, 'Other Owner (Pty) Ltd', 'avocado', 'Tzaneen');
do $$ begin
  assert (select count(*) from farms) = 1, 'other owner sees only their own farm';
  assert (select count(*) from blocks) = 0 and (select count(*) from irrigation_targets) = 0, 'no Kolenbrander data visible';
  assert (select count(*) from app_settings) = 5, 'new farm received default settings';
end $$;
insert into meters(farm_id, name, kind, installed_on, is_primary) select farm, 'Other meter', 'orchard_irrigation', '2026-01-01', true from other;
select pg_temp.expect_error($$insert into meters(farm_id, name, kind, installed_on) values ('0f360000-0000-4000-8000-00000000f001', 'x', 'borehole', '2026-01-01')$$, 'row-level security');
select pg_temp.expect_error($$select submit_session(jsonb_build_object('id', gen_random_uuid(), 'farm_id', '0f360000-0000-4000-8000-00000000f001'))$$, 'not allowed');
select pg_temp.expect_error($$select current_alerts('0f360000-0000-4000-8000-00000000f001')$$, 'only management');
select pg_temp.expect_error($$select submit_session(jsonb_build_object('id', gen_random_uuid(), 'farm_id', (select farm from other), 'farm_date', '2026-11-20',
   'meter_id', (select meter from ids), 'opening_reading', 1))$$, 'foreign key');

-- IRRIGATION: 19 November 2026 reference example captured by Levy
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
do $$ begin assert (select count(*) from farms) = 1 and (select name from farms) = 'Farm Kolenbrander', 'Levy sees Kolenbrander only'; end $$;
select submit_session(jsonb_build_object('id', '11111111-0000-0000-0000-000000000001', 'farm_id', (select farm from ids), 'farm_date', '2026-11-19',
  'meter_id', (select meter from ids), 'started_at', '2026-11-19T06:00:00+02:00', 'opening_reading', 20730, 'opening_photo_path', 'x/open.jpg',
  'blocks', (select jsonb_agg(jsonb_build_object('block_code', block_code, 'planned_minutes', 30)) from blocks)));
select submit_session(jsonb_build_object('id', '11111111-0000-0000-0000-000000000001', 'closing_reading', 20819, 'closing_photo_path', 'x/close.jpg',
  'ended_at', '2026-11-19T09:05:00+02:00',
  'blocks', (select jsonb_agg(jsonb_build_object('block_code', block_code, 'actual_minutes', 30, 'completed', true)) from blocks)));
select submit_daily_report(jsonb_build_object('id', '22222222-0000-0000-0000-000000000001', 'farm_id', (select farm from ids), 'farm_date', '2026-11-19'));
do $$ declare v record; begin
  select * into v from v_daily_irrigation where farm_date = '2026-11-19';
  assert v.litres = 89000 and v.trees = 3120 and v.hectares = 10.24 and v.target_litres = 124800 and v.pct_of_target = 71.31, format('19 Nov %s', row_to_json(v));
  assert round(v.litres / v.trees, 2) = 28.53 and round(v.litres / v.hectares) = 8691 and round(v.litres / (v.hectares * 10000), 2) = 0.87, '19 Nov derived (real block areas: 10.24 ha)';
end $$;
do $$ declare r jsonb; n int; begin
  r := submit_session(jsonb_build_object('id', '11111111-0000-0000-0000-000000000001', 'closing_reading', 99999));
  assert (r->>'duplicate')::boolean and (select closing_reading from irrigation_sessions where id = '11111111-0000-0000-0000-000000000001') = 20819, 'resend no-op';
  delete from irrigation_sessions; get diagnostics n = row_count; assert n = 0, 'supervisor delete blocked';
  update irrigation_sessions set closing_reading = 1; get diagnostics n = row_count; assert n = 0, 'supervisor direct update blocked';
end $$;
select pg_temp.expect_error($$select apply_correction('irrigation_sessions','11111111-0000-0000-0000-000000000001','{"closing_reading":1}','x')$$, 'only management');
select pg_temp.expect_error($$select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000009','farm_id',(select farm from ids),
  'farm_date','2026-11-20','meter_id',(select meter from ids),'started_at','2026-11-20T06:00:00+02:00','opening_reading',20800))$$, 'lower than the previous closing');
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000002','farm_id',(select farm from ids),'farm_date','2026-11-20',
  'meter_id',(select meter from ids),'started_at','2026-11-20T06:00:00+02:00','opening_reading',20819,
  'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'planned_minutes',40)) from blocks where sort_order <= 6)));
select pg_temp.expect_error($$select submit_session('{"id":"11111111-0000-0000-0000-000000000002","closing_reading":20810}')$$, 'check constraint');
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000002','closing_reading',20860,
  'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'actual_minutes',40,'completed',true)) from blocks where sort_order <= 6)));
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000003','farm_id',(select farm from ids),'farm_date','2026-11-20',
  'meter_id',(select meter from ids),'started_at','2026-11-20T15:00:00+02:00','opening_reading',20860,'closing_reading',20900,
  'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'planned_minutes',40,'actual_minutes',40,'completed',true)) from blocks where sort_order > 6)));
do $$ begin assert (select litres from v_daily_irrigation where farm_date = '2026-11-20') = 81000, 'two sessions, no double count'; end $$;
insert into problems(id, farm_id, farm_date, block_code, category, description, reported_by, severity)
values ('55555555-0000-0000-0000-000000000001', (select farm from ids), '2026-11-21', 'B04', 'pipe_leak', 'Leak at valve', 'b0000000-0000-0000-0000-000000000002', 3);

set request.jwt.claim.sub = 'c0000000-0000-0000-0000-000000000003';
do $$ begin assert (select count(*) from irrigation_sessions) = 0 and (select count(*) from farms) = 0, 'stranger sees nothing'; end $$;

set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';
insert into irrigation_targets(farm_id, effective_from, litres_per_tree) select farm, '2026-11-21', 50 from ids;
do $$ begin assert (select pct_of_target from v_daily_irrigation where farm_date = '2026-11-19') = 71.31, 'history unchanged by new target'; end $$;
select pg_temp.expect_error($$select apply_correction('irrigation_sessions','11111111-0000-0000-0000-000000000001','{"closing_reading":20820}','')$$, 'reason is required');
select apply_correction('irrigation_sessions', '11111111-0000-0000-0000-000000000001', '{"closing_reading": 20820}', 'Photo shows 20 820');
do $$ declare a record; begin
  select * into a from audit_log where action = 'CORRECTION' order by id desc limit 1;
  assert (a.old_values->>'closing_reading')::numeric = 20819 and (a.new_values->>'closing_reading')::numeric = 20820
     and a.reason = 'Photo shows 20 820' and a.changed_by = 'a0000000-0000-0000-0000-000000000001', 'correction audited';
end $$;
select apply_correction('irrigation_sessions', '11111111-0000-0000-0000-000000000001', '{"closing_reading": 20819}', 'Reverted test');
select pg_temp.expect_error($$select approve_import_candidate((select id from import_candidates where farm_date = '2026-11-19'))$$, 'overlaps');
select pg_temp.expect_error($$select approve_import_candidate((select id from import_candidates where farm_date is null))$$, 'date must be confirmed');
select approve_import_candidate((select id from import_candidates where farm_date = '2026-11-06'), 'Checked against photo');
do $$ begin assert (select litres from v_daily_irrigation where farm_date = '2026-11-06') = 130000, 'import approved'; end $$;
do $$ declare n int; begin delete from irrigation_sessions; get diagnostics n = row_count; assert n = 0, 'owner delete blocked'; end $$;

-- HR: employees, confidential data, rates
insert into employees(id, farm_id, employee_no, first_name, surname, classification, start_date, user_id) values
  ('e0000000-0000-0000-0000-000000000001', (select farm from ids), 'E001', 'Levy', 'M', 'permanent', '2020-01-01', 'b0000000-0000-0000-0000-000000000002'),
  ('e0000000-0000-0000-0000-000000000002', (select farm from ids), 'E002', 'Worker', 'Two', 'casual', '2026-01-01', null);
insert into employee_confidential(employee_id, farm_id, id_number, bank_account_number) values
  ('e0000000-0000-0000-0000-000000000002', (select farm from ids), '9001015009087', '123456789');
insert into employee_terms(farm_id, employee_id, effective_from, pay_basis, pay_frequency, hourly_rate) values
  ((select farm from ids), 'e0000000-0000-0000-0000-000000000002', '2026-03-01', 'hourly', 'weekly', 32.00);
select pg_temp.expect_error($$insert into employee_terms(farm_id, employee_id, effective_from, pay_basis, pay_frequency, uif_applicable)
  values ((select farm from ids), 'e0000000-0000-0000-0000-000000000001', '2026-03-01', 'monthly', 'monthly', false)$$, 'check constraint');
select pg_temp.expect_error($$insert into payroll_items(farm_id, employee_id, kind, description, amount, item_date)
  values ((select farm from ids), 'e0000000-0000-0000-0000-000000000002', 'deduction', 'Loan', 100, '2026-11-25')$$, 'check constraint');
do $$ begin
  assert (select count(*) from employee_confidential) = 0, 'confidential table not directly readable even by owner';
  assert (select id_number from get_employee_confidential('e0000000-0000-0000-0000-000000000002', 'test')) = '9001015009087', 'RPC returns data';
  assert (select count(*) from data_access_log where subject = 'employee_confidential') = 1, 'access logged';
  assert not exists (select 1 from audit_log where new_values ? 'id_number' or new_values ? 'bank_account_number'), 'audit log never stores ID/bank numbers';
end $$;

-- ATTENDANCE captured by Levy
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
select submit_attendance(jsonb_build_object('action','clock_in','id','a1000000-0000-0000-0000-000000000001','farm_id',(select farm from ids),
  'employee_id','e0000000-0000-0000-0000-000000000002','at','2026-11-25T06:48:00+02:00','photo_path','f/attendance/1.jpg'));
do $$ declare r jsonb; begin
  r := submit_attendance(jsonb_build_object('action','clock_in','id','a1000000-0000-0000-0000-000000000001','farm_id',(select farm from ids),
    'employee_id','e0000000-0000-0000-0000-000000000002','at','2026-11-25T06:48:00+02:00'));
  assert (r->>'duplicate')::boolean, 'offline re-send of clock-in is a no-op';
  assert (select work_date from attendance_sessions where id = 'a1000000-0000-0000-0000-000000000001') = '2026-11-25', 'work date local';
  assert (select clock_in_received_at > clock_in_at from attendance_sessions where id = 'a1000000-0000-0000-0000-000000000001'), 'capture vs server time kept';
end $$;
select pg_temp.expect_error($$select submit_attendance(jsonb_build_object('action','clock_in','id',gen_random_uuid(),'farm_id',(select farm from ids),
  'employee_id','e0000000-0000-0000-0000-000000000002','at','2026-11-25T07:30:00+02:00'))$$, 'already clocked in');
select pg_temp.expect_error($$select submit_attendance(jsonb_build_object('action','clock_out','id','a1000000-0000-0000-0000-000000000001',
  'at','2026-11-25T05:00:00+02:00'))$$, 'after clock-in');
select submit_attendance(jsonb_build_object('action','clock_out','id','a1000000-0000-0000-0000-000000000001','at','2026-11-25T16:48:00+02:00',
  'photo_path','f/attendance/2.jpg','unpaid_break_minutes',60));
do $$ declare n int; begin
  update attendance_sessions set clock_out_at = clock_out_at + interval '2 hours'; get diagnostics n = row_count;
  assert n = 0, 'supervisor cannot silently modify attendance';
  delete from attendance_sessions; get diagnostics n = row_count; assert n = 0, 'supervisor cannot delete attendance';
  assert (select count(*) from employee_terms) = 0, 'supervisor cannot see pay rates';
  assert (select count(*) from payroll_runs) = 0, 'supervisor cannot see payroll';
end $$;
select pg_temp.expect_error($$select get_employee_confidential('e0000000-0000-0000-0000-000000000002')$$, 'do not have access');
select pg_temp.expect_error($$select submit_attendance(jsonb_build_object('action','clock_in','id',gen_random_uuid(),'farm_id',(select farm from ids),
  'employee_id','e0000000-0000-0000-0000-000000000002','at','2026-11-25T10:00:00+02:00'))$$, 'overlaps an existing attendance');
insert into attendance_corrections(farm_id, session_id, employee_id, requested_changes, reason, requested_by)
values ((select farm from ids), 'a1000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000002',
        '{"clock_out_at": "2026-11-25T17:18:00+02:00"}', 'Stayed to fix leak at block 4', 'b0000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select decide_attendance_correction((select id from attendance_corrections limit 1), true)$$, 'only management');
select submit_attendance(jsonb_build_object('action','clock_in','id','a1000000-0000-0000-0000-000000000002','farm_id',(select farm from ids),
  'employee_id','e0000000-0000-0000-0000-000000000001','at','2026-11-26T06:45:00+02:00','photo_path','f/attendance/3.jpg'));

set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';
select decide_attendance_correction((select id from attendance_corrections limit 1), true, 'Confirmed with Levy');
do $$ begin
  assert (select clock_out_at from attendance_sessions where id = 'a1000000-0000-0000-0000-000000000001') = '2026-11-25T17:18:00+02:00', 'approved correction applied';
  assert exists (select 1 from audit_log where table_name = 'attendance_sessions' and action = 'CORRECTION' and reason like 'Stayed to fix leak%'), 'correction audited';
  assert exists (select 1 from current_alerts((select farm from ids), 14) where code = 'missing_clock_out'), 'missing clock-out alert';
  assert exists (select 1 from current_alerts((select farm from ids), 30) where code = 'open_problem'), 'irrigation alerts in combined feed';
end $$;

-- PAYROLL workflow
create temp table run1 as select save_payroll_run(jsonb_build_object('farm_id', (select farm from ids), 'name', 'Week 48', 'frequency', 'weekly',
  'period_start', '2026-11-23', 'period_end', '2026-11-29', 'engine_version', 'test', 'issues_count', 1,
  'lines', jsonb_build_array(jsonb_build_object('employee_id', 'e0000000-0000-0000-0000-000000000002', 'inputs', '{}', 'result', '{}',
     'gross', 1536, 'total_deductions', 15.36, 'net', 1520.64, 'employer_cost', 1551.36, 'issues', jsonb_build_array('Missing clock-out on 26 Nov'))))) id;
select set_payroll_status((select id from run1), 'awaiting_approval');
select pg_temp.expect_error($$select set_payroll_status((select id from run1), 'approved')$$, 'resolve the 1 flagged');
select save_payroll_run(jsonb_build_object('id', (select id from run1), 'farm_id', (select farm from ids), 'engine_version', 'test', 'issues_count', 0,
  'lines', jsonb_build_array(jsonb_build_object('employee_id', 'e0000000-0000-0000-0000-000000000002', 'inputs', '{}', 'result', '{}',
     'gross', 1536, 'total_deductions', 15.36, 'net', 1520.64, 'employer_cost', 1551.36))));
select pg_temp.expect_error($$select set_payroll_status((select id from run1), 'paid')$$, 'cannot move payroll');
select set_payroll_status((select id from run1), 'awaiting_approval');
select set_payroll_status((select id from run1), 'approved');
select pg_temp.expect_error($$update payroll_lines set net = 9999$$, 'locked');
select pg_temp.expect_error($$select save_payroll_run(jsonb_build_object('id', (select id from run1), 'farm_id', (select farm from ids), 'engine_version', 'x'))$$, 'locked');
create temp table run2 as select save_payroll_run(jsonb_build_object('farm_id', (select farm from ids), 'name', 'Duplicate', 'frequency', 'weekly',
  'period_start', '2026-11-27', 'period_end', '2026-12-03', 'engine_version', 'test',
  'lines', jsonb_build_array(jsonb_build_object('employee_id', 'e0000000-0000-0000-0000-000000000002', 'inputs', '{}', 'result', '{}',
     'gross', 100, 'total_deductions', 0, 'net', 100, 'employer_cost', 100)))) id;
select set_payroll_status((select id from run2), 'awaiting_approval');
select pg_temp.expect_error($$select set_payroll_status((select id from run2), 'approved')$$, 'duplicate payment prevented');
select set_payroll_status((select id from run1), 'paid', 'FNB batch 2026-11-27');
select set_payroll_status((select id from run1), 'finalised');
do $$ begin
  assert (select status from payroll_runs where id = (select id from run1)) = 'finalised'
     and (select payment_reference from payroll_runs where id = (select id from run1)) = 'FNB batch 2026-11-27', 'finalised';
end $$;
select pg_temp.expect_error($$update payroll_runs set totals = '{"x":1}' where id = (select id from run1)$$, 'cannot be changed');
reset role;
select pg_temp.expect_error($$delete from payroll_runs$$, 'permanent');
select pg_temp.expect_error($$delete from attendance_sessions$$, 'permanent');

-- WORK LOCATIONS (migration 4)
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';   -- Levy
do $$ begin assert (select count(*) from work_locations) = 4, 'Levy sees the 4 Kolenbrander work locations'; end $$;
insert into task_allocations(id, farm_id, employee_id, work_date, activity_id, location_id, hours, captured_by)
select gen_random_uuid(), '0f360000-0000-4000-8000-00000000f001', 'e0000000-0000-0000-0000-000000000002', '2026-11-25',
       (select id from activities where code = 'domestic'), (select id from work_locations where name = 'Owner''s house'), 3,
       'b0000000-0000-0000-0000-000000000002';
select pg_temp.expect_error($$insert into work_locations(farm_id, name) values ('0f360000-0000-4000-8000-00000000f001', 'Hack')$$, 'row-level security');
set request.jwt.claim.sub = 'd0000000-0000-0000-0000-000000000004';   -- other farm's owner
do $$ begin
  assert (select count(*) from work_locations) = 1 and (select name from work_locations) = 'Main farm', 'new farm got its own default location only';
end $$;
-- cannot point an allocation at another farm's location
select pg_temp.expect_error($$insert into task_allocations(id, farm_id, employee_id, work_date, activity_id, location_id, captured_by)
  values (gen_random_uuid(), (select farm from other), 'e0000000-0000-0000-0000-000000000002', '2026-11-25', 1,
          (select id from work_locations limit 1), 'd0000000-0000-0000-0000-000000000004')$$, 'violates');
reset role;
-- "Other" job with typed description
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
insert into task_allocations(id, farm_id, employee_id, work_date, activity_id, location_id, notes, captured_by)
select gen_random_uuid(), '0f360000-0000-4000-8000-00000000f001', 'e0000000-0000-0000-0000-000000000002', '2026-11-24',
       (select id from activities where code = 'other'), (select id from work_locations where name = 'Farm yard & sheds'),
       'Fixing fence at main gate', 'b0000000-0000-0000-0000-000000000002';
do $$ begin assert exists (select 1 from task_allocations where notes = 'Fixing fence at main gate'), 'other job stored with description'; end $$;
set request.jwt.claim.sub = 'd0000000-0000-0000-0000-000000000004';
do $$ begin assert exists (select 1 from activities where code = 'other'), 'new farms also get the Other job'; end $$;
reset role;

-- IRRIGATION PROGRAM & DAILY DECISION (migration 5)
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';   -- Levy
do $$ begin
  assert (select count(*) from irrigation_program_weeks) = 156, 'Levy can read the 52-week program for 3 fields';
  assert (select litres_excl_rain from irrigation_program_weeks where field_code = 'A4' and week_start = '2026-11-30') = 51.7, 'A4 week of 30 Nov = 51.7 L';
end $$;
insert into auger_checks(id, farm_id, check_date, field_code, depth_0_20, depth_20_40, depth_40_60, recorded_by)
values (gen_random_uuid(), '0f360000-0000-4000-8000-00000000f001', '2026-11-28', 'A4', 'moist', 'moist', 'slightly_moist', 'b0000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$select approve_irrigation_decision(jsonb_build_object('farm_id','0f360000-0000-4000-8000-00000000f001','decision_date','2026-11-28','status','approved'))$$, 'only management');
select pg_temp.expect_error($$insert into irrigation_program_weeks(farm_id, field_code, week_start, minutes_excl_rain, litres_excl_rain) values ('0f360000-0000-4000-8000-00000000f001','A4','2027-02-01',1,1)$$, 'row-level security');
set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';   -- owner approves with one tap
select approve_irrigation_decision(jsonb_build_object('farm_id','0f360000-0000-4000-8000-00000000f001','decision_date','2026-11-28','status','approved',
  'minutes_per_block', 99, 'target_litres_per_tree', 49.6, 'special_notes', 'Mac-816 1h35 · Mac-A4 1h43 · Mac-A4 Middel 1h32', 'final', '{"A4":{"litres":51.7}}', 'proposal', '{}'));
do $$ begin
  assert (select target_litres_per_tree from instructions where valid_from = '2026-11-28' and not cancelled) = 49.6, 'approval creates the instruction with the program target';
  assert (select status from irrigation_decisions where decision_date = '2026-11-28') = 'approved', 'decision stored';
end $$;
-- changing the decision replaces (cancels) the earlier instruction; still one decision per day
select approve_irrigation_decision(jsonb_build_object('farm_id','0f360000-0000-4000-8000-00000000f001','decision_date','2026-11-28','status','skipped','note','Soil wet after rain'));
do $$ begin
  assert (select count(*) from instructions where valid_from = '2026-11-28' and not cancelled) = 1, 'only one active instruction';
  assert (select suspended from instructions where valid_from = '2026-11-28' and not cancelled), 'skip = suspended instruction (grey, not a failure)';
  assert (select count(*) from irrigation_decisions where decision_date = '2026-11-28') = 1, 'one decision per day';
end $$;
reset role;

-- BLOCK LAYOUT & SPRAY PROGRAM (migration 6)
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';   -- Levy
do $$ begin
  assert (select sum(trees) from blocks where effective_to is null) = 3120, 'trees still add up to 3,120';
  assert (select sum(hectares) from blocks where effective_to is null) = 10.24, 'block areas from the irrigation layout (10.24 ha)';
  assert (select design_flow_lph from blocks where block_code = 'B09' and effective_to is null) = 23362.1, 'design flow per block';
  assert (select string_agg(block_code, ',' order by block_code) from blocks where shift_no = 6 and effective_to is null) = 'B10,B11,B12', 'shift 6 = blocks 10, 11, 12';
  assert (select string_agg(block_code, ',' order by block_code) from blocks b join varieties v on v.id = b.variety_id where v.code = '816' and b.effective_to is null) = 'B01,B02,B03,B06,B07', '816 = blocks 1, 2, 3, 6, 7 (owner)';
  assert (select string_agg(block_code, ',' order by block_code) from blocks where field_code = 'MAC816' and effective_to is null) = 'B01,B02,B03,B06,B07', '816 blocks follow the Mac-816 program';
  assert (select count(*) from spray_steps) = 10, 'spray program: 10 growth-stage sprays';
  assert (select count(*) from spray_step_products) = 52, 'spray program: 52 product lines';
  assert (select phi_days from spray_step_products where trade_name = 'Bulldock 125 SC') = 14, 'withholding period read from the trade name';
  assert (select dose_unit from spray_step_products where trade_name = 'Samurai 20 SC' limit 1) = 'per_100l', 'Samurai dosed per 100 L water';
end $$;
insert into spray_applications(id, farm_id, step_id, applied_on, block_codes, hectares, water_litres, products, recorded_by)
values (gen_random_uuid(), '0f360000-0000-4000-8000-00000000f001', (select id from spray_steps where step_no = 5), '2026-11-28', '{B01,B02}', 2.06, 4120,
        '[{"trade_name":"Cormoran","quantity":3.09,"unit":"L","phi_days":84}]', 'b0000000-0000-0000-0000-000000000002');
update spray_step_products set dose = 1;
do $$ begin assert not exists (select 1 from spray_step_products where dose = 1 and trade_name = 'Samurai 20 SC'), 'Levy cannot change the spray program'; end $$;
reset role;

-- FERTILISER PROGRAM (migration 7)
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';   -- Levy
do $$ begin
  assert (select count(*) from farm_program_items) = 31, '31 program items (fertiliser, foliar, tasks)';
  assert (select count(*) from farm_program_items where kind = 'fertiliser') = 7, '7 fertiliser applications';
  assert (select round(avg(kg_per_ha), 1) from farm_program_products p join farm_program_items i on i.id = p.item_id
          where i.item_date = '2026-11-23' and p.product like 'K2SO4%') = 108.9, 'late-Nov potassium: average of the 3 fields = 108.9 kg/ha';
end $$;
insert into farm_program_done(id, farm_id, item_id, done_on, products, recorded_by)
values (gen_random_uuid(), '0f360000-0000-4000-8000-00000000f001', (select id from farm_program_items where item_date = '2026-11-23' and kind = 'fertiliser'), '2026-11-28',
        '[{"product":"K2SO4 (42% K)","kg":1100}]', 'b0000000-0000-0000-0000-000000000002');
update farm_program_products set kg_per_ha = 0;
do $$ begin assert not exists (select 1 from farm_program_products where kg_per_ha = 0), 'Levy cannot change the program'; end $$;
reset role;

-- PHONE NOTIFICATIONS (migration 8)
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';   -- Levy's phone
select save_push_subscription('https://web.push.apple.com/levy', 'BLevyKey', 'levyauth', 'iPhone');
set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';   -- owner's phone
select save_push_subscription('https://web.push.apple.com/owner', 'BOwnerKey', 'ownerauth', 'iPhone');
do $$ begin assert (select count(*) from push_subscriptions) = 1, 'each person sees only their own phones'; end $$;
select pg_temp.expect_error($$select set_push_config('http://x', 'short', 'k')$$, 'Invalid');
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
select pg_temp.expect_error($$select set_push_config('https://fm360.pages.dev/api/push', repeat('s', 32), repeat('k', 87))$$, 'Only a farm owner');
-- Levy saves a soil check → management is told
insert into auger_checks(id, farm_id, check_date, field_code, depth_0_20, depth_20_40, depth_40_60, recorded_by)
values (gen_random_uuid(), '0f360000-0000-4000-8000-00000000f001', '2026-11-29', 'A4', 'dry', 'moist', 'wet', 'b0000000-0000-0000-0000-000000000002');
reset role;
do $$ declare l push_log; begin
  select * into l from push_log where kind = 'auger' order by id desc limit 1;
  assert l.recipients = 1 and l.body like 'Mac-A4: moist at 20–40 cm, wet at 40–60 cm.%', format('auger push to management %s', row_to_json(l));
  assert l.delivered_via = 'not set up', 'not sent until set up';
end $$;
-- owner sets up delivery, approves → Levy is told (not the owner who approved)
set role authenticated;
set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';
select set_push_config('https://fm360.pages.dev/api/push', repeat('s', 32), repeat('k', 87));
select approve_irrigation_decision(jsonb_build_object('farm_id','0f360000-0000-4000-8000-00000000f001','decision_date','2026-11-29','status','approved',
  'minutes_per_block', 40, 'target_litres_per_tree', 45, 'final', '{"minutes_per_block":40,"litres_per_tree":45}'::jsonb, 'proposal', '{}'::jsonb));
do $$ begin assert (select push_public_key()) = repeat('k', 87), 'phones get the public key'; end $$;
reset role;
do $$ declare l push_log; begin
  select * into l from push_log where kind = 'decision' order by id desc limit 1;
  assert l.title = '✅ Irrigation approved — go ahead' and l.body = 'All blocks 40 min (about 45 L per tree).' and l.recipients = 1, format('decision push %s', row_to_json(l));
  assert l.delivered_via = 'pg_net not available', 'would be sent through pg_net on Supabase';
  assert (select count(*) from private.push_config) = 1;
end $$;
-- morning job: reminds management when today's program is not approved yet (and not when it is)
do $$ declare d date := (now() at time zone 'Africa/Johannesburg')::date; begin
  perform fm360_morning_push();
  if exists (select 1 from irrigation_decisions where decision_date = d) then
    assert not exists (select 1 from push_log where kind = 'morning_approval'), 'no approval reminder once approved';
  else
    assert exists (select 1 from push_log where kind = 'morning_approval' and recipients = 1), 'approval reminder to the owner''s phone';
  end if;
end $$;

-- FACE CHECK (migration 9)
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';   -- Levy
select submit_attendance(jsonb_build_object('action','clock_in','id','99999999-0000-0000-0000-00000000f0ce','farm_id','0f360000-0000-4000-8000-00000000f001',
  'employee_id', (select id from employees where status = 'active' and not exists (select 1 from attendance_sessions s where s.employee_id = employees.id and s.status = 'open') order by employee_no limit 1),
  'at', now() - interval '1 hour', 'photo_path', 'x/in.jpg', 'face_check', 'not_matched'));
select submit_attendance(jsonb_build_object('action','clock_out','id','99999999-0000-0000-0000-00000000f0ce','at', now() - interval '5 minutes', 'photo_path', 'x/out.jpg', 'face_check', 'match'));
reset role;
do $$ declare s attendance_sessions; begin
  select * into s from attendance_sessions where id = '99999999-0000-0000-0000-00000000f0ce';
  assert s.clock_in_face_check = 'not_matched' and s.clock_out_face_check = 'match', 'face checks stored';
  assert 'face_not_confirmed' = any(s.flags), 'face not confirmed is flagged for management';
end $$;
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
select pg_temp.expect_error($$select submit_attendance(jsonb_build_object('action','clock_in','id',gen_random_uuid(),'farm_id','0f360000-0000-4000-8000-00000000f001','employee_id',gen_random_uuid(),'at',now(),'face_check','maybe'))$$, 'Invalid face check');
reset role;
