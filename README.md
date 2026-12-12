# Mersin–Syria Logistics (Phase 1)

Role-based operational and financial management system for cross-border cargo transit from origin countries through the Port of Mersin into Syria.

Built with **Next.js 16 (App Router, Cache Components)**, **React 19**, **TypeScript**, **Tailwind CSS v4**, and **Supabase** (Auth + TOTP MFA, PostgreSQL with Row-Level Security, and Private Storage).

---

## Implemented Scope (Phase 1 Delivery)

- **Authentication & Mandatory MFA (`/login`, `/mfa`)**:
  - Email/password login via server-side Supabase SSR (`httpOnly` cookies).
  - Mandatory AAL2 TOTP multi-factor authentication for `system_admin` and `accountant`.
  - TOTP factor enrollment (QR code + manual setup key) and returning login challenge/verification.
  - Bilingual `TR` (LTR, default) and `AR` (RTL) switcher persisted on `public.users.preferred_language`.
- **Dashboard (`/dashboard`)**:
  - Active/delivered shipment totals, 6-stage breakdown, recent shipments list, and role-gated financial KPIs (open receivables, total revenue, gross margin, pending expenses, outstanding loans) for management/finance roles only.
- **User Administration (`/admin/users`)**:
  - `system_admin` (AAL2) user listing, provisioning (`POST /api/admin/users`), role assignment, and account activation/deactivation (`PATCH /api/admin/users/[id]`) synced with Supabase Auth ban state and last-active-admin protection.
- **Contacts & Daily FX Rates (`/contacts`)**:
  - Client, vendor/carrier, and financier contacts (`contacts` + `contact_financial_profiles` + `v_contact_balances`).
  - Financial profiles, credit limits, balances, and daily FX rate management (`fx_rates`) restricted to `system_admin`, `accountant`, and `operations_manager` (read-only for manager).
- **Shipments Lifecycle (`/shipments`, `/shipments/[id]`)**:
  - Full 6-stage sequential progression (`at_origin` → `at_sea` → `at_mersin` → `customs_clearance` → `crossing` → `delivered`), admin-only stage corrections with audit reasons, operational notes, private document uploads (`shipment-documents` bucket, PDF/JPEG/PNG ≤ 10 MB, 5-minute signed URLs), and shipment P&L summary for authorized roles.
- **Shipment Expenses (`/expenses`)**:
  - Operations employees submit expenses (`submit_pending_shipment_expense` RPC) and private receipts (`expense-receipts` scoped to `${userId}/...`) via `v_my_shipment_expenses` without seeing FX rates or USD equivalents.
  - Accountants and System Administrators review via `v_shipment_expenses_financial`, adjust FX (`adjust_pending_expense_fx`), escalate, and approve/reject (`review_shipment_expense`).
- **Sales Invoices (`/invoices`)**:
  - 1 invoice = 1 shipment, 0% VAT enforcement, multi-line atomic issuance (`issue_sales_invoice` RPC), automatic credit-limit warning snapshots, balance/ageing views (`v_invoice_balances`), and printable `TR`/`AR` invoice detail view.

---

## Future Scope (Not Implemented in Current UI)

The underlying database tables, triggers, RLS policies, and reporting views exist in migrations `04`–`08`, while dedicated UI screens and write endpoints for the following sub-ledgers are deferred to a subsequent phase:

- Customer & vendor **Payments** and **Payment Allocations** (`payments`, `payment_allocations`, `v_payment_summaries`)
- Vendor **Purchases** (`purchases`)
- Interest-free & fee-free **Loans** (`loans`, loan disbursements & repayments — read-only outstanding total appears on `/dashboard` and `/contacts`)
- **Credit Notes**, **Refunds**, **Realized FX Entries**, **Opening Balances**, and **Financial Change Requests** (`credit_notes`, `refunds`, `realized_fx_entries`, `opening_balances`, `financial_change_requests`)

---

## Application Roles & Access Matrix

| Role | MFA Requirement | Operational Access | Financial / Admin Access |
| --- | --- | --- | --- |
| `system_admin` | **Required (AAL2)** | Full operational read/write + stage corrections | Full financial read/write, escalated expense decisions, user administration |
| `accountant` | **Required (AAL2)** | Read shipments; read/write contacts | FX rates, contact financial profiles, expense FX adjustment & review, sales invoices |
| `operations_manager` | Optional | Read-only operational views | Read-only financial KPIs, contacts balances, FX rates, expenses, invoices |
| `operations_employee` | Optional | Create/update client/vendor contacts, shipments, sequential stages, notes, docs | Submit own expenses & receipts only (FX/USD physically omitted); zero access to invoices, FX, P&L |
| `read_only_employee` | Optional | Read-only shipments (excluding finance), client/vendor directory, shipment docs | Zero access to expenses, receipts, FX rates, financial profiles, invoices, users |

---

## Security Architecture

