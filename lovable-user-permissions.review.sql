-- Evergrace user permissions. Draft for Lovable review.
-- Read-only catalog queries are in lovable-user-permissions-review.md.
-- This SQL defines the current Manager preset and cutover order.
-- Reconcile this draft with the live catalog before approving a rollout.
--
-- Deploy order after approval
-- 1. Stage the compatible Worker and rehearse the migration and rollback in staging.
-- 2. Enter maintenance. Apply this SQL in Lovable and wait for the PostgREST schema reload.
-- 3. Promote the staged Worker, smoke-test all three roles, then reopen and reload app tabs.
--
-- If this SQL runs with the old Worker and browser code still in service
-- - Direct appointment status writes, including cancellation, fail.
-- - Dashboard sales, staff rosters and priced treatment-plan queries can fail or show incomplete data.
--   The old treatment-plan form writes a protected price column directly.
-- - The old attendance upsert can fail on the narrowed UPDATE grant.
-- - Add manager leaves the account inactive without grants. The old app displays Staff as Manager.
--
-- Existing and new Managers receive the same preset, including Billing Edit
-- for priced bookings, visit price/discount changes and priced treatment plans.
-- Rollback uses the original catalog definitions saved by this transaction.
begin;
set local search_path = pg_catalog, pg_temp;
set local standard_conforming_strings = on;

-- Protect the account backfill from concurrent role changes and provisioning.
lock table public.profiles, public.user_roles in access exclusive mode;

-- The rollback journal is private to the role running this migration.
create schema clinic_permissions_rollback;
revoke all on schema clinic_permissions_rollback from public, anon, authenticated, service_role;

create table clinic_permissions_rollback.state (
  id integer primary key check (id = 1),
  migration_role name not null,
  relation_names text[] not null,
  routine_signatures text[] not null,
  had_expense_deactivation boolean not null,
  removed_role_rows jsonb not null default '[]'::jsonb
);

create table clinic_permissions_rollback.restore_sql (
  phase integer not null,
  statement text not null
);

revoke all on all tables in schema clinic_permissions_rollback from public, anon, authenticated, service_role;

do $$
declare
  v_relation text;
  v_unreviewed text;
  v_tables constant text[] := array[
    'profiles', 'user_roles', 'services', 'slots', 'patients', 'treatment_plans',
    'appointments', 'payments', 'expenses', 'staff', 'attendance', 'salaries',
    'invoices', 'walkin_invoices', 'visit_invoices', 'staff_salary_rates', 'staff_advances',
    'app_settings'
  ];
  v_relations text[] := v_tables || array['appointment_balance'];
  v_routines constant text[] := array[
    'has_role', 'is_active_user', 'create_clinic_profile', 'book_appointment', 'set_appointment_billing',
    'set_appointment_extras', 'set_appointment_stage', 'receive_appointment_payment',
    'get_or_create_invoice', 'save_walkin_invoice', 'save_visit_invoice', 'update_visit_invoice', 'set_app_settings',
    'save_staff_profile', 'record_staff_advance', 'create_staff_salary', 'mark_staff_salary_paid',
    'delete_clinic_record', 'deactivate_expense'
  ];
  v_signatures text[] := array[]::text[];
  v_client_grantees oid[] := array[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid];
  v_object record;
  v_grant record;
  v_policy record;
  v_columns text;
  v_option_list text;
  v_profile_default text;
  v_expense_column boolean;
