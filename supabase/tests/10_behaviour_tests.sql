-- =====================================================================
-- Behaviour tests: calculations, permissions, duplicates, corrections,
-- multiple sessions, historical targets, imports, meter replacement.
-- Run with supabase/tests/run.sh.  Any failed assertion aborts the run.
-- =====================================================================
\set ON_ERROR_STOP 1
\o /dev/null
set client_min_messages = warning;

create or replace function pg_temp.expect_error(sql text, fragment text) returns void language plpgsql as $$
begin
  begin execute sql;
  exception when others then
    if position(lower(fragment) in lower(sqlerrm)) = 0 then
      raise exception 'Expected error containing "%" but got "%"', fragment, sqlerrm;
    end if;
    return;
  end;
  raise exception 'Expected an error containing "%" but statement succeeded: %', fragment, sql;
end $$;
grant execute on function pg_temp.expect_error(text, text) to authenticated;

-- Users -----------------------------------------------------------------
insert into auth.users(id, email) values
  ('a0000000-0000-0000-0000-000000000001', 'owner@example.com'),
  ('b0000000-0000-0000-0000-000000000002', 'levy@example.com'),
  ('c0000000-0000-0000-0000-000000000003', 'stranger@example.com');
do $$ begin
  assert (select role = 'operator' and not active from profiles where id = 'c0000000-0000-0000-0000-000000000003'),
    'new sign-ups must be inactive operators';
end $$;
update profiles set role = 'admin', active = true, full_name = 'Owner' where id = 'a0000000-0000-0000-0000-000000000001';
update profiles set active = true, full_name = 'Levy' where id = 'b0000000-0000-0000-0000-000000000002';

create temp table ids as select (select id from meters where is_primary) meter;
grant select on ids to authenticated;

-- ---------------------------------------------------------------------
-- TEST 1  19 November 2026 reference example, captured by Levy
-- ---------------------------------------------------------------------
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';

select submit_session(jsonb_build_object(
  'id', '11111111-0000-0000-0000-000000000001', 'farm_date', '2026-11-19', 'meter_id', (select meter from ids),
  'started_at', '2026-11-19T06:00:00+02:00', 'opening_reading', 20730, 'opening_photo_path', 'p/open.jpg',
  'blocks_simultaneous', 2,
  'blocks', (select jsonb_agg(jsonb_build_object('block_code', block_code, 'planned_minutes', 30)) from blocks)));

select submit_session(jsonb_build_object(
  'id', '11111111-0000-0000-0000-000000000001', 'closing_reading', 20819, 'closing_photo_path', 'p/close.jpg',
  'ended_at', '2026-11-19T09:05:00+02:00',
  'blocks', (select jsonb_agg(jsonb_build_object('block_code', block_code, 'actual_minutes', 30, 'completed', true)) from blocks)));

select submit_daily_report('{"id":"22222222-0000-0000-0000-000000000001","farm_date":"2026-11-19"}');

do $$ declare v record; begin
  select * into v from v_daily_irrigation where farm_date = '2026-11-19';
  assert v.litres = 89000, 'litres ' || v.litres;
  assert v.trees = 3120, 'trees ' || v.trees;
  assert v.hectares = 10, 'hectares ' || v.hectares;
  assert v.target_litres = 124800, 'target ' || v.target_litres;
  assert v.pct_of_target = 71.31, 'pct ' || v.pct_of_target;
  assert round(v.litres / v.trees, 2) = 28.53, 'L/tree';
  assert v.litres / v.hectares = 8900, 'L/ha';
  assert v.litres / (v.hectares * 10000) = 0.89, 'mm';
end $$;

-- TEST 2  Offline re-send of the same completed session is a harmless no-op
do $$ declare r jsonb; begin
  r := submit_session(jsonb_build_object('id', '11111111-0000-0000-0000-000000000001', 'closing_reading', 99999));
  assert (r->>'duplicate')::boolean, 'resend must be flagged duplicate';
  assert (select closing_reading from irrigation_sessions where id = '11111111-0000-0000-0000-000000000001') = 20819,
    'resend must not change data';
  assert (select count(*) from irrigation_sessions) = 1, 'no duplicate rows';
end $$;

-- TEST 3  Levy cannot delete, edit completed records, approve, or correct
do $$ declare n int; begin
  delete from irrigation_sessions; get diagnostics n = row_count;
  assert n = 0, 'operator delete must affect nothing';
  update irrigation_sessions set closing_reading = 1; get diagnostics n = row_count;
  assert n = 0, 'operator direct update must affect nothing';
  update irrigation_targets set litres_per_tree = 1; get diagnostics n = row_count;
  assert n = 0, 'operator cannot change targets';
