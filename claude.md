# Evergrace Clinic handoff

Evergrace Aesthetics Clinic is a private clinic management app for a Lahore skin clinic, built by Fassih (GenZ Developerz). Use this as a map. Read the relevant files for implementation and check Lovable for live database behavior.

## Current state

- Work on `Feat/evergrace-revamp`. Commit `35172bc` adds the permissions UI and Worker. Local `main` has a separate calendar commit, `930e1f4`.
- **The permissions migration is pending.** The first live run reported an extra callable routine, `save_walkin_invoice`, and rolled back. The revised SQL recognizes the exact eight-argument overload, replaces its leading role check, and journals its original definition and client grants for rollback. Review the remaining live RPC signatures, owners and bodies before following the deployment order. [Forward SQL](lovable-user-permissions.review.sql) · [Rollback SQL](lovable-user-permissions.rollback.sql) · [Catalog audit and deployment order](lovable-user-permissions-review.md)
- Visit invoice saves rely on `visit_invoices`, `save_visit_invoice`, slotless appointment support and `appointment_balance.has_invoice`. Use the installment contract and the catalog audit when verifying the hosted definitions. [Installment database contract](lovable-invoice-installments.md)
- `android/`, `capacitor/` and `evergrace-debug.apk` are local, untracked Android wrapper/build files. The wrapper loads the hosted web app. Keep Git staging scoped to the task.

## Working rules

- Follow [AGENTS.md](AGENTS.md) for Lovable-managed database changes, generated files, secrets and connected-branch history. Use Lovable for schema changes. Treat `drizzle/` as a historical snapshot and `src/integrations/supabase/types.ts` as generated types that may lag the live schema (e.g. `on_hold`, stages, extra services, settings and newer invoice fields). Keep generated files intact, including `src/routeTree.gen.ts`.
- User often writes in Roman Urdu. Reply briefly, give changed paths, and ask only when blocked. For agreed phases, give 3–4 short verification steps and pause at each phase boundary. Keep changes scoped and layouts usable on phones and laptops.

## Stack, entry points and ops

