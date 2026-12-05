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