begin
  if has_schema_privilege('anon', 'clinic_permissions_rollback', 'USAGE, CREATE')
    or has_schema_privilege('authenticated', 'clinic_permissions_rollback', 'USAGE, CREATE')
    or has_schema_privilege('service_role', 'clinic_permissions_rollback', 'USAGE, CREATE') then
    raise exception 'Review inherited client access to the rollback journal';
  end if;
  if has_schema_privilege('anon', 'public', 'CREATE')
    or has_schema_privilege('authenticated', 'public', 'CREATE') then
    raise exception 'Review client CREATE privileges on the public schema';
  end if;
  foreach v_relation in array v_tables loop
    if not exists (
      select 1 from pg_class
      where oid = to_regclass(format('public.%I', v_relation)) and relkind = 'r'
    ) then
      raise exception 'Review prerequisite missing: table public.%', v_relation;
    end if;
  end loop;
  if to_regclass('public.visit_invoice_note_requests') is not null then
    v_relations := array_append(v_relations, 'visit_invoice_note_requests');
  end if;
  if not exists (
    select 1 from pg_class c
    where c.oid = to_regclass('public.appointment_balance') and c.relkind = 'v'
      and pg_get_userbyid(c.relowner) = current_user
  ) then
    raise exception 'Review the appointment_balance view and run as its original owner';
  end if;
  if not exists (select 1 from pg_roles where rolname = current_user and (rolsuper or rolbypassrls))
    and exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = any(v_tables || array['visit_invoice_note_requests'])
        and (pg_get_userbyid(c.relowner) <> current_user or c.relforcerowsecurity)
    ) then
    raise exception 'Review RLS ownership and the migration role before defining guarded views and RPCs';
  end if;

  if not exists (
    select 1 from public.user_roles r join public.profiles p on p.id = r.user_id
    where r.role = 'owner' and p.is_active
  ) then
    raise exception 'An active Owner must exist before changing clinic access';
  end if;
  if exists (
    select 1 from public.user_roles r left join public.profiles p on p.id = r.user_id
    where r.role::text not in ('owner', 'manager')
       or (r.role = 'owner' and p.is_active is distinct from true)
  ) then
    raise exception 'Review unexpected roles and Owner account states before changing clinic access';
  end if;
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'auth.users'::regclass and tgname = 'auth_user_create_clinic_profile'
      and tgfoid = 'public.create_clinic_profile()'::regprocedure and tgenabled in ('O', 'A')
  ) or not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.payments'::regclass and tgname = 'payment_append_only_guard'
      and tgfoid = 'public.guard_payment_mutation()'::regprocedure and tgenabled in ('O', 'A')
  ) then
    raise exception 'Review the Auth profile trigger and payment ledger guard';
  end if;

  -- Unexpected exposed public relations can offer an alternate path to clinic data.
  select string_agg(c.relname, ', ' order by c.relname) into v_unreviewed
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and c.relname <> all (v_relations)
    and not exists (
      select 1 from pg_depend d where d.classid = 'pg_class'::regclass
        and d.objid = c.oid and d.deptype = 'e'
    )
    and (
      has_any_column_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE')
      or has_any_column_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE')
      or has_table_privilege('anon', c.oid, 'DELETE, TRUNCATE')
      or has_table_privilege('authenticated', c.oid, 'DELETE, TRUNCATE')
    );
  if v_unreviewed is not null then
    raise exception 'Review additional public API relations: %', v_unreviewed;
  end if;

  select string_agg(p.oid::regprocedure::text, ', ' order by p.proname) into v_unreviewed
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind in ('f', 'p')
    and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
    and p.proname <> all (v_routines)
    and (p.proname <> 'ping' or p.pronargs <> 0 or p.proretset)
    and not exists (
      select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
        and d.objid = p.oid and d.deptype = 'e'
    )
    and (has_function_privilege('anon', p.oid, 'EXECUTE')
      or has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  if v_unreviewed is not null then
    raise exception 'Review additional public API routines: %', v_unreviewed;
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (
      (p.proname = 'delete_clinic_record' and p.oid is distinct from to_regprocedure('public.delete_clinic_record(text, uuid)'))
      or (p.proname = 'deactivate_expense' and p.oid is distinct from to_regprocedure('public.deactivate_expense(uuid)'))
      or (p.proname in ('has_role', 'is_active_user', 'create_clinic_profile') and p.oid not in (
        'public.is_active_user()'::regprocedure, 'public.has_role(uuid, public.clinic_role)'::regprocedure,
        'public.create_clinic_profile()'::regprocedure
      ))
    )
  ) then
    raise exception 'Review unexpected overloads of clinic access and record control functions';
  end if;

  -- Save the deployed definitions, policy expressions and client grants before changing them.
  for v_object in
    select c.* from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = any(v_relations)
  loop
    insert into clinic_permissions_rollback.restore_sql values
      (10, format('revoke all on table %s from public, anon, authenticated', v_object.oid::regclass));
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_columns
    from pg_attribute a where a.attrelid = v_object.oid and a.attnum > 0 and not a.attisdropped;
    if v_columns is not null then
      insert into clinic_permissions_rollback.restore_sql values
        (10, format('revoke all (%s) on table %s from public, anon, authenticated', v_columns, v_object.oid::regclass));
    end if;

    if v_object.relkind = 'v' then
      select string_agg(format('%I = %L', option_name, option_value), ', ' order by option_name)
      into v_option_list from pg_options_to_table(v_object.reloptions);
      insert into clinic_permissions_rollback.restore_sql values
        (21, format('alter view %s reset (check_option, security_invoker, security_barrier)', v_object.oid::regclass)),
        (22, format('create or replace view %s%s as %s', v_object.oid::regclass,
          case when v_option_list is null then '' else format(' with (%s)', v_option_list) end,
          pg_get_viewdef(v_object.oid)));
    elsif v_object.relkind = 'r' then
      insert into clinic_permissions_rollback.restore_sql values
        (30, format('alter table %s %s row level security', v_object.oid::regclass,
          case when v_object.relrowsecurity then 'enable' else 'disable' end)),
        (30, format('alter table %s %s row level security', v_object.oid::regclass,
          case when v_object.relforcerowsecurity then 'force' else 'no force' end));
    else
      raise exception 'Review unsupported relation kind for %', v_object.oid::regclass;
    end if;

    for v_policy in select * from pg_policy where polrelid = v_object.oid loop
      insert into clinic_permissions_rollback.restore_sql values (40, format(
        'create policy %I on %s as %s for %s to %s%s%s',
        v_policy.polname, v_object.oid::regclass,
        case when v_policy.polpermissive then 'permissive' else 'restrictive' end,
        case v_policy.polcmd when 'r' then 'select' when 'a' then 'insert' when 'w' then 'update'
          when 'd' then 'delete' when '*' then 'all' end,
        (select string_agg(case when r.role_oid = 0 then 'public' else quote_ident(pg_get_userbyid(r.role_oid)) end,
          ', ' order by r.ord) from unnest(v_policy.polroles) with ordinality r(role_oid, ord)),
        case when v_policy.polqual is null then '' else format(' using (%s)', pg_get_expr(v_policy.polqual, v_object.oid)) end,
        case when v_policy.polwithcheck is null then '' else format(' with check (%s)', pg_get_expr(v_policy.polwithcheck, v_object.oid)) end
      ));
    end loop;

    for v_grant in
      select * from (
        select null::name as column_name, acl.*
        from aclexplode(coalesce(v_object.relacl, acldefault('r', v_object.relowner))) acl
        union all
        select a.attname, acl.* from pg_attribute a cross join lateral aclexplode(a.attacl) acl
        where a.attrelid = v_object.oid and a.attnum > 0 and not a.attisdropped
      ) grants where grants.grantee = any(v_client_grantees)
    loop
      if v_grant.grantor <> v_object.relowner then
        raise exception 'Review client grantors on % before using rollback', v_object.oid::regclass;
      end if;
      insert into clinic_permissions_rollback.restore_sql values (50, format(
        'grant %s%s on table %s to %s%s', v_grant.privilege_type,
        case when v_grant.column_name is null then '' else format(' (%I)', v_grant.column_name) end,
        v_object.oid::regclass,
        case when v_grant.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(v_grant.grantee)) end,
        case when v_grant.is_grantable then ' with grant option' else '' end
      ));
    end loop;
  end loop;

  for v_object in
    select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any(v_routines) and p.prokind = 'f'
  loop
    v_signatures := array_append(v_signatures, v_object.oid::regprocedure::text);
    insert into clinic_permissions_rollback.restore_sql values
      (10, format('revoke all on function %s from public, anon, authenticated', v_object.oid::regprocedure)),
      (20, pg_get_functiondef(v_object.oid));
    for v_grant in
      select * from aclexplode(coalesce(v_object.proacl, acldefault('f', v_object.proowner))) acl
      where acl.grantee = any(v_client_grantees)
    loop
      if v_grant.grantor <> v_object.proowner then
        raise exception 'Review client grantors on % before using rollback', v_object.oid::regprocedure;
      end if;
      insert into clinic_permissions_rollback.restore_sql values (50, format(
        'grant execute on function %s to %s%s', v_object.oid::regprocedure,
        case when v_grant.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(v_grant.grantee)) end,
        case when v_grant.is_grantable then ' with grant option' else '' end
      ));
    end loop;
  end loop;

  select pg_get_expr(d.adbin, d.adrelid) into v_profile_default
  from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where a.attrelid = 'public.profiles'::regclass and a.attname = 'is_active' and not a.attisdropped;
  insert into clinic_permissions_rollback.restore_sql values (30,
    'alter table public.profiles alter column is_active ' ||
    case when v_profile_default is null then 'drop default' else 'set default ' || v_profile_default end);

  select exists (
    select 1 from pg_attribute
    where attrelid = 'public.expenses'::regclass and attname = 'deactivated_at' and not attisdropped
  ) into v_expense_column;
  insert into clinic_permissions_rollback.state (id, migration_role, relation_names, routine_signatures, had_expense_deactivation)
  values (1, current_user, v_relations, v_signatures, v_expense_column);
