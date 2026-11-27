-- =====================================================================
-- FM360 migration 3: Time & attendance, HR, leave and payroll.
--
-- Principles
--  * Attendance is captured by a supervisor (e.g. Levy) with a live photo;
--    the phone's capture time AND the server receipt time are stored.
--  * Attendance can't be deleted or silently changed: corrections need a
--    reason and management approval, and are audited.
--  * Confidential data (ID, bank, tax, pay rates, payroll) is visible only
--    to users with pay access (can_view_pay), and access is logged.
--  * Payroll arithmetic is done by the deterministic FM360 payroll engine;
--    the database stores inputs + results, enforces the approval workflow,
--    locks approved/finalised runs and prevents duplicate payment.
--  * Statutory rules are effective-dated so later legal changes never
--    alter completed payroll.
-- =====================================================================
create type employment_class as enum ('permanent', 'casual', 'seasonal', 'fixed_term', 'contractor');
create type employee_status as enum ('active', 'suspended', 'terminated');
create type pay_basis as enum ('hourly', 'daily', 'monthly');
create type pay_frequency as enum ('daily', 'weekly', 'fortnightly', 'monthly');
create type attendance_status as enum ('open', 'closed', 'void');
create type exception_type as enum ('absent', 'sick_leave', 'annual_leave', 'family_responsibility', 'unpaid_leave', 'late_arrival',
  'early_departure', 'public_holiday', 'day_off', 'no_work_available', 'other_approved');
create type approval_status as enum ('pending', 'approved', 'rejected');
create type leave_type as enum ('annual', 'sick', 'family_responsibility', 'unpaid', 'maternity', 'parental', 'other');
create type payroll_status as enum ('draft', 'awaiting_verification', 'awaiting_approval', 'approved', 'paid', 'finalised');
create type payroll_item_kind as enum ('bonus', 'allowance', 'reimbursement', 'deduction', 'advance', 'advance_recovery', 'adjustment');

-- ---------------------------------------------------------------------
-- Employee register
-- ---------------------------------------------------------------------
create table employees (
  id                       uuid primary key default gen_random_uuid(),
  farm_id                  uuid not null references farms(id),
  employee_no              text not null,
  first_name               text not null,
  surname                  text not null,
  known_as                 text,
  photo_path               text,                     -- registered profile photo (for manual verification)
  job_title                text,
  classification           employment_class not null default 'permanent',
  status                   employee_status not null default 'active',
  start_date               date not null,
  end_date                 date,
  contact_phone            text,
  emergency_contact_name   text,
  emergency_contact_phone  text,
  scheduled_days           int[] not null default '{1,2,3,4,5}',   -- ISO weekday 1=Mon … 7=Sun
  ordinarily_works_sunday  boolean not null default false,
  normal_hours_per_day     numeric(4,2) not null default 9,
  unpaid_break_minutes     int not null default 60,
  user_id                  uuid references profiles(id),           -- if the employee also logs in (e.g. Levy)
  created_at               timestamptz not null default now(),
  unique (farm_id, employee_no),
  unique (farm_id, id)
);

-- Confidential personal & banking details: pay access only, read via a logged RPC.
create table employee_confidential (
  employee_id          uuid primary key,
  farm_id              uuid not null,
  id_number            text,
  passport_number      text,
  date_of_birth        date,
  tax_number           text,
  uif_number           text,
  bank_name            text,
  bank_account_holder  text,
  bank_account_number  text,
  bank_branch_code     text,
  bank_account_type    text,
  contract_path        text,
  id_document_path     text,
  notes                text,
  updated_at           timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Employment terms & pay, effective-dated (salary/rate increase history)
create table employee_terms (
  id                      uuid primary key default gen_random_uuid(),
  farm_id                 uuid not null,
  employee_id             uuid not null,
  effective_from          date not null,
  pay_basis               pay_basis not null,
  pay_frequency           pay_frequency not null,
  hourly_rate             numeric(10,2),
  daily_rate              numeric(10,2),
  monthly_salary          numeric(12,2),
  ordinary_hours_per_week numeric(5,2) not null default 45,
  annual_leave_days       numeric(5,2) not null default 15,   -- working days per annual leave cycle (BCEA: 21 consecutive days)
  uif_applicable          boolean not null default true,      -- false only for genuinely exempt cases (e.g. < 24 h/month), recorded with reason
  paye_applicable         boolean not null default true,
  exemption_reason        text,
  notes                   text,
  created_by              uuid references profiles(id),
  created_at              timestamptz not null default now(),
  unique (employee_id, effective_from),
  foreign key (farm_id, employee_id) references employees(farm_id, id),
  check ((pay_basis = 'hourly' and hourly_rate is not null) or (pay_basis = 'daily' and daily_rate is not null)
      or (pay_basis = 'monthly' and monthly_salary is not null)),
  check (uif_applicable or exemption_reason is not null)
);

-- Recurring allowances / deductions / once-off items (bonus, advance…)
create table payroll_items (
  id                uuid primary key default gen_random_uuid(),
  farm_id           uuid not null,
  employee_id       uuid not null,
  kind              payroll_item_kind not null,
  description       text not null,
  amount            numeric(12,2) not null check (amount >= 0),
  taxable           boolean not null default true,
  item_date         date not null,                -- included in the run whose period contains this date
  recurring         boolean not null default false,
  recurring_until   date,
  consent_reference text,                         -- written consent / court order for deductions (BCEA s34)
  applied_run_id    uuid,                         -- set when a finalised run used a once-off item
  approved_by       uuid references profiles(id),
  created_by        uuid references profiles(id),
  created_at        timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id),
  check (kind not in ('deduction','advance_recovery') or consent_reference is not null)
);

