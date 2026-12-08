-- For review in Lovable. This script changes the staff payroll schema and API.
begin;

alter table public.staff
  add column gender text check (gender in ('female', 'male', 'other')),
  add column age integer check (age >= 0),
  add column designation text;

create table public.staff_salary_rates (
  staff_id uuid not null references public.staff(id),
  effective_month date not null
    check (isfinite(effective_month) and effective_month = date_trunc('month', effective_month::timestamp)::date),
  amount integer not null check (amount >= 0),
  primary key (staff_id, effective_month)
);

create table public.staff_advances (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid not null references public.staff(id),
  amount integer not null check (amount > 0),
  advance_date date not null check (isfinite(advance_date)),
  note text,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
create index staff_advances_date_idx on public.staff_advances (advance_date, staff_id);

alter table public.staff_salary_rates enable row level security;
alter table public.staff_advances enable row level security;
revoke all on public.staff_salary_rates, public.staff_advances from public, anon, authenticated;
grant select on public.staff_salary_rates, public.staff_advances to authenticated;

create policy staff_salary_rates_read on public.staff_salary_rates
  for select to authenticated
  using (public.is_active_user() and (public.has_role(auth.uid(), 'owner') or public.has_role(auth.uid(), 'manager')));
create policy staff_advances_read on public.staff_advances
  for select to authenticated
  using (public.is_active_user() and (public.has_role(auth.uid(), 'owner') or public.has_role(auth.uid(), 'manager')));

-- Updating an existing profile locks its staff row for the rest of the transaction.
-- base_salary remains the original rate, used before the first effective month.
create function public.save_staff_profile(
  p_staff_id uuid,
  p_new boolean,
  p_name text,
  p_gender text,
  p_age integer,
  p_designation text,
  p_active boolean,
  p_salary integer,
  p_effective_month date
) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not (public.is_active_user() and public.has_role(auth.uid(), 'owner')) then
    raise exception 'Only the owner can save staff details or salary rates' using errcode = '42501';
  end if;
  if nullif(btrim(p_name), '') is null then
    raise exception 'Enter a staff name';
  end if;

  if p_new then
    insert into public.staff (id, name, gender, age, designation, active, base_salary)
    values (p_staff_id, btrim(p_name), p_gender, p_age, nullif(btrim(p_designation), ''), p_active, p_salary)
    on conflict (id) do nothing;
    return;
  end if;

  update public.staff
  set name = btrim(p_name), gender = p_gender, age = p_age,
      designation = nullif(btrim(p_designation), ''), active = p_active
  where id = p_staff_id;
  if not found then
    raise exception 'Staff member not found';
  end if;

  if p_salary is null then
    return;
  end if;

  insert into public.staff_salary_rates (staff_id, effective_month, amount)
  values (p_staff_id, p_effective_month, p_salary)
  on conflict (staff_id, effective_month) do update set amount = excluded.amount;

  -- Only refresh pending rows covered by this rate or a later scheduled rate.
  with pending_rates as (
    select s.id, (
      select r.amount
      from public.staff_salary_rates r
      where r.staff_id = s.staff_id and r.effective_month <= s.month
      order by r.effective_month desc
      limit 1
    ) as amount
    from public.salaries s
    where s.staff_id = p_staff_id and s.status = 'pending' and s.month >= p_effective_month
  )
  update public.salaries s
  set base = r.amount, net = greatest(r.amount::bigint - s.deductions - s.advance, 0)::integer
  from pending_rates r
  where s.id = r.id and s.status = 'pending' and s.base is distinct from r.amount;
end;
$$;

create function public.record_staff_advance(
  p_id uuid, p_staff_id uuid, p_amount integer, p_advance_date date, p_note text
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_month date := date_trunc('month', p_advance_date::timestamp)::date;
  v_pay public.salaries%rowtype;
  v_note text := nullif(btrim(p_note), '');
  v_total bigint;
begin
  if not (public.is_active_user() and (public.has_role(auth.uid(), 'owner') or public.has_role(auth.uid(), 'manager'))) then
    raise exception 'You cannot record staff advances' using errcode = '42501';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'Enter a positive advance amount';
  end if;
  if p_advance_date is null or not isfinite(p_advance_date) then
    raise exception 'Enter a valid advance date';
  end if;
  perform 1 from public.staff where id = p_staff_id for no key update;
  if not found then
    raise exception 'Staff member not found';
  end if;

  -- Retrying a previously submitted form must not deduct the advance twice.
  if exists (
    select 1 from public.staff_advances
    where id = p_id and staff_id = p_staff_id and created_by = auth.uid()
      and amount = p_amount and advance_date = p_advance_date and note is not distinct from v_note
  ) then
    return;
  end if;

  select * into v_pay from public.salaries where staff_id = p_staff_id and month = v_month;
  if v_pay.status = 'paid' then
    raise exception 'This month is already paid';
  end if;

  v_total := v_pay.advance;
  if v_pay.id is null then
    select coalesce(sum(amount), 0) into v_total from public.staff_advances
    where staff_id = p_staff_id and advance_date >= v_month
      and advance_date < (v_month + interval '1 month')::date;
  end if;
  if v_total + p_amount > 2147483647 then
    raise exception 'The total advance exceeds the maximum monthly amount';
  end if;

  insert into public.staff_advances (id, staff_id, amount, advance_date, note)
  values (p_id, p_staff_id, p_amount, p_advance_date, v_note);

  -- The aggregate already includes any manual advance saved by the old Staff page.
  update public.salaries
  set advance = (v_total + p_amount)::integer,
      net = greatest(base::bigint - deductions - v_total - p_amount, 0)::integer
  where id = v_pay.id and status = 'pending';
end;
$$;

create function public.create_staff_salary(p_staff_id uuid, p_month date, p_deductions integer)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_base integer;
  v_advance integer;
begin
  if not (public.is_active_user() and (public.has_role(auth.uid(), 'owner') or public.has_role(auth.uid(), 'manager'))) then
    raise exception 'You cannot create staff salary entries' using errcode = '42501';
  end if;
  if p_month is null or not isfinite(p_month) or p_month <> date_trunc('month', p_month::timestamp)::date then
    raise exception 'Enter a valid salary month';
  end if;
  if p_deductions is null or p_deductions < 0 then
    raise exception 'Enter a valid deduction amount';
  end if;
  select base_salary into v_base from public.staff where id = p_staff_id for no key update;
  if not found then
    raise exception 'Staff member not found';
  end if;
  if exists (select 1 from public.salaries where staff_id = p_staff_id and month = p_month) then
    raise exception 'A salary entry already exists for this month';
  end if;

  v_base := coalesce((
    select amount from public.staff_salary_rates
    where staff_id = p_staff_id and effective_month <= p_month
    order by effective_month desc limit 1
  ), v_base);
  select coalesce(sum(amount), 0)::integer into v_advance from public.staff_advances
  where staff_id = p_staff_id and advance_date >= p_month
    and advance_date < (p_month + interval '1 month')::date;

  insert into public.salaries (staff_id, month, base, deductions, advance, net)
  values (p_staff_id, p_month, v_base, p_deductions, v_advance,
          greatest(v_base::bigint - p_deductions - v_advance, 0)::integer);
end;
$$;

create function public.mark_staff_salary_paid(p_staff_id uuid, p_month date)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not (public.is_active_user() and public.has_role(auth.uid(), 'owner')) then
    raise exception 'Only the owner can mark a salary paid' using errcode = '42501';
  end if;
  perform 1 from public.staff where id = p_staff_id for no key update;
  if not found then
    raise exception 'Staff member not found';
  end if;

  update public.salaries
  set status = 'paid', paid_on = (now() at time zone 'Asia/Karachi')::date
  where staff_id = p_staff_id and month = p_month and status = 'pending';
  if not found then
    raise exception 'No pending salary entry for this month';
  end if;
end;
$$;

-- Reads retain their current RLS policies. Salary writes use the functions above
-- so rate changes, advances, and payment use the same lock and skip paid rows.
revoke insert, update, delete on table public.salaries from public, anon, authenticated;
drop policy if exists salaries_insert on public.salaries;
drop policy if exists salaries_update_owner on public.salaries;

revoke all on function public.save_staff_profile(uuid, boolean, text, text, integer, text, boolean, integer, date) from public, anon;
revoke all on function public.record_staff_advance(uuid, uuid, integer, date, text) from public, anon;
revoke all on function public.create_staff_salary(uuid, date, integer) from public, anon;
revoke all on function public.mark_staff_salary_paid(uuid, date) from public, anon;
grant execute on function public.save_staff_profile(uuid, boolean, text, text, integer, text, boolean, integer, date) to authenticated;
grant execute on function public.record_staff_advance(uuid, uuid, integer, date, text) to authenticated;
grant execute on function public.create_staff_salary(uuid, date, integer) to authenticated;
grant execute on function public.mark_staff_salary_paid(uuid, date) to authenticated;

notify pgrst, 'reload schema';
commit;
