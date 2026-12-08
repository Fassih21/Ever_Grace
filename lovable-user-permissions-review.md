# Evergrace user access review

## Step 1 · Current access

The checked-in enum is `public.clinic_role` with `owner` and `manager`. `auth.users` stores Supabase Auth identities. `public.profiles` links to `auth.users.id` and holds `full_name` and `is_active`. `public.user_roles` links to `auth.users.id` and has `UNIQUE(user_id, role)`, which can give one account both roles. `fetchMe()` signs out inactive or unassigned accounts and resolves a dual-role account to Owner. `public.staff` is the employee roster and payroll record, separate from login accounts. [Historical schema](drizzle/migrations/0000_evergrace_clinic_schema.sql#L2) · [App session lookup](src/lib/auth.ts#L4)

The historical `auth_user_create_clinic_profile` trigger creates a profile on Auth insert and assigns Owner if there is no Owner role row. Subsequent accounts are created in Settings by the `createManager` Worker server function. It validates the caller's JWT through middleware, checks the caller's Owner role through the user's RLS-scoped client, creates an email-confirmed Auth identity using the server-only Auth Admin client, then inserts the Manager role. It attempts to delete the Auth identity if adding the role fails. `setUserActive` uses the same Owner check, rejects Owner targets and writes `profiles.is_active` through the admin client. The only app login flow is email/password. The hosted Auth signup setting needs confirmation in Lovable. [Profile trigger](drizzle/migrations/0000_evergrace_clinic_schema.sql#L77) · [User functions](src/lib/users.functions.ts#L4) · [Auth middleware](src/integrations/supabase/auth-middleware.ts#L38) · [Login](src/routes/login.tsx#L14)

### Role-dependent RLS policies

The historical schema contains 33 policies that refer to a role. They use `is_active_user()` to look up the caller's active profile and `has_role(auth.uid(), …)` to look up role rows. The own-profile branch of `profiles_read` also works for inactive users so the app can recognize their status. `profiles_update_self` checks identity and active state only. Client updates to `profiles` are granted for `full_name` only in the snapshot. [Client grants](drizzle/migrations/0000_evergrace_clinic_schema.sql#L9) · [Helpers and policies](drizzle/migrations/0000_evergrace_clinic_schema.sql#L34)

| Table | Policy names | Access in the historical schema |
| --- | --- | --- |
| `profiles` | `profiles_read`, `profiles_update_owner` | Users can read their own profile. Active Owners can read all profiles and update names. |
| `user_roles` | `roles_read`, `roles_insert_owner`, `roles_update_owner` | Active users read their own roles. Active Owners read all roles and can insert and update roles. |
| `services` | `services_read`, `services_insert_owner`, `services_update_owner` | Active users read active services. Owners also read inactive services and can add and update services. |
| `slots` | `slots_read`, `slots_insert_owner`, `slots_update_owner` | Active users read active slots. Owners also read inactive slots and can add and update slots. |
| `patients` | `patients_read`, `patients_insert`, `patients_update` | Active Owners and Managers read, create and edit. |
| `treatment_plans` | `plans_read`, `plans_insert`, `plans_update` | Active Owners and Managers read, create and edit. |
| `appointments` | `appointments_read`, `appointments_update` | Active Owners and Managers read and update. Direct updates have column grants for `status` and `cancel_reason`. Booking uses an RPC. |
| `payments` | `payments_read`, `payments_void` | Active Owners and Managers read. Owners can void through an update limited to `voided` and `void_reason` and checked by the ledger trigger. Receiving uses an RPC. |
| `expenses` | `expenses_read_owner`, `expenses_insert`, `expenses_update_owner` | Active Owners read and edit. Active Owners and Managers insert. |
| `staff` | `staff_read`, `staff_insert_owner`, `staff_update_owner` | Active Owners and Managers read the roster, including `base_salary`. Active Owners create and edit. |
| `attendance` | `attendance_read`, `attendance_insert`, `attendance_update` | Active Owners and Managers read, create and edit. |
| `salaries` | `salaries_read`, `salaries_insert`, `salaries_update_owner` | Active Owners and Managers read and insert. Active Owners update. The later payroll SQL draft drops the two write policies and uses RPCs. |

The payroll SQL draft adds `staff_salary_rates_read` and `staff_advances_read`, each for active Owners and Managers. The invoice installments request also specifies Owner/Manager reads for `visit_invoices` without naming the policy. The repository has app callers for `app_settings`, `invoices`, `walkin_invoices` and newer billing and booking RPCs. Their deployed policy definitions and the rollout of the later SQL drafts remain unverified. The catalog queries below give the exact live policy list, including dependencies through helpers. [Payroll policy and grant changes](lovable-staff-payroll.sql#L28) · [Invoice installments contract](lovable-invoice-installments.md) · [Generated schema types](src/integrations/supabase/types.ts#L556)

The baseline `book_appointment` and `receive_appointment_payment` RPCs check active Owner/Manager access. The payroll draft uses Owner for `save_staff_profile` and `mark_staff_salary_paid`, and Owner/Manager for `record_staff_advance` and `create_staff_salary`. The invoice edits draft checks Owner/Manager in both the notes-enabled `save_visit_invoice` overload and `update_visit_invoice`. The Phase 1 draft checks Owner in `delete_clinic_record` and `deactivate_expense`. The historical `appointment_balance` view is security-invoker, and its base tables allow Managers to see charges and payment totals. [Baseline RPCs and view](drizzle/migrations/0000_evergrace_clinic_schema.sql#L103) · [Payroll draft](lovable-staff-payroll.sql#L42) · [Invoice edits draft](lovable-invoice-edits.sql#L50) · [Record controls draft](lovable-settings-phase-1.sql#L20)

### Pages and actions in the current app

The entries below describe the current UI. The live catalog still needs to confirm the database checks for later features.

| Page | Owner | Manager |
| --- | --- | --- |
| Dashboard | Full dashboard, including revenue, collections, expenses, payroll and pending balances | Page guarded and hidden from the menu |
| Appointments | Calendar and visit detail, booking and extra services, complete/hold/cancel, set billing and take payment, open invoices | Same controls, including priced bookings and visit price or discount changes |
| Patients | Search and register, move visits through stage queues, edit details and gender, create/complete/cancel treatment plans, see payments and invoices, receive and void payments | Same controls except payment void |
| Pending | See due amounts and receive payments | Same controls |
| Invoices | Find patients, make or edit saved invoices, download PDFs and view legacy walk-in invoices | Same controls |
| Expenses | Add, review, edit, deactivate and delete eligible expenses | Add expenses |
| Staff | Attendance, Team add/edit/deactivate/delete, salary rates, advances, salary entries, mark paid, print/download slips | Attendance, salary viewing, advances, salary entries and slips. Team and Mark paid are Owner-only. |
| Settings | Services, slots, user creation and activation, invoice and display settings, own password form | Page guarded and hidden from the menu |

[Menu and guarded routes](src/routes/_app.tsx#L10) · [Appointments](src/routes/_app/appointments.index.tsx#L145) · [Appointment detail](src/routes/_app/appointments.$id.tsx#L92) · [Patient detail](src/routes/_app/patients.$id.tsx#L130) · [Pending](src/routes/_app/pending.tsx) · [Invoices](src/routes/_app/invoices.tsx#L90) · [Expenses](src/routes/_app/expenses.tsx#L37) · [Staff](src/routes/_app/staff.tsx#L24) · [Payroll actions](src/components/staff-salary.tsx#L265) · [Settings](src/routes/_app/settings.tsx#L20)

## Step 2 · Proposed design

Keep exactly one login role per account and store explicitly granted module/action pairs for each Manager or Staff user. Active Owners have every supported permission and exclusive user administration. The migration retains Owner on existing dual-role accounts. Existing and new Managers receive the same preset, including appointment cancellation, billing and pricing, invoice creation and editing, and payroll viewing and creation. Staff start with no module grants. The Owner can customize access for each Manager or Staff account.

| Settings permission row | Supported actions | Manager preset |
| --- | --- | --- |
| Dashboard | View operational counts. Financial cards require the relevant source access as well. | None |
| Appointments | View, Create, Edit, Delete. Delete cancels the appointment and keeps history. Reopening a cancelled appointment takes Edit and Delete. | View, Create, Edit, Delete |
| Patients | View, Create, Edit, Delete. Delete applies only to patients with no linked history. Treatment-plan status changes use Edit. | View, Create, Edit |
| Billing and payments | View charges, balances and payment history, Create a payment, Edit charges, Delete by voiding with a reason | View, Create, Edit |
| Invoices | View invoice records, Create and Edit. Paid-balance PDFs also require Billing and Patients View. The legacy paid walk-in save requires Invoices Create, Patients Create and Billing Create. | View, Create, Edit |
| Expenses | View, Create, Edit including deactivation, Delete eligible unlinked expenses | Create |
| Staff team | View, Create, Edit including deactivation, Delete eligible unlinked staff records | View |
| Attendance | View, Create, Edit. Staff View supplies the roster. | View, Create, Edit |
| Salary and advances | View pay figures and slips, Create entries and advances, Edit rates and mark paid. Staff View supplies the roster. | View, Create |
| Settings | View, Create services and slots, Edit clinic settings and deactivate services or slots | None |

- **Settings → Users.** List name, role and active status, with a role dropdown, action checkboxes, and activate/deactivate controls on editable accounts. Existing Owners display locked full access. An Owner can promote an active account to Owner after an explicit confirmation. Promotion makes the account protected from demotion, removal and deactivation. Manager and Staff role changes can retain the checked permissions or use the selected role's defaults. Deactivation takes effect for new database requests after commit and preserves the permission set for reactivation.
- **User provisioning.** The Worker verifies an active Owner before using the Auth Admin API. The trigger creates only an inactive profile. The Owner's JWT calls `set_clinic_user_access` to assign the role, permission set and active status atomically. The RPC locks the target profile and checks its access revision to reject stale saves. A partial provisioning failure leaves an inactive, unassigned account that an Owner can finish setting up. Keep public Auth signup disabled in Lovable. Database triggers protect Owner identity and role rows even during a normal service-role write.
- **Enforcement.** Direct reads and writes use RLS plus narrow grants. Billing, invoices, payroll, status changes and protected deletion also check permissions inside their RPCs. View is required for writes in the same module, with an Expenses Create-only option. Booking requires Patients Create/Edit because its existing RPC upserts the patient. Priced bookings, standalone visit price or discount changes, and treatment plans with a nonzero price require Billing Edit. Advances and other new payments require Billing Create. Invoice saves and edits use their invoice grants and Billing View to update linked charges. Creating a slotless visit invoice also requires Appointment Create and Patient Create, and a gender update requires Patient Edit. Salary fields on a staff profile require Payroll Edit.
- **Financial visibility.** Safe columns on appointments, treatment plans and staff remain available to operational users with those grants. Billing View controls `appointment_balance` and the payment ledger. Payroll View controls the base salary projection, rates, advances and salary rows. Invoice View discloses invoice amounts, including legacy paid amounts. Dashboard metrics use only authorized sources and hide calculations when a required source is unavailable. Named clinical and financial data remain subject to their own grants even when the Dashboard is visible.
- **Navigation and screens.** Desktop and mobile menus use the same access check. Route guards handle pasted links. Hide unauthorized controls and skip their data queries, including finance queries in shared patient and appointment screens. Replace the fixed `/appointments` redirect with the first authorized visible route and show a sign-out screen with an access message when no modules are available. Keep Owner access to Settings available even if global display preferences hide other menu entries. Refresh permission state on navigation and focus and clear affected query data when access or the signed-in account changes.

[Forward SQL](lovable-user-permissions.review.sql) · [Rollback SQL](lovable-user-permissions.rollback.sql)

The draft targets the current app's documented schema, including the earlier payroll and invoice features. It replaces policies and client grants on the listed tables, preserves the live balance calculation and updates recognized authorization blocks in existing RPCs so their transaction logic is retained. It aborts on missing prerequisites, unexpected public endpoints or unrecognized function guards. Compare the hosted definitions before rollout, including both invoice-save overloads, trigger behavior, service grants, the balance view and the Auth signup setting. Reconcile schema differences before following the deploy order in the forward SQL.

### Repository allowlist audit

The reported live attempt reached the callable-routine check after the required-table and exposed-relation checks. The reported exception named `save_walkin_invoice(text,text,date,jsonb,integer,integer,integer,public.payment_method)`. The revised migration recognizes this single overload, saves its original definition and client grants in the rollback journal, and replaces its first guard. The original patient lookup and fully paid invoice write are preserved. The legacy procedure stores the amount paid on `walkin_invoices`. The current Invoices screen reads that history and sends new saves to `save_visit_invoice`. [Invoice directory](src/routes/_app/invoices.tsx) · [Current invoice writer](src/lib/visit-invoices.ts#L38)

The scan covered the Drizzle schema, migration SQL and snapshot, every checked-in `lovable-*.sql` draft, generated Supabase types, app table and RPC calls, and the keep-alive workflow. It found no further unlisted client-callable object outside the exceptions and migration-created objects below.

| Objects found | Migration coverage |
| --- | --- |
| `profiles`, `user_roles`, `services`, `slots`, `patients`, `treatment_plans`, `appointments`, `payments`, `expenses`, `staff`, `attendance`, `salaries`, `invoices`, `walkin_invoices`, `visit_invoices`, `staff_salary_rates`, `staff_advances`, `app_settings`, `appointment_balance`, and optional `visit_invoice_note_requests` | All are included in the relation allowlist and rollback capture when present. |
| `book_appointment`, `receive_appointment_payment`, `set_appointment_billing`, `set_appointment_extras`, `set_appointment_stage`, `get_or_create_invoice`, `save_walkin_invoice`, both `save_visit_invoice` overloads, `update_visit_invoice`, `set_app_settings`, `save_staff_profile`, `record_staff_advance`, `create_staff_salary` and `mark_staff_salary_paid` | All are listed for guard replacement and rollback capture. |
| `has_role`, `is_active_user`, `create_clinic_profile`, `delete_clinic_record` and `deactivate_expense` | These are captured too. The forward SQL revokes the client grant on `has_role` and replaces the other definitions explicitly. |
| `auth_user_create_clinic_profile` on `auth.users`, `payment_append_only_guard` on `payments`, the per-table `*_touch_updated_at` triggers on the 12 Drizzle tables above, and the newer triggers `set_visit_invoice_insert_description`, `check_invoiced_appointment_payment` and `check_invoiced_appointment_amounts` | Trigger-returning helpers are excluded from the callable RPC check. Their functions are `create_clinic_profile`, `guard_payment_mutation`, `touch_updated_at` and the three newer trigger names. Only the original Auth profile trigger function references `user_roles`. The forward SQL replaces that bootstrap implementation and verifies the Auth and payment triggers are enabled. |
| `ping()`, `btree_gist` objects and `auth.users` | `ping()` has its keep-alive exception. Extension-owned objects are excluded by catalog ownership and `auth.users` lies outside the public relation check. |
| `clinic_permission_catalog`, `clinic_user_permissions`, `clinic_staff_base_salary`, `clinic_treatment_plan_prices`, `clinic_is_owner`, `clinic_has_permission`, `clinic_require_permission`, `set_clinic_user_access`, `clinic_set_appointment_status`, `clinic_create_treatment_plan`, `clinic_dashboard_counts`, `guard_clinic_owner_access`, `guard_clinic_owner_role`, `guard_clinic_owner_profile`, and the private journal tables `clinic_permissions_rollback.state` and `clinic_permissions_rollback.restore_sql` | The migration creates these after preflight. The rollback removes them. |

The original role references appear in the Drizzle policies already listed above, the two payroll read policies, `has_role` itself, the Auth profile bootstrap, the historical booking and payment routines, the supplied walk-in RPC, the four payroll RPCs, the checked-in visit-save wrapper and invoice-edit RPC, and the two record-control drafts. The forward SQL drops the old policies and updates those authorization paths. Its direct `user_roles` reads and writes support membership, owner protection, permission lookup and user administration. The app reads roles for sign-in and the Owner’s user list. The generated `has_role` entry is a type declaration. [Drizzle roles and policies](drizzle/migrations/0000_evergrace_clinic_schema.sql#L36) · [Payroll](lovable-staff-payroll.sql) · [Invoice edits](lovable-invoice-edits.sql) · [Record controls](lovable-settings-phase-1.sql) · [App session lookup](src/lib/auth.ts#L18) · [Owner user list](src/components/clinic-users.tsx#L24)

The repository has the historical ten-argument `book_appointment` body. The migration expects the live eleven-argument version. The deployed bodies for that version, `set_appointment_billing`, `set_appointment_extras`, `set_appointment_stage`, `get_or_create_invoice`, the original eleven-argument `save_visit_invoice`, `set_app_settings` and `ping()` still need catalog verification. The reported preflight failure occurred before the exact signature, owner and guard checks. [Historical booking body](drizzle/migrations/0000_evergrace_clinic_schema.sql#L104) · [Generated routine signatures](src/integrations/supabase/types.ts#L609) · [Installment RPC contract](lovable-invoice-installments.md) · [Keep-alive workflow](.github/workflows/keep-alive.yml)

### Read-only Lovable catalog audit

These queries return policy, schema, privilege and routine metadata. They can run independently of the migration. Inspect any extra API-exposed schemas in Lovable alongside `public`, `storage` and `realtime`.

```sql
begin read only;

select current_user as migration_role;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname in ('public', 'storage', 'realtime')
order by schemaname, tablename, policyname;

select n.nspname as schema_name, t.typname, e.enumlabel
from pg_type t join pg_namespace n on n.oid = t.typnamespace
join pg_enum e on e.enumtypid = t.oid
where n.nspname = 'public' and t.typname in ('clinic_role', 'appointment_status')
order by t.typname, e.enumsortorder;

select c.oid::regclass as relation, pg_get_userbyid(c.relowner) as owner, c.relkind,
  c.relrowsecurity, c.relforcerowsecurity, c.relacl, c.reloptions,
  case when c.relkind in ('v', 'm') then pg_get_viewdef(c.oid, true) end as view_definition
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
order by c.relname;

select c.oid::regclass as relation, a.attname, format_type(a.atttypid, a.atttypmod) as data_type,
  a.attnotnull, a.attacl, pg_get_expr(d.adbin, d.adrelid) as default_value
from pg_attribute a join pg_class c on c.oid = a.attrelid
join pg_namespace n on n.oid = c.relnamespace
left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
  and a.attnum > 0 and not a.attisdropped
order by c.relname, a.attnum;

select p.oid::regprocedure as routine, pg_get_userbyid(p.proowner) as owner, p.prosecdef,
  has_function_privilege('anon', p.oid, 'execute') as anon_execute,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_execute,
  p.prosrc ~* '\m(has_role|user_roles)\M' as mentions_legacy_roles,
  p.proconfig, p.proacl, pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where p.prokind in ('f', 'p')
  and (n.nspname = 'public' or p.prosrc ~* '\m(has_role|user_roles)\M')
  and not exists (
    select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
      and d.objid = p.oid and d.deptype = 'e'
  )
order by p.proname, p.oid;

select t.tgrelid::regclass as relation, t.tgenabled, pg_get_triggerdef(t.oid, true) as definition,
  t.tgfoid::regprocedure as trigger_function, pg_get_functiondef(t.tgfoid) as function_definition
from pg_trigger t join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal and (n.nspname = 'public' or (n.nspname = 'auth' and c.relname = 'users'))
order by t.tgrelid::regclass::text, t.tgname;

select conrelid::regclass as relation, conname, pg_get_constraintdef(oid, true) as definition
from pg_constraint where connamespace = 'public'::regnamespace
order by conrelid::regclass::text, conname;

select r.role, count(*) filter (where p.is_active) as active,
  count(*) filter (where p.is_active is distinct from true) as inactive_or_missing_profile
from public.user_roles r left join public.profiles p on p.id = r.user_id
group by r.role;

rollback;
```

The supplied live key list contains `invoice_hide_discount` and `pending_show_names`, both booleans. The other six recognized keys are app defaults with no stored row. The draft permits the app's recognized keys so branding and menu visibility can be saved later. Confirm that the live `set_app_settings` RPC can insert a key on its first save. The RPC and policy definitions remain pending. [App settings defaults](src/lib/settings.ts#L4)

```sql
select key::text as key, jsonb_typeof(to_jsonb(value)) as value_kind
from public.app_settings
order by key::text;
```

### Test plan after approval

Use one Owner, one Manager and one Staff account in a staging project seeded with a patient, a booked visit, a payable visit, payments, invoices, an expense and a staff salary. Use each account's real JWT against PostgREST and the Worker, with anon and a deactivated account for boundary tests. Use an administrative staging connection only to prepare fixtures and verify row counts or values after attempted writes. RLS-denied reads and updates can return zero rows. Confirm both the affected-row count and stored state.

| Check | What to prove at the database boundary |
| --- | --- |
| Owner and user provisioning | Owner can create Staff and Managers, inspect the list, assign and revoke grants, and toggle active status. Direct client inserts, updates and deletes on roles and grants and updates of `profiles.is_active` fail for all JWTs. Manager and Staff fail both the Worker create endpoint and `set_clinic_user_access`. Test an Auth provisioning failure, a stale access revision, and two saves using the same revision. The losing save leaves access consistent. Owner self-demotion, self-deactivation, role deletion and account deletion fail. Test promotion last and confirm the promoted role is protected. |
| Manager defaults | Confirm the same grants on a migrated Manager and a newly provisioned Manager. Book a priced visit, set its price and discount, create a priced plan, complete or cancel an appointment through the status RPC, receive payments, save and edit invoices, record salary entries or advances, mark attendance and log expenses. Confirm denied direct status writes, payment voids, payroll edits, expense list/edit/delete, patient and staff deletes, clinic settings writes and user administration. |
| Legacy paid walk-in save | Call the eight-argument `save_walkin_invoice` with all three creation grants and verify a fully paid legacy row, including reuse of a patient with the same normalized phone. Remove each grant in turn while retaining the other two. Expect `42501` and no writes each time. Try inactive and anonymous callers. With all grants, verify partial payment still fails before any write. After rollback, compare the RPC definition and client execute grants with the catalog captured before migration. |
| Staff and per-action isolation | Verify empty default data access and no write RPCs. Give Staff only `patients.view` and verify reads with inserts, updates and deletes denied. Add `patients.edit` and verify an edit with create/delete still denied. Repeat for the supported action flags in the table. Test expense Create without View, both attendance write paths, and one lower-role user with delegated Settings, including denied access to user management. |
| Financial isolation | Staff receive no financial rows or values by default. Query `appointments.total_amount`, `appointments.discount_amount`, `staff.base_salary` and `treatment_plans.total_price` directly, by wildcard and via embeds. Give Staff Billing View alone, then Staff View with Payroll View in a separate check. Each grants access to its guarded financial views. Grant only Invoice View and confirm it exposes invoice rows while separate payment history stays denied. Grant only Dashboard View and verify operational counts with zero financial access. |
| RPC and delete bypasses | Call every RPC in the migration directly, with a valid known ID and the corresponding permission omitted. Expect `42501` or zero changed rows for RLS writes. With Patients Create and Billing View, check that a zero-price plan succeeds and a nonzero-priced plan fails until Billing Edit is granted. Cover both invoice-save signatures, a nonzero advance on booking or billing edit, standalone invoice creation, saving gender, staff profile edits with a rate, payroll actions and direct ledger edits. Verify a valid payment void retains history, overpayment is rejected, an invoice retry creates no extra payment, an appointment cancellation needs Delete, and linked patients and staff fail deletion with `23503` even with Delete granted. Verify a permitted unlinked delete and a retained deactivated expense. |
| Revocation and navigation | Deactivate a user and reuse their existing JWT to retry direct reads and writes. Revoke one grant while keeping the account active and repeat those calls. Verify menu, direct routes, financial widgets and cached queries on desktop and mobile, including a user with no grants. Verify `/settings` stays reachable for Owner. |

### Deploy order

1. Reconcile the remaining live policies, grants and RPC definitions. Stage the compatible Worker and rehearse the forward migration, role checks and rollback in a staging project once approved for database changes.
2. Enter maintenance. Apply the reviewed forward SQL in Lovable and wait for PostgREST to reload its schema.
3. Promote the staged Worker. Smoke-test all three roles, reopen the app and have users reload open tabs.

If the database goes live first with the old Worker, direct appointment status writes and attendance upserts can fail. Dashboard sales, the staff roster and treatment-plan reads and writes can be incomplete. The old Add Manager flow creates an inactive account without permission grants, and the old UI displays Staff as Manager.
