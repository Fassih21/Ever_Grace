-- Phase 1 for review in Lovable. The app uses existing RLS for the other edits.
begin;

-- A deactivated expense is retained in the expense list and financial reports.
alter table if exists public.expenses
  add column if not exists deactivated_at timestamptz;

-- Keep hard deletes behind the function even if a table has a broad grant.
do $$
begin
  if to_regclass('public.expenses') is not null then
    revoke delete on table public.expenses from public, anon, authenticated;
  end if;
  if to_regclass('public.staff') is not null then
    revoke delete on table public.staff from public, anon, authenticated;
  end if;
end;
$$;

create or replace function public.delete_clinic_record(p_table text, p_id uuid)
returns void
language plpgsql security definer
set search_path = pg_catalog
set row_security = off
as $$
declare
  v_table regclass;
  v_locked_id uuid;
  v_history_table regclass;
  v_history_name text;
  v_has_history boolean;
  v_fk record;
  v_blocked_message text;
begin
  if (public.is_active_user() and public.has_role(auth.uid(), 'owner')) is not true then
    raise exception 'Sirf Owner delete kar sakta hai.' using errcode = '42501';
  end if;

  case p_table
    when 'expenses' then
      v_table := to_regclass('public.expenses');
      v_blocked_message := 'Is expense ke linked records hain. Delete nahi ho sakta. Deactivate karein.';
    when 'staff' then
      v_table := to_regclass('public.staff');
      v_blocked_message := 'Is staff member ki salary, attendance ya linked history hai. Delete nahi ho sakta. Deactivate karein.';
    else
      raise exception 'Is record ko delete nahi kar sakte.' using errcode = '22023';
  end case;

  if v_table is null then
    raise exception 'Ye action database update ke baad available hoga.' using errcode = '42P01';
  end if;

  -- Lock the parent so a concurrent foreign key write cannot attach a record
  -- between the history check and the delete.
  execute format('select id from %s where id = $1 for update', v_table)
    into v_locked_id using p_id;
  if v_locked_id is null then
    raise exception 'Record nahi mila. List refresh karein.' using errcode = 'P0002';
  end if;

  if p_table = 'staff' then
    foreach v_history_name in array array['attendance', 'salaries', 'staff_salary_rates', 'staff_advances']
    loop
      v_history_table := to_regclass(format('public.%I', v_history_name));
      if v_history_table is not null then
        execute format('select exists (select 1 from %s where staff_id = $1)', v_history_table)
          into v_has_history using p_id;
        if v_has_history then
          raise exception '%', v_blocked_message using errcode = '23503';
        end if;
      end if;
    end loop;
  end if;

  -- Include every declared inbound foreign key, even if its delete action
  -- would otherwise update or remove a dependent record.
  for v_fk in
    select fk.conrelid::regclass as child_table,
      string_agg(format('child.%I = parent.%I', ca.attname, pa.attname), ' and ' order by k.ord) as predicate
    from pg_constraint fk
    cross join lateral unnest(fk.conkey, fk.confkey) with ordinality as k(child_num, parent_num, ord)
    join pg_attribute ca on ca.attrelid = fk.conrelid and ca.attnum = k.child_num
    join pg_attribute pa on pa.attrelid = fk.confrelid and pa.attnum = k.parent_num
    where fk.contype = 'f' and fk.confrelid = v_table
    group by fk.oid, fk.conrelid
  loop
    execute format(
      'select exists (select 1 from %s as child join %s as parent on %s where parent.id = $1)',
      v_fk.child_table, v_table, v_fk.predicate
    ) into v_has_history using p_id;
    if v_has_history then
      raise exception '%', v_blocked_message using errcode = '23503';
    end if;
  end loop;

  execute format('delete from %s where id = $1 returning id', v_table)
    into v_locked_id using p_id;
  if v_locked_id is null then
    raise exception 'Record delete nahi hua. List refresh karein.' using errcode = 'P0002';
  end if;
exception when foreign_key_violation then
  raise exception '%', v_blocked_message using errcode = '23503';
end;
$$;

create or replace function public.deactivate_expense(p_expense_id uuid)
returns void
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if (public.is_active_user() and public.has_role(auth.uid(), 'owner')) is not true then
    raise exception 'Sirf Owner expense deactivate kar sakta hai.' using errcode = '42501';
  end if;

  update public.expenses
  set deactivated_at = now()
  where id = p_expense_id and deactivated_at is null;
  if not found and not exists (select 1 from public.expenses where id = p_expense_id) then
    raise exception 'Expense nahi mila. List refresh karein.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.delete_clinic_record(text, uuid) from public, anon, authenticated;
revoke all on function public.deactivate_expense(uuid) from public, anon, authenticated;
grant execute on function public.delete_clinic_record(text, uuid) to authenticated;
grant execute on function public.deactivate_expense(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