end;
$$;

-- Within this transaction compare new role labels as text. PostgreSQL permits
-- using a new enum label as a typed value after the transaction commits.
alter type public.clinic_role add value if not exists 'staff';

with ranked as (
  select id, row_number() over (
    partition by user_id
    order by case role::text when 'owner' then 0 when 'manager' then 1 else 2 end, id
  ) as position
  from public.user_roles
), removed as (
  delete from public.user_roles r using ranked
  where r.id = ranked.id and ranked.position > 1
  returning to_jsonb(r) as role_row
)
update clinic_permissions_rollback.state
set removed_role_rows = coalesce((select jsonb_agg(role_row) from removed), '[]'::jsonb)
where id = 1;

alter table public.user_roles add constraint user_roles_one_role_per_user unique (user_id);
alter table public.profiles
  alter column is_active set default false,
  add column access_revision bigint not null default 0;
update public.profiles p set is_active = false
where p.is_active and not exists (select 1 from public.user_roles r where r.user_id = p.id);

create table public.clinic_permission_catalog (
  permission text primary key,
  manager_default boolean not null default false,
  requires_view text references public.clinic_permission_catalog(permission)
);

insert into public.clinic_permission_catalog (permission, manager_default, requires_view) values
  ('dashboard.view', false, null),
  ('appointments.view', true, null),
  ('appointments.create', true, 'appointments.view'),
  ('appointments.edit', true, 'appointments.view'),
  ('appointments.delete', true, 'appointments.view'),
  ('patients.view', true, null),
  ('patients.create', true, 'patients.view'),
  ('patients.edit', true, 'patients.view'),
  ('patients.delete', false, 'patients.view'),
  ('billing.view', true, null),
  ('billing.create', true, 'billing.view'),
  ('billing.edit', true, 'billing.view'),
  ('billing.delete', false, 'billing.view'),
  ('invoices.view', true, null),
  ('invoices.create', true, 'invoices.view'),
  ('invoices.edit', true, 'invoices.view'),
  ('expenses.view', false, null),
  ('expenses.create', true, null),
  ('expenses.edit', false, 'expenses.view'),
  ('expenses.delete', false, 'expenses.view'),
  ('staff.view', true, null),
  ('staff.create', false, 'staff.view'),
  ('staff.edit', false, 'staff.view'),
  ('staff.delete', false, 'staff.view'),
  ('attendance.view', true, 'staff.view'),
  ('attendance.create', true, 'attendance.view'),
  ('attendance.edit', true, 'attendance.view'),
  ('payroll.view', true, 'staff.view'),
  ('payroll.create', true, 'payroll.view'),
  ('payroll.edit', false, 'payroll.view'),
  ('settings.view', false, null),
  ('settings.create', false, 'settings.view'),
  ('settings.edit', false, 'settings.view');

create table public.clinic_user_permissions (
  user_id uuid not null references public.user_roles(user_id) on delete cascade,
  permission text not null references public.clinic_permission_catalog(permission),
  primary key (user_id, permission)
);

insert into public.clinic_user_permissions (user_id, permission)
select r.user_id, c.permission
from public.user_roles r cross join public.clinic_permission_catalog c
where r.role = 'manager' and c.manager_default;

create or replace function public.is_active_user()
returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.profiles p join public.user_roles r on r.user_id = p.id
    where p.id = auth.uid() and p.is_active
  );
$$;

create function public.clinic_is_owner()
returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from public.profiles p join public.user_roles r on r.user_id = p.id
    where p.id = auth.uid() and p.is_active and r.role = 'owner'
  );
$$;

create function public.clinic_has_permission(p_permission text)
returns boolean
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from public.profiles p
    join public.user_roles r on r.user_id = p.id
    join public.clinic_permission_catalog c on c.permission = p_permission
    left join public.clinic_user_permissions g on g.user_id = p.id and g.permission = c.permission
    where p.id = auth.uid() and p.is_active and (r.role = 'owner' or g.user_id is not null)
  );
$$;

create function public.clinic_require_permission(p_permission text)
returns void
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if not public.clinic_has_permission(p_permission) then
    raise exception 'Missing clinic permission: %', p_permission using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.clinic_is_owner(), public.clinic_has_permission(text),
  public.is_active_user(), public.clinic_require_permission(text) from public, anon, authenticated;
grant execute on function public.clinic_is_owner(), public.clinic_has_permission(text),
  public.is_active_user() to authenticated;

create or replace function public.create_clinic_profile()
returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
begin
  insert into public.profiles (id, created_by, full_name, is_active)
  values (new.id, new.id, coalesce(
    nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
    'Clinic user'
  ), false)
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.create_clinic_profile() from public, anon, authenticated;