- React 19 + TanStack Start/Router (file routes), TanStack Query, Vite 8, Tailwind v4/shadcn, Lucide, Sonner and client-side jsPDF. `src/routes/__root.tsx` is the root shell, `src/router.tsx` creates the router/query client, and `src/styles.css` defines the theme. Branding assets are under `public/`.
- `npm ci`, `npm run dev`, `npm test`, `npm run build`, `npm run lint`. Typecheck and all 30 tests passed for the walk-in revision. The SQL tests check the supplied guard and reject a late or nested guard without applying the migration. The Worker build passed for the permissions implementation. `src/lib/clinic-db.ts` describes the migration contract, including `on_hold`, alongside the generated Supabase types. The Lovable preset in `vite.config.ts` wires Start, React, Tailwind and Nitro. [SQL regression tests](src/test/user-permissions-sql.test.ts)
- Cloudflare Workers app `ever-grace` at `ever-grace.webstudio880.workers.dev`. `wrangler.jsonc` points at `.output/server/index.mjs` and serves `.output/public` through `ASSETS`. `src/server.ts` wraps SSR error handling. Browser config uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`; Worker/server config uses the unprefixed names. User-admin functions need server-only `SUPABASE_SERVICE_ROLE_KEY`. `.github/workflows/keep-alive.yml` calls the Lovable Cloud `ping` RPC on a three-day schedule and on demand.

## User permissions

- The updated app expects `owner`, `manager` and `staff` with active profiles, one role per account and explicit grants in `clinic_user_permissions`. `src/lib/auth.ts` loads access, `src/routes/_app.tsx` gates the shell and direct routes, and `src/components/clinic-access.tsx` scopes cached data to the signed-in account and its permission revision. The landing page prefers Appointments when visible, then the first available module.
- Settings → Users is Owner-only. `src/components/clinic-users.tsx` edits roles, permissions and active status. The Worker uses the server-only Auth Admin client to create an identity, then uses the caller's JWT with `set_clinic_user_access` to assign access. Preserve bearer-token attachment and CSRF in `src/start.ts`. Owners have protected full access. Staff start without grants. The Manager preset retains appointment cancellation, visit pricing, payment collection, invoice editing and payroll viewing/creation. [Permission matrix](lovable-user-permissions-review.md#step-2--proposed-design)

## Routes and data flow

Paths below are relative to `src/`. Protected pages live in `routes/_app/`.

| Route | Behavior and files to open |
| --- | --- |
| `/appointments`, `/appointments/$id` | `appointments.index.tsx` shows the date picker, scheduled slots and cancelled rows. `components/book-form.tsx` books 1–3 slots via `book_appointment` with price initially 0. The first service is `service_id`. Further selections use `extra_service_ids` via `set_appointment_extras`. Status changes use `clinic_set_appointment_status`. The Billing panel uses `set_appointment_billing` for price, discount and an optional advance. |
| `/patients`, `/patients/$id` | `patients.index.tsx` has Today/All, search, registration, stage queues and Make invoice. `components/stage-queue.tsx` advances or undoes today's scheduled visits via `set_appointment_stage` (registered → front_desk → received → conducted → approved). Patient detail gates edits, deletion, payments and invoice actions separately. Plan creation uses `clinic_create_treatment_plan`. |
| `/invoices` | `invoices.tsx` searches existing patients, starts blank invoices, and re-downloads recent saved visit and legacy walk-in invoices. |
| `/pending`, `/dashboard` | `pending.tsx` shows one row per visit with a balance, optional patient names and Receive. `dashboard.tsx` shows sales, collections and costs, all-time pending, trends and clinic/staff summaries. Both share `fetchPendingAppointments` in `lib/shared.tsx`. |
| `/expenses`, `/staff` | Expenses can be Create-only. Staff has independent grants for Team, Attendance and Payroll. Salary reads use the guarded payroll projection. |
| `/settings` | `settings.tsx` contains services, slots, users, invoice branding/discount defaults, visibility and password change. `lib/settings.ts` merges app defaults with `app_settings` and writes through `set_app_settings`. The reported live rows are the booleans `invoice_hide_discount` and `pending_show_names`. |

## Billing and invoices

- Money is whole PKR. Use `lib/format.ts` for Asia/Karachi dates and normalized Pakistani phones (`^03[0-9]{9}$`). Methods are `cash`, `card`, `bank_transfer`. `appointments.total_amount` is net payable after `discount_amount`. Use `appointment_balance` for `paid_total` and `balance`. Payments are append-only. Voiding requires `billing.delete` and a reason.
- `components/make-invoice.tsx` handles procedures, quantities, discounts, date/time, gender and received amount. Download/Print defaults to saving with a valid phone. Link to an eligible visit (defaults to an unpriced, uninvoiced same-day scheduled visit if found), or create a completed walk-in with no schedule slot. PDF-only skips database writes and works without a phone.
- `lib/visit-invoices.ts` calls `save_visit_invoice` with a stable draft UUID. The database contract is one saved invoice per visit, atomic billing/payment writes, retry safety, prior-payment checks and no payment row for zero received. Subsequent installments use `components/receive-payment.tsx` → `receive_appointment_payment`. Reprints rebuild from stored items and the latest nonvoided payments. If the save RPC is missing, users can still choose PDF-only.
- `lib/invoice.ts` renders branded PDFs with patient details, payable/paid/pending, discount visibility and the no-refund line. `components/invoice-dialog.tsx` is the older completed-scheduled-visit PDF flow using `get_or_create_invoice`, with the primary service per visit. Historical `walkin_invoices` remain readable and count in dashboard reporting. New visit invoices count through appointments and payments.
- The revised draft guards the legacy `save_walkin_invoice` RPC with `invoices.create`, `patients.create` and `billing.create` before its fully paid invoice workflow. The app displays the legacy history and saves new invoices via `save_visit_invoice`. [Walk-in RPC audit](lovable-user-permissions-review.md#repository-allowlist-audit)
- Pending requires `balance > 0` plus any prior nonvoided payment, completed status, or a saved invoice on a booked/on-hold visit. The query falls back to the first two conditions if `has_invoice` is missing. Slotless visits stay in patient history and billing and are excluded from scheduled slots. Monthly sales sum completed appointment net totals and legacy walk-in totals. Collection sums nonvoided payments and legacy walk-in paid amounts. Costs include expenses and paid salaries.
