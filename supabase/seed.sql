-- =====================================================================
-- Initial configuration for Farm Kolenbrander.
-- Every value here is editable later in the administrator screens.
-- =====================================================================

insert into farm (id, name, location, crop, year_planted, tree_spacing, irrigation_system)
values (1, 'Farm Kolenbrander', 'Mbombela, Mpumalanga, South Africa', 'Macadamia nuts', 2017, '4 m × 8 m',
        'Micro-sprinklers / misters')
on conflict (id) do nothing;

insert into varieties (code, name) values ('A4', 'A4'), ('816', '816') on conflict do nothing;

-- 12 blocks.  The per-block split below is a PLACEHOLDER that adds up to
-- the confirmed totals (10 ha, 3,120 trees; A4 7 ha / 816 3 ha at
-- 4 m × 8 m = 312 trees/ha).  Replace with the real per-block figures in
-- Settings → Blocks; the app never assumes blocks are equal.
insert into blocks (block_code, name, variety_id, hectares, trees, sort_order, effective_from)
select code, 'Block ' || n, (select id from varieties where code = v), ha, trees, n, '2017-01-01'
from (values
  (1,  'B01', 'A4',  0.875, 273), (2,  'B02', 'A4',  0.875, 273), (3,  'B03', 'A4',  0.875, 273),
  (4,  'B04', 'A4',  0.875, 273), (5,  'B05', 'A4',  0.875, 273), (6,  'B06', 'A4',  0.875, 273),
  (7,  'B07', 'A4',  0.875, 273), (8,  'B08', 'A4',  0.875, 273),
  (9,  'B09', '816', 0.750, 234), (10, 'B10', '816', 0.750, 234), (11, 'B11', '816', 0.750, 234),
  (12, 'B12', '816', 0.750, 234)
) as x(n, code, v, ha, trees)
where not exists (select 1 from blocks);

insert into irrigation_targets (effective_from, litres_per_tree, notes)
values ('2017-01-01', 40, 'Initial daily irrigation target: 40 L/tree (124,800 L for 3,120 trees)')
on conflict do nothing;

-- Primary orchard irrigation meter (m³).  Supply meters (river, borehole,
-- dam transfers) are added separately and never mixed with this meter.
insert into meters (name, kind, installed_on, initial_reading, is_primary, notes)
select 'Main orchard irrigation meter', 'orchard_irrigation', '2017-01-01', 0, true,
       'Main register shows m³; small dials show fractions of a m³'
where not exists (select 1 from meters where kind = 'orchard_irrigation');

insert into rain_gauges (name, location) values ('Main rain gauge', 'Farm yard') on conflict do nothing;

insert into app_settings (key, value, description) values
('alerts', '{
   "enabled": {"missing_report": true, "opening_mismatch": true, "unusual_consumption": true,
               "instruction_incomplete": true, "missing_photo": true, "open_problem": true, "unsynced": true},
   "report_cutoff_hour": 18,
   "opening_tolerance_m3": 0.5,
   "unsynced_hours": 6,
   "email": {"enabled": false, "recipients": [], "min_severity": "red", "quiet_start_hour": 20, "quiet_end_hour": 6}
 }', 'Alert switches and thresholds'),
('rainfall', '{"effective_rainfall_pct": null, "approved_by": null, "approved_on": null,
               "note": "Effective rainfall is not applied until management sets and approves a percentage."}',
 'Effective rainfall configuration (management approval required)'),
('irrigation_defaults', '{"blocks_simultaneous": 2, "minutes_per_block": 30}', 'Defaults for the operator screen')
on conflict (key) do nothing;

-- Provisional historical records recovered from earlier discussions.
-- Loaded ONLY as pending import candidates — they are not part of the
-- permanent record until management has checked them against the original
-- WhatsApp messages and photographs and approved them.
insert into import_batches (id, source_name, notes)
values ('00000000-0000-0000-0000-000000002026', 'Provisional readings from earlier irrigation discussions',
        'Starting list supplied by management. Verify each against the WhatsApp export before approval.')
on conflict do nothing;

insert into import_candidates (batch_id, kind, farm_date, opening_reading, closing_reading, minutes_per_block,
                               blocks_count, confidence, issues, source_ref)
select '00000000-0000-0000-0000-000000002026', 'irrigation', d::date, o, c, m, null, 'unverified',
       array_remove(array[
         'Provisional – verify against original message and photo',
         case when m is null then 'Minutes per block unconfirmed' end,
         case when d is null then 'Date must be confirmed' end,
         'Number of blocks irrigated not stated'], null),
       'Management provisional list (Nov 2026)'
from (values
  ('2026-01-29', 8486, 8619, null), ('2026-01-30', 8619, 8754, null),
  ('2026-09-03', 14800, 15001, 60), ('2026-09-04', 15001, 15142, 40),
  ('2026-09-21', 16176, 16315, null), ('2026-10-06', 16887, 17022, 40),
  ('2026-10-12', 17494, 17608, 40), ('2026-10-13', 17608, 17729, 40),
  ('2026-10-14', 17729, 17840, 40), ('2026-10-22', 19034, 19198, 60),
  ('2026-11-06', 19926, 20056, 45), ('2026-11-19', 20730, 20819, 30),
  (null,         19809, 19926, 40)
) as x(d, o, c, m)
where not exists (select 1 from import_candidates where batch_id = '00000000-0000-0000-0000-000000002026');