-- The Worker calls the Auth Admin API to create an identity, then calls this
-- RPC with the Owner's JWT. A failed provisioning leaves an inactive profile.
create function public.set_clinic_user_access(
  p_user_id uuid,
  p_role public.clinic_role,
  p_active boolean,
  p_permissions text[],
  p_expected_revision bigint
) returns bigint
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_revision bigint;
  v_role public.clinic_role;
  v_permissions text[] := p_permissions;
begin
  if not public.clinic_is_owner() then
    raise exception 'Only an active Owner can manage user access' using errcode = '42501';
  end if;
  if p_user_id is null or p_active is null or p_role is null
     or p_role::text not in ('owner', 'manager', 'staff') then
    raise exception 'Choose a user, role and active state' using errcode = '22023';
  end if;

  select p.access_revision into v_revision from public.profiles p
  where p.id = p_user_id for update;
  if not found then
    raise exception 'Clinic user was not found' using errcode = 'P0002';
  end if;
  select r.role into v_role from public.user_roles r where r.user_id = p_user_id;
  if p_user_id = auth.uid() or v_role = 'owner' then
    raise exception 'Owner access is protected' using errcode = '42501';
  end if;
  if p_expected_revision is distinct from v_revision then
    raise exception 'Clinic user access changed. Reload and retry.' using errcode = '40001';
  end if;

  if v_permissions is null then
    v_permissions := array(
      select c.permission from public.clinic_permission_catalog c
      where p_role = 'manager' and c.manager_default
    );
  end if;
  if p_role = 'owner' and (not p_active or cardinality(v_permissions) > 0) then
    raise exception 'Owner access requires an active account and has no editable grants' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_permissions) g(permission)
    left join public.clinic_permission_catalog c on c.permission = g.permission
    where c.permission is null
       or (c.requires_view is not null and not (c.requires_view = any(v_permissions)))
  ) then
    raise exception 'Unknown permission or missing required View permission' using errcode = '22023';
  end if;

  insert into public.user_roles (user_id, role, created_by)
  values (p_user_id, p_role, auth.uid())
  on conflict (user_id) do update set role = excluded.role;

  delete from public.clinic_user_permissions where user_id = p_user_id;
  insert into public.clinic_user_permissions (user_id, permission)
  select distinct p_user_id, permission from unnest(v_permissions) g(permission);

  update public.profiles p set
    is_active = p_active,
    access_revision = v_revision + 1
  where p.id = p_user_id;
  return v_revision + 1;
end;
$$;

revoke all on function public.set_clinic_user_access(uuid, public.clinic_role, boolean, text[], bigint)
  from public, anon, authenticated;
grant execute on function public.set_clinic_user_access(uuid, public.clinic_role, boolean, text[], bigint)
  to authenticated;

create function public.guard_clinic_owner_access()
returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_relid = 'public.user_roles'::regclass then
    if old.role = 'owner' then
      if tg_op = 'DELETE' then
        raise exception 'Owner access is protected' using errcode = '42501';
      end if;
      if new.role is distinct from old.role or new.user_id is distinct from old.user_id then
        raise exception 'Owner access is protected' using errcode = '42501';
      end if;
    end if;
  elsif exists (select 1 from public.user_roles r where r.user_id = old.id and r.role = 'owner') then
    if tg_op = 'DELETE' then
      raise exception 'Owner account is protected' using errcode = '42501';
    end if;
    if new.is_active is distinct from true or new.id is distinct from old.id then
      raise exception 'Owner account is protected' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger guard_clinic_owner_role before update of role, user_id or delete on public.user_roles
  for each row execute function public.guard_clinic_owner_access();
create trigger guard_clinic_owner_profile before update of is_active, id or delete on public.profiles
  for each row execute function public.guard_clinic_owner_access();
revoke all on function public.guard_clinic_owner_access() from public, anon, authenticated;

-- Replace existing policies and both table-level and column-level client grants.
-- PostgreSQL combines permissive policies with OR, so an old policy could bypass a new one.
do $$
declare
  v_name text;
  v_policy record;
  v_columns text;
  v_relation regclass;
  v_relkind "char";
  v_relation_names text[] := (select relation_names from clinic_permissions_rollback.state where id = 1)
    || array['clinic_user_permissions', 'clinic_permission_catalog'];
begin
  foreach v_name in array v_relation_names loop
    v_relation := to_regclass(format('public.%I', v_name));
    select relkind into v_relkind from pg_class where oid = v_relation;
    if v_relkind is distinct from (case when v_name = 'appointment_balance' then 'v' else 'r' end)::"char" then
      raise exception 'Review prerequisite missing or wrong relation kind: public.%', v_name;
    end if;

    execute format('revoke all on table public.%I from public, anon, authenticated', v_name);
    select string_agg(format('%I', attname), ', ' order by attnum) into v_columns
    from pg_attribute where attrelid = v_relation and attnum > 0 and not attisdropped;
    if v_columns is not null then
      execute format('revoke all (%s) on table public.%I from public, anon, authenticated', v_columns, v_name);
    end if;

    if v_relkind = 'r' then
      execute format('alter table public.%I enable row level security', v_name);
      for v_policy in select polname from pg_policy where polrelid = v_relation loop
        execute format('drop policy %I on public.%I', v_policy.polname, v_name);
      end loop;
    end if;
  end loop;
end;
$$;

grant select on public.profiles, public.user_roles, public.clinic_permission_catalog,
  public.clinic_user_permissions to authenticated;
grant update (full_name) on public.profiles to authenticated;

create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.clinic_is_owner()));
create policy profiles_update_name on public.profiles for update to authenticated
  using ((select public.clinic_is_owner()) or (id = (select auth.uid()) and (select public.is_active_user())))
  with check ((select public.clinic_is_owner()) or (id = (select auth.uid()) and (select public.is_active_user())));
create policy roles_read on public.user_roles for select to authenticated
  using ((select public.is_active_user()) and (user_id = (select auth.uid()) or (select public.clinic_is_owner())));