-- ---------------------------------------------------------------------
-- Statutory rules (global, effective-dated, editable by platform admin)
-- ---------------------------------------------------------------------
create table statutory_rules (
  id              serial primary key,
  country         text not null default 'ZA',
  key             text not null,
  effective_from  date not null,
  value           jsonb not null,
  source          text,
  verified        boolean not null default false,
  notes           text,
  unique (country, key, effective_from)
);
create table public_holidays (
  id        serial primary key,
  country   text not null default 'ZA',
  farm_id   uuid references farms(id),          -- null = national
  holiday   date not null,
  name      text not null,
  unique (country, farm_id, holiday)
);

-- ---------------------------------------------------------------------
-- Attendance (one row per clock-in → clock-out; several per day allowed)
-- ---------------------------------------------------------------------
create table attendance_sessions (
  id                     uuid primary key,             -- generated on the phone (idempotent offline sync)
  farm_id                uuid not null,
  employee_id            uuid not null,
  work_date              date not null,
  clock_in_at            timestamptz not null,         -- time captured on the phone
  clock_in_received_at   timestamptz not null default now(),   -- time the server received it
  clock_in_photo_path    text,
  clock_in_by            uuid references profiles(id),
  clock_in_lat           numeric(9,6),
  clock_in_lng           numeric(9,6),
  clock_out_at           timestamptz,
  clock_out_received_at  timestamptz,
  clock_out_photo_path   text,
  clock_out_by           uuid references profiles(id),
  clock_out_lat          numeric(9,6),
  clock_out_lng          numeric(9,6),
  unpaid_break_minutes   int not null default 0 check (unpaid_break_minutes >= 0),
  paid_break_minutes     int not null default 0 check (paid_break_minutes >= 0),
  comments               text,
  status                 attendance_status not null default 'open',
  source                 record_source not null default 'app',
  device_id              text,
  flags                  text[] not null default '{}',   -- 'missing_photo', 'unusual_time', 'late_sync' …
  created_at             timestamptz not null default now(),
  check (clock_out_at is null or clock_out_at > clock_in_at),
  check (status <> 'closed' or clock_out_at is not null),
  unique (farm_id, id),
  foreign key (farm_id, employee_id) references employees(farm_id, id),
  -- the same employee can never be clocked in twice at the same time
  exclude using gist (employee_id with =, tstzrange(clock_in_at, coalesce(clock_out_at, 'infinity'::timestamptz)) with &&) where (status <> 'void')
);
create unique index attendance_one_open on attendance_sessions(employee_id) where status = 'open';
create index attendance_date on attendance_sessions(farm_id, work_date);

create table attendance_exceptions (
  id             uuid primary key,
  farm_id        uuid not null,
  employee_id    uuid not null,
  work_date      date not null,
  type           exception_type not null,
  minutes        int,                         -- late arrival / early departure
  note           text,
  document_path  text,                        -- e.g. medical certificate
  recorded_by    uuid references profiles(id),
  status         approval_status not null default 'pending',
  decided_by     uuid references profiles(id),
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);
create unique index attendance_exception_once on attendance_exceptions(employee_id, work_date, type) where status <> 'rejected';