end $$;
select pg_temp.expect_error($$select apply_correction('irrigation_sessions','11111111-0000-0000-0000-000000000001','{"closing_reading":1}','x')$$, 'only management');
select pg_temp.expect_error($$select current_alerts()$$, 'only management');
select pg_temp.expect_error($$insert into import_candidates(kind) values ('irrigation')$$, 'row-level security');

-- TEST 4  Opening reading lower than the previous closing is rejected
select pg_temp.expect_error($$select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000009',
  'farm_date','2026-11-20','meter_id',(select meter from ids),'started_at','2026-11-20T06:00:00+02:00','opening_reading',20800))$$,
  'lower than the previous closing');

-- TEST 5  Closing lower than opening is rejected
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000002','farm_date','2026-11-20',
  'meter_id',(select meter from ids),'started_at','2026-11-20T06:00:00+02:00','opening_reading',20819,
  'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'planned_minutes',40)) from blocks where sort_order <= 6)));
select pg_temp.expect_error($$select submit_session('{"id":"11111111-0000-0000-0000-000000000002","closing_reading":20810}')$$, 'check constraint');

-- TEST 6  Two sessions on one day combine without double counting
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000002','closing_reading',20860,
  'ended_at','2026-11-20T08:00:00+02:00',
  'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'actual_minutes',40,'completed',true)) from blocks where sort_order <= 6)));
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000003','farm_date','2026-11-20',
  'meter_id',(select meter from ids),'started_at','2026-11-20T15:00:00+02:00','opening_reading',20860,'closing_reading',20900,
  'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'planned_minutes',40,'actual_minutes',40,'completed',true)) from blocks where sort_order > 6)));
do $$ declare v record; begin
  select * into v from v_daily_irrigation where farm_date = '2026-11-20';
  assert v.sessions = 2 and v.litres = 81000 and v.trees = 3120, format('multi-session %s', row_to_json(v));
end $$;

