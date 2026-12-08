-- Evergrace user permissions. Rollback draft for Lovable review.
-- Requires the private journal from the committed user-permissions migration.
-- Keep the app in maintenance during rollback. Reopen with the previous Worker
-- after PostgREST reloads and the Owner and Manager smoke tests pass.
--
-- The previous policies, view, client grants, profile default and RPC definitions
-- come from the live catalog captured before the forward migration changed them.
-- Rollback preserves clinic records and Auth identities. Staff accounts and Managers
-- missing part of the legacy preset are left inactive. Permission overrides are removed.
-- PostgreSQL keeps the unused staff enum label. Deactivated expense history is retained.
begin;
set local search_path = pg_catalog, pg_temp;
set local standard_conforming_strings = on;

do $$
declare
  v_migration_role name;
begin
  if to_regclass('clinic_permissions_rollback.state') is null
     or to_regclass('clinic_permissions_rollback.restore_sql') is null then
    raise exception 'The pre-migration rollback journal is missing';
  end if;
  select migration_role into v_migration_role from clinic_permissions_rollback.state where id = 1;
  if not found or v_migration_role <> current_user then
    raise exception 'Use the original migration role and its complete rollback journal';
  end if;
  if not exists (select 1 from clinic_permissions_rollback.restore_sql where phase = 22) then
    raise exception 'The rollback journal is incomplete';
  end if;
  -- Replay the saved definition and client grants for the existing walk-in RPC.
  if not exists (
    select 1 from clinic_permissions_rollback.state s
    cross join lateral unnest(s.routine_signatures) saved(signature)
    where s.id = 1 and to_regprocedure(saved.signature) =
      to_regprocedure('public.save_walkin_invoice(text,text,date,jsonb,integer,integer,integer,public.payment_method)')
  ) then
    raise exception 'The rollback journal is missing the original save_walkin_invoice signature';
  end if;
end;
$$;

lock table public.profiles, public.user_roles, public.clinic_user_permissions in access exclusive mode;

do $$
declare
  v_relation text;
  v_relid regclass;
  v_policy record;
  v_restore record;
  v_staff_disabled bigint;
  v_managers_disabled bigint;
begin
  if not exists (
    select 1 from public.user_roles r join public.profiles p on p.id = r.user_id
    where r.role = 'owner' and p.is_active
  ) then
    raise exception 'Rollback requires an active Owner account';
  end if;

  -- Staff cannot use the legacy Worker. Keep their accounts for later provisioning.
  update public.profiles p set is_active = false
  from public.user_roles r
  where r.user_id = p.id and r.role::text = 'staff' and p.is_active;
  get diagnostics v_staff_disabled = row_count;
  delete from public.user_roles where role::text = 'staff';

  -- Legacy Manager policies are role-wide. Keep restricted accounts inactive
  -- so rolling back a removed grant cannot reopen it for a current session.
  update public.profiles p set is_active = false
  from public.user_roles r
  where r.user_id = p.id and r.role = 'manager' and p.is_active
    and exists (
      select 1 from public.clinic_permission_catalog c
      where c.manager_default and not exists (
        select 1 from public.clinic_user_permissions g
        where g.user_id = r.user_id and g.permission = c.permission
      )
    );
  get diagnostics v_managers_disabled = row_count;
  raise notice 'Rollback deactivated % Staff and % restricted Manager accounts', v_staff_disabled, v_managers_disabled;

  for v_relation in
    select unnest(relation_names) from clinic_permissions_rollback.state where id = 1
  loop
    v_relid := to_regclass(format('public.%I', v_relation));
    if v_relid is null then
      raise exception 'Rollback prerequisite missing: public.%', v_relation;
    end if;
    for v_policy in select polname from pg_policy where polrelid = v_relid loop
      execute format('drop policy %I on %s', v_policy.polname, v_relid);
    end loop;
  end loop;

  -- Reset client grants, replace deployed definitions, restore RLS and replay grants.
  for v_restore in select statement from clinic_permissions_rollback.restore_sql order by phase, statement loop
    execute v_restore.statement;
  end loop;
end;
$$;

drop trigger guard_clinic_owner_role on public.user_roles;
drop trigger guard_clinic_owner_profile on public.profiles;

drop view public.clinic_staff_base_salary, public.clinic_treatment_plan_prices;

drop function public.set_clinic_user_access(uuid, public.clinic_role, boolean, text[], bigint),
  public.guard_clinic_owner_access(),
  public.clinic_set_appointment_status(uuid, public.appointment_status, text),
  public.clinic_create_treatment_plan(uuid, uuid, integer, integer),
  public.clinic_dashboard_counts(date, date),
  public.clinic_require_permission(text);

drop table public.clinic_user_permissions, public.clinic_permission_catalog;
drop function public.clinic_has_permission(text), public.clinic_is_owner();

alter table public.user_roles drop constraint user_roles_one_role_per_user;

-- Restore the additional legacy Manager row only for identities that still
-- have the protected Owner role. A role change during the rollout stays in effect.
insert into public.user_roles
select previous_role.*
from clinic_permissions_rollback.state s
cross join lateral jsonb_populate_recordset(null::public.user_roles, s.removed_role_rows) as previous_role
join public.user_roles owner_role on owner_role.user_id = previous_role.user_id and owner_role.role = 'owner'
where s.id = 1 and previous_role.role = 'manager'
on conflict do nothing;

alter table public.profiles drop column access_revision;

do $$
declare
  v_state record;
begin
  select * into strict v_state from clinic_permissions_rollback.state where id = 1;

  if not exists (
    select 1 from unnest(v_state.routine_signatures) s(signature)
    where to_regprocedure(s.signature) = 'public.deactivate_expense(uuid)'::regprocedure
  ) then
    drop function public.deactivate_expense(uuid);
  end if;
  if not exists (
    select 1 from unnest(v_state.routine_signatures) s(signature)
    where to_regprocedure(s.signature) = 'public.delete_clinic_record(text, uuid)'::regprocedure
  ) then
    drop function public.delete_clinic_record(text, uuid);
  end if;

  if not v_state.had_expense_deactivation then
    if exists (select 1 from public.expenses where deactivated_at is not null) then
      raise notice 'Keeping expenses.deactivated_at because it contains clinic history';
    else
      alter table public.expenses drop column deactivated_at;
    end if;
  end if;
end;
$$;

drop table clinic_permissions_rollback.restore_sql, clinic_permissions_rollback.state;
drop schema clinic_permissions_rollback;

notify pgrst, 'reload schema';
commit;