create table attendance_corrections (
  id                 uuid primary key default gen_random_uuid(),
  farm_id            uuid not null,
  session_id         uuid,                    -- null = request to ADD a missing session
  employee_id        uuid not null,
  requested_changes  jsonb not null,          -- {clock_in_at, clock_out_at, unpaid_break_minutes, paid_break_minutes, status, work_date}
  reason             text not null check (length(trim(reason)) > 0),
  requested_by       uuid references profiles(id),
  requested_at       timestamptz not null default now(),
  status             approval_status not null default 'pending',
  decided_by         uuid references profiles(id),
  decided_at         timestamptz,
  decision_note      text,
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Activities & labour allocation (cost per activity / block / cultivar)
create table activities (
  id       serial primary key,
  farm_id  uuid not null references farms(id),
  code     text not null,
  name     text not null,
  active   boolean not null default true,
  unique (farm_id, code)
);
create table task_allocations (
  id           uuid primary key,
  farm_id      uuid not null,
  employee_id  uuid not null,
  work_date    date not null,
  activity_id  int not null references activities(id),
  block_code   text,
  hours        numeric(5,2) check (hours is null or hours > 0),   -- null = the rest of the paid day
  notes        text,
  captured_by  uuid references profiles(id),
  void         boolean not null default false,
  created_at   timestamptz not null default now(),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Leave
create table leave_requests (
  id            uuid primary key default gen_random_uuid(),
  farm_id       uuid not null,
  employee_id   uuid not null,
  leave_type    leave_type not null,
  start_date    date not null,
  end_date      date not null,
  days          numeric(5,2) not null check (days > 0),
  reason        text,
  document_path text,
  status        approval_status not null default 'pending',
  requested_by  uuid references profiles(id),
  decided_by    uuid references profiles(id),
  decided_at    timestamptz,
  created_at    timestamptz not null default now(),
  check (end_date >= start_date),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);
create table leave_adjustments (                -- opening balances / corrections
  id           uuid primary key default gen_random_uuid(),
  farm_id      uuid not null,
  employee_id  uuid not null,
  leave_type   leave_type not null,
  days         numeric(6,2) not null,
  as_of        date not null,
  reason       text not null,
  created_by   uuid references profiles(id),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- ---------------------------------------------------------------------
-- Payroll runs, lines (calculated by the FM360 engine), approvals
-- ---------------------------------------------------------------------
create table payroll_runs (
  id                  uuid primary key default gen_random_uuid(),
  farm_id             uuid not null references farms(id),
  name                text not null,
  frequency           pay_frequency not null,
  period_start        date not null,
  period_end          date not null,
  employee_filter     text not null default 'all',
  status              payroll_status not null default 'draft',
  totals              jsonb not null default '{}',
  engine_version      text not null,
  issues_count        int not null default 0,
  notes               text,
  created_by          uuid references profiles(id),
  created_at          timestamptz not null default now(),
  verified_by uuid references profiles(id), verified_at timestamptz,
  approved_by uuid references profiles(id), approved_at timestamptz,
  paid_by     uuid references profiles(id), paid_at     timestamptz,
  payment_reference   text,
  payment_proof_path  text,
  finalised_by uuid references profiles(id), finalised_at timestamptz,
  check (period_end >= period_start),
  unique (farm_id, id)
);
create table payroll_lines (
  id                 uuid primary key default gen_random_uuid(),
  farm_id            uuid not null,
  run_id             uuid not null,
  employee_id        uuid not null,
  inputs             jsonb not null,          -- snapshot: terms, hours, items, statutory rules used
  result             jsonb not null,          -- every calculated amount (see payroll engine)
  gross              numeric(12,2) not null,
  total_deductions   numeric(12,2) not null,
  net                numeric(12,2) not null,
  employer_cost      numeric(12,2) not null,
  issues             text[] not null default '{}',
  bank_reference     text,
  unique (run_id, employee_id),
  foreign key (farm_id, run_id) references payroll_runs(farm_id, id),
  foreign key (farm_id, employee_id) references employees(farm_id, id)
);

-- Access log for confidential employee data (POPIA accountability)
create table data_access_log (
  id           bigserial primary key,
  farm_id      uuid not null,
  user_id      uuid,
  subject      text not null,                -- e.g. 'employee_confidential'
  subject_id   text,
  purpose      text,
  accessed_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Protection: audit + no delete
-- ---------------------------------------------------------------------
select fm360_protect(array['employees','employee_confidential','employee_terms','payroll_items','attendance_sessions',
  'attendance_exceptions','attendance_corrections','task_allocations','leave_requests','leave_adjustments','payroll_runs','statutory_rules']);
select fm360_protect(array['payroll_lines'], true, false);   -- lines are replaced while a run is a draft (see guard)
select fm360_protect(array['data_access_log'], false, true);
create trigger data_access_log_no_update before update on data_access_log for each row execute function forbid_update();
create trigger confidential_touch before update on employee_confidential for each row execute function touch_updated_at();

-- ---------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------
do $$ declare t text; begin
  foreach t in array array['employees','employee_confidential','employee_terms','payroll_items','statutory_rules','public_holidays',
    'attendance_sessions','attendance_exceptions','attendance_corrections','activities','task_allocations','leave_requests',
    'leave_adjustments','payroll_runs','payroll_lines','data_access_log'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Non-confidential HR data: farm members can read; managers write.
create policy employees_read on employees for select to authenticated using (is_farm_member(farm_id));
create policy employees_ins on employees for insert to authenticated with check (is_farm_manager(farm_id));
create policy employees_upd on employees for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy activities_read on activities for select to authenticated using (is_farm_member(farm_id));
create policy activities_write on activities for all to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy attendance_read on attendance_sessions for select to authenticated using (is_farm_capturer(farm_id) or (is_farm_member(farm_id) and can_view_pay(farm_id)));
create policy exceptions_read on attendance_exceptions for select to authenticated using (is_farm_capturer(farm_id));
create policy exceptions_ins on attendance_exceptions for insert to authenticated
  with check (is_farm_capturer(farm_id) and recorded_by = auth.uid() and status = 'pending');
create policy exceptions_upd on attendance_exceptions for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy corrections_read on attendance_corrections for select to authenticated using (is_farm_capturer(farm_id));
create policy corrections_ins on attendance_corrections for insert to authenticated
  with check (is_farm_capturer(farm_id) and requested_by = auth.uid() and status = 'pending');
create policy allocations_read on task_allocations for select to authenticated using (is_farm_member(farm_id));
create policy allocations_ins on task_allocations for insert to authenticated with check (is_farm_capturer(farm_id) and captured_by = auth.uid());
create policy allocations_upd on task_allocations for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy leave_read on leave_requests for select to authenticated using (is_farm_capturer(farm_id));
create policy leave_ins on leave_requests for insert to authenticated with check (is_farm_capturer(farm_id) and requested_by = auth.uid() and status = 'pending');
create policy leave_upd on leave_requests for update to authenticated using (is_farm_manager(farm_id)) with check (is_farm_manager(farm_id));
create policy holidays_read on public_holidays for select to authenticated using (farm_id is null or is_farm_member(farm_id));
create policy holidays_write on public_holidays for insert to authenticated with check ((farm_id is null and is_platform_admin()) or is_farm_manager(farm_id));
create policy statutory_read on statutory_rules for select to authenticated using (true);
create policy statutory_write on statutory_rules for insert to authenticated with check (is_platform_admin());
create policy statutory_upd on statutory_rules for update to authenticated using (is_platform_admin()) with check (is_platform_admin());

-- Confidential: pay access only. (employee_confidential has NO select policy: read via get_employee_confidential(), which logs access.)
create policy confidential_ins on employee_confidential for insert to authenticated with check (can_view_pay(farm_id) and is_farm_manager(farm_id));
create policy confidential_upd on employee_confidential for update to authenticated using (can_view_pay(farm_id) and is_farm_manager(farm_id)) with check (can_view_pay(farm_id));
do $$ declare t text; begin
  foreach t in array array['employee_terms','payroll_items','leave_adjustments','payroll_runs','payroll_lines'] loop
    execute format('create policy %I on %I for select to authenticated using (can_view_pay(farm_id))', t || '_pay_read', t);
    execute format('create policy %I on %I for insert to authenticated with check (can_view_pay(farm_id) and is_farm_manager(farm_id))', t || '_pay_ins', t);
    execute format('create policy %I on %I for update to authenticated using (can_view_pay(farm_id) and is_farm_manager(farm_id)) with check (can_view_pay(farm_id))', t || '_pay_upd', t);
  end loop;
end $$;
create policy access_log_read on data_access_log for select to authenticated using (member_role(farm_id) = 'owner');

create or replace function get_employee_confidential(p_employee uuid, p_purpose text default 'view')
returns setof employee_confidential language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from employees where id = p_employee;
  if not can_view_pay(v_farm) then raise exception 'You do not have access to confidential employee information'; end if;
  insert into data_access_log(farm_id, user_id, subject, subject_id, purpose) values (v_farm, auth.uid(), 'employee_confidential', p_employee::text, p_purpose);
  return query select * from employee_confidential where employee_id = p_employee;
end $$;

-- Bulk read for payroll/bank files (logged once per call)
create or replace function get_farm_bank_details(p_farm uuid, p_purpose text)
returns table(employee_id uuid, bank_name text, bank_account_holder text, bank_account_number text, bank_branch_code text,
              bank_account_type text, tax_number text, uif_number text, id_number text, date_of_birth date)
language plpgsql security definer set search_path = public as $$
begin
  if not (can_view_pay(p_farm) and is_farm_manager(p_farm)) then raise exception 'Not allowed'; end if;
  insert into data_access_log(farm_id, user_id, subject, subject_id, purpose) values (p_farm, auth.uid(), 'bank_details', null, p_purpose);
  return query select c.employee_id, c.bank_name, c.bank_account_holder, c.bank_account_number, c.bank_branch_code, c.bank_account_type,
                      c.tax_number, c.uif_number, c.id_number, c.date_of_birth from employee_confidential c where c.farm_id = p_farm;
end $$;

-- ---------------------------------------------------------------------
-- Attendance capture from the phone (idempotent; works after offline periods)
-- ---------------------------------------------------------------------
create or replace function submit_attendance(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p->>'id')::uuid; v_farm uuid := (p->>'farm_id')::uuid; s attendance_sessions; e employees;
  v_flags text[] := '{}'; cfg jsonb; tz text; v_in timestamptz; v_out timestamptz;
begin
  select * into s from attendance_sessions where id = v_id;
  if s.id is not null then v_farm := s.farm_id; end if;
  if v_farm is null or not is_farm_capturer(v_farm) then raise exception 'Not allowed'; end if;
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
    insert into attendance_sessions(id, farm_id, employee_id, work_date, clock_in_at, clock_in_photo_path, clock_in_by, clock_in_lat, clock_in_lng,
                                    unpaid_break_minutes, device_id, flags)
    values (v_id, v_farm, e.id, (v_in at time zone tz)::date, v_in, p->>'photo_path', auth.uid(), (p->>'lat')::numeric, (p->>'lng')::numeric,
            e.unpaid_break_minutes, p->>'device_id', v_flags);
    return jsonb_build_object('id', v_id, 'duplicate', false);
  elsif p->>'action' = 'clock_out' then
    if s.id is null then raise exception 'Clock-in record not found (sync the clock-in first)'; end if;
    if s.status <> 'open' then return jsonb_build_object('id', v_id, 'duplicate', true); end if;
    v_out := (p->>'at')::timestamptz;
    if v_out > now() + interval '10 minutes' then raise exception 'Clock-out time is in the future'; end if;
    if v_out <= s.clock_in_at then raise exception 'Clock-out must be after clock-in'; end if;
    v_flags := s.flags;
    if p->>'photo_path' is null then v_flags := array_append(array_remove(v_flags, 'missing_photo'), 'missing_photo'); end if;
    if (v_out at time zone tz)::time > coalesce((cfg->>'unusual_clock_out_after')::time, '20:00')
       or v_out - s.clock_in_at > make_interval(hours => coalesce((cfg->>'max_shift_hours')::int, 14)) then
      v_flags := array_append(array_remove(v_flags, 'unusual_time'), 'unusual_time');
    end if;
    update attendance_sessions set clock_out_at = v_out, clock_out_received_at = now(), clock_out_photo_path = p->>'photo_path',
      clock_out_by = auth.uid(), clock_out_lat = (p->>'lat')::numeric, clock_out_lng = (p->>'lng')::numeric,
      unpaid_break_minutes = coalesce((p->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      paid_break_minutes = coalesce((p->>'paid_break_minutes')::int, paid_break_minutes),
      comments = coalesce(p->>'comments', comments), status = 'closed', flags = v_flags
    where id = v_id;
    return jsonb_build_object('id', v_id, 'duplicate', false);
  end if;
  raise exception 'Unknown attendance action';
end $$;

-- Supervisors may not edit attendance rows directly; only these functions or management corrections.
create or replace function attendance_guard() returns trigger language plpgsql as $$
begin
  if current_setting('app.correction_reason', true) is not null and current_setting('app.correction_reason', true) <> '' then return new; end if;
  if tg_op = 'UPDATE' and old.status <> 'open' and not is_service_role() then
    raise exception 'Closed attendance can only be changed through an approved correction';
  end if;
  return new;
end $$;
create trigger attendance_sessions_guard before update on attendance_sessions for each row execute function attendance_guard();

-- Management decides a correction request (or creates & approves one directly)
create or replace function decide_attendance_correction(p_id uuid, p_approve boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare c attendance_corrections; ch jsonb; tz text;
begin
  select * into c from attendance_corrections where id = p_id for update;
  if c.id is null then raise exception 'Correction not found'; end if;
  if not is_farm_manager(c.farm_id) then raise exception 'Only management can approve attendance corrections'; end if;
  if c.status <> 'pending' then raise exception 'Correction already %', c.status; end if;
  update attendance_corrections set status = case when p_approve then 'approved' else 'rejected' end::approval_status,
         decided_by = auth.uid(), decided_at = now(), decision_note = p_note where id = p_id;
  if not p_approve then return; end if;
  ch := c.requested_changes;
  tz := coalesce((select timezone from farms where id = c.farm_id), 'Africa/Johannesburg');
  perform set_config('app.correction_reason', c.reason || coalesce(' — approved: ' || p_note, ''), true);
  if c.session_id is null then
    insert into attendance_sessions(id, farm_id, employee_id, work_date, clock_in_at, clock_out_at, unpaid_break_minutes, paid_break_minutes,
                                    status, source, clock_in_by, comments, flags)
    values (gen_random_uuid(), c.farm_id, c.employee_id, coalesce((ch->>'work_date')::date, ((ch->>'clock_in_at')::timestamptz at time zone tz)::date),
            (ch->>'clock_in_at')::timestamptz, (ch->>'clock_out_at')::timestamptz, coalesce((ch->>'unpaid_break_minutes')::int, 0),
            coalesce((ch->>'paid_break_minutes')::int, 0), case when ch->>'clock_out_at' is null then 'open' else 'closed' end::attendance_status,
            'manual_admin', c.requested_by, 'Added by approved correction: ' || c.reason, '{manual_entry}');
  else
    update attendance_sessions set
      clock_in_at = coalesce((ch->>'clock_in_at')::timestamptz, clock_in_at),
      clock_out_at = case when ch ? 'clock_out_at' then (ch->>'clock_out_at')::timestamptz else clock_out_at end,
      unpaid_break_minutes = coalesce((ch->>'unpaid_break_minutes')::int, unpaid_break_minutes),
      paid_break_minutes = coalesce((ch->>'paid_break_minutes')::int, paid_break_minutes),
      work_date = coalesce((ch->>'work_date')::date, work_date),
      status = coalesce((ch->>'status')::attendance_status,
                 case when (case when ch ? 'clock_out_at' then (ch->>'clock_out_at')::timestamptz else clock_out_at end) is not null
                      and status = 'open' then 'closed'::attendance_status else status end),
      flags = array_append(array_remove(flags, 'corrected'), 'corrected')
    where id = c.session_id and farm_id = c.farm_id;
  end if;
  perform set_config('app.correction_reason', '', true);
end $$;

create or replace function correct_attendance(p_session uuid, p_employee uuid, p_changes jsonb, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_farm uuid; v_id uuid;
begin
  select farm_id into v_farm from employees where id = p_employee;
  if not is_farm_manager(v_farm) then raise exception 'Only management can correct attendance'; end if;
  insert into attendance_corrections(farm_id, session_id, employee_id, requested_changes, reason, requested_by)
  values (v_farm, p_session, p_employee, p_changes, p_reason, auth.uid()) returning id into v_id;
  perform decide_attendance_correction(v_id, true, 'Entered by management');
  return v_id;
end $$;

create or replace function decide_exception(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from attendance_exceptions where id = p_id;
  if not is_farm_manager(v_farm) then raise exception 'Only management can approve'; end if;
  update attendance_exceptions set status = case when p_approve then 'approved' else 'rejected' end::approval_status,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
end $$;

create or replace function decide_leave(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_farm uuid;
begin
  select farm_id into v_farm from leave_requests where id = p_id;
  if not is_farm_manager(v_farm) then raise exception 'Only management can approve leave'; end if;
  update leave_requests set status = case when p_approve then 'approved' else 'rejected' end::approval_status,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- Payroll workflow
-- ---------------------------------------------------------------------
create or replace function payroll_lock_guard() returns trigger language plpgsql as $$
declare st payroll_status;
begin
  select status into st from payroll_runs where id = coalesce(new.run_id, old.run_id);
  if st in ('approved','paid','finalised') and not is_service_role() then
    raise exception 'Payroll run is % and locked. Make an auditable adjustment in the next run instead.', st;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger payroll_lines_lock before insert or update or delete on payroll_lines for each row execute function payroll_lock_guard();

create or replace function payroll_run_guard() returns trigger language plpgsql as $$
begin
  if old.status in ('approved','paid','finalised') and (new.period_start <> old.period_start or new.period_end <> old.period_end
      or new.frequency <> old.frequency or new.totals <> old.totals or new.employee_filter <> old.employee_filter) then
    raise exception 'Approved payroll cannot be changed';
  end if;
  return new;
end $$;
create trigger payroll_runs_guard before update on payroll_runs for each row execute function payroll_run_guard();

-- Save (create or recalculate) a draft run with its lines. Engine output only.
create or replace function save_payroll_run(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_farm uuid := (p->>'farm_id')::uuid; v_id uuid := coalesce((p->>'id')::uuid, gen_random_uuid()); r payroll_runs; l jsonb;
begin
  if not (can_view_pay(v_farm) and is_farm_manager(v_farm)) then raise exception 'Only authorised management can prepare payroll'; end if;
  select * into r from payroll_runs where id = v_id;
  if r.id is not null and r.status not in ('draft','awaiting_verification','awaiting_approval') then raise exception 'Payroll run is % and locked', r.status; end if;
  if r.id is null then
    insert into payroll_runs(id, farm_id, name, frequency, period_start, period_end, employee_filter, totals, engine_version, issues_count, notes, created_by)
    values (v_id, v_farm, p->>'name', (p->>'frequency')::pay_frequency, (p->>'period_start')::date, (p->>'period_end')::date,
            coalesce(p->>'employee_filter','all'), coalesce(p->'totals','{}'), p->>'engine_version', coalesce((p->>'issues_count')::int, 0), p->>'notes', auth.uid());
  else
    update payroll_runs set totals = coalesce(p->'totals','{}'), engine_version = p->>'engine_version', issues_count = coalesce((p->>'issues_count')::int, 0),
           status = 'draft', notes = coalesce(p->>'notes', notes) where id = v_id;
    delete from payroll_lines where run_id = v_id;
  end if;
  for l in select * from jsonb_array_elements(coalesce(p->'lines','[]')) loop
    insert into payroll_lines(farm_id, run_id, employee_id, inputs, result, gross, total_deductions, net, employer_cost, issues, bank_reference)
    values (v_farm, v_id, (l->>'employee_id')::uuid, l->'inputs', l->'result', (l->>'gross')::numeric, (l->>'total_deductions')::numeric,
            (l->>'net')::numeric, (l->>'employer_cost')::numeric, case when jsonb_typeof(l->'issues') = 'array' then array(select jsonb_array_elements_text(l->'issues')) else '{}'::text[] end, l->>'bank_reference');
  end loop;
  return v_id;
end $$;

-- Move a run through: draft → awaiting_verification → awaiting_approval → approved → paid → finalised
create or replace function set_payroll_status(p_run uuid, p_status payroll_status, p_reference text default null, p_proof_path text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r payroll_runs; nxt payroll_status[];
begin
  select * into r from payroll_runs where id = p_run for update;
  if r.id is null then raise exception 'Payroll run not found'; end if;
  if not (can_view_pay(r.farm_id) and is_farm_manager(r.farm_id)) then raise exception 'Only authorised management can change payroll status'; end if;
  nxt := case r.status
    when 'draft' then array['awaiting_verification','awaiting_approval']::payroll_status[]
    when 'awaiting_verification' then array['awaiting_approval','draft']::payroll_status[]
    when 'awaiting_approval' then array['approved','draft']::payroll_status[]
    when 'approved' then array['paid']::payroll_status[]
    when 'paid' then array['finalised']::payroll_status[]
    else array[]::payroll_status[] end;
  if not p_status = any(nxt) then raise exception 'Cannot move payroll from % to %', r.status, p_status; end if;
  if p_status = 'approved' then
    if r.issues_count > 0 then raise exception 'Resolve the % flagged payroll issue(s) before approval (recalculate after fixing)', r.issues_count; end if;
    -- duplicate payment prevention: same employee in another approved/paid/finalised run with an overlapping period
    if exists (select 1 from payroll_lines a join payroll_lines b on a.employee_id = b.employee_id and b.run_id <> a.run_id
                 join payroll_runs o on o.id = b.run_id
                where a.run_id = p_run and o.status in ('approved','paid','finalised')
                  and daterange(o.period_start, o.period_end, '[]') && daterange(r.period_start, r.period_end, '[]')) then
      raise exception 'Duplicate payment prevented: an employee in this run is already in another approved run for an overlapping period';
    end if;
    update payroll_runs set status = p_status, approved_by = auth.uid(), approved_at = now() where id = p_run;
  elsif p_status = 'paid' then
    update payroll_runs set status = p_status, paid_by = auth.uid(), paid_at = now(),
      payment_reference = coalesce(p_reference, payment_reference), payment_proof_path = coalesce(p_proof_path, payment_proof_path) where id = p_run;
  elsif p_status = 'finalised' then
    update payroll_runs set status = p_status, finalised_by = auth.uid(), finalised_at = now() where id = p_run;
    update payroll_items set applied_run_id = p_run
     where farm_id = r.farm_id and not recurring and applied_run_id is null and item_date between r.period_start and r.period_end
       and employee_id in (select employee_id from payroll_lines where run_id = p_run);
  elsif p_status = 'awaiting_verification' then
    update payroll_runs set status = p_status where id = p_run;
  elsif p_status = 'awaiting_approval' then
    update payroll_runs set status = p_status, verified_by = auth.uid(), verified_at = now() where id = p_run;
  else
    update payroll_runs set status = p_status where id = p_run;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Attendance & payroll alerts, combined alert feed
-- ---------------------------------------------------------------------
create or replace function hr_alerts(p_farm uuid, p_days int default 14)
returns table(code text, severity text, farm_date date, message text, ref_id text)
language plpgsql stable security definer set search_path = public as $$
declare today date := farm_today(p_farm); tz text := coalesce((select timezone from farms where id = p_farm), 'Africa/Johannesburg');
  en jsonb := coalesce((select value->'enabled' from app_settings where farm_id = p_farm and key = 'alerts'), '{}');
begin
  if not coalesce((en->>'attendance')::boolean, true) then return; end if;
  return query select 'missing_clock_out', case when a.work_date < today then 'red' else 'orange' end, a.work_date,
         e.first_name || ' ' || e.surname || ' clocked in at ' || to_char(a.clock_in_at at time zone tz, 'HH24:MI') || ' but has no clock-out', a.id::text
    from attendance_sessions a join employees e on e.id = a.employee_id
   where a.farm_id = p_farm and a.status = 'open' and (a.work_date < today or a.clock_in_at < now() - interval '13 hours');
  return query select 'unexplained_absence', 'orange', d::date, e.first_name || ' ' || e.surname || ' was scheduled but has no attendance or approved absence', e.id::text
    from generate_series(today - p_days, today - 1, interval '1 day') d
    join employees e on e.farm_id = p_farm and e.status = 'active' and e.start_date <= d::date and extract(isodow from d)::int = any(e.scheduled_days)
   where not exists (select 1 from attendance_sessions a where a.employee_id = e.id and a.work_date = d::date and a.status <> 'void')
     and not exists (select 1 from attendance_exceptions x where x.employee_id = e.id and x.work_date = d::date and x.status <> 'rejected'
                       and x.type not in ('late_arrival','early_departure'))
     and not exists (select 1 from leave_requests l where l.employee_id = e.id and l.status = 'approved' and d::date between l.start_date and l.end_date)
     and not exists (select 1 from public_holidays h where h.holiday = d::date and (h.farm_id is null or h.farm_id = p_farm));
  return query select 'attendance_flag', 'orange', a.work_date, e.first_name || ' ' || e.surname || ': ' || array_to_string(a.flags, ', '), a.id::text
    from attendance_sessions a join employees e on e.id = a.employee_id
   where a.farm_id = p_farm and a.work_date >= today - p_days and a.status <> 'void'
     and a.flags && array['missing_photo','unusual_time','late_sync'];
  return query select 'pending_correction', 'orange', c.requested_at::date, 'Attendance correction awaiting approval: ' || c.reason, c.id::text
    from attendance_corrections c where c.farm_id = p_farm and c.status = 'pending';
  return query select 'pending_leave', 'grey', l.start_date, 'Leave application awaiting approval (' || l.leave_type || ', ' || l.days || ' days)', l.id::text
    from leave_requests l where l.farm_id = p_farm and l.status = 'pending';
  return query select 'pending_exception', 'grey', x.work_date, 'Absence record awaiting approval (' || replace(x.type::text, '_', ' ') || ')', x.id::text
    from attendance_exceptions x where x.farm_id = p_farm and x.status = 'pending' and x.type not in ('late_arrival','early_departure');
end $$;

create or replace function current_alerts(p_farm uuid, p_days int default 14)
returns table(code text, severity text, farm_date date, message text, ref_id text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not (is_farm_manager(p_farm) or is_service_role()) then raise exception 'Only management can view alerts'; end if;
  return query select * from irrigation_alerts(p_farm, p_days);
  return query select * from hr_alerts(p_farm, p_days);
end $$;

-- ---------------------------------------------------------------------
-- POPIA: purge attendance photos after the farm's retention period
-- (called by the scheduled purge job with the service role)
-- ---------------------------------------------------------------------
create or replace function attendance_photos_due_for_purge(p_farm uuid) returns table(session_id uuid, path text)
language sql stable security definer set search_path = public as $$
  select a.id, p from attendance_sessions a,
       lateral unnest(array[a.clock_in_photo_path, a.clock_out_photo_path]) p
   where a.farm_id = p_farm and p is not null
     and a.work_date < farm_today(p_farm) - coalesce((select (value->>'attendance_photo_retention_days')::int from app_settings
                                                   where farm_id = p_farm and key = 'privacy'), 1095)
$$;
create or replace function mark_attendance_photos_purged(p_farm uuid, p_sessions uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_service_role() then raise exception 'Service role only'; end if;
  perform set_config('app.correction_reason', 'Photo deleted after POPIA retention period', true);
  update attendance_sessions set clock_in_photo_path = null, clock_out_photo_path = null,
         flags = array_append(array_remove(flags, 'photo_purged'), 'photo_purged')
   where farm_id = p_farm and id = any(p_sessions);
  perform set_config('app.correction_reason', '', true);
end $$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
do $$ declare f text; begin
  foreach f in array array['submit_session(jsonb)','submit_daily_report(jsonb)','apply_correction(text,uuid,jsonb,text)',
    'correct_session_block(uuid,text,int,int,boolean,text)','approve_import_candidate(uuid,text)','current_alerts(uuid,int)',
    'create_farm(text,uuid,text,text,text)','submit_attendance(jsonb)','decide_attendance_correction(uuid,boolean,text)',
    'correct_attendance(uuid,uuid,jsonb,text)','decide_exception(uuid,boolean)','decide_leave(uuid,boolean)','save_payroll_run(jsonb)',
    'set_payroll_status(uuid,payroll_status,text,text)','get_employee_confidential(uuid,text)','get_farm_bank_details(uuid,text)'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['seed_farm_defaults(uuid)','irrigation_alerts(uuid,int)','hr_alerts(uuid,int)',
    'attendance_photos_due_for_purge(uuid)','mark_attendance_photos_purged(uuid,uuid[])','fm360_protect(text[],boolean,boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
  end loop;
end $$;