create policy permission_catalog_read on public.clinic_permission_catalog for select to authenticated
  using ((select public.is_active_user()));
create policy assigned_permissions_read on public.clinic_user_permissions for select to authenticated
  using ((select public.is_active_user()) and (user_id = (select auth.uid()) or (select public.clinic_is_owner())));

grant select on public.services, public.slots to authenticated;
grant insert (name, default_price, default_slots, active), update (name, default_price, default_slots, active)
  on public.services to authenticated;
grant insert (label, start_time, end_time, sort_order, active), update (label, start_time, end_time, active)
  on public.slots to authenticated;

create policy services_read on public.services for select to authenticated
  using ((select public.is_active_user()) and (active or (select public.clinic_has_permission('settings.view'))));
create policy slots_read on public.slots for select to authenticated
  using ((select public.is_active_user()) and (active or (select public.clinic_has_permission('settings.view'))));
create policy services_create on public.services for insert to authenticated
  with check ((select public.clinic_has_permission('settings.create')));
create policy slots_create on public.slots for insert to authenticated
  with check ((select public.clinic_has_permission('settings.create')));
create policy services_edit on public.services for update to authenticated
  using ((select public.clinic_has_permission('settings.edit')))
  with check ((select public.clinic_has_permission('settings.edit')));
create policy slots_edit on public.slots for update to authenticated
  using ((select public.clinic_has_permission('settings.edit')))
  with check ((select public.clinic_has_permission('settings.edit')));

-- The live rows reported for app_settings are invoice_hide_discount and
-- pending_show_names, both booleans. The other keys are app defaults until saved.
-- Verify that the deployed set_app_settings RPC can insert a key on its first save.
grant select (key, value) on public.app_settings to authenticated;
create policy shared_settings_read on public.app_settings for select to authenticated
  using ((select public.is_active_user()) and key::text in (
    'clinic_name', 'clinic_address', 'clinic_phone', 'clinic_email', 'invoice_footer',
    'invoice_hide_discount', 'pending_show_names', 'hidden_nav'
  ));

-- Appointment and staff day-to-day reads use explicit column lists. Their
-- financial fields are exposed through the guarded views below.
grant select (id, patient_id, service_id, appt_date, start_slot, slots_count, status, cancel_reason,
    plan_id, stage, extra_service_ids, created_by, created_at, updated_at) on public.appointments to authenticated;
grant select (id, name, gender, age, designation, active, created_by, created_at, updated_at)
  on public.staff to authenticated;
grant select (id, patient_id, service_id, total_sessions, status, created_by, created_at, updated_at)
  on public.treatment_plans to authenticated;
grant select (id, name, phone, gender, created_at, updated_at) on public.patients to authenticated;
grant select on public.payments, public.expenses, public.attendance, public.salaries, public.staff_salary_rates,
  public.staff_advances, public.invoices, public.visit_invoices, public.walkin_invoices to authenticated;

grant insert (name, phone, gender), update (name, phone, gender) on public.patients to authenticated;
grant insert (patient_id, service_id, total_sessions, status), update (status)
  on public.treatment_plans to authenticated;
grant insert (category, amount, method, note, spent_on), update (category, amount, method, note, spent_on)
  on public.expenses to authenticated;
grant insert (staff_id, work_date, status), update (status) on public.attendance to authenticated;
grant update (active) on public.staff to authenticated;
grant update (voided, void_reason) on public.payments to authenticated;

do $$
declare
  v_rule record;
begin
  for v_rule in select * from (values
    ('appointments',       'appointments.view', null,               null),
    ('patients',           'patients.view',     'patients.create',  'patients.edit'),
    ('treatment_plans',    'patients.view',     'patients.create',  'patients.edit'),
    ('payments',           'billing.view',       null,              'billing.delete'),
    ('expenses',           'expenses.view',     'expenses.create',  'expenses.edit'),
    ('staff',              'staff.view',         null,              'staff.edit'),
    ('attendance',         'attendance.view',   'attendance.create','attendance.edit'),
    ('salaries',           'payroll.view',       null,               null),
    ('staff_salary_rates', 'payroll.view',       null,               null),
    ('staff_advances',     'payroll.view',       null,               null),
    ('invoices',           'invoices.view',      null,               null),
    ('visit_invoices',     'invoices.view',      null,               null),
    ('walkin_invoices',    'invoices.view',      null,               null)
  ) as rules(relation_name, view_permission, create_permission, edit_permission) loop
    execute format(
      'create policy clinic_read on public.%I for select to authenticated using ((select public.clinic_has_permission(%L)))',
      v_rule.relation_name, v_rule.view_permission
    );
    if v_rule.create_permission is not null then
      execute format(
        'create policy clinic_create on public.%I for insert to authenticated with check ((select public.clinic_has_permission(%L)))',
        v_rule.relation_name, v_rule.create_permission
      );
    end if;
    if v_rule.edit_permission is not null then
      execute format(
        'create policy clinic_edit on public.%I for update to authenticated using ((select public.clinic_has_permission(%L))) with check ((select public.clinic_has_permission(%L)))',
        v_rule.relation_name, v_rule.edit_permission, v_rule.edit_permission
      );
    end if;
  end loop;
end;
$$;

-- Keep the deployed balance view's shape and its calculation. Its own access
-- predicate controls visibility now that the base amount columns are private.
do $$
declare
  v_balance_query text := regexp_replace(pg_get_viewdef('public.appointment_balance'::regclass), ';[[:space:]]*$', '');
begin
  execute format(
    'create or replace view public.appointment_balance with (security_invoker = false, security_barrier = true) as '
    'select b.* from (%s) b where (select public.clinic_has_permission(''billing.view''))',
    v_balance_query
  );
end;
$$;

create view public.clinic_staff_base_salary with (security_barrier = true) as
select s.id as staff_id, s.base_salary from public.staff s
where (select public.clinic_has_permission('payroll.view'));

