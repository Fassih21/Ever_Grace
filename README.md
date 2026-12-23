# Evergrace Clinic

Evergrace Clinic is a private clinic-management application for Evergrace Aesthetics Clinic in Lahore. It brings appointments, patient records, billing, invoices, payments, expenses, staff, payroll, and role-based access control into one responsive web app, with a Windows desktop wrapper for front-desk use.

- **Live web app:** <https://ever-grace.webstudio880.workers.dev>
- **Windows desktop app:** [`desktop/`](desktop)
- **Web stack:** React 19, TanStack Start/Router, TanStack Query, Vite, Tailwind CSS, shadcn/ui, and Supabase
- **Hosting:** Cloudflare Workers (`ever-grace`)
- **Desktop stack:** Electron and electron-builder (NSIS installer)

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Routes](#routes)
- [Authentication and Permissions](#authentication-and-permissions)
- [Core Workflows](#core-workflows)
- [Database and Schema Changes](#database-and-schema-changes)
- [PDF, Print, and Downloads](#pdf-print-and-downloads)
- [Windows Desktop App](#windows-desktop-app)
- [Deployment](#deployment)
- [Testing and Quality Checks](#testing-and-quality-checks)
- [Troubleshooting](#troubleshooting)
- [Contributing Guardrails](#contributing-guardrails)
- [Related Documentation](#related-documentation)

## Features

- **Secure sign-in:** Email/password authentication through Supabase Auth with protected application routes.
- **Role-based access control:** Owner, manager, and staff roles with module-level `view`, `create`, `edit`, and `delete` grants.
- **Appointments:** Calendar-based slot booking, multi-service visits, walk-ins, status changes, and a visual visit-stage queue.
- **Patients:** Search and registration, gender capture, visit history, treatment plans, and clinic records.
- **Billing and payments:** Pricing, discounts, advances, append-only payments, installment collection, and outstanding-balance tracking.
- **Invoices:** Saved visit invoices, legacy walk-in invoice history, PDF-only invoices, reprints, and payment updates.
- **Financial overview:** Dashboard sales, collections, costs, pending balances, trends, and staff summaries.
- **Expenses:** Create-only expense tracking that feeds clinic cost totals.
- **Staff management:** Team records, attendance, payroll, salary payments, advances, and downloadable salary slips.
- **Clinic settings:** Services, appointment slots, users and permissions, invoice branding, discount defaults, and page visibility.
- **PDF generation:** Branded invoice and salary-slip generation using jsPDF.
- **Windows desktop wrapper:** Loads the hosted web app in a hardened Electron window with persistent login, offline handling, native PDF viewing, and downloads.

## Tech Stack

| Area            | Technology                                                        |
| --------------- | ----------------------------------------------------------------- |
| UI              | React 19, TypeScript, Tailwind CSS 4, shadcn/ui, Radix UI, Lucide |
| Routing and SSR | TanStack Start, TanStack Router, Nitro                            |
| Data fetching   | TanStack Query, Supabase JS                                       |
| Build tool      | Vite 8, TypeScript 5                                              |
| Backend         | Supabase Auth, Postgres, Row Level Security, and RPC functions    |
| PDF and icons   | jsPDF, html2canvas, canvg, Lucide                                 |
| Hosting         | Cloudflare Workers with static assets                             |
| Tests           | Vitest, Testing Library, jsdom                                    |
| Quality         | ESLint 9, Prettier                                                |
| Desktop         | Electron 45, electron-builder 26, NSIS                            |

## Architecture

```mermaid
flowchart LR
    User[Clinic Staff] --> Browser[Web Browser]
    User --> Desktop[Electron Desktop App]
    Desktop -->|Loads production URL| Worker
    Browser -->|HTTPS| Worker[Cloudflare Worker<br/>ever-grace]
    Worker -->|Auth and PostgREST| Supabase[Lovable Cloud / Supabase]
    Worker -->|Static assets| Assets[.output/public]
    Supabase --> DB[(Postgres + RLS + RPC)]
    Desktop -->|PDF preview and downloads| Local[Local PDF Viewer and Save Dialog]
```

- **React application:** Pages live in `src/routes/`; reusable workflows and dialogs live in `src/components/`.
- **SSR and server functions:** TanStack Start renders on the Worker. Server-only functions, including owner-only user administration, run in the Worker and attach the caller's Supabase bearer token.
- **Supabase access:** Browser and server code use the public Supabase URL and publishable key. The service-role key is server-only and must never be exposed through a `VITE_` variable or committed.
- **Compatibility layer:** `src/lib/clinic-db.ts` extends the generated Supabase types with the current permission, appointment, payroll, and dashboard RPC contracts without editing generated type files.
- **PDF generation:** PDFs are generated client-side as blobs with jsPDF and opened in a new preview window or downloaded through the browser.
- **Desktop shell:** `desktop/main.js` is a thin Electron wrapper around the live URL. It does not bundle or rebuild the web application.

## Project Structure

```text
Ever-Grace/
|-- src/
|   |-- components/          # Feature dialogs, forms, tables, and shared UI
|   |-- hooks/               # Shared React hooks
|   |-- integrations/
|   |   `-- supabase/        # Supabase clients, auth middleware, generated types
|   |-- lib/                 # Business logic, PDFs, permissions, formatting, helpers
|   |-- routes/              # TanStack file-based routes and app shell
|   |-- test/                # Vitest and Testing Library tests
|   |-- router.tsx           # Router and query client setup
|   |-- server.ts            # Cloudflare Worker SSR entry wrapper
|   |-- start.ts             # TanStack Start middleware and auth attachment
|   `-- styles.css           # Theme and global styles
|-- public/                  # Branding assets served by the web app
|-- desktop/                 # Electron wrapper and NSIS installer project
|   |-- assets/              # Runtime icon and offline-screen logo
|   |-- build/               # electron-builder icon resources
|   |-- scripts/             # Icon generation script
|   |-- main.js              # Electron main process and security policy
|   |-- offline.html         # Local offline screen with Retry button
|   |-- package.json         # Desktop dependencies and electron-builder config
|   `-- package-lock.json    # Desktop npm lockfile
|-- .github/workflows/       # Scheduled Supabase keep-alive workflow
|-- supabase/                # Lovable-managed Supabase project files
|-- drizzle/                 # Historical schema snapshot; do not edit directly
|-- .output/                 # Generated web build output (ignored)
|-- wrangler.jsonc           # Cloudflare Worker configuration
|-- vite.config.ts           # TanStack Start/Vite configuration
|-- vitest.config.ts         # Test configuration
|-- claude.md                # Project handoff and business-rule reference
`-- lovable-*.md / *.sql     # Permission, invoice, and payroll review artifacts
```

## Getting Started

### Prerequisites

- Windows 10/11, macOS, or Linux for web development
- Node.js **22.12 or newer** (Node 24 is recommended)
- npm 10 or newer
- Access to the Evergrace Supabase project and required environment variables
- Windows x64 for building the desktop installer

### Install Dependencies

```powershell
Set-Location D:\Ever-Grace
npm ci
```

On Windows PowerShell systems where `npm.ps1` is blocked by execution policy, use `npm.cmd` instead:

```powershell
npm.cmd ci
```

### Environment Variables

Create a local `.env` file for development. Never commit real secrets.

| Variable                        | Scope                            | Purpose                                                                  |
| ------------------------------- | -------------------------------- | ------------------------------------------------------------------------ |
| `VITE_SUPABASE_URL`             | Client build and server fallback | Supabase/Lovable Cloud project URL                                       |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Client build and server fallback | Public Supabase publishable key                                          |
| `SUPABASE_URL`                  | SSR/Worker and server functions  | Server-side Supabase project URL                                         |
| `SUPABASE_PUBLISHABLE_KEY`      | SSR/Worker and auth middleware   | Server-side public Supabase key                                          |
| `SUPABASE_SERVICE_ROLE_KEY`     | Worker/server only               | Admin operations such as creating users; **never expose to the browser** |
| `LOVABLE_CRON_SECRET`           | Server only, when used           | Current secret for protected cron endpoints                              |
| `LOVABLE_CRON_SECRET_PREVIOUS`  | Server only, when used           | Previous cron secret during rotation                                     |

`wrangler.jsonc` contains the deployed Worker's public Supabase URL and publishable key. Secrets such as `SUPABASE_SERVICE_ROLE_KEY` must be configured as Worker secrets, not committed values.

### Run Locally

```powershell
npm run dev
```

Open the local URL printed by Vite. The app requires valid Supabase configuration and a clinic user account with an active profile and assigned role.

### Available Scripts

| Command              | Description                                                         |
| -------------------- | ------------------------------------------------------------------- |
| `npm run dev`        | Start the TanStack Start/Vite development server                    |
| `npm run build`      | Build the client, SSR, and Cloudflare Worker output into `.output/` |
| `npm run build:dev`  | Build in development mode                                           |
| `npm run preview`    | Preview the generated web build                                     |
| `npm test`           | Run the Vitest suite once                                           |
| `npm run test:watch` | Run tests in watch mode                                             |
| `npm run lint`       | Run ESLint over the repository                                      |
| `npm run format`     | Format supported files with Prettier                                |
| `npx tsc --noEmit`   | Typecheck the web project; no dedicated npm script is defined       |

## Routes

| Route               | Access                               | Purpose                                                           |
| ------------------- | ------------------------------------ | ----------------------------------------------------------------- |
| `/`                 | Public                               | Entry route; redirects signed-in users to their landing page      |
| `/login`            | Public                               | Email/password sign-in                                            |
| `/appointments`     | `appointments.view`                  | Scheduled slots, booking, cancellations, and walk-ins             |
| `/appointments/:id` | `appointments.view`                  | Appointment details, billing, status, stage, and payments         |
| `/patients`         | `patients.view`                      | Patient search, registration, and today's stage queue             |
| `/patients/:id`     | `patients.view`                      | Patient profile, history, treatment plans, invoices, and payments |
| `/invoices`         | `invoices.view`                      | Invoice search, creation, and saved-invoice reprints              |
| `/pending`          | `billing.view`                       | Outstanding appointments and payment collection                   |
| `/dashboard`        | `dashboard.view`                     | Sales, collections, costs, trends, and summaries                  |
| `/expenses`         | `expenses.view` or `expenses.create` | Expense recording and listing                                     |
| `/staff`            | `staff.view`                         | Team, attendance, and payroll views based on grants               |
| `/settings`         | Owner + `settings.view`              | Clinic, services, slots, users, branding, and visibility settings |

Protected pages are nested under `src/routes/_app.tsx`. Navigation visibility and direct-route access are both checked. Database RLS and RPC guards remain the source of truth for enforcement.

## Authentication and Permissions

Access is resolved by `src/lib/auth.ts` from four sources:

1. `profiles`: active status and `access_revision`
2. `user_roles`: exactly one role per account: `owner`, `manager`, or `staff`
3. `clinic_user_permissions`: explicit module-action grants
4. `clinic_permission_catalog`: available permissions, manager defaults, and parent dependencies

Rules:

- **Owner:** full access; the only role that can manage users in Settings.
- **Manager:** starts with the manager preset, which can be adjusted per user.
- **Staff:** starts with no grants; access is explicitly assigned.
- **Inactive or missing membership:** the local session is signed out and access is denied.
- **Permission format:** `module.action`, where action is `view`, `create`, `edit`, or `delete`.
- **Modules:** dashboard, appointments, patients, billing, invoices, expenses, staff, attendance, payroll, and settings.
- **Dependencies:** actions can require `module.view`; removing a parent view grant also removes dependent grants.
- **Refresh behavior:** access refreshes periodically and on window focus. A changed `access_revision` clears the previous user's cached clinic data.

Owner-only user creation and access updates run through authenticated server functions in `src/lib/users.functions.ts`. The Worker verifies ownership and uses the service-role client only on the server.

## Core Workflows

### Appointments and Stages

- `book_appointment` creates a scheduled visit with one to three slots and an optional initial service.
- Additional services are saved with `set_appointment_extras`.
- Status changes use `clinic_set_appointment_status`.
- Pricing, discounts, and advances use `set_appointment_billing`.
- The patient stage queue moves a visit through registered, front desk, received, conducted, and approved using `set_appointment_stage`.
- Slotless visits are supported for walk-ins and remain visible in patient history and billing.
- Cancellations retain an optional reason and remain visible in the appointments view.

### Patients and Treatment Plans

- Patient records include contact details, gender, age, and visit history.
- Deletions go through `delete_clinic_record` with database-side permission checks.
- Treatment plans are created with `clinic_create_treatment_plan`.
- Sensitive record actions are gated by module permissions in addition to RLS.

### Billing, Invoices, and Payments

- Currency is whole Pakistani rupees (PKR).
- Appointment `total_amount` is the net payable amount after discount.
- `appointment_balance` provides paid totals, balances, and invoice presence.
- Payments are append-only and recorded with `cash`, `card`, or `bank_transfer` methods.
- New visit invoices use `save_visit_invoice` with a stable draft UUID for retry safety.
- A visit can have one saved invoice; later collections use `receive_appointment_payment`.
- Legacy walk-in invoices remain readable and continue to count in dashboard reporting.
- Printing or downloading a PDF-only invoice skips database writes and can work without a patient phone number.
- Saved invoice reprints are rebuilt from stored items and the latest non-voided payments.
- Voiding a payment requires `billing.delete` and a reason.

Dates and phone normalization are handled in `src/lib/format.ts` using the Asia/Karachi timezone and Pakistani mobile-number conventions.

### Staff and Payroll

- The Staff page separates Team, Attendance, and Payroll according to grants.
- Salary reads use guarded database views such as `clinic_staff_base_salary`.
- Payroll creation and salary payments are permission-checked on the server.
- Salary slips are generated client-side with jsPDF.

### Settings

Settings are stored in `app_settings` and merged with defaults from `src/lib/settings.ts`. Settings cover:

- Clinic name, address, phone, email, and PDF branding
- Services and appointment slots
- Invoice discount defaults and visibility
- Pending-page name visibility
- User roles, active status, and permission grants
- Hidden or visible clinic navigation pages

## Database and Schema Changes

Lovable manages the Supabase schema. Do not add or edit files under `supabase/migrations/` or `drizzle/` directly.

- `drizzle/` is a historical snapshot, not the live source of truth.
- `src/integrations/supabase/types.ts` is generated and may lag behind newer live schema objects.
- Use `src/lib/clinic-db.ts` for current views and RPC signatures missing from generated types.
- Request schema, RLS, trigger, and RPC changes through Lovable or the project owner.
- Review SQL artifacts in the repository before applying changes:
  - `lovable-user-permissions-review.md`
  - `lovable-user-permissions.review.sql`
  - `lovable-user-permissions.rollback.sql`
  - `lovable-invoice-installments.md`
  - `lovable-invoice-edits.sql`
  - `lovable-staff-payroll.sql`
  - `lovable-settings-phase-1.sql`

Do not apply SQL from the repository blindly. The live catalog must be checked because function overloads, grants, owners, and existing definitions can differ from the saved artifacts.

## PDF, Print, and Downloads

PDF generation lives in:

- `src/lib/invoice.ts`: branded invoice PDFs
- `src/lib/salary-slip.ts`: salary-slip PDFs
- `src/lib/clinic-pdf.ts`: shared headers, clinic branding, and PDF helpers
- `src/components/make-invoice.tsx`: invoice creation, print, and download
- `src/components/invoice-dialog.tsx`: legacy invoice preview and sharing/download fallback

### Web flow

- Download uses a temporary `Blob` URL and an `<a download>` element.
- Print opens a new window with `window.open("", "_blank")`, removes the opener, and navigates that window to the generated PDF blob.
- Print mode typically embeds the PDF creator's auto-print action and exposes Chromium's PDF toolbar for Print and Save.

### Electron flow

The desktop wrapper explicitly supports this flow:

- `about:blank` popups opened by the trusted app are allowed and isolated with the same secure web preferences.
- `blob:` navigation is allowed only when the blob belongs to the app origin.
- Built-in PDF viewing is enabled with `plugins: true`.
- Downloads are handled by the persistent Electron session and open a Save File dialog with a suggested filename and PDF filter.
- Native printing and Microsoft Print to PDF/Save as PDF remain available through Chromium's PDF viewer and Windows print dialog.

## Windows Desktop App

The `desktop/` folder contains a thin Electron wrapper. It loads the production site directly and does not contain or rebuild web-app code.

### Desktop Behavior

- App name: **Evergrace Clinic**
- Application ID: `com.webstudio880.evergrace`
- Production URL: `https://ever-grace.webstudio880.workers.dev/`
- Opens maximized with the menu bar hidden
- Window title is always `Evergrace Clinic`
- Persistent session partition: `persist:evergrace`, stored under the app's `userData` directory
- Single-instance lock focuses the existing window when opened again
- `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`
- Same-origin navigation only; external `https`, `mailto`, `tel`, and WhatsApp links open in the default handler
- Local offline screen with a **Retry** button when the main page cannot load
- Runtime data: `desktop/assets/icon.ico` and `desktop/assets/logo.png`
- Installer resources: `desktop/build/icon.ico`, generated from `public/logo.png` with sizes 16 through 256 px

### Build the Installer

Run these commands in Windows PowerShell:

```powershell
Set-Location D:\Ever-Grace\desktop
npm.cmd install
npm.cmd run icon   # optional; regenerates icon.ico files from public/logo.png
npm.cmd run dist
```

Output:

```text
D:\Ever-Grace\desktop\dist\Evergrace-Clinic-Setup-1.0.0.exe
```

The NSIS installer creates desktop and Start menu shortcuts and allows the user to choose the installation directory. The installer is unsigned unless a Windows code-signing certificate is configured, so SmartScreen may display a warning.

For development:

```powershell
Set-Location D:\Ever-Grace\desktop
npm.cmd start
```

Electron 45 downloads its development runtime on first launch.

### Desktop Verification Checklist

- Install the `.exe`; confirm desktop and Start menu shortcuts exist.
- Log in, fully close the app, reopen it, and confirm the session persists.
- Create a booking and verify it is saved.
- Print an invoice, use Save as PDF, and download the generated PDF.
- Disconnect the internet, launch the app, confirm the offline screen, reconnect, and click Retry.
- Launch the app a second time and confirm the existing window is focused instead of opening another window.

Regular web deployments are picked up automatically by the desktop wrapper because it loads the hosted URL. Rebuild the installer only when changing desktop code, icons, packaging, or the wrapped URL.

## Deployment

The production web app is deployed as the Cloudflare Worker named `ever-grace` at:

<https://ever-grace.webstudio880.workers.dev>

Deployment flow:

1. Install dependencies and build the app:

   ```powershell
   npm ci
   npm run build
   ```

2. Confirm the generated output exists under `.output/`:
   - `.output/server/index.mjs`
   - `.output/public/`

3. Deploy through Lovable's connected workflow, or by authorized maintainers with:

   ```powershell
   npx wrangler deploy
   ```

`wrangler.jsonc` points Wrangler at `.output/server/index.mjs` and binds `.output/public` through the `ASSETS` binding. Do not add compression in server code; Cloudflare compresses responses at the edge and double compression garbles the body.

The scheduled GitHub workflow `.github/workflows/keep-alive.yml` calls the Supabase `ping` RPC every three days and can also be run manually with `workflow_dispatch`.

## Testing and Quality Checks

Run the full test suite:

```powershell
npm test
```

Run TypeScript checking:

```powershell
npx tsc --noEmit
```

Run linting:

```powershell
npm run lint
```

Test coverage currently includes:

- Application routing and public/protected route behavior
- Invoice creation and PDF-only flows
- Staff payroll and salary-slip logic
- Permission SQL guard and rollback structure

The `desktop/` folder is explicitly excluded from the web TypeScript, ESLint, Prettier, and Vite paths. The web build outputs only the React/TanStack app into `.output/`.

If the repository contains untracked local build trees such as `android/app/build/`, run ESLint on the tracked web source instead of the repository root:

```powershell
npx eslint src vite.config.ts vitest.config.ts eslint.config.js
```

## Troubleshooting

### PowerShell blocks npm scripts

If PowerShell reports that `npm.ps1` cannot be loaded, use the command shim:

```powershell
npm.cmd run dev
```

### Vite rewrites `src/routeTree.gen.ts`

TanStack Router regenerates `src/routeTree.gen.ts`. Keep the generated file intact and do not edit it manually. If a build changes it without an intentional route change, inspect the diff before keeping or restoring it.

### Desktop app shows the offline screen

- Verify the production URL opens in a normal browser.
- Check internet connectivity, DNS, proxy, VPN, and firewall rules.
- Reconnect and click **Retry**.
- The offline page is local and does not require network access.

### PDF opens but printing options differ

- Use the Chromium PDF viewer's Print or Download buttons.
- On Windows, choose **Microsoft Print to PDF** or **Save as PDF** from the system print dialog.
- In the desktop app, download opens a native Save File dialog; accept the suggested filename or choose another location.

### No menu bar in the desktop app

This is intentional. Use in-app navigation and controls; the Electron application menu is removed.

### SmartScreen warning during installation

The current installer is not code-signed. Configure a trusted Windows code-signing certificate in electron-builder before distributing publicly.

### Electron development runtime is missing

Electron 45 downloads its runtime lazily on the first `npm start`. Run it from an environment with network access. Packaging with `npm run dist` downloads its own Electron distribution through electron-builder.

## Contributing Guardrails

This project is connected to Lovable and a live clinic database.

- Work on the current feature branch; do not force-push or rewrite pushed history.
- Keep commits scoped and leave the branch in a working state.
- Do not edit generated files, including `src/routeTree.gen.ts` and generated Supabase types.
- Do not add or edit `supabase/migrations/` or `drizzle/` directly.
- Request database, RLS, trigger, and RPC changes through Lovable.
- Keep `SUPABASE_SERVICE_ROLE_KEY`, `LOVABLE_CRON_SECRET`, and other secrets out of client code and Git.
- Keep model/API gateway calls server-side where applicable; never expose private API keys in browser code.
- Preserve TanStack file-based routing conventions in `src/routes/`.
- Do not add response compression in application or server routes.
- Keep `desktop/` as a thin wrapper; do not bundle or duplicate the web application there.
- Stage only files related to the task. Local Android/Capacitor wrappers, APKs, caches, `.output/`, and build logs are not part of normal web changes.

## Related Documentation

- [`claude.md`](claude.md): detailed project handoff, live-schema caveats, and billing rules
- [`AGENTS.md`](AGENTS.md): Lovable-managed files and repository rules
- [`src/routes/README.md`](src/routes/README.md): TanStack file-routing conventions
- [`lovable-user-permissions-review.md`](lovable-user-permissions-review.md): permission catalog, RPC audit, and deployment order
- [`lovable-invoice-installments.md`](lovable-invoice-installments.md): visit-invoice and installment database contract
- [`desktop/package.json`](desktop/package.json): Electron scripts and NSIS configuration
- [`desktop/main.js`](desktop/main.js): desktop security, session, navigation, and offline handling