-- TEST 7  Levy acknowledges an instruction; rainfall; problem report
reset role;
insert into instructions(id, title, valid_from, valid_to, minutes_per_block, blocks_simultaneous, checklist, created_by)
values ('33333333-0000-0000-0000-000000000001', 'Irrigate all 12 blocks', '2026-11-21', '2026-11-21', 30, 2,
        array['Check all misters','Report leaks and blocked misters'], 'a0000000-0000-0000-0000-000000000001');
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
insert into instruction_acks(instruction_id, user_id) values ('33333333-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002');
insert into rainfall(id, farm_date, gauge_id, mm, recorded_by) values ('44444444-0000-0000-0000-000000000001', '2026-11-21', 1, 12.5, 'b0000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($$insert into rainfall(id, farm_date, gauge_id, mm, recorded_by) values ('44444444-0000-0000-0000-000000000002', '2026-11-21', 1, 3, 'b0000000-0000-0000-0000-000000000002')$$, 'duplicate key');
insert into problems(id, farm_date, block_code, category, description, reported_by, severity)
values ('55555555-0000-0000-0000-000000000001', '2026-11-21', 'B04', 'pipe_leak', 'Leak at valve', 'b0000000-0000-0000-0000-000000000002', 3);
select pg_temp.expect_error($$insert into problems(id, farm_date, category, reported_by, status) values ('55555555-0000-0000-0000-000000000002','2026-11-21','other','b0000000-0000-0000-0000-000000000002','resolved')$$, 'row-level security');

-- TEST 8  Inactive / unknown user sees nothing
set request.jwt.claim.sub = 'c0000000-0000-0000-0000-000000000003';
do $$ begin
  assert (select count(*) from irrigation_sessions) = 0, 'inactive user must not read sessions';
  assert (select count(*) from rainfall) = 0, 'inactive user must not read rainfall';
end $$;
select pg_temp.expect_error($$select submit_session('{"id":"11111111-0000-0000-0000-000000000004"}')$$, 'not allowed');

-- ---------------------------------------------------------------------
-- Admin tests
-- ---------------------------------------------------------------------
set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';

-- TEST 9  Changing today's target does not change historical figures
insert into irrigation_targets(effective_from, litres_per_tree) values ('2026-11-21', 50);
do $$ begin
  assert (select pct_of_target from v_daily_irrigation where farm_date = '2026-11-19') = 71.31, 'history changed by new target';
end $$;
-- …and changing a block's tree count (new version) does not change history
update blocks set effective_to = '2026-11-21' where block_code = 'B01' and effective_to is null;
insert into blocks(block_code, name, variety_id, hectares, trees, sort_order, effective_from)
values ('B01', 'Block 1', 1, 0.875, 300, 1, '2026-11-22');
do $$ begin
  assert (select trees from v_daily_irrigation where farm_date = '2026-11-19') = 3120, 'history changed by block edit';
end $$;

-- TEST 10  Corrections require a reason and are audited with old & new values
select pg_temp.expect_error($$select apply_correction('irrigation_sessions','11111111-0000-0000-0000-000000000001','{"closing_reading":20820}','')$$, 'reason is required');
select pg_temp.expect_error($$select apply_correction('irrigation_sessions','11111111-0000-0000-0000-000000000001','{"operator_id":null}','x')$$, 'cannot be corrected');
select apply_correction('irrigation_sessions', '11111111-0000-0000-0000-000000000001', '{"closing_reading": 20820}', 'Photo shows 20 820');
do $$ declare a record; begin
  select * into a from audit_log where action = 'CORRECTION' order by id desc limit 1;
  assert (a.old_values->>'closing_reading')::numeric = 20819 and (a.new_values->>'closing_reading')::numeric = 20820,
    format('audit values %s %s', a.old_values, a.new_values);
  assert a.reason = 'Photo shows 20 820' and a.changed_by = 'a0000000-0000-0000-0000-000000000001', 'audit who/why';
end $$;
select apply_correction('irrigation_sessions', '11111111-0000-0000-0000-000000000001', '{"closing_reading": 20819}', 'Reverted test correction');

-- TEST 11  Nothing can be deleted, even by management
do $$ declare n int; begin
  delete from audit_log; get diagnostics n = row_count; assert n = 0, 'audit log delete must be blocked';
  delete from irrigation_sessions; get diagnostics n = row_count; assert n = 0, 'admin delete must be blocked';
end $$;

reset role;
select pg_temp.expect_error($$delete from irrigation_sessions$$, 'permanent');   -- even the database owner
select pg_temp.expect_error($$update audit_log set reason = 'x'$$, 'append-only');
set role authenticated;
set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';

-- TEST 12  Historical import: overlap/duplicate detection, missing data, approval
select pg_temp.expect_error(
  $$select approve_import_candidate((select id from import_candidates where farm_date = '2026-11-19'))$$, 'overlaps');
select pg_temp.expect_error(
  $$select approve_import_candidate((select id from import_candidates where farm_date is null))$$, 'date must be confirmed');
select approve_import_candidate((select id from import_candidates where farm_date = '2026-11-06'), 'Checked against photo IMG-0412');
do $$ declare v record; begin
  select * into v from v_daily_irrigation where farm_date = '2026-11-06';
  assert v.litres = 130000 and v.trees = 3120, format('import %s', row_to_json(v));
  assert v.has_estimates, 'imported unverified record must be marked as not confirmed';
  assert (select source from irrigation_sessions where farm_date = '2026-11-06') = 'whatsapp_import', 'source kept';
end $$;
select pg_temp.expect_error(
  $$select approve_import_candidate((select id from import_candidates where farm_date = '2026-11-06'))$$, 'already approved');

-- TEST 13  Meter replacement: new meter starts at its own reading
update meters set removed_on = '2026-11-22', is_primary = false where is_primary;
insert into meters(id, name, kind, installed_on, initial_reading, is_primary, replaces_meter_id)
values ('66666666-0000-0000-0000-000000000001', 'Replacement orchard meter', 'orchard_irrigation', '2026-11-23', 0, true,
        (select meter from ids));
reset role;
set role authenticated;
set request.jwt.claim.sub = 'b0000000-0000-0000-0000-000000000002';
select submit_session(jsonb_build_object('id','11111111-0000-0000-0000-000000000010','farm_date','2026-11-23',
  'meter_id','66666666-0000-0000-0000-000000000001','started_at','2026-11-23T06:00:00+02:00','opening_reading',0,
  'closing_reading',95,'blocks',(select jsonb_agg(jsonb_build_object('block_code',block_code,'actual_minutes',30,'completed',true)) from blocks where effective_to is null)));
do $$ begin
  assert (select litres from v_daily_irrigation where farm_date = '2026-11-23') = 95000, 'replacement meter consumption';
  -- new B01 has 300 trees from 22 Nov
  assert (select trees from v_daily_irrigation where farm_date = '2026-11-23') = 3147, 'new block size applies after change';
end $$;

-- TEST 14  Alerts work for management
set request.jwt.claim.sub = 'a0000000-0000-0000-0000-000000000001';
do $$ begin
  assert exists (select 1 from current_alerts(30) where code = 'open_problem' and severity = 'red'), 'leak alert';
  assert exists (select 1 from current_alerts(30) where code = 'unusual_consumption' and farm_date = '2026-11-19'), '71% alert';
  assert exists (select 1 from current_alerts(30) where code = 'opening_mismatch' and farm_date = '2026-11-19'), 'gap 20056 → 20730 alert';
end $$;
reset role;