create view public.clinic_treatment_plan_prices with (security_barrier = true) as
select p.id as plan_id, p.total_price from public.treatment_plans p
where (select public.clinic_has_permission('patients.view'))
  and (select public.clinic_has_permission('billing.view'));

revoke all on public.clinic_staff_base_salary, public.clinic_treatment_plan_prices
  from public, anon, authenticated;
grant select on public.appointment_balance, public.clinic_staff_base_salary, public.clinic_treatment_plan_prices
  to authenticated;

create function public.clinic_set_appointment_status(
  p_appointment_id uuid,
  p_status public.appointment_status,
  p_reason text default null
) returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_current public.appointment_status;
begin
  if p_status is null then
    raise exception 'Choose an appointment status' using errcode = '22023';
  end if;
  if p_status = 'cancelled' then
    perform public.clinic_require_permission('appointments.delete');
  else
    perform public.clinic_require_permission('appointments.edit');
  end if;

  select status into v_current from public.appointments where id = p_appointment_id for update;
  if not found then
    raise exception 'Appointment was not found' using errcode = 'P0002';
  end if;
  if v_current = 'cancelled' and p_status <> 'cancelled' then
    perform public.clinic_require_permission('appointments.delete');
  end if;

  update public.appointments
  set status = p_status, cancel_reason = case when p_status = 'cancelled' then nullif(btrim(p_reason), '') end
  where id = p_appointment_id;
end;
$$;

create function public.clinic_create_treatment_plan(
  p_patient_id uuid, p_service_id uuid, p_total_sessions integer, p_total_price integer default 0
) returns uuid
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
declare
  v_id uuid;
begin
  perform public.clinic_require_permission('patients.create');
  if p_total_price <> 0 then
    perform public.clinic_require_permission('billing.edit');
  end if;
  insert into public.treatment_plans (patient_id, service_id, total_sessions, total_price)
  values (p_patient_id, p_service_id, p_total_sessions, p_total_price)
  returning id into v_id;
  return v_id;
end;
$$;

create function public.clinic_dashboard_counts(p_from date, p_through date)
returns table (scheduled bigint, completed bigint, cancelled bigint)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.clinic_require_permission('dashboard.view');
  if p_from is null or p_through is null or not isfinite(p_from) or not isfinite(p_through) or p_from > p_through then
    raise exception 'Choose a valid reporting date range' using errcode = '22023';
  end if;
  return query select count(*), count(*) filter (where a.status = 'completed'), count(*) filter (where a.status = 'cancelled')
  from public.appointments a where a.appt_date between p_from and p_through and a.start_slot is not null;
end;
$$;

revoke all on function public.clinic_set_appointment_status(uuid, public.appointment_status, text),
  public.clinic_create_treatment_plan(uuid, uuid, integer, integer), public.clinic_dashboard_counts(date, date)
  from public, anon, authenticated;
grant execute on function public.clinic_set_appointment_status(uuid, public.appointment_status, text),
  public.clinic_create_treatment_plan(uuid, uuid, integer, integer), public.clinic_dashboard_counts(date, date)
  to authenticated;

alter table public.expenses add column if not exists deactivated_at timestamptz;

create or replace function public.deactivate_expense(p_expense_id uuid)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.clinic_require_permission('expenses.edit');
  update public.expenses set deactivated_at = now()
  where id = p_expense_id and deactivated_at is null;
  if not found and not exists (select 1 from public.expenses where id = p_expense_id) then
    raise exception 'Expense was not found' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.delete_clinic_record(p_table text, p_id uuid)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp set row_security = off
as $$
declare
  v_relation regclass;
  v_id uuid;
  v_foreign_key record;
  v_history_name text;
  v_history_column text;
  v_history_tables text[];
  v_has_history boolean;
begin
  case p_table
    when 'expenses' then
      perform public.clinic_require_permission('expenses.delete');
      v_history_tables := array[]::text[];
    when 'staff' then
      perform public.clinic_require_permission('staff.delete');
      v_history_tables := array['attendance', 'salaries', 'staff_salary_rates', 'staff_advances'];
      v_history_column := 'staff_id';
    when 'patients' then
      perform public.clinic_require_permission('patients.delete');
      v_history_tables := array['appointments', 'treatment_plans', 'payments', 'invoices', 'visit_invoices', 'walkin_invoices'];
      v_history_column := 'patient_id';
    else
      raise exception 'This record cannot be deleted' using errcode = '22023';
  end case;
  v_relation := to_regclass(format('public.%I', p_table));

  -- Lock the parent before checking linked records. Declared FKs serialize concurrent inserts.
  execute format('select id from %s where id = $1 for update', v_relation) into v_id using p_id;
  if v_id is null then
    raise exception 'Clinic record was not found' using errcode = 'P0002';
  end if;

  foreach v_history_name in array v_history_tables loop
    execute format('select exists (select 1 from public.%I where %I = $1)', v_history_name, v_history_column)
      into v_has_history using p_id;
    if v_has_history then
      raise exception 'Linked clinic history prevents deletion' using errcode = '23503';
    end if;
  end loop;

  for v_foreign_key in
    select fk.conrelid::regclass as child_table,
      string_agg(format('child.%I = parent.%I', ca.attname, pa.attname), ' and ' order by k.ord) as predicate
    from pg_constraint fk
    cross join lateral unnest(fk.conkey, fk.confkey) with ordinality as k(child_num, parent_num, ord)
    join pg_attribute ca on ca.attrelid = fk.conrelid and ca.attnum = k.child_num
    join pg_attribute pa on pa.attrelid = fk.confrelid and pa.attnum = k.parent_num
    where fk.contype = 'f' and fk.confrelid = v_relation
    group by fk.oid, fk.conrelid
  loop
    execute format('select exists (select 1 from %s as child join %s as parent on %s where parent.id = $1)',
      v_foreign_key.child_table, v_relation, v_foreign_key.predicate) into v_has_history using p_id;
    if v_has_history then
      raise exception 'Linked clinic history prevents deletion' using errcode = '23503';
    end if;
  end loop;

  execute format('delete from %s where id = $1 returning id', v_relation) into v_id using p_id;
  if v_id is null then
    raise exception 'Clinic record was not deleted' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function public.delete_clinic_record(text, uuid), public.deactivate_expense(uuid)
  from public, anon, authenticated;
