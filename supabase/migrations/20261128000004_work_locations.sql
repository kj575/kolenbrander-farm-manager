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