- **Server-Side Auth & Canonical RBAC**: Session checks validate the authenticated user via Supabase SSR `getUser()` and resolve active status and role exclusively from `public.users` (`src/lib/auth/session.ts`, `src/lib/auth/guards.ts`), never trusting client headers or `user_metadata`.
- **HttpOnly Cookies & Signed Idle Timeout**: Session cookies (`sb-*`) enforce `httpOnly: true`; idle session tracking uses HMAC-SHA256 signed `msl_last_activity` bound to user ID via `AUTH_COOKIE_SECRET` (`src/lib/auth/http.ts`).
- **CSRF & Validation**: Mutating Route Handlers enforce strict same-origin `Origin` verification (`assertSameOrigin`) and reject unexpected JSON payload keys.
- **Database & Storage Enforcement**: PostgreSQL Row-Level Security + `is_mfa_satisfied()`, zero direct grants to `authenticated` on `shipment_expenses` (view + RPC isolation), immutable financial records, and private Storage buckets (`upsert: false`, signed URL TTL ≤ 300 seconds).
- **Server-Only Privileged Keys**: `SUPABASE_SECRET_KEY` and `AUTH_COOKIE_SECRET` are never imported by client components or exposed in `NEXT_PUBLIC_*` variables.

---

## Technologies

- **Framework**: Next.js `16.5.1` (Turbopack, App Router, `cacheComponents`, `partialPrefetching`)
- **UI**: React `19.3.1`, Tailwind CSS `v4`, TypeScript `^5`
- **Backend / DB**: Supabase (`@supabase/ssr`, `@supabase/supabase-js`, PostgreSQL 17, Auth TOTP, Private Storage)

---

## Setup Instructions

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment variables** in `.env.local` (never commit `.env.local`; configure secret values only in your local/hosting secret manager):

   Required variables (names only):
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - `SUPABASE_SECRET_KEY` (server-only)
   - `AUTH_COOKIE_SECRET` (server-only, random string of at least 32 characters)

   Optional rate-limiting variables for multi-instance deployments:
   - `RATE_LIMIT_REDIS_REST_URL`
   - `RATE_LIMIT_REDIS_REST_TOKEN`
   - `AUTH_RATE_LIMIT_ENABLED`
   - `AUTH_LOGIN_RATE_LIMIT_MAX`
   - `AUTH_LOGIN_RATE_LIMIT_WINDOW_SECONDS`
   - `AUTH_MFA_RATE_LIMIT_MAX`
   - `AUTH_MFA_RATE_LIMIT_WINDOW_SECONDS`

3. **Database Migrations (`supabase/migrations/`)**:
   Target your Staging Supabase project first (`supabase link --project-ref <STAGING_REF>`), review migrations `01`–`10`, and apply safely:
   - `20261208000001_identity_audit_and_security_helpers.sql`
   - `20261208000002_contacts_fx_and_opening_balances.sql`
   - `20261208000003_shipments_stages_notes_documents_and_categories.sql`
   - `20261208000004_invoices_purchases_expenses_and_loans.sql`
   - `20261208000005_payments_requests_credits_refunds_allocations_fx.sql`
   - `20261208000006_financial_triggers_and_workflows.sql`
   - `20261208000007_reporting_views.sql`
   - `20261208000008_rls_policies.sql`
   - `20261208000009_private_storage_buckets_and_policies.sql`
   - `20261212000010_issue_sales_invoice_rpc.sql` (atomic invoice + line-item issuance RPC satisfying deferred reconciliation triggers)

   Verify database integrity in Supabase SQL Editor with `supabase/tests/phase1_verification.sql`.

4. **Verify & Run Locally**:
   ```bash
   npx tsc --noEmit
   npm run lint
   npm run build
   npm run start
   ```
   Or for development: `npm run dev`.

   Check health endpoint: `GET /api/health/supabase`.

---

## Staging Demo Walkthrough

1. Open `/login` (switch between **TR** LTR and **AR** RTL anytime).
2. Sign in with your provisioned Staging System Administrator credentials.
3. Complete TOTP enrollment/verification on `/mfa` using an authenticator app to establish an `AAL2` session.
4. Explore seeded Staging demo records:
   - **Dashboard (`/dashboard`)**: View active/delivered totals, 6-stage breakdown, open receivables, revenue, gross margin, and pending expense count.
   - **Contacts & FX (`/contacts`)**: Review demo clients/vendors (`Al-Furat Trading Co.`, `Sham Mediterranean Imports`, `Toros Maritime & Customs Ltd.`, `Cilvegozu Overland Logistics`) and daily FX rates.
   - **Shipments (`/shipments`)**: Inspect `MSL-2026-101` (`delivered`), `MSL-2026-102` (`customs_clearance`), and `MSL-2026-103` (`at_sea`) including timelines, notes, and P&L cards.
   - **Expenses (`/expenses`)**: Review approved (`EXP-2026-101`, `EXP-2026-102`) and pending (`EXP-2026-103`) shipment expenses.
   - **Invoices (`/invoices`)**: View issued 0% VAT invoices (`INV-2026-101`, `INV-2026-102`) and open the printable `TR`/`AR` view.
   - **Users (`/admin/users`)**: Provision staff accounts across all 5 application roles.