grant execute on function public.delete_clinic_record(text, uuid), public.deactivate_expense(uuid)
  to authenticated;

-- Keep the deployed appointment, invoice and payroll rules. Replace only a
-- recognized first authorization block. An unfamiliar definition aborts this
-- transaction so a legacy RPC cannot retain a broader grant.
do $$
declare
  v_rule record;
  v_function record;
  v_match text[];
  v_permission_sql text;
  v_old_guard text;
  v_old_condition text;
  v_new_source text;
  v_definition text;
  v_prefix text;
  v_count integer;
  v_guard_count integer;
  v_owner constant text := 'has_roleauth.uid,''owner''';
  v_manager constant text := 'has_roleauth.uid,''manager''';
  v_role_conditions constant text[] := array[v_owner, v_manager, v_owner || 'or' || v_manager, v_manager || 'or' || v_owner];
begin
  for v_rule in select * from (values
    ('book_appointment',              'appointments.create',  array[11],    1, array['p_total_amount','p_advance_amount','p_discount_amount']),
    ('set_appointment_extras',        'appointments.edit',    array[2],     1, array['p_appointment_id','p_service_ids']),
    ('set_appointment_stage',         'appointments.edit',    array[2],     1, array['p_appointment_id','p_stage']),
    ('set_appointment_billing',       'billing.edit',         array[5],     1, array['p_appointment_id','p_advance']),
    ('receive_appointment_payment',   'billing.create',       array[3],     1, array['p_appointment_id','p_amount','p_method']),
    ('get_or_create_invoice',         'invoices.create',      array[2],     1, array['p_patient_id','p_date']),
    ('save_walkin_invoice',           'invoices.create',      array[8],     1, array['p_phone','p_name','p_total','p_paid']),
    ('save_visit_invoice',            'invoices.create',      array[11,12], 2, array['p_appointment_id','p_gender','p_paid']),
    ('update_visit_invoice',          'invoices.edit',        array[8],     1, array['p_invoice_id']),
    ('set_app_settings',              'settings.edit',        array[1],     1, array['p_values']),
    ('save_staff_profile',            null,                   array[9],     1, array['p_new','p_salary']),
    ('record_staff_advance',          'payroll.create',       array[5],     1, array['p_staff_id']),
    ('create_staff_salary',           'payroll.create',       array[3],     1, array['p_staff_id']),
    ('mark_staff_salary_paid',        'payroll.edit',         array[2],     1, array['p_staff_id'])
  ) as rules(function_name, permission, arities, expected_count, required_args) loop
    v_count := 0;
    for v_function in
      select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = v_rule.function_name
    loop
      v_count := v_count + 1;
      if not v_function.prosecdef or v_function.prokind <> 'f'
        or v_function.prolang <> (select oid from pg_language where lanname = 'plpgsql')
        or v_function.proowner <> (select oid from pg_roles where rolname = current_user)
        or not (v_function.pronargs = any(v_rule.arities))
        or not (v_rule.required_args <@ coalesce(v_function.proargnames, array[]::text[]))
        or (v_rule.function_name = 'save_walkin_invoice' and v_function.oid is distinct from
          to_regprocedure('public.save_walkin_invoice(text,text,date,jsonb,integer,integer,integer,public.payment_method)'))
        or (v_rule.function_name = 'save_visit_invoice'
          and (v_function.pronargs = 12) is distinct from ('p_description' = any(v_function.proargnames))) then
        raise exception 'Review signature, owner and security mode of %', v_function.oid::regprocedure;
      end if;

      v_permission_sql := case when v_rule.permission is null then ''
        else format('perform public.clinic_require_permission(%L);', v_rule.permission) end;
      v_permission_sql := v_permission_sql || E'\n' || case v_rule.function_name
        when 'book_appointment' then $gate$
          perform public.clinic_require_permission('patients.create');
          perform public.clinic_require_permission('patients.edit');
          if coalesce(p_total_amount, 0) <> 0 or coalesce(p_discount_amount, 0) <> 0 then
            perform public.clinic_require_permission('billing.edit');
          end if;
          if coalesce(p_advance_amount, 0) <> 0 then
            perform public.clinic_require_permission('billing.create');
          end if;
        $gate$
        when 'set_appointment_billing' then $gate$
          if coalesce(p_advance, 0) <> 0 then
            perform public.clinic_require_permission('billing.create');
          end if;
        $gate$
        when 'get_or_create_invoice' then $gate$
          perform public.clinic_require_permission('billing.view');
          perform public.clinic_require_permission('patients.view');
        $gate$
        when 'save_walkin_invoice' then $gate$
          perform public.clinic_require_permission('patients.create');
          perform public.clinic_require_permission('billing.create');
        $gate$
        when 'save_visit_invoice' then $gate$
          perform public.clinic_require_permission('billing.view');
          perform public.clinic_require_permission('appointments.view');
          perform public.clinic_require_permission('patients.view');
          if p_appointment_id is null then
            perform public.clinic_require_permission('appointments.create');
            perform public.clinic_require_permission('patients.create');
          end if;
          if p_gender is not null then
            perform public.clinic_require_permission('patients.edit');
          end if;
          if coalesce(p_paid, 0) <> 0 then
            perform public.clinic_require_permission('billing.create');
          end if;
        $gate$
        when 'update_visit_invoice' then $gate$
          perform public.clinic_require_permission('billing.view');
        $gate$
        when 'set_app_settings' then $gate$
          if jsonb_typeof(p_values::jsonb) is distinct from 'object' then
            raise exception 'Expected settings as a JSON object' using errcode = '22023';
          end if;
          if exists (
            select 1 from jsonb_each(p_values::jsonb) item(key, value)
            where jsonb_typeof(item.value) is distinct from case
              when item.key in ('clinic_name', 'clinic_address', 'clinic_phone', 'clinic_email', 'invoice_footer') then 'string'
              when item.key in ('invoice_hide_discount', 'pending_show_names') then 'boolean'
              when item.key = 'hidden_nav' then 'array'
            end or item.key not in (
              'clinic_name', 'clinic_address', 'clinic_phone', 'clinic_email', 'invoice_footer',
              'invoice_hide_discount', 'pending_show_names', 'hidden_nav'
            )
          ) then
            raise exception 'Unknown setting or invalid value' using errcode = '22023';
          end if;
          if exists (
            select 1 from jsonb_array_elements_text(p_values::jsonb -> 'hidden_nav') item(route)
            where item.route is null or item.route not in ('/dashboard', '/patients', '/expenses', '/staff')
          ) then
            raise exception 'Choose a supported navigation item' using errcode = '22023';
          end if;
        $gate$
        when 'save_staff_profile' then $gate$
          if p_new is null then
            raise exception 'Choose whether to add or update staff' using errcode = '22023';
          end if;
          perform public.clinic_require_permission(case when p_new then 'staff.create' else 'staff.edit' end);
          if p_salary is not null then
            perform public.clinic_require_permission('payroll.edit');
          elsif p_new then
            p_salary := 0;
          end if;
        $gate$
        else '' end;

      v_guard_count := 0;
      for v_match in select regexp_matches(v_function.prosrc,
        '(\mif[[:space:]]+([^;]+?)[[:space:]]+then[[:space:]]+raise[[:space:]]+exception[^;]+;[[:space:]]*end[[:space:]]+if[[:space:]]*;)', 'gi')
      loop
        v_old_condition := lower(translate(regexp_replace(v_match[2],
          '[[:space:]]+|::(?:public\.)?clinic_role|public\.', '', 'gi'), '()', ''));
        v_old_condition := replace(v_old_condition, 'selectauth.uid', 'auth.uid');
        if exists (
          select 1 from unnest(v_role_conditions) roles(condition)
          where v_old_condition in (
            'notis_active_userornot' || roles.condition,
            'notis_active_userand' || roles.condition,
            'is_active_userand' || roles.condition || 'isnottrue',
            'not' || roles.condition,
            roles.condition || 'isnottrue'
          )
        ) or v_old_condition =
          'notexistsselect1fromprofilesaspjoinuser_rolesasronr.user_id=p.idwherep.id=auth.uidandp.is_activeandr.rolein''owner'',''manager''' then
          v_old_guard := v_match[1];
          v_guard_count := v_guard_count + 1;
        end if;
      end loop;
      if v_guard_count <> 1 then
        raise exception 'Review the legacy authorization block in %', v_function.oid::regprocedure;
      end if;

      v_prefix := left(v_function.prosrc, strpos(v_function.prosrc, v_old_guard) - 1);
      -- Ignore ordinary comments and quoted declaration text when locating the outer BEGIN.
      v_prefix := regexp_replace(v_prefix, $prefix$--[^\r\n]*|/\*(?:[^*]|\*(?!/))*\*/|'(?:[^']|'')*'|"(?:[^"]|"")*"$prefix$, ' ', 'g');
      if v_prefix !~* '\mbegin[[:space:]]*$' or v_prefix ~* '\mbegin\M.*\mbegin\M' then
        raise exception 'The authorization guard is not the first statement in %', v_function.oid::regprocedure;
      end if;
      v_new_source := replace(v_function.prosrc, v_old_guard, v_permission_sql);
      if v_new_source ~* '\m(has_role|user_roles)\M' then
        raise exception 'Review remaining role dependencies in %', v_function.oid::regprocedure;
      end if;
      v_definition := pg_get_functiondef(v_function.oid);
      if strpos(v_definition, v_function.prosrc) = 0 then
        raise exception 'Could not match the deployed source for %', v_function.oid::regprocedure;
      end if;
      execute replace(v_definition, v_function.prosrc, v_new_source);
      execute format('alter function %s set search_path to pg_catalog, public, pg_temp', v_function.oid::regprocedure);
      execute format('revoke all on function %s from public, anon, authenticated', v_function.oid::regprocedure);
      execute format('grant execute on function %s to authenticated', v_function.oid::regprocedure);
      if has_function_privilege('anon', v_function.oid, 'EXECUTE') then
        raise exception 'Unexpected anonymous execute privilege on %', v_function.oid::regprocedure;
      end if;
    end loop;
    if v_count <> v_rule.expected_count then
      raise exception 'Review expected RPCs for public.% (found %, expected %)',
        v_rule.function_name, v_count, v_rule.expected_count;
    end if;
  end loop;
end;
$$;

-- Role lookup remains available to trusted database code.
revoke all on function public.has_role(uuid, public.clinic_role) from public, anon, authenticated;

-- Catch inherited grants on sensitive columns and user access data.
do $$
begin
  if exists (
    select 1 from (values
      ('public.appointments', 'total_amount'), ('public.appointments', 'discount_amount'),
      ('public.staff', 'base_salary'), ('public.treatment_plans', 'total_price')
    ) as fields(relation_name, column_name)
    cross join (values ('authenticated'), ('anon')) as clients(role_name)
    where has_column_privilege(clients.role_name::name, fields.relation_name, fields.column_name, 'SELECT')
  ) or exists (
    select 1 from (values ('authenticated'), ('anon')) as clients(role_name)
    where has_column_privilege(clients.role_name::name, 'public.profiles', 'is_active', 'UPDATE')
      or has_column_privilege(clients.role_name::name, 'public.profiles', 'access_revision', 'UPDATE')
      or has_any_column_privilege(clients.role_name::name, 'public.user_roles', 'INSERT, UPDATE')
      or has_any_column_privilege(clients.role_name::name, 'public.clinic_user_permissions', 'INSERT, UPDATE')
      or has_table_privilege(clients.role_name::name, 'public.user_roles', 'DELETE, TRUNCATE')
      or has_table_privilege(clients.role_name::name, 'public.clinic_user_permissions', 'DELETE, TRUNCATE')
  ) then
    raise exception 'Review remaining inherited grants for financial fields and user access';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
