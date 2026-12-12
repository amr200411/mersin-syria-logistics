# Mersin Syria Logistics Management System — Database Design (PostgreSQL / Supabase)

**Document Status:** Draft v10 (Audited Final Phase 1 Specification) — Ready for SQL Migration *(no SQL migrations, database tables, Supabase resources, or application code have been created)*  
**Date:** 2026-12-08  
**Target Engine:** PostgreSQL 15+ (Supabase Auth + PostgreSQL RLS + Private Storage)  
**Source of Truth:** `docs/PROJECT_REQUIREMENTS.md` (Phase 1 Final Specification) and Excel Workbook `PIVOT_GUIDE` / Schema Baseline

> **Scope Note:** This document is a database design specification only. No application code, SQL migration files, database tables, package installations, or Supabase connections have been created.

---

## 1. Architectural Principles & Approved Rules

1. **Empty Production Launch & Detailed Opening Balances:** The Excel workbook contains dummy/test data only (used solely for development, testing, and reconciliation). Production launches empty; real opening balances are recorded explicitly in `opening_balances` (allowing multiple detailed items per contact and balance type—even with similar references, amounts, or dates—never auto-merged, triggering a duplicate warning + explicit user confirmation when potential duplicates are detected, and enforcing `amount_usd = ROUND(amount_original / fx_rate, 2)` and USD `fx_rate = 1` in PostgreSQL constraints). Entries are created by `accountant` and approved/rejected exclusively by `system_admin`.
2. **Supabase Auth, Mandatory MFA & Session Controls:** Authentication is handled by Supabase Auth (`auth.users`). Application table `public.users` links `1:1` to `auth.users(id)` and stores no `password_hash`, plus `preferred_language` (`'tr'` Turkish default or `'ar'` Arabic RTL). MFA (2FA) is **mandatory** for `system_admin` and `accountant` and available (optional) for all other roles, backed by secure session expiration and inactivity timeout policies.
3. **Strict Separation of Vendor Payable vs. Loan Payable & Interest-Free, Fee-Free Disbursement-Based Loan Liability:** Even when one contact holds both `is_vendor` and `is_financier`, vendor obligations (`purchases` + approved `shipment_expenses` + `vendor_payable` opening balances) and loan obligations (`loans` + `loan_payable` opening balances) use separate tables, separate `payment_kind` values, separate allocation constraints, and separate balance columns in `v_contact_balances` and `v_contact_ledger`. All Phase 1 loans are **USD-only, strictly interest-free, and fee-free** under `Shipment 1 : N Loans` with single or multi-installment disbursements (`SUM(disbursements) <= principal_usd`): a loan of `USD 10,000` disbursed obligates repaying **exactly `USD 10,000`**, **only actual disbursed principal** is recognized as an existing liability (undisbursed principal is excluded), and loan accounting tracks only approved principal, disbursed principal, principal repayments, and outstanding principal (`disbursed_principal_usd - principal_repaid_usd`).
4. **Contact Operational vs. Financial Privacy Split (`1 : 0..1`):** Operational contact fields sit in `contacts`, while sensitive financial fields (`is_financier`, `default_currency`, `collection_policy`, `credit_limit_usd`, `relationship_since`) sit in an optional `1 : 0..1` `contact_financial_profiles` table so RLS and server queries block `operations_employee` and `read_only_employee` from financial data while still allowing `operations_employee` to create/update operational contacts.
5. **USD Base, Multi-Currency Preservation & Server-Side Pending Expense FX:** Supported currencies are `USD`, `TRY`, `EUR`, and `SYP` (`loans` are strictly `USD`-only with all gold-backed fields/methods removed). Every monetary record preserves `currency`, `amount_original`, `fx_rate`, and `amount_usd`; `operations_employee` submits `currency` + `amount_original` only (`fx_rates` = `None`), and Next.js snapshots the official FX rate as of `expense_date` server-side—never altering historical snapshots when official rates update.
6. **Realized FX Isolated from Shipment Profitability & Active vs. Cancelled Reporting:** Realized FX gains and losses are captured in `realized_fx_entries` when non-USD obligations settle at a different rate than their original rate, keeping active `v_shipment_pnl.gross_margin_usd` independent of FX settlement variance and cash flow (`cash_gap_days`). Cancelled shipments are excluded from active operational `v_shipment_pnl` and tracked with non-recoverable sunk costs in a separate management/finance view (`v_cancelled_shipments`).
7. **Sequential 6-Stage Lifecycle, Append-Only Stage Corrections & Private Docs:** Preserves `at_origin` -> `at_sea` -> `at_mersin` -> `customs_clearance` -> `crossing` -> `delivered`. Normal progression is strictly sequential; historical `shipment_stage_events` are immutable, and exceptional stage corrections require an append-only `'correction'` event with a mandatory reason approved solely by `system_admin`. Documents (`PDF`, `JPG`, `PNG`, max `10 MB`) use private storage with role-gated access and no public URLs.
8. **Expense Governance & Configurable Categories:** Phase 1 uses predefined + `system_admin`-configurable `expense_categories` (while keeping historical expense category/FX snapshots intact). `operations_employee` submits expenses (`1:N` per shipment; split/non-shipment overhead excluded in Phase 1) as `pending`; `accountant` reviews (including snapshotted FX) and approves/rejects (or escalates to `system_admin`). Pending, rejected, and reversed expenses never affect `v_shipment_pnl` or vendor payables.
9. **Detailed Single-Shipment Tax-Free Invoices, Warning-Only Credit Limits & Controlled Reversals:** `sales_invoices` + `1..N` `sales_invoice_lines` issue atomically without unnecessary approval layers (`One Sales Invoice = Exactly One Shipment`, `subtotal = total`, zero VAT/sales tax in Phase 1; exceeding `credit_limit_usd` triggers a recorded warning only, never blocking issuance; printable `Turkish` LTR / `Arabic` RTL PDF). Invoice cancellations, credit notes, customer/vendor refunds, purchase cancellations, approved expense reversals, and sunk-cost-aware shipment cancellations require `financial_change_requests` prepared by `accountant` and approved solely by `system_admin`.
10. **Auditability, Localization, Exports & Least Privilege:** Access is governed by the 5 approved roles on both Next.js server and PostgreSQL RLS (`Turkish` default / `Arabic` RTL UI; role-gated `PDF`/`Excel`/`CSV` exports). Sensitive actions log to append-only `audit_logs` (visible to `system_admin` [all] and `accountant` [read-only]; inaccessible to all other roles).

---

## 2. Proposed Table Inventory & Excel Mapping (`22` Base Tables + `7` Reporting Views)

### 2.1 Base Tables

| # | Proposed Table | Origin | Purpose |
| :-: | :--- | :--- | :--- |
| 1 | `users` | **New System** | Application user profile linked `1:1` to Supabase `auth.users(id)`, storing single RBAC role, active flag, and `preferred_language` (`'tr'` default / `'ar'`; no `password_hash`). |
| 2 | `audit_logs` | **New System** | Append-only chronological record of sensitive actions, actor, timestamp, reason, and before/after values. |
| 3 | `contacts` | **Excel (`CONTACTS`)** | Operational contact details (name, phone, country, city, address, operational notes, `is_client`, `is_vendor`). |
| 4 | `contact_financial_profiles` | **New Split from `CONTACTS`** | Optional `1 : 0..1` sensitive financial profile (`is_financier`, `default_currency`, `collection_policy`, `credit_limit_usd`, `relationship_since`). |
| 5 | `opening_balances` | **New System** | Detailed real onboarding balances (`customer_receivable`, `customer_credit`, `vendor_payable`, `vendor_credit`, `loan_payable`); multiple items allowed even when similar (duplicate warning + user confirmation, no auto-merging); Accountant-submitted, System-Admin-approved. |
| 6 | `fx_rates` | **Excel (`FX_RATE`)** | Effective `units_per_usd` exchange rates for `USD`, `TRY`, `EUR`, and `SYP`. |
| 7 | `shipments` | **Excel (`SHIPMENTS`)** | Mersin corridor shipment master record, 6-stage lifecycle state, and controlled cancellation metadata. |
| 8 | `shipment_stage_events` | **Excel (`SHIPMENT_STAGE_EVENT`)** | Immutable chronological 6-stage events per shipment (sequential progressions plus `system_admin`-approved `'correction'` events with mandatory reason). |
| 9 | `shipment_notes` | **New System** | Operational notes attached to shipments. |
| 10 | `shipment_documents` | **New System** | Metadata and private storage paths (`PDF`/`JPG`/`PNG <= 10 MB`, no public URLs) for operational documents attached to shipments. |
| 11 | `sales_invoices` | **Excel (`SALES`)** | Direct-issue customer sales invoice headers (**1 invoice = 1 shipment**; no VAT/sales tax in Phase 1; warning-only credit-limit tracking), preserving `subtotal` & `total`. |
| 12 | `sales_invoice_lines` | **New System *(Detail Lines for `SALES`)*** | Detailed `1:N` invoice line items (`description`, `quantity`, `unit`, `unit_price_original`, `line_total_original`, `line_total_usd`), constrained via composite FK to match parent `sales_invoices.shipment_id`, plus optional client-allocation links; roll up to header `subtotal` and `total`. |
| 13 | `purchases` | **Excel (`PURCHASES`)** | Vendor purchase invoices/contracts (`1:N` per shipment; cancellable only via `financial_change_requests` with soft-reversed allocations). |
| 14 | `expense_categories` | **New System** | Predefined Phase 1 and `system_admin`-configurable shipment expense categories (`code`, `name_tr`, `name_ar`, `default_stage`, `is_active`). |
| 15 | `shipment_expenses` | **Excel (`SHIPMENT_EXPENSE`)** | Stage-tagged shipment expenses (`1:N` per shipment; `expense_categories` link + category & server-side FX snapshots; `pending`/`escalated`/`approved`/`rejected`/`reversed`). |
| 16 | `loans` | **Excel (`LOANS`)** | **USD-only, strictly interest-free & fee-free** shipment-clearing loans (`Shipment 1 : N Loans`; gold, `fee_pct`, `fee_usd`, and `total_due_usd` removed); stored status stays `'active'` until fully repaid; liability recognized strictly on actual `disbursed_principal_usd`. |
| 17 | `payments` | **Excel (`PAYMENTS`)** | Cash receipts/disbursements (`hawala`, `cheque`, `bank_transfer`, `cash`; gold removed; refund kinds added); links single or multi-tranche `loan_disbursement` directly to `loans(id)` via `disbursed_loan_id`. |
| 18 | `payment_allocations` | **Excel (`PAYMENT_ALLOCATIONS`)** | Allocation ledger connecting **payments or opening credit balances** to invoices, purchases, approved expenses, interest-free/fee-free loans (principal repayments only), opening payables, or refunds. |
| 19 | `realized_fx_entries` | **New System** | Realized FX gains/losses recorded separately from shipment gross margin. |
| 20 | `financial_change_requests` | **New System** | Accountant-prepared / System-Admin-approved workflow for invoice cancellations, credit notes, refunds, active purchase cancellations, approved expense reversals, and live-verified, sunk-cost-aware shipment cancellations. |
| 21 | `credit_notes` | **New System** | Approved reductions/returns on issued sales invoices preserving history (reduces invoice obligation; not a cash receipt). |
| 22 | `refunds` | **New System** | Approved customer and vendor refunds linked to requests and their actual cash payment records. |

### 2.2 Excel Reporting Tabs Mapped to PostgreSQL Views (`7` Views)

| Excel Reporting Tab / Report | Proposed PostgreSQL View | Primary `PIVOT_GUIDE` / Management Questions Covered |
| :--- | :--- | :--- |
| `INVOICE_FLAT` | `v_invoice_balances` | Q2 (Real chase list), Q10 (Currency exposure) |
| `PAYMENTS_FLAT` | `v_payment_summaries` | Q8 (Client payment behaviour), Q9 (Unmatched client money) |
| `LOAN_STATUS` | `v_loan_status` | Q7 (What I still owe my financiers: disbursed principal minus principal repayments) |
| `SHIPMENT_PNL` *(Active Shipments)* | `v_shipment_pnl` | Q3 (Cash gap days), Q4 (Margin by destination city), Q6 (Monthly financing dependency) |
| *(New Management & Finance Report)* | `v_cancelled_shipments` | Cancelled-shipment historical revenue/credits, non-recoverable sunk costs, and linked liabilities |
| `ACCOUNT_SUMMARY` | `v_contact_balances` | Q1 (Who owes / in credit), Q12 (Clients over credit limit) |
| `CONTACT_LEDGER` | `v_contact_ledger` | Q11 (Account movement over time for one contact) |
| `SHIPMENT_EXPENSE` | Base `shipment_expenses` (filtered `approval_status = 'approved'`) | Q5 (Where costs leak, by corridor stage & category) |

---

## 3. Mermaid ER Diagram

```mermaid
erDiagram
    users ||--o{ contacts : "creates"
    users ||--o{ contact_financial_profiles : "updates"
    users ||--o{ opening_balances : "creates or approves"
    users ||--o{ fx_rates : "enters"
    users ||--o{ expense_categories : "configures"
    users ||--o{ shipments : "creates"
    users ||--o{ shipment_stage_events : "logs or approves corrections"
    users ||--o{ shipment_notes : "writes"
    users ||--o{ shipment_documents : "uploads"
    users ||--o{ shipment_expenses : "submits or reviews"
    users ||--o{ sales_invoices : "issues"
    users ||--o{ purchases : "records"
    users ||--o{ loans : "records"
    users ||--o{ payments : "records"
    users ||--o{ payment_allocations : "allocates"
    users ||--o{ financial_change_requests : "prepares or approves"
    users ||--o{ audit_logs : "acts"

    expense_categories ||--o{ shipment_expenses : "categorizes"
    shipment_stage_events |o--o{ shipment_stage_events : "corrects"

    contacts ||--o| contact_financial_profiles : "optional financial profile"
    contacts ||--o{ opening_balances : "has opening balance"
    contacts ||--o{ sales_invoices : "billed as client"
    contacts ||--o{ purchases : "billed as vendor"
    contacts ||--o{ shipment_expenses : "paid as vendor"
    contacts ||--o{ loans : "lends as financier"
    contacts ||--o{ payments : "counterparty"
    contacts ||--o{ credit_notes : "client"
    contacts |o--o{ financial_change_requests : "party (null for shipment cancel)"
    contacts ||--o{ refunds : "counterparty"
    contacts ||--o{ realized_fx_entries : "counterparty"

    shipments ||--o{ shipment_stage_events : "tracks 6 stages"
    shipments ||--o{ shipment_notes : "has notes"
    shipments ||--o{ shipment_documents : "has documents"
    shipments ||--o{ sales_invoices : "billed via"
    shipments ||--o{ purchases : "incurs"
    shipments ||--o{ shipment_expenses : "incurs"
    shipments ||--o{ loans : "cleared by (1:N)"
    loans ||--o{ payments : "disbursed via"

    payments ||--o{ payment_allocations : "source payment"
    opening_balances ||--o{ payment_allocations : "source credit or target payable"
    sales_invoices ||--o{ sales_invoice_lines : "itemized into (1:N)"
    shipments ||--o{ sales_invoice_lines : "same shipment as parent invoice"
    sales_invoices ||--o{ payment_allocations : "target invoice"
    purchases ||--o{ payment_allocations : "target purchase"
    shipment_expenses ||--o{ payment_allocations : "target expense"
    loans ||--o{ payment_allocations : "target loan"
    refunds ||--o{ payment_allocations : "consumes unapplied credit"

    sales_invoices ||--o{ credit_notes : "reduces obligation"
    sales_invoices ||--o{ financial_change_requests : "cancellation or credit request"
    purchases ||--o{ financial_change_requests : "cancellation request"
    shipment_expenses ||--o{ financial_change_requests : "reversal request"
    shipments ||--o{ financial_change_requests : "cancellation request"
    financial_change_requests ||--o| credit_notes : "authorizes"
    financial_change_requests ||--o| refunds : "authorizes"
    credit_notes ||--o{ refunds : "optional context"
    opening_balances ||--o{ refunds : "source opening credit"
    payments ||--o{ refunds : "source or cash payout"
    payment_allocations ||--o{ realized_fx_entries : "generates FX diff"
```

---

## 4. Detailed Table Definitions

> **Precision Standard:** USD amounts use `NUMERIC(18, 2)`; original-currency amounts use `NUMERIC(20, 2)` (accommodating high-denomination `SYP` values safely); FX rates (`units_per_usd`) use `NUMERIC(18, 6)`. All timestamps use `TIMESTAMPTZ` in UTC.

### 4.1 Identity, Supabase Auth, RBAC & Audit

#### `users` *(New System)*
- **Purpose:** Application user profile linked `1:1` to Supabase `auth.users(id)`. Stores the user's single assigned role, active flag, and interface language preference; stores **no** `password_hash` (managed exclusively by Supabase Auth).
- **Columns:**
  - `id` `UUID` — **PK, FK -> `auth.users(id)` ON DELETE RESTRICT**
  - `email` `TEXT NOT NULL` *(mirrored from `auth.users.email` on provisioning/sync)*
  - `full_name` `TEXT NOT NULL`
  - `role` `TEXT NOT NULL` — `CHECK (role IN ('system_admin', 'operations_manager', 'accountant', 'operations_employee', 'read_only_employee'))`
  - `preferred_language` `TEXT NOT NULL DEFAULT 'tr'` — `CHECK (preferred_language IN ('tr', 'ar'))` *(Turkish initial default; user-selectable Turkish or Arabic RTL)*
  - `is_active` `BOOLEAN NOT NULL DEFAULT true`
  - `last_login_at` `TIMESTAMPTZ NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:** `UNIQUE (LOWER(email))` functional index; `INDEX (role, is_active)`.
- **Role Storage, Retrieval, MFA & Session Security:**
  - `public.users.role` is the canonical RBAC source of truth (optionally mirrored to `auth.users.raw_app_meta_data` by server/admin tooling—**never** `user_metadata`, which clients can modify).
  - **MFA & Session Expiration Policies:** `system_admin` and `accountant` require verified MFA (`AAL2` TOTP factor checked both by Next.js auth middleware/server actions and as defense-in-depth in PostgreSQL RLS via `public.is_mfa_satisfied()` requiring `auth.jwt() ->> 'aal' = 'aal2'` across all business tables and reporting views, while permitting an `AAL1` session to complete its MFA challenge); MFA is available (optional) for `operations_manager`, `operations_employee`, and `read_only_employee`. All roles enforce secure session expiration and sliding inactivity timeouts via Supabase Auth + server session validation.
  - **Safe `SECURITY DEFINER` Helper (`public.current_app_role()`):**
    - Implemented as `CREATE FUNCTION public.current_app_role() RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''` (or `public, pg_temp` with all objects strictly schema-qualified as `public.users`).
    - **Controlled Ownership:** Owned by a dedicated schema-owner/migration role (e.g., `postgres`) with privileges to read `public.users` without triggering recursive RLS evaluation on `public.users`.
    - **No Caller Parameters & No Client Metadata:** Takes zero arguments, calls `auth.uid()` internally, and runs `SELECT u.role FROM public.users u WHERE u.id = auth.uid() AND u.is_active = true` (returning `NULL` if unauthenticated, missing, or inactive). It **never** trusts `auth.jwt() -> 'user_metadata'`.
    - **`EXECUTE` Permissions:** `REVOKE ALL ON FUNCTION public.current_app_role() FROM PUBLIC, anon;` and `GRANT EXECUTE ON FUNCTION public.current_app_role() TO authenticated;` (plus `service_role` if needed).
  - **Self-elevation & Roster Privacy Prevention:** Non-`system_admin` RLS `SELECT` on `public.users` is scoped to the caller's own row (`id = auth.uid()`); creator/reviewer display names in server reports are projected safely via server queries without exposing other users' emails, roles, or `last_login_at`. Authenticated users may update **only** their own `preferred_language` (`'tr'` / `'ar'`); only `system_admin` (via admin-only server endpoints / RLS `INSERT`/`UPDATE` policies) can create users or change `role` and `is_active`. A `BEFORE UPDATE` trigger + RLS `WITH CHECK` policy rejects any attempt by a non-`system_admin` user to modify `role`, `is_active`, or `email` (or alter their own `role`/`is_active`), while locking active admin rows (`SELECT id FROM public.users WHERE role = 'system_admin' AND is_active = true FOR UPDATE`) to prevent the last active `system_admin` (or two concurrent admins) from deactivating/demoting the final admin account.

#### `audit_logs` *(New System)*
- **Purpose:** Append-only audit log for sensitive actions (auth events, user/role changes, opening balances, expense approvals/rejections/escalations, manual allocation overrides with reason, FX edits, cancellations, credit notes, and refunds). Visible only to `system_admin` (all) and `accountant` (read-only).
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `occurred_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `actor_user_id` `UUID NULL` — **FK -> `users(id)`** *(nullable only for unauthenticated failed login attempts)*
  - `actor_role` `TEXT NULL` *(snapshot of role at execution time)*
  - `action` `TEXT NOT NULL` *(e.g., `user_created`, `role_changed`, `expense_approved`, `allocation_override`, `credit_note_approved`, `refund_approved`, `invoice_cancelled`)*
  - `entity_type` `TEXT NOT NULL`
  - `entity_id` `TEXT NOT NULL`
  - `reason` `TEXT NULL`
  - `before_values` `JSONB NULL`
  - `after_values` `JSONB NULL`
  - `metadata` `JSONB NULL`
- **Constraints & Indexes:**
  - `INDEX (occurred_at DESC)`
  - `INDEX (entity_type, entity_id, occurred_at DESC)`
  - `INDEX (actor_user_id, occurred_at DESC)`
  - `INDEX (action, occurred_at DESC)`
- **Enforcement Note:** Application DB roles (`PUBLIC`, `anon`, and `authenticated` PostgREST callers) must have **direct client `INSERT`, `UPDATE`, and `DELETE` revoked** on `audit_logs` (written strictly by DB triggers and privileged server actions / `SECURITY DEFINER` helpers), reinforced by a PostgreSQL `BEFORE UPDATE OR DELETE` trigger raising an exception. Absolute cryptographic immutability is not claimed unless WORM/external log anchoring is added later.

---

### 4.2 Contacts, Financial Profiles & Opening Balances

#### `contacts` *(Excel `CONTACTS` — Operational Portion)*
- **Purpose:** Stores operational identity and contact details for customers, vendors, and financiers. `operations_employee` can view, create, and edit operational records for clients/vendors here; pure financier contacts (`is_client = false AND is_vendor = false`) are hidden from operational roles via RLS and server queries.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `name` `TEXT NOT NULL`
  - `phone` `TEXT NULL`
  - `country` `TEXT NULL`
  - `city` `TEXT NULL`
  - `address` `TEXT NULL`
  - `operational_notes` `TEXT NULL`
  - `is_client` `BOOLEAN NOT NULL DEFAULT false`
  - `is_vendor` `BOOLEAN NOT NULL DEFAULT false`
  - `is_active` `BOOLEAN NOT NULL DEFAULT true`
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `UNIQUE (LOWER(TRIM(name)))`
  - `INDEX (is_client, is_vendor, is_active)`

#### `contact_financial_profiles` *(New Optional `1 : 0..1` Split from `CONTACTS`)*
- **Purpose:** Isolates sensitive financial attributes (`is_financier`, credit limits, collection policy, default currency) from operational staff.
  - **Mandatory vs. Optional:** This record is **optional (`1 : 0..1`)** at initial operational contact creation so `operations_employee` can create a client or vendor in `contacts` without touching financial data. However, a `contact_financial_profiles` record is **mandatory before any financial transaction** (`sales_invoices`, `purchases`, `loans`, `payments`, `opening_balances`) can reference that contact.
  - **Access Control:** `operations_employee` and `read_only_employee` have **zero access** (`SELECT`/`INSERT`/`UPDATE`/`DELETE` all denied in both RLS and server actions). Only `accountant` and `system_admin` can create or update financial profiles (`operations_manager` has `SELECT` only).
- **Columns:**
  - `contact_id` `BIGINT` — **PK, FK -> `contacts(id)`**
  - `is_financier` `BOOLEAN NOT NULL DEFAULT false`
  - `default_currency` `TEXT NOT NULL DEFAULT 'USD'` — `CHECK (default_currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `collection_policy` `TEXT NOT NULL DEFAULT 'standard'` — `CHECK (collection_policy IN ('standard', 'relationship', 'no_chase'))`
  - `credit_limit_usd` `NUMERIC(18, 2) NOT NULL DEFAULT 0` — `CHECK (credit_limit_usd >= 0)`
  - `relationship_since` `SMALLINT NULL` — `CHECK (relationship_since IS NULL OR (relationship_since BETWEEN 1950 AND 2100))`
  - `financial_notes` `TEXT NULL`
  - `updated_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `INDEX (is_financier, collection_policy)`
  - *Note:* `no_chase` does **not** force `credit_limit_usd = 0`; a `no_chase` client simply has no due date and is excluded from collection chasing.

#### `opening_balances` *(New System)*
- **Purpose:** Captures real pre-system opening balances during onboarding (empty production launch) without silently fabricating historical invoices or payments. Supports **multiple detailed opening balance records for the same `contact_id` and `balance_type`**, even when references, amounts, or dates are similar. Records are **never automatically merged**; every record preserves its own unique `opening_ref`, history, and audit trail, while duplicate-warning confirmation protects against accidental double-entry.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `opening_ref` `TEXT NOT NULL UNIQUE` *(system-generated unique identifier, e.g., `OB-1`, preserving every record independently)*
  - `contact_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `balance_type` `TEXT NOT NULL` — `CHECK (balance_type IN ('customer_receivable', 'customer_credit', 'vendor_payable', 'vendor_credit', 'loan_payable'))`
  - `effective_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)`
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)`
  - `reference` `TEXT NULL` *(external historical document/voucher identifier when available)*
  - `notes` `TEXT NULL` *(historical description/context; mandatory whenever `reference` is `NULL` or blank)*
  - `duplicate_warning_acknowledged` `BOOLEAN NOT NULL DEFAULT false` *(must be `true` when the system warns of a potential duplicate by similar `reference`, `amount_original`, or `effective_date` for the same contact/type and the user confirms saving)*
  - `duplicate_warning_note` `TEXT NULL` *(optional context explaining why a warned similar entry is intentionally distinct)*
  - `approval_status` `TEXT NOT NULL DEFAULT 'pending'` — `CHECK (approval_status IN ('pending', 'approved', 'rejected'))`
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `approved_by` `UUID NULL` — **FK -> `users(id)`** *(reviewer: `system_admin` only; `approved_by <> created_by` whenever created by `accountant`)*
  - `approved_at` `TIMESTAMPTZ NULL`
  - `approval_note` `TEXT NULL` *(mandatory rejection reason when `approval_status = 'rejected'`)*
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - **Currency & USD Math Consistency (`DB CHECK`):**
    - `CHECK (balance_type <> 'loan_payable' OR currency = 'USD')`
    - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd))`
    - `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))` *(database-level guarantee across all currencies; for `'USD'`, `fx_rate = 1` enforces `amount_usd = amount_original`)*
  - **Mandatory Reference or Description:** `CHECK (NULLIF(BTRIM(reference), '') IS NOT NULL OR NULLIF(BTRIM(notes), '') IS NOT NULL)` *(every opening balance record must carry a clear external `reference`, a descriptive `notes` explanation, or both)*
  - **Approval Completeness:**
    - `CHECK (approval_status = 'pending' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))`
    - `CHECK (approval_status <> 'rejected' OR NULLIF(BTRIM(approval_note), '') IS NOT NULL)`
  - **Multiple Itemized Records & Duplicate Warning Policy (No Auto-Merging):**
    - Multiple detailed rows for the same `(contact_id, balance_type)`—even when details are similar—are allowed and stored independently with their own `opening_ref`, `effective_date`, `reference`, `notes`, and audit history (never merged).
    - **Potential-Duplicate Detection & Mandatory Confirmation:** Before inserting (or editing while `pending`), the server checks existing `pending`/`approved` rows for the same `(contact_id, balance_type)` for matching or similar `reference` (case-insensitive / normalized trim), matching `amount_original`, or matching `effective_date`. If any potential duplicate is detected, the save requires `duplicate_warning_acknowledged = true` after displaying the warning and obtaining explicit user confirmation; a `BEFORE INSERT OR UPDATE` trigger reinforces this by checking for identical `(contact_id, balance_type, effective_date, currency, amount_original)` or exact normalized `reference` matches and rejecting the write unless `NEW.duplicate_warning_acknowledged = true`.
  - **Counterparty Role & Profile Integrity:** `BEFORE INSERT OR UPDATE` trigger verifies `EXISTS (SELECT 1 FROM contact_financial_profiles WHERE contact_id = NEW.contact_id)` and matching role flag (`is_client = true` for `customer_receivable`/`customer_credit`, `is_vendor = true` for `vendor_payable`/`vendor_credit`, `is_financier = true` for `loan_payable`).
  - `INDEX (contact_id, balance_type, approval_status, effective_date)`
  - `INDEX (contact_id, balance_type, amount_original)`
  - `INDEX (approval_status, effective_date)`
- **Opening Balance Governance, Approval & Audit Logging:**
  - **Create / Submit (`accountant` / `system_admin`):** `accountant` may create and submit `opening_balances` (and edit/correct rows only while `approval_status = 'pending'`). `operations_manager` has read-only access; `operations_employee` and `read_only_employee` have zero access.
  - **Approve / Reject (`system_admin` Only — Self-Approval Prohibited):**
    - **Only `system_admin`** may approve or reject `opening_balances`. `accountant` cannot approve or reject any `opening_balances` row—including their own submissions.
    - **Application Authorization:** Server actions/API routes enforce `role === 'system_admin'` on approve/reject endpoints, verify `reviewer.id !== record.created_by` whenever the record was submitted by `accountant`, validate transition `pending -> approved | rejected`, and require `approval_note` on rejection.
    - **Database RLS & Trigger Enforcement:**
      - RLS `INSERT` allows `accountant` only with `WITH CHECK (approval_status = 'pending' AND approved_by IS NULL AND approved_at IS NULL AND created_by = auth.uid())`, and `system_admin`.
      - RLS `UPDATE` splits policies by role: `accountant` can update only while `USING (approval_status = 'pending')` AND `WITH CHECK (approval_status = 'pending' AND approved_by IS NULL AND approved_at IS NULL)`; only `public.current_app_role() = 'system_admin'` can transition `approval_status` to `'approved'` or `'rejected'`.
      - `BEFORE INSERT OR UPDATE OR DELETE` trigger enforces: only `public.current_app_role() = 'system_admin'` may transition `approval_status` out of `'pending'`; stamps `NEW.approved_by = auth.uid()` and `NEW.approved_at = now()`; blocks `NEW.approved_by = OLD.created_by` when submitted by an `accountant`; enforces duplicate-warning confirmation flag on matching entries; locks rows permanently against mutation once `'approved'` or `'rejected'`; and blocks `DELETE`.
  - **Audit Logging & Reporting Independence:** Every creation (`opening_balance_created`), pending revision (`opening_balance_updated`), approval (`opening_balance_approved`), and rejection (`opening_balance_rejected`) inserts an append-only `audit_logs` record capturing `actor_user_id` (creator on submit, `system_admin` reviewer on decision), `occurred_at`, `entity_type = 'opening_balances'`, `entity_id = opening_ref`, decision/action & `reason` (`approval_note`), `before_values` / `after_values`, and `metadata` (including `duplicate_warning_acknowledged` and matched candidate IDs when warned). Only `approval_status = 'approved'` records feed `v_contact_balances`, `v_contact_ledger` (as distinct itemized lines), FIFO allocation, and credits, aggregating cleanly without double-counting.

---

### 4.3 Foreign Exchange

#### `fx_rates` *(Excel `FX_RATE`)*
- **Purpose:** Stores official reference exchange rates (`units_per_usd`) by date for `USD`, `TRY`, `EUR`, and `SYP`.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `rate_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `units_per_usd` `NUMERIC(18, 6) NOT NULL` — `CHECK (units_per_usd > 0)`
  - `entered_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `UNIQUE (rate_date, currency)`
  - `CHECK (currency <> 'USD' OR units_per_usd = 1)`
  - `INDEX (currency, rate_date DESC)`

---

### 4.4 Shipments, Stages, Operational Notes & Documents

#### `shipments` *(Excel `SHIPMENTS`)*
- **Purpose:** Master operational record for Mersin-corridor shipments.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `ref_code` `TEXT NOT NULL UNIQUE` *(e.g., `MER-26-001`)*
  - `origin_country` `TEXT NOT NULL`
  - `port_of_entry` `TEXT NOT NULL DEFAULT 'Mersin'`
  - `border_crossing` `TEXT NULL` *(e.g., `Tal Abyad`, `Bab al-Salam`, `Jarablus`, `Kassab`, `Bab al-Hawa`)*
  - `destination_city` `TEXT NOT NULL`
  - `destination_country` `TEXT NOT NULL DEFAULT 'Syria'`
  - `carrier_contact_id` `BIGINT NULL` — **FK -> `contacts(id)`**
  - `containers` `INTEGER NOT NULL DEFAULT 0` — `CHECK (containers >= 0)`
  - `weight_kg` `NUMERIC(14, 2) NOT NULL DEFAULT 0` — `CHECK (weight_kg >= 0)`
  - `goods_description` `TEXT NOT NULL`
  - `etd_origin` `DATE NULL`
  - `ata_mersin` `DATE NULL`
  - `customs_cleared_date` `DATE NULL`
  - `border_crossed_date` `DATE NULL`
  - `delivered_date` `DATE NULL`
  - `current_stage` `TEXT NOT NULL DEFAULT 'at_origin'` — `CHECK (current_stage IN ('at_origin', 'at_sea', 'at_mersin', 'customs_clearance', 'crossing', 'delivered'))`
  - `record_status` `TEXT NOT NULL DEFAULT 'active'` — `CHECK (record_status IN ('active', 'cancelled'))`
  - `cancelled_by` `UUID NULL` — **FK -> `users(id)`** *(only `system_admin` via approved `shipment_cancellation` request)*
  - `cancelled_at` `TIMESTAMPTZ NULL`
  - `cancellation_request_id` `BIGINT NULL` — **FK -> `financial_change_requests(id)`** *(added via ordered migration / `ALTER TABLE`)*
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `CHECK ((record_status = 'active' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancellation_request_id IS NULL) OR (record_status = 'cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_request_id IS NOT NULL))`
  - **Cancellation Trigger Integrity:** `BEFORE UPDATE` validates `record_status` may transition `'active' -> 'cancelled'` only via an `'approved'` `financial_change_requests` (`shipment_cancellation`) row matching `shipment_id`, with `cancelled_by = request.reviewed_by` (`system_admin`) and mandatory pre-condition verification (Section 6.5).
  - `INDEX (current_stage, record_status)`
  - `INDEX (destination_city, etd_origin DESC)`
  - `INDEX (carrier_contact_id)`

#### `shipment_stage_events` *(Excel `SHIPMENT_STAGE_EVENT` — Append-Only with Admin Correction Events)*
- **Purpose:** Immutable chronological 6-stage lifecycle event log preserving sequential progression and `system_admin`-approved exception corrections without editing or deleting historical stage records.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`**
  - `stage` `TEXT NOT NULL` — `CHECK (stage IN ('at_origin', 'at_sea', 'at_mersin', 'customs_clearance', 'crossing', 'delivered'))`
  - `event_date` `DATE NOT NULL`
  - `event_kind` `TEXT NOT NULL DEFAULT 'progression'` — `CHECK (event_kind IN ('progression', 'correction'))`
  - `corrects_event_id` `BIGINT NULL` — **FK -> `shipment_stage_events(id)`** *(required when `event_kind = 'correction'`)*
  - `correction_reason` `TEXT NULL` *(mandatory non-empty explanation when `event_kind = 'correction'`)*
  - `approved_by` `UUID NULL` — **FK -> `users(id)`** *(only `system_admin` when `event_kind = 'correction'`)*
  - `note` `TEXT NULL`
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints, Triggers & Indexes:**
  - `CHECK ((event_kind = 'progression' AND corrects_event_id IS NULL AND approved_by IS NULL) OR (event_kind = 'correction' AND corrects_event_id IS NOT NULL AND approved_by IS NOT NULL AND NULLIF(BTRIM(correction_reason), '') IS NOT NULL))`
  - **Append-Only Immutability:** `BEFORE UPDATE OR DELETE` trigger blocks every edit/delete on `shipment_stage_events` forever.
  - **Sequential Progression & Correction Authorization Trigger (`BEFORE INSERT`):**
    - Rejects any new stage event (`progression` or `correction`) when target `shipments.record_status = 'cancelled'`.
    - Normal `'progression'` events (by `operations_employee` or `system_admin`) must follow the defined sequence (`at_origin` -> `at_sea` -> `at_mersin` -> `customs_clearance` -> `crossing` -> `delivered`) and update `shipments.current_stage = NEW.stage`.
    - Exceptional `'correction'` events are restricted exclusively to `public.current_app_role() = 'system_admin'`, stamp `approved_by = auth.uid()`, verify `corrects_event_id` belongs to the same `shipment_id`, synchronize `shipments.current_stage = NEW.stage`, and write `shipment_stage_corrected` to `audit_logs` with `before_values`/`after_values`, `reason`, and `corrects_event_id`.
  - `INDEX (shipment_id, event_date, id)`.

#### `shipment_notes` *(New System)*
- **Purpose:** Operational notes entered on shipments (separate from financial comments).
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`**
  - `content` `TEXT NOT NULL` — `CHECK (LENGTH(TRIM(content)) > 0)`
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Indexes:** `INDEX (shipment_id, created_at DESC)`. *(New notes/uploads are blocked on `record_status = 'cancelled'` shipments.)*

#### `shipment_documents` *(New System — Private Storage)*
- **Purpose:** Metadata for operational files attached to shipments, referencing a **private** object storage bucket with zero public URLs.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`**
  - `file_name` `TEXT NOT NULL`
  - `document_type` `TEXT NULL`
  - `mime_type` `TEXT NOT NULL` — `CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png'))` *(PDF, JPG, PNG only in Phase 1; verified by server magic-byte/MIME inspection at upload)*
  - `file_size_bytes` `BIGINT NOT NULL` — `CHECK (file_size_bytes > 0 AND file_size_bytes <= 10485760)` *(max `10 MB` per file)*
  - `storage_path` `TEXT NOT NULL UNIQUE` *(private bucket key; never exposed as a public URL—served strictly via role-verified short-lived signed URLs (`TTL <= 5 minutes`) or authenticated server proxy)*
  - `uploaded_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Indexes:** `INDEX (shipment_id, created_at DESC)`. *(Downloads verified by role/auth; new uploads blocked when `shipments.record_status = 'cancelled'`.)*

---

### 4.5 Sales Invoices, Purchases & Shipment Expenses

#### `sales_invoices` *(Excel `SALES` — Extended with Line-Item Derived Subtotal & Total)*
- **Purpose:** Simple, direct-issue customer sales invoice header (**One Sales Invoice = Exactly One Shipment**; cross-shipment invoices are explicitly out of scope for Phase 1). Issued atomically with `1..N` `sales_invoice_lines` rows under the confirmed Phase 1 rule that **sales invoices are issued without VAT or other sales tax** (`subtotal` equals `total`, summed strictly from line items; zero tax columns, calculations, rates, or tax workflows in Phase 1, while keeping `subtotal_*` distinct from `amount_*` to preserve clean extensibility if tax support is ever needed in a future version). Cannot be silently deleted.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `invoice_ref` `TEXT NOT NULL UNIQUE` *(e.g., `SALE-1`)*
  - `client_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`**
  - `invoice_date` `DATE NOT NULL`
  - `weight_share_kg` `NUMERIC(14, 2) NULL` — `CHECK (weight_share_kg IS NULL OR weight_share_kg >= 0)` *(header-level weight summary / optional total share across lines)*
  - `container_share` `NUMERIC(10, 2) NULL` — `CHECK (container_share IS NULL OR container_share >= 0)` *(header-level container summary / optional total share across lines)*
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `subtotal_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (subtotal_original > 0)` *(calculated strictly as `SUM(sales_invoice_lines.line_total_original)`)*
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)`
  - `subtotal_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (subtotal_usd > 0)` *(booked USD subtotal: `ROUND(subtotal_original / fx_rate, 2)`)*
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)` *(invoice total in original currency; equals `subtotal_original` in Phase 1 since invoices have no VAT/sales tax)*
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)` *(invoice total in USD: `ROUND(amount_original / fx_rate, 2)`; equals `subtotal_usd` in Phase 1 since invoices have no VAT/sales tax)*
  - `payment_terms_days` `SMALLINT NOT NULL DEFAULT 0` — `CHECK (payment_terms_days >= 0)`
  - `due_date` `DATE NULL` *(assigned from `contact_financial_profiles.collection_policy`: `NULL` when `no_chase`; `invoice_date + payment_terms_days` when `standard` or `relationship`)*
  - `status` `TEXT NOT NULL DEFAULT 'issued'` — `CHECK (status IN ('issued', 'cancelled'))`
  - `cancelled_by` `UUID NULL` — **FK -> `users(id)`** *(only `system_admin` via approved `financial_change_requests`)*
  - `cancelled_at` `TIMESTAMPTZ NULL`
  - `cancellation_request_id` `BIGINT NULL` — **FK -> `financial_change_requests(id)`** *(added via `ALTER TABLE` or ordered migration)*
  - `credit_limit_warning_triggered` `BOOLEAN NOT NULL DEFAULT false` *(records warning when `projected_balance_at_issue_usd > credit_limit_at_issue_usd`; warning-only—never blocks issuance)*
  - `credit_limit_at_issue_usd` `NUMERIC(18, 2) NULL`
  - `projected_balance_at_issue_usd` `NUMERIC(18, 2) NULL`
  - `notes` `TEXT NULL`
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `UNIQUE (id, shipment_id)` *(composite superkey enabling `sales_invoice_lines` to enforce `One Sales Invoice = Exactly One Shipment` declaratively via composite FK)*
  - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND subtotal_original = subtotal_usd AND amount_original = amount_usd))`
  - `CHECK (subtotal_usd = ROUND(subtotal_original / fx_rate, 2) AND amount_usd = ROUND(amount_original / fx_rate, 2))`
  - `CHECK (amount_original = subtotal_original AND amount_usd = subtotal_usd)` *(confirmed Phase 1 no-VAT/no-sales-tax rule: invoice subtotal equals invoice total; zero tax columns, calculations, rates, or tax workflows in Phase 1)*
  - `CHECK (NOT credit_limit_warning_triggered OR (credit_limit_at_issue_usd IS NOT NULL AND projected_balance_at_issue_usd IS NOT NULL))`
  - `CHECK ((status = 'issued' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancellation_request_id IS NULL) OR (status = 'cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_request_id IS NOT NULL))`
  - **Cancellation & Counterparty/Active-Shipment Trigger Integrity:** `BEFORE INSERT` enforces `contacts.is_client = true` on `client_id`, `EXISTS (SELECT 1 FROM contact_financial_profiles WHERE contact_id = client_id)`, and `shipments.record_status = 'active'` on `shipment_id`. `BEFORE UPDATE` verifies `status` may transition `'issued' -> 'cancelled'` only when linked to an `'approved'` `financial_change_requests` (`invoice_cancellation`) row for that exact `sales_invoice_id`, with `cancelled_by = request.reviewed_by` (`system_admin`) and `cancelled_at >= request.reviewed_at`.
  - `INDEX (client_id, status, invoice_date)`
  - `INDEX (shipment_id, status)`
  - `INDEX (status, due_date)`
- **Collection Policy, Warning-Only Credit Limit & Printable Invoice PDF Rules:**
  - **Collection Policy:** On invoice creation, the server reads `contact_financial_profiles.collection_policy`: `'no_chase'` -> forces `payment_terms_days = 0` and `due_date = NULL` (regardless of `credit_limit_usd`); `'standard'` or `'relationship'` -> sets `due_date = invoice_date + payment_terms_days`.
  - **Warning-Only Credit Limit:** When `(current_customer_balance_usd + new_invoice.amount_usd) > cfp.credit_limit_usd` (with `cfp.credit_limit_usd > 0`), the system warns without blocking invoice creation, sets `credit_limit_warning_triggered = true` alongside `credit_limit_at_issue_usd` and `projected_balance_at_issue_usd`, and logs the event to `audit_logs`.
  - **Printable Invoice PDF:** Generates printable Turkish (`LTR`) and Arabic (`RTL` layout) invoice PDFs including company details, `invoice_ref`, `invoice_date`, customer details, `shipments.ref_code`, detailed `sales_invoice_lines`, `subtotal`, and `total` (zero VAT/sales tax in Phase 1), backed directly by database values.

#### `sales_invoice_lines` *(New System — `1 : N` Detail Lines for `sales_invoices`)*
- **Purpose:** Stores multiple detailed line items per `sales_invoices` header (`description`, `quantity`, `unit`, `unit_price_original`, `line_total_original`, `line_total_usd`), with **every line constrained to the exact same `shipment_id` as its parent invoice**, plus optional client-allocation references. Header totals reconcile strictly from lines, while payments, allocations, credit notes, cancellations, customer statements, and `v_shipment_pnl` stay header-reconciled with zero double-counting or cross-shipment ambiguity.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `sales_invoice_id` `BIGINT NOT NULL` — **FK -> `sales_invoices(id)`**
  - `line_number` `INTEGER NOT NULL` — `CHECK (line_number > 0)` *(display sequence within invoice)*
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)` AND Composite FK `(sales_invoice_id, shipment_id)` -> `sales_invoices(id, shipment_id)`** *(must reference the exact same shipment as the parent invoice)*
  - `description` `TEXT NOT NULL` — `CHECK (LENGTH(TRIM(description)) > 0)`
  - `quantity` `NUMERIC(14, 4) NOT NULL` — `CHECK (quantity > 0)`
  - `unit` `TEXT NOT NULL` — `CHECK (LENGTH(TRIM(unit)) > 0)` *(e.g., `kg`, `ton`, `container`, `pallet`, `cbm`, `shipment`, `service`)*
  - `unit_price_original` `NUMERIC(20, 4) NOT NULL` — `CHECK (unit_price_original > 0)` *(supports unit pricing down to per-kg fractional rates in `USD`/`TRY`/`EUR`/`SYP`)*
  - `line_total_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (line_total_original > 0 AND line_total_original = ROUND(quantity * unit_price_original, 2))`
  - `line_total_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (line_total_usd > 0)` *(derived at invoice `fx_rate`: `ROUND(line_total_original / header.fx_rate, 2)`)*
  - `weight_share_kg` `NUMERIC(14, 2) NULL` — `CHECK (weight_share_kg IS NULL OR weight_share_kg >= 0)` *(client weight allocation on consolidated shipment items, where applicable)*
  - `container_share` `NUMERIC(10, 2) NULL` — `CHECK (container_share IS NULL OR container_share >= 0)` *(client container allocation on consolidated shipment items, where applicable)*
  - `client_allocation_pct` `NUMERIC(7, 4) NULL` — `CHECK (client_allocation_pct IS NULL OR (client_allocation_pct > 0 AND client_allocation_pct <= 100))` *(optional percentage share of a consolidated shipment item)*
  - `client_allocation_note` `TEXT NULL` *(optional client allocation explanation)*
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - **Composite Same-Shipment FK:** `FOREIGN KEY (sales_invoice_id, shipment_id) REFERENCES sales_invoices(id, shipment_id)` *(declaratively prevents any line item from referencing a different shipment than its parent invoice)*
  - `UNIQUE (sales_invoice_id, line_number)`
  - `INDEX (sales_invoice_id, line_number)`
  - `INDEX (shipment_id)`
- **Atomic Issuance, Header–Line Reconciliation, Same-Shipment & Immutability Triggers:**
  - **Simple Atomic Issuance (No Approval Delay):** Invoice header + `1..N` child lines are inserted in one transaction; a `DEFERRABLE INITIALLY DEFERRED` constraint trigger verifies at transaction commit that `COUNT(*) >= 1` line exists for each `sales_invoices` row, `sales_invoices.subtotal_original = SUM(line_total_original)`, `sales_invoices.amount_original = sales_invoices.subtotal_original`, and each line's `line_total_usd = ROUND(line_total_original / header.fx_rate, 2)` *(per-line rounded USD values are informational line-display figures; multi-line non-USD `SUM(line_total_usd)` is **not** equality-constrained to `header.subtotal_usd = ROUND(subtotal_original / fx_rate, 2)` so minor `±$0.01` division rounding differences never reject valid invoices, and header `subtotal_usd`/`amount_usd` remain authoritative for balances & P&L)*.
  - **Same-Shipment Enforcement (`One Invoice = One Shipment`):** In addition to the declarative composite FK `(sales_invoice_id, shipment_id)`, a `BEFORE INSERT OR UPDATE` trigger sets `NEW.shipment_id = COALESCE(NEW.shipment_id, parent_invoice.shipment_id)` and rejects any mismatch or post-issuance modification, keeping credit notes, invoice cancellations, and `v_shipment_pnl` revenue attribution 100% single-shipment.
  - **History Preservation:** Once the parent invoice exists as `'issued'`, `sales_invoice_lines` rows are **strictly immutable** (`BEFORE UPDATE OR DELETE` blocked by trigger). Partial adjustments use header `credit_notes`, and full voiding uses `invoice_cancellation` (`financial_change_requests`), leaving line-item history intact.

#### `purchases` *(Excel `PURCHASES`)*
- **Purpose:** Vendor purchase invoices/contracts (`vendor advance`, `service contract`, `freight invoice`). Target for automatic Vendor Credit application. Active purchases cannot be silently edited or deleted; cancellation requires `financial_change_requests` (`purchase_cancellation`) prepared by `accountant` and approved by `system_admin`.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `purchase_ref` `TEXT NOT NULL UNIQUE` *(e.g., `PUR-1`)*
  - `vendor_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`**
  - `purchase_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)`
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)`
  - `due_date` `DATE NULL`
  - `description` `TEXT NOT NULL`
  - `status` `TEXT NOT NULL DEFAULT 'active'` — `CHECK (status IN ('active', 'cancelled'))`
  - `cancelled_by` `UUID NULL` — **FK -> `users(id)`** *(only `system_admin` via approved `purchase_cancellation` request)*
  - `cancelled_at` `TIMESTAMPTZ NULL`
  - `cancellation_request_id` `BIGINT NULL` — **FK -> `financial_change_requests(id)`** *(added via ordered migration / `ALTER TABLE`)*
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd))`
  - `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))`
  - `CHECK ((status = 'active' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancellation_request_id IS NULL) OR (status = 'cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_request_id IS NOT NULL))`
  - **Counterparty, Active-Shipment & Cancellation Trigger Integrity:** `BEFORE INSERT` enforces `contacts.is_vendor = true` on `vendor_id`, `EXISTS (SELECT 1 FROM contact_financial_profiles WHERE contact_id = vendor_id)`, and `shipments.record_status = 'active'` on `shipment_id`. `BEFORE UPDATE` verifies `status` may transition `'active' -> 'cancelled'` only when linked to an `'approved'` `financial_change_requests` (`purchase_cancellation`) row for that exact `purchase_id`, with `cancelled_by = request.reviewed_by` (`system_admin`) and `cancelled_at >= request.reviewed_at`.
  - `INDEX (vendor_id, status, purchase_date)`
  - `INDEX (shipment_id, status)`
  - `INDEX (due_date)`

#### `expense_categories` *(New System — Predefined & Admin-Configurable Categories)*
- **Purpose:** Stores predefined Phase 1 shipment expense categories (`demurrage`, `terminal_fee`, `unloading`, `port_handling`, `customs_duty`, `inspection`, `warehouse_storage`, `broker_fee`, `transit_permit`, `escort`, `border_fee`, `offloading`, `last_mile_delivery`, `inland_trucking`) and additional categories configured by `system_admin`.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `code` `TEXT NOT NULL UNIQUE` *(canonical slug, e.g., `customs_duty`)*
  - `name_tr` `TEXT NOT NULL` *(Turkish display label)*
  - `name_ar` `TEXT NOT NULL` *(Arabic display label)*
  - `default_stage` `TEXT NULL` — `CHECK (default_stage IS NULL OR default_stage IN ('at_origin', 'at_sea', 'at_mersin', 'customs_clearance', 'crossing', 'delivered'))`
  - `is_system_seeded` `BOOLEAN NOT NULL DEFAULT false`
  - `is_active` `BOOLEAN NOT NULL DEFAULT true`
  - `created_by` `UUID NULL` — **FK -> `users(id)`** *(null for seed rows)*
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Governance:** Only `system_admin` may create, rename, or toggle `is_active` (changes logged to `audit_logs`); hard `DELETE` blocked once referenced by `shipment_expenses`. Modifying/deactivating a category never alters historical `shipment_expenses` snapshots.

#### `shipment_expenses` *(Excel `SHIPMENT_EXPENSE` + New Approval & Reversal Workflow)*
- **Purpose:** Stage-tagged shipment expenses (`1` expense -> `1` shipment; splitting across multiple shipments and general non-shipment overhead are out of Phase 1 scope). `operations_employee` submits as `pending`; `accountant` approves/rejects (or escalates to `system_admin`). Once `approved`, an expense is immutable and can only be reversed (`approved -> reversed`) via `financial_change_requests` (`expense_reversal`) approved by `system_admin`. Only `approved` rows enter financial reports and vendor payables.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `expense_ref` `TEXT NOT NULL UNIQUE` *(e.g., `EXP-1`)*
  - `payee_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`** *(vendor)*
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`**
  - `stage` `TEXT NOT NULL` — `CHECK (stage IN ('at_origin', 'at_sea', 'at_mersin', 'customs_clearance', 'crossing', 'delivered'))`
  - `category_id` `BIGINT NOT NULL` — **FK -> `expense_categories(id)`** *(active category selected at submission)*
  - `category` `TEXT NOT NULL` *(snapshot of category `code` at submission so historical expenses remain intact if categories are later renamed/deactivated)*
  - `expense_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)` *(snapshotted server-side at submission; never recalculated automatically if `fx_rates` changes later)*
  - `fx_rate_date` `DATE NULL` *(effective `fx_rates.rate_date` matched when server-side FX lookup is applied; `NULL` when `'USD'` or manually set during Accountant review)*
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)`
  - `approval_status` `TEXT NOT NULL DEFAULT 'pending'` — `CHECK (approval_status IN ('pending', 'escalated', 'approved', 'rejected', 'reversed'))`
  - `submitted_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `submitted_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `escalated_by` `UUID NULL` — **FK -> `users(id)`**
  - `escalated_at` `TIMESTAMPTZ NULL`
  - `reviewed_by` `UUID NULL` — **FK -> `users(id)`**
  - `reviewed_at` `TIMESTAMPTZ NULL`
  - `decision_note` `TEXT NULL`
  - `reversed_by` `UUID NULL` — **FK -> `users(id)`** *(only `system_admin` via approved `expense_reversal` request)*
  - `reversed_at` `TIMESTAMPTZ NULL`
  - `reversal_request_id` `BIGINT NULL` — **FK -> `financial_change_requests(id)`** *(added via ordered migration / `ALTER TABLE`)*
  - `receipt_storage_path` `TEXT NULL` *(private storage bucket key matching `PDF`/`JPG`/`PNG <= 10 MB`; never exposed as a public URL—served only via role-verified signed URLs with `TTL <= 5 minutes` or server proxy, with `operations_employee` limited to own submitted expenses)*
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd))`
  - `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))`
  - `CHECK (approval_status IN ('pending', 'escalated') OR reviewed_by IS NOT NULL)`
  - `CHECK (approval_status <> 'escalated' OR escalated_by IS NOT NULL)`
  - `CHECK ((approval_status <> 'reversed' AND reversed_by IS NULL AND reversed_at IS NULL AND reversal_request_id IS NULL) OR (approval_status = 'reversed' AND reversed_by IS NOT NULL AND reversed_at IS NOT NULL AND reversal_request_id IS NOT NULL))`
  - **Counterparty, Active-Shipment & Reversal Trigger Integrity:** `BEFORE INSERT` requires `shipments.record_status = 'active'` and `contacts.is_vendor = true` on `payee_id`. `BEFORE UPDATE` requires `shipments.record_status = 'active'`, `contacts.is_vendor = true`, and `EXISTS (SELECT 1 FROM contact_financial_profiles WHERE contact_id = payee_id)` when transitioning to `'approved'`, and enforces that `'approved' -> 'reversed'` occurs only via an `'approved'` `financial_change_requests` (`expense_reversal`) row for that exact `shipment_expense_id`, with `reversed_by = request.reviewed_by` (`system_admin`) and `reversed_at >= request.reviewed_at`.
  - `INDEX (approval_status, expense_date DESC)`
  - `INDEX (shipment_id, stage, approval_status)`
  - `INDEX (payee_id, approval_status)`
  - `INDEX (submitted_by, created_at DESC)`
- **Pending Expense Server-Side FX Snapshot & Review Design *(Resolving RBAC vs. `NOT NULL` FX)*:**
  - **Recommended & Adopted Approach — DB-Enforced Table Lockdown + Server/RPC FX Snapshot on Submission:**
    - `operations_employee` retains **zero (`None`) access to `fx_rates`** and submits only operational fields (`currency`, `amount_original`, etc.)—never supplying, viewing, or receiving `fx_rate`, `fx_rate_date`, or `amount_usd`.
    - **Database-Level Column Isolation (`authenticated` Shared Role Safe):** Because all five application roles share PostgreSQL role `authenticated`, direct client/PostgREST access to base `public.shipment_expenses` is completely revoked (`REVOKE ALL ON public.shipment_expenses FROM PUBLIC, anon, authenticated;`) with zero `authenticated` RLS policies. Instead:
      - `operations_employee` submits expenses strictly via `public.submit_pending_shipment_expense(...)` (`SECURITY DEFINER`, computes `fx_rate`/`fx_rate_date`/`amount_usd` server-side from `fx_rates` and returns **only** operational non-FX columns) and reads own submissions strictly via `public.v_my_shipment_expenses` (which **physically omits `fx_rate`, `fx_rate_date`, and `amount_usd`** from its schema and filters `public.current_app_role() = 'operations_employee' AND submitted_by = auth.uid()`).
      - `system_admin`, `accountant` (`AAL2`), and `operations_manager` read full expense + FX rows via `public.v_shipment_expenses_financial` (strictly gated by `public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied()`, which also feeds the `security_invoker = true` reporting views), while `accountant`/`system_admin` mutate via hardened RPCs (`adjust_pending_expense_fx`, `review_shipment_expense`, `reverse_approved_shipment_expense`).
      - Thus, even if an authenticated `operations_employee` calls Supabase PostgREST directly (`/rest/v1/shipment_expenses` or `/rest/v1/v_shipment_expenses_financial`), `fx_rate`, `fx_rate_date`, and `amount_usd` are inaccessible at the PostgreSQL layer (`42501 permission denied` / `0` rows), rather than relying on Next.js DTO masking alone.
    - **Isolation from Future Rate Changes:** Because `fx_rate` and `amount_usd` are stored as values on `shipment_expenses` (not dynamically joined to `fx_rates`), later updates to `fx_rates` **never** alter submitted or approved historical expenses.
    - **Accountant Review & Pre-Approval Adjustment:** Before approving, `accountant` (or `system_admin`) reviews the recorded `fx_rate`, `fx_rate_date`, and `amount_usd`. If an actual receipt/hawala rate differs from the official reference rate, `accountant` may adjust `fx_rate` and `amount_usd` while still `'pending'`/`'escalated'` via `adjust_pending_expense_fx(...)` (logged with `before_values`/`after_values` + `reason` in `audit_logs`); once `'approved'`, all FX fields lock permanently.
    - **Operational Consequence:** Requires at least one effective `fx_rates` entry (`rate_date <= expense_date`) per non-USD currency before non-USD expenses can be submitted (failing cleanly rather than allowing unpriced liabilities). *(Alternative 2—nullable `fx_rate`/`amount_usd` while `pending` until Accountant review—was not adopted.)*

---

### 4.6 Loans & Financing *(USD-Only, Strictly Interest-Free & Fee-Free, No Gold, Separated from Vendor Payable)*

#### `loans` *(Excel `LOANS` — Interest-Free & Fee-Free Principal Only)*
- **Purpose:** USD-only, strictly **interest-free and fee-free** financing under a **`Shipment 1 : N Loans`** relationship (each loan belongs to **exactly one** shipment via `NOT NULL shipment_id`; **one shipment may have multiple loans**). All interest, financing fees, markup, extra charges, fee accruals (`fee_pct`, `fee_usd`, `total_due_usd`), and gold-backed columns (`gold_backed`, `gold_price_at_start`) are **removed**. A loan with `USD 10,000` disbursed obligates repaying **exactly `USD 10,000`**.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `loan_ref` `TEXT NOT NULL UNIQUE` *(e.g., `LOAN-1`)*
  - `financier_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `shipment_id` `BIGINT NOT NULL` — **FK -> `shipments(id)`** *(every loan belongs to 1 shipment; `INDEX (shipment_id, status)` supports `1:N` shipment loans)*
  - `purpose` `TEXT NOT NULL DEFAULT 'clear shipment costs'`
  - `loan_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL DEFAULT 'USD'` — `CHECK (currency = 'USD')`
  - `principal_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (principal_usd > 0)` *(approved/contracted loan principal ceiling; undisbursed principal is **never** recognized as an existing liability)*
  - `due_date` `DATE NULL`
  - `status` `TEXT NOT NULL DEFAULT 'active'` — `CHECK (status = 'active')` *(stored record lifecycle state only; Phase 1 keeps loans `'active'` until fully repaid; repayment progress is calculated in `v_loan_status` and never stored here)*
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - **Counterparty & Active-Shipment Guard (`BEFORE INSERT`):** Enforces `contact_financial_profiles.is_financier = true` on `financier_id` and `shipments.record_status = 'active'` on `shipment_id` at loan origination.
  - `INDEX (financier_id, status, loan_date)`
  - `INDEX (shipment_id, status)`
  - `INDEX (due_date)`
- **Principal-Only Liability Recognition, Disbursement Tranches, Status Semantics & Cancelled Shipments:**
  - **Strictly Interest-Free & Fee-Free (No Markups or Accruals):** Phase 1 loans carry **zero** interest, financing fees, markups, additional charges, or fee accruals (`fee_pct`, `fee_usd`, and `total_due_usd` omitted). Phase 1 tracks strictly: **(1) Approved loan principal (`principal_usd`)**, **(2) Actual disbursed principal (`disbursed_principal_usd`)**, **(3) Principal repayments (`principal_repaid_usd`)**, and **(4) Outstanding principal (`outstanding_principal_usd`)**.
  - **Disbursement-Based Liability (Undisbursed Principal Excluded):** Undisbursed `principal_usd` is **never** recognized as an existing liability. Actual loan liability equals cumulative `loan_disbursement` tranches (`disbursed_principal_usd`, capped at `SUM <= principal_usd`); outstanding principal always equals **`disbursed_principal_usd - principal_repaid_usd`**.
  - **Stored `loans.status` (`'active'` Only) vs. Derived Repayment Status (`v_loan_status`):** `loans.status` remains `'active'` until fully repaid (`'cancelled'` omitted in Phase 1); `'Pending disbursement'`, `'Outstanding'`, `'Partly repaid'`, `'Settled to date (Partly disbursed)'`, and `'Repaid'` are calculated dynamically by `v_loan_status` and never stored in `loans.status`.
  - **Active Until Fully Repaid & Cancelled Shipments:** Cancelling a shipment must **never** cancel, write off, or reduce its linked loan principal liability; a loan linked to a cancelled shipment remains `loans.status = 'active'` until fully repaid. Any future loan write-off or interest/fee-bearing loan workflow is explicitly out of Phase 1 scope and would require an authorized future extension.
  - **Permitted Operations (Including on Cancelled Shipments):** Recording single or multi-tranche `loan_disbursement` payments (`payments.disbursed_loan_id`), recording `loan_repayment` payments (`payments`), creating active `payment_allocations` (`allocation_type = 'loan_repayment'`, repaying disbursed principal via `settled_obligation_usd`), continuous reporting in `v_loan_status`, `v_contact_balances.loan_payable_usd`, `v_contact_ledger`, and `v_cancelled_shipments`, plus audit-logged `manual_override` allocation corrections.
  - **Prohibited Operations:** Adding interest, financing fees, markups, or fee accruals; recognizing undisbursed principal as liability; storing repayment states in `loans.status`; transitioning `loans.status` to `'cancelled'`; reducing or writing off loan principal upon `shipment_cancellation`; silent alteration of monetary/financier fields; or hard deletion (`DELETE`).

---

### 4.7 Payments, Allocations, Credits, Refunds & Realized FX

#### `payments` *(Excel `PAYMENTS` — No Gold, Refund Support & Loan Disbursement Linkage Added)*
- **Purpose:** Master cash-movement table for client receipts, vendor payments, loan disbursements (explicitly linked to `loans(id)` via `disbursed_loan_id`), loan repayments, customer refunds, and vendor refunds.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `payment_ref` `TEXT NOT NULL UNIQUE` *(e.g., `PAY-1`)*
  - `party_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `direction` `TEXT NOT NULL` — `CHECK (direction IN ('in', 'out'))`
  - `payment_kind` `TEXT NOT NULL` — `CHECK (payment_kind IN ('client_receipt', 'vendor_payment', 'loan_disbursement', 'loan_repayment', 'customer_refund', 'vendor_refund'))`
  - `disbursed_loan_id` `BIGINT NULL` — **FK -> `loans(id)`** *(mandatory when `payment_kind = 'loan_disbursement'`; `NULL` for all other payment kinds)*
  - `method` `TEXT NOT NULL` — `CHECK (method IN ('hawala', 'cheque', 'bank_transfer', 'cash'))`
  - `payment_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)`
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)`
  - `note` `TEXT NULL`
  - `created_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd))`
  - `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))`
  - `CHECK ((payment_kind IN ('client_receipt', 'loan_disbursement', 'vendor_refund') AND direction = 'in') OR (payment_kind IN ('vendor_payment', 'loan_repayment', 'customer_refund') AND direction = 'out'))`
  - `CHECK (payment_kind NOT IN ('loan_disbursement', 'loan_repayment') OR currency = 'USD')`
  - `CHECK ((payment_kind = 'loan_disbursement' AND disbursed_loan_id IS NOT NULL) OR (payment_kind <> 'loan_disbursement' AND disbursed_loan_id IS NULL))`
  - **Counterparty Role & Profile Enforcement (`BEFORE INSERT`):** Verifies `EXISTS (SELECT 1 FROM contact_financial_profiles WHERE contact_id = NEW.party_id)` and matching role flag (`is_client = true` for `client_receipt`/`customer_refund`; `is_vendor = true` for `vendor_payment`/`vendor_refund`; `is_financier = true` for `loan_disbursement`/`loan_repayment`).
  - `INDEX (party_id, payment_kind, payment_date)`
  - `INDEX (payment_date, payment_kind)`
  - `INDEX (disbursed_loan_id) WHERE disbursed_loan_id IS NOT NULL` *(supports `1` or multiple disbursement tranches per loan)*
- **Confirmed Multi-Tranche Loan Disbursement Linkage, Duplicate Prevention & Reconciliation:**
  - **Supports Both Single & Multiple Disbursements (`1 : N`):** Confirmed Phase 1 rule supports either one lump-sum disbursement or multiple partial drawdown tranches for the same `loans(id)`, each recorded separately in `payments` (`payment_kind = 'loan_disbursement'`, `disbursed_loan_id = loans.id`).
  - **Integrity & Trigger Enforcement (`BEFORE INSERT OR UPDATE`):** Whenever `payment_kind = 'loan_disbursement'`, the transaction locks the target `loans` row (`SELECT ... FROM loans WHERE id = NEW.disbursed_loan_id FOR UPDATE`) and enforces: `NEW.party_id = loans.financier_id`, `loans.status = 'active'`, `NEW.currency = 'USD'`, `NEW.direction = 'in'`, `NEW.fx_rate = 1`, `NEW.amount_original = NEW.amount_usd`, and cumulative `SUM(disbursements for that loan) <= loans.principal_usd` (guaranteeing disbursed principal never exceeds approved loan principal). Every disbursement writes an `audit_logs` record (`loan_disbursement_recorded`) linking `payment_ref`, `loan_ref`, disbursed `amount_usd`, cumulative `disbursed_usd`, and `principal_usd`.

#### `financial_change_requests` *(New System)*
- **Purpose:** Enforces separation of duties for sensitive reversals and cancellations: `accountant` prepares requests for `invoice_cancellation`, `credit_note`, `customer_refund`, `vendor_refund`, `purchase_cancellation`, `expense_reversal`, or `shipment_cancellation`; **only `system_admin` can approve or reject**. Ordinary invoice issuance and routine operations bypass this table completely.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `request_ref` `TEXT NOT NULL UNIQUE` *(e.g., `FCR-1`)*
  - `request_type` `TEXT NOT NULL` — `CHECK (request_type IN ('invoice_cancellation', 'credit_note', 'customer_refund', 'vendor_refund', 'purchase_cancellation', 'expense_reversal', 'shipment_cancellation'))`
  - `party_id` `BIGINT NULL` — **FK -> `contacts(id)`** *(mandatory for all single-party financial requests; `NULL` for `shipment_cancellation` because a consolidated shipment can span multiple clients, vendors, and financiers)*
  - `sales_invoice_id` `BIGINT NULL` — **FK -> `sales_invoices(id)`**
  - `purchase_id` `BIGINT NULL` — **FK -> `purchases(id)`**
  - `shipment_expense_id` `BIGINT NULL` — **FK -> `shipment_expenses(id)`**
  - `shipment_id` `BIGINT NULL` — **FK -> `shipments(id)`**
  - `source_payment_id` `BIGINT NULL` — **FK -> `payments(id)`**
  - `source_opening_balance_id` `BIGINT NULL` — **FK -> `opening_balances(id)`**
  - `currency` `TEXT NULL` — `CHECK (currency IS NULL OR currency IN ('USD', 'TRY', 'EUR', 'SYP'))` *(mandatory for single-party financial requests; `NULL` for `shipment_cancellation`)*
  - `amount_original` `NUMERIC(20, 2) NULL` — `CHECK (amount_original IS NULL OR amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NULL` — `CHECK (fx_rate IS NULL OR fx_rate > 0)`
  - `amount_usd` `NUMERIC(18, 2) NULL` — `CHECK (amount_usd IS NULL OR amount_usd > 0)`
  - `impact_summary` `JSONB NULL` *(mandatory for `shipment_cancellation`: pre-approval snapshot listing linked `sales_invoices`, `purchases`, `shipment_expenses`, `loans`, active `payment_allocations`, `credit_notes`, `refunds`, and any documented sunk-cost exception items)*
  - `impact_snapshot_hash` `TEXT NULL` *(mandatory SHA-256 / deterministic canonical hash of `impact_summary` at capture or last refresh; used to detect state drift before approval)*
  - `impact_snapshot_refreshed_at` `TIMESTAMPTZ NULL` *(timestamp when `impact_summary` and `impact_snapshot_hash` were last captured or refreshed)*
  - `impact_reviewed_confirmed` `BOOLEAN NOT NULL DEFAULT false` *(must be confirmed `true` by `system_admin` against the current `impact_snapshot_hash` before approving `shipment_cancellation`)*
  - `sunk_cost_exception_reason` `TEXT NULL` *(mandatory non-empty reason whenever `shipment_cancellation` leaves non-recoverable incurred `purchases` or `approved` `shipment_expenses` active as sunk costs)*
  - `reason` `TEXT NOT NULL` — `CHECK (LENGTH(TRIM(reason)) > 0)`
  - `status` `TEXT NOT NULL DEFAULT 'pending_admin_approval'` — `CHECK (status IN ('pending_admin_approval', 'approved', 'rejected'))`
  - `requested_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `requested_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `reviewed_by` `UUID NULL` — **FK -> `users(id)`**
  - `reviewed_at` `TIMESTAMPTZ NULL`
  - `review_note` `TEXT NULL`
- **Constraints & Indexes:**
  - `CHECK (status = 'pending_admin_approval' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))`
  - `CHECK (amount_original IS NULL OR (fx_rate IS NOT NULL AND amount_usd IS NOT NULL AND amount_usd = ROUND(amount_original / fx_rate, 2)))`
  - **Counterparty, Currency & Impact Snapshot Requirement (`shipment_cancellation` vs. Financial Requests):**
    - `CHECK ((request_type = 'shipment_cancellation' AND party_id IS NULL AND currency IS NULL AND impact_summary IS NOT NULL AND impact_snapshot_hash IS NOT NULL AND impact_snapshot_refreshed_at IS NOT NULL) OR (request_type <> 'shipment_cancellation' AND party_id IS NOT NULL AND currency IS NOT NULL))`
  - **Request-Type-Specific Required References & Amounts (`CHECK` constraints):**
    - `CHECK (request_type <> 'invoice_cancellation' OR (sales_invoice_id IS NOT NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL))`
    - `CHECK (request_type <> 'credit_note' OR (sales_invoice_id IS NOT NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL AND amount_original IS NOT NULL AND fx_rate IS NOT NULL AND amount_usd IS NOT NULL))`
    - `CHECK (request_type NOT IN ('customer_refund', 'vendor_refund') OR (num_nonnulls(source_payment_id, source_opening_balance_id) = 1 AND sales_invoice_id IS NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND amount_original IS NOT NULL AND fx_rate IS NOT NULL AND amount_usd IS NOT NULL))`
    - `CHECK (request_type <> 'purchase_cancellation' OR (purchase_id IS NOT NULL AND sales_invoice_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL))`
    - `CHECK (request_type <> 'expense_reversal' OR (shipment_expense_id IS NOT NULL AND sales_invoice_id IS NULL AND purchase_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL))`
    - `CHECK (request_type <> 'shipment_cancellation' OR (shipment_id IS NOT NULL AND sales_invoice_id IS NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL AND amount_original IS NULL AND fx_rate IS NULL AND amount_usd IS NULL))`
    - `CHECK (request_type <> 'shipment_cancellation' OR status <> 'approved' OR impact_reviewed_confirmed = true)`
    - `CHECK (request_type = 'shipment_cancellation' OR sunk_cost_exception_reason IS NULL)`
  - **Duplicate Request Prevention (Partial Unique Indexes):**
    - `UNIQUE (sales_invoice_id) WHERE request_type = 'invoice_cancellation' AND status IN ('pending_admin_approval', 'approved')` *(prevents duplicate or repeated cancellation approvals on the same invoice)*
    - `UNIQUE (purchase_id) WHERE request_type = 'purchase_cancellation' AND status IN ('pending_admin_approval', 'approved')`
    - `UNIQUE (shipment_expense_id) WHERE request_type = 'expense_reversal' AND status IN ('pending_admin_approval', 'approved')`
    - `UNIQUE (shipment_id) WHERE request_type = 'shipment_cancellation' AND status IN ('pending_admin_approval', 'approved')`
  - `INDEX (status, requested_at DESC)`
  - `INDEX (party_id, status)`
  - `INDEX (sales_invoice_id)`
  - `INDEX (purchase_id)`
  - `INDEX (shipment_expense_id)`
- **DB Trigger Enforcement (`BEFORE INSERT OR UPDATE OR DELETE`):**
  - **Role Enforcement:** Only `accountant` or `system_admin` may insert requests (`accountant` inserts must start as `pending_admin_approval` with `impact_reviewed_confirmed = false`). **Only `system_admin`** (`public.current_app_role() = 'system_admin'`) may confirm `impact_reviewed_confirmed = true` or update `status` to `'approved'` or `'rejected'`, stamping `reviewed_by = auth.uid()` and `reviewed_at = now()`. While `status = 'pending_admin_approval'`, only an authorized `shipment_cancellation` snapshot refresh may update (`impact_summary`, `impact_snapshot_hash`, `impact_snapshot_refreshed_at`, resetting `impact_reviewed_confirmed = false`).
  - **Transition Lock & Duplicate-Approval Prevention:** Only `'pending_admin_approval' -> 'approved'` or `'pending_admin_approval' -> 'rejected'` transitions are allowed. Once `status IN ('approved', 'rejected')`, all subsequent `UPDATE` or `DELETE` operations on that row are rejected by trigger.
  - **Cross-Table Reference, Party, Currency & Amount Validation:**
    - `invoice_cancellation` / `credit_note`: target `sales_invoices` row must have `status = 'issued'`, `party_id = sales_invoices.client_id`; for `credit_note`, `currency = sales_invoices.currency`, `fx_rate = sales_invoices.fx_rate` *(preserving exact original-to-USD parity so credit notes never create phantom FX pennies)*, and `amount_original <= remaining uncredited invoice amount`.
    - `customer_refund` / `vendor_refund`: source (`payments` or `opening_balances`) must belong to `party_id`, match the refund direction (`client_receipt`/`customer_credit` for `customer_refund`; `vendor_payment`/`vendor_credit` for `vendor_refund`), satisfy the Phase 1 currency rule (`request.currency = source.currency` or `request.currency = 'USD'`, with `fx_rate = source.fx_rate` when `request.currency = source.currency`, blocking non-USD-to-different-non-USD), have `amount_usd = ROUND(amount_original / fx_rate, 2)`, and satisfy `amount_usd <= available unapplied_usd` on that source.
    - `purchase_cancellation`: target `purchases` row must currently have `status = 'active'`, `party_id = purchases.vendor_id`, and `currency = purchases.currency`.
    - `expense_reversal`: target `shipment_expenses` row must currently have `approval_status = 'approved'`, `party_id = shipment_expenses.payee_id`, and `currency = shipment_expenses.currency`.
    - `shipment_cancellation`: target `shipments` row must currently have `record_status = 'active'`; `impact_summary`, `impact_snapshot_hash`, and `impact_snapshot_refreshed_at` must be populated at request creation; **before approving**, the server transaction re-queries all live linked records under row locks and compares the live snapshot hash to `impact_snapshot_hash`—if anything changed, approval fails and refreshes `impact_summary` + resets `impact_reviewed_confirmed = false` for fresh review; final transition to `'approved'` requires `impact_reviewed_confirmed = true`, no unresolved open `sales_invoices` or `pending`/`escalated` `shipment_expenses`, and for any active `purchases`/`approved` `shipment_expenses` retained as sunk costs, a non-empty `sunk_cost_exception_reason`. Active `loans` are acknowledged in `impact_summary` without blocking cancellation or being auto-cancelled.

#### `credit_notes` *(New System)*
- **Purpose:** Approved reductions/returns against issued `sales_invoices` without deleting the original invoice. **Credit notes reduce invoice obligations; they are not cash receipts and never serve as a source in `payment_allocations`.**
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `credit_note_ref` `TEXT NOT NULL UNIQUE` *(e.g., `CN-1`)*
  - `request_id` `BIGINT NOT NULL UNIQUE` — **FK -> `financial_change_requests(id)`**
  - `sales_invoice_id` `BIGINT NOT NULL` — **FK -> `sales_invoices(id)`**
  - `client_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `issue_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)`
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)`
  - `reason` `TEXT NOT NULL`
  - `approved_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `approved_at` `TIMESTAMPTZ NOT NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd))`
  - `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))`
  - `INDEX (sales_invoice_id)`
  - `INDEX (client_id, issue_date)`
- **Approval, Currency & Credit-Limit Trigger (`BEFORE INSERT`):** Verifies `request_id` points to an `'approved'` `financial_change_requests` (`request_type = 'credit_note'`) row with matching `(sales_invoice_id, client_id = party_id, currency, amount_original, fx_rate, amount_usd)` and `approved_by = request.reviewed_by` (`system_admin`), locks the parent `sales_invoices` row (`FOR UPDATE`) and enforces `status = 'issued'`, `client_id = sales_invoices.client_id`, `currency = sales_invoices.currency`, `fx_rate = sales_invoices.fx_rate`, cumulative `SUM(credit_notes.amount_original) <= sales_invoices.amount_original`, and cumulative `SUM(credit_notes.amount_usd) <= sales_invoices.amount_usd`. *(Whenever a credit note brings remaining uncredited original amount to `0.00`, `credit_notes.amount_usd` aligns to the remaining `sales_invoices.amount_usd - prior_credited_usd`—identical at matching `fx_rate` up to any prior multi-credit penny rounding—so `net_invoiced_original = 0` iff `net_invoiced_usd = 0`.)*

#### `refunds` *(New System)*
- **Purpose:** Approved customer refunds (`direction = 'out'`) and vendor refunds (`direction = 'in'`) linked to `financial_change_requests` and the actual cash payment record (`cash_payment_id` in `payments`).
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `refund_ref` `TEXT NOT NULL UNIQUE` *(e.g., `REF-1`)*
  - `request_id` `BIGINT NOT NULL UNIQUE` — **FK -> `financial_change_requests(id)`**
  - `party_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `direction` `TEXT NOT NULL` — `CHECK (direction IN ('out', 'in'))` *(`out` = customer refund, `in` = vendor refund)*
  - `source_payment_id` `BIGINT NULL` — **FK -> `payments(id)`** *(optional direct reference to source payment; mutually exclusive with `source_opening_balance_id`)*
  - `source_opening_balance_id` `BIGINT NULL` — **FK -> `opening_balances(id)`** *(source opening credit when refunding `customer_credit` or `vendor_credit`)*
  - `credit_note_id` `BIGINT NULL` — **FK -> `credit_notes(id)`** *(optional context when refund follows a credit note that freed cash on a paid invoice)*
  - `cash_payment_id` `BIGINT NOT NULL UNIQUE` — **FK -> `payments(id)`** *(the `customer_refund` or `vendor_refund` cash row)*
  - `refund_date` `DATE NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP'))`
  - `amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (amount_original > 0)`
  - `fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (fx_rate > 0)`
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)`
  - `reason` `TEXT NOT NULL`
  - `approved_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `approved_at` `TIMESTAMPTZ NOT NULL`
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `CHECK (num_nonnulls(source_payment_id, source_opening_balance_id) = 1)`
  - `CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd))`
  - `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))`
  - **Refund Consistency Trigger (`BEFORE INSERT`):** Verifies `refunds` matches the approved `financial_change_requests` (`party_id`, `source_payment_id` / `source_opening_balance_id`, `currency`, `amount_original`, `fx_rate`, `amount_usd`), matches `cash_payment_id` in `payments` (`party_id`, `direction`, `currency`, `amount_original`, `fx_rate`, `amount_usd`), obeys the Phase 1 currency rule against the source (`refund.currency = source.currency` or `refund.currency = 'USD'`, blocking non-USD-to-different-non-USD), and caps `refunds.amount_usd <= available unapplied_usd` on the source.
  - `INDEX (party_id, refund_date)`
  - `INDEX (source_payment_id)`
  - `INDEX (source_opening_balance_id)`
  - `INDEX (credit_note_id)`

#### `payment_allocations` *(Excel `PAYMENT_ALLOCATIONS` — Extended for Credits, Opening Balances, Multi-Currency, Overrides & Refunds)*
- **Purpose:** Central `M:N` allocation ledger. Connects **one source** (`payment_id` OR `source_opening_balance_id` [when `customer_credit`/`vendor_credit`]) to **one target** (`sales_invoice_id`, `purchase_id`, `shipment_expense_id`, `loan_id`, `target_opening_balance_id`, or `refund_id`). Preserves history via soft-reversals (`is_reversed = true`).
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `payment_id` `BIGINT NULL` — **FK -> `payments(id)`**
  - `source_opening_balance_id` `BIGINT NULL` — **FK -> `opening_balances(id)`** *(only approved `customer_credit` or `vendor_credit`)*
  - `sales_invoice_id` `BIGINT NULL` — **FK -> `sales_invoices(id)`**
  - `purchase_id` `BIGINT NULL` — **FK -> `purchases(id)`**
  - `shipment_expense_id` `BIGINT NULL` — **FK -> `shipment_expenses(id)`**
  - `loan_id` `BIGINT NULL` — **FK -> `loans(id)`**
  - `target_opening_balance_id` `BIGINT NULL` — **FK -> `opening_balances(id)`** *(only approved `customer_receivable`, `vendor_payable`, or `loan_payable`)*
  - `refund_id` `BIGINT NULL` — **FK -> `refunds(id)`** *(consumes unapplied customer/vendor credit when refunded)*
  - `amount_usd` `NUMERIC(18, 2) NOT NULL` — `CHECK (amount_usd > 0)` *(USD value of the payment/credit slice applied)*
  - `settlement_fx_rate` `NUMERIC(18, 6) NULL` — `CHECK (settlement_fx_rate IS NULL OR settlement_fx_rate > 0)` *(mandatory when settling a non-USD obligation; equals payment `fx_rate` for same-currency settlements or agreed rate when `USD` payment settles non-USD obligation)*
  - `settled_obligation_original` `NUMERIC(20, 2) NULL` — `CHECK (settled_obligation_original IS NULL OR settled_obligation_original > 0)` *(mandatory whenever targeting an obligation: non-USD or USD; `NULL` only when `refund_id IS NOT NULL`)*
  - `settled_obligation_usd` `NUMERIC(18, 2) NULL` — `CHECK (settled_obligation_usd IS NULL OR settled_obligation_usd > 0)` *(mandatory whenever targeting an obligation: booked USD equivalent at the obligation's original `fx_rate`; equals `amount_usd` for USD obligations and represents 100% principal repayment when targeting `loans` or `loan_payable`)*
  - `allocation_type` `TEXT NOT NULL` — `CHECK (allocation_type IN ('fifo_auto', 'credit_auto_apply', 'manual_override', 'direct_match', 'loan_repayment', 'refund_consumption'))`
  - `override_reason` `TEXT NULL`
  - `is_reversed` `BOOLEAN NOT NULL DEFAULT false`
  - `reversed_at` `TIMESTAMPTZ NULL`
  - `reversed_by` `UUID NULL` — **FK -> `users(id)`**
  - `reversal_reason` `TEXT NULL`
  - `allocated_by` `UUID NOT NULL` — **FK -> `users(id)`**
  - `allocated_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - **Exactly one source:** `CHECK (num_nonnulls(payment_id, source_opening_balance_id) = 1)`
  - **Exactly one target:** `CHECK (num_nonnulls(sales_invoice_id, purchase_id, shipment_expense_id, loan_id, target_opening_balance_id, refund_id) = 1)`
  - **Mandatory settled amounts on obligation targets:** `CHECK (refund_id IS NOT NULL OR (settled_obligation_original IS NOT NULL AND settled_obligation_usd IS NOT NULL))`
  - **Principal-only loan repayment cap:** Because Phase 1 loans are strictly interest-free and fee-free, DB trigger locks target `loans` (`FOR UPDATE`) and enforces `SUM(active settled_obligation_usd) <= disbursed_principal_usd` (with `settled_obligation_original = settled_obligation_usd = amount_usd` on USD loans, preventing repayments from ever exceeding actual disbursed principal).
  - **Mandatory override reason:** `CHECK (allocation_type <> 'manual_override' OR (override_reason IS NOT NULL AND LENGTH(TRIM(override_reason)) > 0))`
  - **Refund allocation type alignment:** `CHECK ((refund_id IS NULL AND allocation_type <> 'refund_consumption') OR (refund_id IS NOT NULL AND allocation_type = 'refund_consumption'))`
  - **Reversal integrity:** `CHECK (NOT is_reversed OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL))`
  - `INDEX (payment_id, is_reversed)`
  - `INDEX (source_opening_balance_id, is_reversed)`
  - `INDEX (sales_invoice_id, is_reversed)`
  - `INDEX (purchase_id, is_reversed)`
  - `INDEX (shipment_expense_id, is_reversed)`
  - `INDEX (loan_id, is_reversed)`
  - `INDEX (target_opening_balance_id, is_reversed)`
  - `INDEX (refund_id, is_reversed)`

#### `realized_fx_entries` *(New System)*
- **Purpose:** Records realized FX gains/losses produced when a `payment_allocation` settles a non-USD obligation at a `settlement_fx_rate` differing from the obligation's `original_fx_rate`. Completely separated from `v_shipment_pnl`.
- **Columns:**
  - `id` `BIGINT GENERATED ALWAYS AS IDENTITY` — **PK**
  - `party_id` `BIGINT NOT NULL` — **FK -> `contacts(id)`**
  - `payment_allocation_id` `BIGINT NOT NULL UNIQUE` — **FK -> `payment_allocations(id)`**
  - `source_type` `TEXT NOT NULL` — `CHECK (source_type IN ('sales_invoice', 'purchase', 'shipment_expense', 'opening_balance'))`
  - `source_id` `BIGINT NOT NULL`
  - `currency` `TEXT NOT NULL` — `CHECK (currency IN ('TRY', 'EUR', 'SYP'))`
  - `settled_amount_original` `NUMERIC(20, 2) NOT NULL` — `CHECK (settled_amount_original > 0)`
  - `original_fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (original_fx_rate > 0)`
  - `settlement_fx_rate` `NUMERIC(18, 6) NOT NULL` — `CHECK (settlement_fx_rate > 0)`
  - `gain_loss_usd` `NUMERIC(18, 2) NOT NULL` *(positive = realized FX gain, negative = realized FX loss)*
  - `realized_date` `DATE NOT NULL`
  - `is_reversed` `BOOLEAN NOT NULL DEFAULT false` *(mirrors soft-reversal of parent `payment_allocation`)*
  - `created_at` `TIMESTAMPTZ NOT NULL DEFAULT now()`
- **Indexes:** `INDEX (realized_date, is_reversed)`, `INDEX (party_id, realized_date)`.

---

## 5. Relationships & Cardinality Summary

| Relationship | Cardinality | Explanation |
| :--- | :---: | :--- |
| `auth.users` <-> `users` | `1 : 1` | Each application user profile maps 1:1 to a Supabase Auth identity (`users.id` = `auth.users.id`). |
| `contacts` <-> `contact_financial_profiles` | `1 : 0..1` | Operational contact exists independently so `operations_employee` can manage it; financial profile is attached by `accountant`/`system_admin` before financial transactions occur. |
| `users` -> operational & financial tables | `1 : N` | One user creates/submits/reviews/approves many records; audit events reference `actor_user_id`. |
| `contacts` -> `opening_balances` | `1 : N` | One contact can have separate opening balance entries by type (`customer_receivable`, `customer_credit`, `vendor_payable`, `vendor_credit`, `loan_payable`). |
| `shipments` -> `shipment_stage_events` / `shipment_notes` / `shipment_documents` | `1 : N` | One shipment tracks sequential 6-stage events (append-only, with `corrects_event_id` self-reference for `system_admin` corrections), operational notes, and private `PDF`/`JPG`/`PNG <= 10 MB` documents. |
| `expense_categories` -> `shipment_expenses` | `1 : N` | Each shipment expense links to a predefined or `system_admin`-configured category while preserving a `category` code snapshot. |
| `shipments` -> `sales_invoices` | `1 : N` | **One Sales Invoice = Exactly One Shipment**: each invoice has `NOT NULL shipment_id`; multiple clients on one consolidated shipment each receive their own invoice (`weight_share_kg`, `container_share`); cross-shipment invoices are out of scope in Phase 1. |
| `sales_invoices` -> `sales_invoice_lines` | `1 : N` | Each issued invoice has `1..N` itemized lines (`description`, `quantity`, `unit`, `unit_price_original`, `line_total_original`, `line_total_usd`); line sums reconcile strictly to header `subtotal` and `total`. |
| `shipments` -> `sales_invoice_lines` | `1 : N` *(composite FK match)* | Every line item (`NOT NULL shipment_id`) is constrained declaratively via composite FK `(sales_invoice_id, shipment_id) -> sales_invoices(id, shipment_id)` to reference the exact same shipment as its parent invoice. |
| `shipments` -> `purchases` / `shipment_expenses` / `loans` | `1 : N` | **Strict `1 : N` (`Shipment` -> `Purchase` / `Expense` / `Loan`)**: each purchase, shipment expense, and USD clearing loan belongs to **exactly one** shipment (`NOT NULL shipment_id`); split expenses and non-shipment overhead are out of Phase 1 scope. |
| `loans` -> `payments` (`disbursed_loan_id`) | `1 : N` | Supports both single lump-sum disbursements and multiple drawdown tranches linked to their exact `loans(id)`, capped at `SUM <= principal_usd` (undisbursed principal excluded from liabilities). |
| `payments` / `opening_balances` (credits) <-> obligations (`sales_invoices`, `purchases`, `shipment_expenses`, `loans`, `opening_balances`, `refunds`) | `M : N` | Resolved through `payment_allocations`: one receipt/credit can settle multiple obligations, and one obligation can be settled by multiple partial payments/credits. |
| `sales_invoices` -> `credit_notes` | `1 : N` | One issued invoice can be reduced by one or more approved credit notes (never a source in `payment_allocations`). |
| `financial_change_requests` -> `credit_notes` / `refunds` | `1 : 0..1` | Each System-Admin-approved request authorizes at most one credit note or one refund record. |
| `payments` -> `refunds` (`cash_payment_id`) | `1 : 0..1` | Each refund corresponds to exactly one cash payout (`customer_refund`) or receipt (`vendor_refund`) in `payments`. |
| `payment_allocations` -> `realized_fx_entries` | `1 : 0..1` | Each non-USD allocation with FX rate variance produces at most one realized FX entry. |

---

## 6. Core Financial Workflows & Integrity Mechanisms

### 6.1 Payment Allocation Source/Target Compatibility & Counterparty Rules

A DB `BEFORE INSERT OR UPDATE` trigger on `payment_allocations` (plus server transaction logic) strictly enforces:

| Source (`payment_id` or `source_opening_balance_id`) | Allowed Target(s) | Forbidden Targets | Counterparty Match (`source.party_id = target.party_id`) |
| :--- | :--- | :--- | :--- |
| `payments` (`client_receipt`) **or** `opening_balances` (`customer_credit`, `approved`) | `sales_invoices` (`status = 'issued'`), `opening_balances` (`customer_receivable`, `approved`), `refunds` (`direction = 'out'`) | `purchases`, `shipment_expenses`, `loans`, `vendor_payable`, `loan_payable`, `refunds` (`direction = 'in'`) | Must equal `sales_invoices.client_id`, `opening_balances.contact_id`, or `refunds.party_id`. |
| `payments` (`vendor_payment`) **or** `opening_balances` (`vendor_credit`, `approved`) | `purchases` (`status = 'active'`), `shipment_expenses` (`approval_status = 'approved'`), `opening_balances` (`vendor_payable`, `approved`), `refunds` (`direction = 'in'`) | `sales_invoices`, `loans`, `customer_receivable`, `loan_payable`, `refunds` (`direction = 'out'`) | Must equal `purchases.vendor_id`, `shipment_expenses.payee_id`, `opening_balances.contact_id`, or `refunds.party_id`. |
| `payments` (`loan_repayment`) | `loans` (`status = 'active'`), `opening_balances` (`loan_payable`, `approved`) | `sales_invoices`, `purchases`, `shipment_expenses`, `customer_receivable`, `vendor_payable`, `refunds` | Must equal `loans.financier_id` or `opening_balances.contact_id`. |
| `payments` (`loan_disbursement`, `customer_refund`, `vendor_refund`) | **None** *(cannot be allocation sources; `loan_disbursement` links directly to `loans(id)` via `payments.disbursed_loan_id`, and `customer_refund`/`vendor_refund` cash records are linked via `refunds.cash_payment_id`)* | All targets | N/A |

### 6.2 Customer Payment, FIFO Credit & Manual Override Workflow
1. **Receipt Entry:** `accountant` (or `system_admin`) inserts a `client_receipt` into `payments` inside a transaction that acquires row locks (`SELECT ... FOR UPDATE`) on the client's open `customer_receivable` `opening_balances` and open `sales_invoices`.
2. **Automatic FIFO Allocation:** Available USD cash is matched oldest-first (`effective_date` / `invoice_date`, then `id`) across open `customer_receivable` `opening_balances` and `sales_invoices` (`status = 'issued'`, remaining balance `> 0`), inserting `payment_allocations` (`allocation_type = 'fifo_auto'`).
3. **Excess / Customer Credit:** Any remaining cash stays unapplied on the `payments` row (`unapplied_usd = amount_usd - SUM(active allocations)`), pushing `v_contact_balances.customer_balance_usd` negative (`In credit with us`). It is **never** counted as revenue.
4. **Atomic Multi-Line Issuance & Credit Consumption on New Invoice:** When a new invoice is issued, the server transaction saves `sales_invoices` + all `1..N` `sales_invoice_lines` atomically (verifying `subtotal` & `total` reconciliation via deferred trigger), locks the client's unapplied `client_receipt` rows and approved `customer_credit` `opening_balances` (`FOR UPDATE`), and automatically inserts `payment_allocations` (`allocation_type = 'credit_auto_apply'`) FIFO against the header `sales_invoices.amount_usd`. *(Partial payments, allocations, credit notes, cancellations, and customer statements stay header-keyed cleanly.)*
5. **Manual Override:** Only `accountant` or `system_admin` may manually reallocate by soft-reversing prior allocations (`is_reversed = true`) and inserting `manual_override` rows with a mandatory `override_reason`, logging before/after snapshots and the reason to `audit_logs`.

### 6.3 Vendor Payment & Vendor Credit Workflow
1. **Vendor Payables:** Composed of active `purchases`, **`approved` `shipment_expenses`**, and approved `vendor_payable` `opening_balances`. (`pending`, `escalated`, and `rejected` expenses are excluded.)
2. **Vendor Payment & Vendor Credit:** `accountant` (or `system_admin`) records a `vendor_payment` (`direction = 'out'`). Any unallocated portion (`unapplied_usd > 0`) remains as **Vendor Credit** (kept strictly separate from Customer Credit and Loan Payable).
3. **Automatic Application to Future Purchase Invoices Only:** When a new `purchases` record is saved for `vendor_id`, the server transaction locks oldest unapplied `vendor_payment` rows and approved `vendor_credit` `opening_balances`, inserting `payment_allocations` (`allocation_type = 'credit_auto_apply'`) targeting the new `purchase_id` while preserving full allocation history. *(Auto-applying Vendor Credit to `shipment_expenses` is excluded in Phase 1.)*

### 6.4 Expense Approval Workflow
1. **Submission (`operations_employee`):** Submits operational details (`payee_id`, `shipment_id`, `stage`, `category`, `expense_date`, `currency`, `amount_original`, `receipt_storage_path`) without viewing or accessing `fx_rates`. The Next.js server transaction resolves the effective official rate from `fx_rates` (`rate_date <= expense_date`), computes `amount_usd = ROUND(amount_original / fx_rate, 2)`, snapshots `fx_rate`, `fx_rate_date`, and `amount_usd`, and saves the row with `approval_status = 'pending'`, `submitted_by = current_user` (omitting `fx_rate`/`amount_usd` from `operations_employee` response projections).
2. **Accountant Review:** `accountant` inspects the submitted details along with the snapshotted `fx_rate`, `fx_rate_date`, and `amount_usd` (may adjust `fx_rate`/`amount_usd` while `'pending'`/`'escalated'` if warranted, logged to `audit_logs`), then transitions to `approved` or `rejected` (`reviewed_by`, `reviewed_at`, optional `decision_note`), or `escalated` (`escalated_by`, `escalated_at`, `decision_note`) for exceptional review by `system_admin`.
3. `system_admin` may approve or reject escalated or pending expenses.
4. All submissions, pending FX adjustments, and status transitions log to `audit_logs`; later updates to `fx_rates` never modify stored snapshots. Unapproved or reversed rows (`pending`, `escalated`, `rejected`, `reversed`) are excluded from all financial views and blocked from `payment_allocations` by DB trigger. *(Once `approved`, reversing an erroneous expense uses Section 6.5 via `financial_change_requests`, without adding extra steps to routine submission/approval.)*

### 6.5 Credit Notes, Cancellations, Expense Reversals & Refunds Workflow (Zero Double-Counting)
*Routine operations—direct issuance of `sales_invoices`, routine `purchases` recording, and normal `accountant` review of `pending` expenses—require no extra `financial_change_requests` approval layer.*
1. **Prepare Request (`accountant`):** `accountant` creates a `financial_change_requests` row (`status = 'pending_admin_approval'`) with a mandatory `reason`. RLS and triggers block `accountant` from setting `status = 'approved'`.
2. **System Admin Approval (`system_admin` Only):** Only `system_admin` may approve or reject any request inside a row-locked transaction:
   - **Invoice Cancellation (`invoice_cancellation`):** Marks `sales_invoices.status = 'cancelled'` (`cancelled_by`, `cancelled_at`, `cancellation_request_id`), soft-reverses active `payment_allocations` on that invoice (`is_reversed = true`, freeing paid cash back to `payments.unapplied_usd` / opening credit), soft-reverses linked `realized_fx_entries`, and logs before/after snapshots to `audit_logs`.
   - **Credit Note (`credit_note`):** Inserts `credit_notes` (reduces the invoice's collectible balance; **not** a cash receipt and **not** an allocation source). If `net_invoiced_usd = (amount_usd - SUM(credit_notes.amount_usd))` drops below `already_paid_usd`, the excess `payment_allocations` on that invoice are soft-reversed and re-inserted up to `net_invoiced_usd`, returning the freed cash to `payments.unapplied_usd`.
   - **Customer Refund (`customer_refund`, `direction = 'out'`):** Creates `payments` (`payment_kind = 'customer_refund'`, `direction = 'out'`), creates `refunds`, and inserts a `payment_allocations` row (`allocation_type = 'refund_consumption'`, `target = refund_id`, `amount_usd = refunds.amount_usd`) from the unapplied `client_receipt` or `customer_credit` `opening_balance`. This consumes the unapplied credit **exactly once**, preventing it from being refunded twice or applied to future invoices.
   - **Vendor Refund (`vendor_refund`, `direction = 'in'`):** Represents **cash returned by a vendor from a previous overpayment**, consuming our unapplied Vendor Credit. Creates `payments` (`payment_kind = 'vendor_refund'`, `direction = 'in'`), creates `refunds`, and inserts a `payment_allocations` row (`allocation_type = 'refund_consumption'`, `target = refund_id`, `amount_usd = refunds.amount_usd`) from the unapplied `vendor_payment` or `vendor_credit` `opening_balance`, reducing `vendor_credit_available_usd` **exactly once**. *(Distinct from a non-cash vendor credit note or purchase-price reduction, which would reduce `total_vendor_billed_usd` through a separate future workflow.)*
   - **Active Purchase Cancellation (`purchase_cancellation`) & Approved Expense Reversal (`expense_reversal`):**
     - **Same Controlled Correction Principle:** Active `purchases` and `approved` `shipment_expenses` are never silently edited or deleted. Once approved by `system_admin`, the transaction transitions `purchases.status` from `'active'` to `'cancelled'` (`cancelled_by`, `cancelled_at`, `cancellation_request_id`) **or** transitions `shipment_expenses.approval_status` from `'approved'` to `'reversed'` (`reversed_by`, `reversed_at`, `reversal_request_id`).
     - **Allocation & FX History Preserved:** All active `payment_allocations` targeting that purchase or expense are soft-reversed (`is_reversed = true`, `reversed_at`, `reversed_by`, `reversal_reason`), and any linked `realized_fx_entries` are marked `is_reversed = true`.
     - **Payable & Vendor Credit Reconciliation:** The cancelled purchase / reversed expense ceases to add to billed vendor obligations (`pur_agg` / `exp_agg`), while any cash previously settled from `vendor_payment` or `vendor_credit` `opening_balances` automatically returns to that source's `unapplied_usd`. As a result, `v_contact_balances.vendor_payable_usd`, `v_contact_balances.vendor_credit_available_usd`, and `v_contact_ledger` remain reconciled to the penny, and freed Vendor Credit can be re-allocated to valid bills or returned via a `vendor_refund` request.
     - **Mandatory `audit_logs` Payload:** Logs request creation (`financial_change_request_created`) and admin decision (`purchase_cancelled` / `expense_reversed` / `financial_change_request_rejected`) recording `actor_user_id` (`accountant` requester on create; `system_admin` reviewer on decision), `occurred_at`, `entity_type` (`'purchases'` / `'shipment_expenses'`), `entity_id`, `reason`, `before_values`, `after_values`, and `metadata` (`request_ref`, `review_note`, every soft-reversed `payment_allocations.id` and `realized_fx_entries.id`, and freed Vendor Credit `amount_usd`).
   - **Non-Destructive Shipment Cancellation (`shipment_cancellation`):**
     - **Never Blindly Cascade or Auto-Cancel:** Approving a `shipment_cancellation` **never** automatically deletes or cancels linked `sales_invoices`, `purchases`, `shipment_expenses`, `loans`, or `payment_allocations`.
     - **Mandatory Impact Identification at Request Time:** When requesting cancellation of an active shipment, the server queries all linked `sales_invoices`, `purchases`, `shipment_expenses` (`pending`, `escalated`, `approved`), `loans`, active `payment_allocations`, `credit_notes`, and `refunds`, and persists `impact_summary` (`JSONB`), `impact_snapshot_hash`, and `impact_snapshot_refreshed_at = now()`, with `impact_reviewed_confirmed = false`.
     - **Live Re-Query & Stale-Snapshot Guard Before Final Approval:** When `system_admin` submits approval, the transaction acquires row locks (`SELECT ... FOR UPDATE`), **re-queries** all live linked records, and compares `current_snapshot_hash` against stored `impact_snapshot_hash`. If any linked record status, amount, credit note, refund, or allocation changed since the prior snapshot, final approval is **blocked**, `impact_summary`, `impact_snapshot_hash`, and `impact_snapshot_refreshed_at` are refreshed to current state, `impact_reviewed_confirmed` resets to `false`, and an audit entry (`shipment_cancellation_impact_refreshed`) logs the change—requiring a **fresh review and re-confirmation** before final approval.
     - **Prerequisite Handling & Documented Sunk-Cost Exception (`system_admin` Only):** A shipment **cannot** be cancelled until its linked financial records are explicitly handled through their own workflows:
       - **`sales_invoices` (`issued`):** Must be resolved explicitly beforehand via `invoice_cancellation` (or adjusted/settled via `credit_note` / `customer_refund`). Any unresolved issued invoice blocks shipment cancellation.
       - **`purchases` (`active`) & `shipment_expenses`:** Unapproved expenses (`pending`/`escalated`) must be rejected/resolved first; active `purchases` and `approved` `shipment_expenses` must be cancelled/reversed explicitly via `purchase_cancellation` / `expense_reversal`—**except** for genuinely non-recoverable incurred sunk costs (e.g., port demurrage or customs inspection charges already paid/incurred), which may remain active under a **documented sunk-cost exception** specifying the itemized bills/expenses in `impact_summary`, requiring a clear `sunk_cost_exception_reason`, explicit `system_admin` approval, and full `audit_logs` capture.
       - **`loans` (`active`):** Remain `status = 'active'` until fully repaid (Phase 1 has no loan cancellation or write-off workflow). Cancelling a shipment **never** cancels, writes off, or reduces its linked loan liability; active loans are simply acknowledged in `impact_summary` while normal `loan_repayment`, allocation, and balance tracking continue uninterrupted.
     - **Audit Trail:** `audit_logs` (`entity_type = 'shipments'`, `entity_id = ref_code`) records requester, `system_admin` approver, `occurred_at`, `reason`, `before_values`, `after_values`, and `metadata` (`request_ref`, `review_note`, verified `impact_summary`, `impact_snapshot_hash`, `impact_reviewed_confirmed`, `sunk_cost_exception_reason`, and linked change-request IDs).
   - **Refund Currency, FX & Partial-Refund Integrity:**
     - **Chain Exactness:** `financial_change_requests`, `refunds`, and `payments` (`cash_payment_id`) must carry identical `(party_id, currency, amount_original, fx_rate, amount_usd)` with `amount_usd = ROUND(amount_original / fx_rate, 2)`.
     - **Supported Currency Pairing:** `refund.currency` must equal `source.currency` (`payments.currency` or `opening_balances.currency`) **or** be `'USD'` (`USD` source refunds must be `'USD'`; non-USD sources may be refunded in the same non-USD currency or `'USD'`). **Non-USD-to-different-non-USD refunds (e.g., refunding a `SYP` receipt in `TRY`) are blocked in Phase 1.**
     - **FX & Partial Refund Bound:** When `refund.currency = source.currency`, `refund.fx_rate` uses `source.fx_rate` in Phase 1 so original-currency and `unapplied_usd` balances clear proportionally without leaving phantom FX pennies *(supporting different refund-date FX rates with a realized FX variance entry on refunds is a future extension)*. Partial refunds are strictly capped by `refunds.amount_usd <= source.available_unapplied_usd` (`source.amount_usd - SUM(active allocations from source)`), enforced under `SELECT ... FOR UPDATE` row locks.
   - **No Double Counting in Balances or Payment Reports:** In `v_contact_balances`, `customer_refund` is subtracted from gross `client_receipt` (`total_received_net_usd`), and `vendor_refund` is subtracted from gross `vendor_payment` (`total_vendor_paid_net_usd`), while `v_payment_summaries` sets `unapplied_usd = 0` on refund cash rows so only the original unapplied source tracks remaining credit.

### 6.6 Multi-Currency & Realized FX Integrity
- **Preservation:** Every obligation and payment stores `currency`, `amount_original`, `fx_rate`, and `amount_usd = ROUND(amount_original / fx_rate, 2)`.
- **Mandatory Allocation Fields:**
  - Whenever `payment_allocations` targets an obligation (`sales_invoices`, `purchases`, `shipment_expenses`, `loans`, or `target_opening_balance_id`), **`settled_obligation_original` and `settled_obligation_usd` are mandatory (`NOT NULL`)**:
    - **Non-USD Obligation (`TRY`, `EUR`, `SYP`):** `settled_obligation_original` is the exact amount settled in the obligation's currency; `settled_obligation_usd = ROUND(settled_obligation_original / obligation.fx_rate, 2)` is the booked USD value at the obligation's historical `fx_rate`; `settlement_fx_rate` is mandatory (`> 0`); `amount_usd = ROUND(settled_obligation_original / settlement_fx_rate, 2)` is the cash USD value at settlement.
      - *Final-Settlement USD Rounding Rule:* When a non-USD allocation settles the exact remaining `balance_original` down to `0.00`, `settled_obligation_usd` is set to the exact remaining booked USD balance (`obligation.amount_usd - prior_settled_usd - credited_usd`) so multi-payment USD rounding (`±$0.01`) never leaves a phantom USD residue when `balance_original = 0.00`.
    - **USD Obligation (`USD`):** `settled_obligation_original = settled_obligation_usd = amount_usd` (with `settlement_fx_rate = 1` or `NULL`), and `0` realized FX variance is generated.
  - Only `refund_consumption` allocations (`refund_id IS NOT NULL`) leave `settled_obligation_original` and `settled_obligation_usd` as `NULL`.
- **Supported Cross-Currency Rules & Realized FX:**
  1. **Same Non-USD Currency (`TRY->TRY`, `EUR->EUR`, `SYP->SYP`):** Supported. `settlement_fx_rate = payment.fx_rate`. If `settlement_fx_rate <> obligation.fx_rate`, one `realized_fx_entries` row is created:
     - Customer Invoice (`sales_invoices` / `customer_receivable`): `gain_loss_usd = amount_usd - settled_obligation_usd` *(gain if more USD collected than booked)*.
     - Vendor Payable (`purchases` / `shipment_expenses` / `vendor_payable`): `gain_loss_usd = settled_obligation_usd - amount_usd` *(gain if fewer USD paid than booked)*.
  2. **`USD` Payment Settling Non-USD Obligation (`USD -> TRY/EUR/SYP`):** Supported when `settlement_fx_rate` (agreed settlement units per USD) is explicitly recorded on the allocation; `settled_obligation_original = ROUND(amount_usd * settlement_fx_rate, 2)`, `settled_obligation_usd = ROUND(settled_obligation_original / obligation.fx_rate, 2)`, generating `realized_fx_entries` via the same formula above.
  3. **Non-USD Payment Settling `USD` Obligation (`TRY/EUR/SYP -> USD`):** Supported. The payment is already converted to `payments.amount_usd` at `payment.fx_rate`; the `USD` obligation settles dollar-for-dollar (`settled_obligation_usd = amount_usd`) with no obligation FX entry.
  4. **Unsupported Case — Non-USD to Different Non-USD (`TRY <-> SYP`, `EUR <-> TRY`, `EUR <-> SYP`):** **Explicitly blocked** at server and DB trigger level in Phase 1 rather than silently guessing or miscalculating two-hop FX conversions.
- **Isolation from Shipment Profitability:** `v_shipment_pnl` sums booked `amount_usd` on `sales_invoices` (less `credit_notes`), `purchases`, and approved `shipment_expenses`. Realized FX stays exclusively in `realized_fx_entries`.

### 6.7 Protecting Financial History & Controlled Corrections
All financial tables block hard `DELETE` via DB triggers (`BEFORE DELETE` raising an exception) and forbid silent overwriting of approved or settled monetary history:

| Table | Immutable / Locked Fields & Timing | Controlled Correction Mechanism |
| :--- | :--- | :--- |
| **`sales_invoices` & `sales_invoice_lines`** | Once `status = 'issued'`, header monetary/identity fields (`client_id`, `shipment_id`, `invoice_date`, `currency`, `subtotal_original`, `subtotal_usd`, `amount_original`, `fx_rate`, `amount_usd`, `payment_terms_days`, `due_date`) and **all** `sales_invoice_lines` fields are strictly immutable. Only `status` transition `'issued' -> 'cancelled'` (by `system_admin` via approved `invoice_cancellation` request with mandatory `cancelled_by`, `cancelled_at`, `cancellation_request_id`) or non-monetary `notes` updates (logged) are allowed. | Use `financial_change_requests` -> `credit_notes` (partial reduction/return) or `invoice_cancellation` + issuing a corrected invoice; line items are never silently edited or deleted after issuance. |
| **`purchases`** | Once created as `'active'`, monetary/identity fields (`vendor_id`, `shipment_id`, `purchase_date`, `currency`, `amount_original`, `fx_rate`, `amount_usd`, `due_date`) are immutable by DB trigger. Only `status` transition `'active' -> 'cancelled'` by `system_admin` via approved `purchase_cancellation` request (with mandatory `cancelled_by`, `cancelled_at`, `cancellation_request_id`) is permitted. | `accountant` prepares a `purchase_cancellation` request; `system_admin` approves, transitioning `status = 'cancelled'`, soft-reversing any active `payment_allocations` (returning paid cash to Vendor Credit) and `realized_fx_entries`, logging full snapshots to `audit_logs`; enter a corrected purchase record if needed. |
| **`shipment_expenses`** | Editable only while `approval_status IN ('pending', 'escalated')` (logged to `audit_logs`). Once `approval_status IN ('approved', 'rejected', 'reversed')`, all monetary, payee, shipment, stage, category, and decision fields are **strictly immutable** via DB trigger; only `'approved' -> 'reversed'` by `system_admin` via approved `expense_reversal` request (with mandatory `reversed_by`, `reversed_at`, `reversal_request_id`) is permitted. | Approved expenses cannot be silently edited or deleted. `accountant` prepares an `expense_reversal` request; `system_admin` approves, transitioning `approval_status = 'reversed'`, soft-reversing any active `payment_allocations` (returning paid cash to Vendor Credit) and `realized_fx_entries`, and logging full snapshots to `audit_logs`. |
| **`opening_balances`** | Editable by `accountant`/`system_admin` only while `approval_status = 'pending'`. Only `system_admin` may transition `'pending' -> 'approved' | 'rejected'` (Accountant self-approval blocked). Once `'approved'` or `'rejected'`, rows are **strictly immutable** via DB trigger. | Cannot be silently edited or deleted once approved; corrections require an approved offsetting/adjustment opening-balance entry (after reversing any dependent allocations) logged in `audit_logs`. |
| **`loans` & `payments`** | Monetary, currency, FX, date, and counterparty fields are immutable once posted (`status = 'active'` enforced on `loans` with no `'cancelled'` state in Phase 1; all posted rows immutable for `payments`). Loans linked to cancelled shipments remain `'active'` until fully repaid. | No loan cancellation or write-off workflow exists in Phase 1 (future extension only). Erroneous settlements/overpayments use controlled allocation `manual_override` (`is_reversed = true`) or `financial_change_requests` -> `refunds` rather than editing or deleting posted cash/loan records. |
| **`payment_allocations` & `realized_fx_entries`** | Amounts, sources, and targets are immutable once inserted. | Only `is_reversed` (`false -> true` with `reversed_by`, `reversed_at`, `reversal_reason`) may transition via manual override, cancellation, or credit-note adjustment, preserving full history. |
| **`credit_notes`, `refunds` & `audit_logs`** | Strictly immutable once created; `UPDATE` and `DELETE` blocked by DB triggers and role privileges. | Never edited or deleted; subsequent adjustments require new compensating records. |

### 6.8 Financial Integrity Enforcement Matrix

| Integrity Risk | Enforcement Layer(s) | Mechanism |
| :--- | :--- | :--- |
| Allocating `> payment.amount_usd` (or opening credit) | **Row-Locked Transaction + DB Trigger** | Lock source `payments` or `opening_balances` (`FOR UPDATE`); DB trigger verifies `SUM(active amount_usd) <= source.amount_usd`. |
| Allocating `> remaining target balance` | **Row-Locked Transaction + DB Trigger** | Lock target row (`FOR UPDATE`); DB trigger enforces per-target capacity:<br>• **`sales_invoices` (`issued`):** `SUM(active settled_obligation_original) + SUM(credit_notes.amount_original) <= sales_invoices.amount_original` AND `SUM(active settled_obligation_usd) + SUM(credit_notes.amount_usd) <= sales_invoices.amount_usd`.<br>• **`purchases` (`active`):** `SUM(active settled_obligation_original) <= purchases.amount_original` AND `SUM(active settled_obligation_usd) <= purchases.amount_usd`.<br>• **`shipment_expenses` (`approved`):** `SUM(active settled_obligation_original) <= shipment_expenses.amount_original` AND `SUM(active settled_obligation_usd) <= shipment_expenses.amount_usd`.<br>• **`loans` (`active`, USD-only, interest-free & fee-free):** `SUM(active settled_obligation_usd) <= disbursed_principal_usd` *(prevents repaying undisbursed principal; zero fees/interest allowed)*.<br>• **`opening_balances` (`approved` target):** for `customer_receivable` / `vendor_payable`, `SUM(active settled_obligation_original) <= opening_balances.amount_original` and `SUM(active settled_obligation_usd) <= opening_balances.amount_usd`; for `loan_payable` (USD-only), `SUM(active settled_obligation_usd) <= opening_balances.amount_usd`. |
| Source/target kind or counterparty mismatch | **DB Trigger + Check Constraints** | DB trigger enforces Section 6.1 compatibility table and `source.party_id = target.party_id`. |
| Over-disbursing or unlinked loan disbursements | **Row-Locked Transaction + `CHECK` + DB Trigger + Audit Log** | `payments.disbursed_loan_id` mandatory & exclusive for `loan_disbursement` (single or multi-tranche); trigger locks `loans` (`FOR UPDATE`), verifies `party_id = loans.financier_id`, `USD`-only (`fx_rate = 1`), and enforces `SUM(disbursements) <= loans.principal_usd`; logs `loan_disbursement_recorded` to `audit_logs`. |
| Applying the same credit twice | **Row-Locked Transaction + DB Trigger** | Credit applications and `refund_consumption` both insert active rows into `payment_allocations`, bounded by source `amount_usd`. |
| Invoice header–line, same-shipment & anti-duplication | **Composite FK + Deferred Trigger + View Design** | Composite FK `(sales_invoice_id, shipment_id) -> sales_invoices(id, shipment_id)` enforces `One Invoice = One Shipment` on every line; `DEFERRABLE INITIALLY DEFERRED` trigger requires `>= 1` line and `SUM(line_total_original) = subtotal_original = amount_original`; reporting views aggregate at header level so line counts never multiply shipment revenue. |
| Treating excess receipts as revenue | **Schema + Reporting Views** | `v_shipment_pnl.revenue_usd` aggregates `v_invoice_balances` (booked header `sales_invoices` less `credit_notes`, never raw lines or `payments`). |
| Mixing Vendor Payable with Loan Payable | **Check Constraints + Trigger + Views** | `loan_repayment` can only target `loans`/`loan_payable`; `v_contact_balances` computes `vendor_payable_usd` and `loan_payable_usd` in separate CTEs; `v_contact_balances.loan_payable_usd` subtracts **only** active loan allocations. |
| Counting pending/rejected expenses | **DB Trigger + View Filter** | Views filter `approval_status = 'approved'`; trigger blocks `payment_allocations` targeting unapproved `shipment_expenses`. |
| Double-counting refunds/credit notes/reversals | **Soft Reversals + `refund_consumption` + Pre-Aggregated Views** | Reversed rows (`is_reversed = true`) are excluded from active sums; refunds consume unapplied cash once; views aggregate child tables independently before joining. |
| Unsupported cross-currency distortion | **DB Trigger + Server Validation** | Trigger rejects non-USD-to-different-non-USD allocations; enforces `settled_obligation_original`, `settled_obligation_usd`, and `settlement_fx_rate` for non-USD obligations. |
| Self-role escalation or unauthorized financial access | **Supabase Auth + `AAL2` RLS + `1:0..1` Split + Triggers** | No `password_hash` in `users`; non-`system_admin` blocked from `role`/`is_active` updates & roster `SELECT`; `public.is_mfa_satisfied()` enforces `AAL2` in PostgreSQL RLS as well as Next.js middleware; `contact_financial_profiles` and financial tables blocked in RLS for operational/read-only roles. |
| Silent edits/deletes on issued/approved financial records or stage history | **Server Auth + `financial_change_requests` + DB Triggers** | App endpoints forbid `DELETE`; DB triggers block `DELETE` and unauthorized `UPDATE` on `shipment_stage_events`, `sales_invoices`, `sales_invoice_lines`, `purchases`, `approved`/`rejected`/`reversed` `shipment_expenses`, `approved`/`rejected` `opening_balances`, `loans`, `payments`, `payment_allocations`, `credit_notes`, `refunds`, `realized_fx_entries`, and `audit_logs`; direct client `INSERT` on `audit_logs` revoked; only `system_admin` may insert stage `'correction'` events or approve `opening_balances`/`financial_change_requests`. |
| Unprotected private docs & reporting views | **Private Storage (`<= 5 min` Signed URL) + `security_invoker = true` + Role Gate** | `shipment_documents` & `shipment_expenses.receipt_storage_path` (`PDF/JPG/PNG <= 10 MB`) use private storage with short-lived signed URLs (`TTL <= 5 min`) and zero public URLs; all `7` views enforce `WITH (security_invoker = true)`, `WHERE public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')` + `public.is_mfa_satisfied()`, and `REVOKE ALL` from `PUBLIC`/`anon` (plus server-side-only access). |

### 6.9 Concurrency, Deterministic Row Locking & Transaction Boundaries

To guarantee ACID consistency under concurrent Next.js Server Actions under PostgreSQL's default `READ COMMITTED` isolation (preventing lost updates, over-allocation, over-disbursement, phantom reads on capacities, and lock-order deadlocks `40P01`):

1. **Canonical Deterministic Lock Order (`SELECT ... FOR UPDATE`):** Multi-row financial mutations acquire row locks strictly in the following order:
   1. **Aggregate parent mutex (`ORDER BY id ASC`):** Lock `shipments(id)` (for `shipment_cancellation` or stage/invoice/cost mutations) and/or `contacts(id)` (for all counterparty receipts, payments, credit auto-applications, overrides, refunds, and cancellations). Acquiring a row lock on `contacts(id)` serializes concurrent FIFO allocations and credit consumption for that contact cleanly with zero deadlocks.
   2. **Obligation target rows (`ORDER BY table_name, id ASC`):** Lock target `sales_invoices`, `purchases`, `shipment_expenses`, `loans`, or obligation `opening_balances`.
   3. **Source cash/credit rows (`ORDER BY table_name, id ASC`):** Lock source `payments` or credit `opening_balances`.
   4. **Derivative / request rows:** Lock `payment_allocations`, `financial_change_requests`, `credit_notes`, or `refunds` as needed.
2. **Trigger-Level Serializability Reinforcement:** Trigger functions validating source capacity (`payment_allocations`), target capacity (`sales_invoices`, `purchases`, `shipment_expenses`, `loans`, `opening_balances`), loan disbursements (`payments -> loans`), and admin user deactivation (`users`) must themselves re-acquire `FOR UPDATE` on the parent capacity/state row before evaluating `SUM(...)` so even direct DB calls cannot race past capacity checks.

---

## 7. Reporting Views & Formulas (`7` Views Supporting All `12` Excel `PIVOT_GUIDE` Questions + Cancelled Shipments)

### 7.0 View Security Model (`security_invoker = true`, Role Gates & Grants)

In PostgreSQL, views run with the **view owner's** permissions by default (which can bypass RLS if owned by a privileged role). To guarantee that `operations_employee` and `read_only_employee` can **never** obtain financial data—directly or indirectly—through any of the seven reporting views:

1. **`WITH (security_invoker = true)` on All 7 Views:** Every view (`v_invoice_balances`, `v_payment_summaries`, `v_loan_status`, `v_shipment_pnl`, `v_cancelled_shipments`, `v_contact_balances`, `v_contact_ledger`) must be created with `WITH (security_invoker = true)` (PostgreSQL 15+) so RLS policies on all underlying base tables execute as the **calling user**, not the view owner.
2. **Mandatory View-Level Role & MFA Gate:** Because `operations_employee` and `read_only_employee` *do* have `SELECT` access to `shipments` and non-financier `contacts`, `security_invoker = true` alone would still return partial rows from `v_shipment_pnl`, `v_cancelled_shipments`, or `v_contact_balances`. Therefore, **all 7 reporting views (and companion `v_shipment_expenses_financial`) enforce an explicit top-level gate**:
   - `WHERE public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied()` *(requires `AAL2` session when `system_admin` or `accountant`)*
   - Any query by `operations_employee`, `read_only_employee`, inactive users, `AAL1`-only admin/accountant sessions, or unauthenticated callers returns **0 rows**. Additionally, base `shipment_expenses` has `REVOKE ALL FROM PUBLIC, anon, authenticated` so `operations_employee` only queries `v_my_shipment_expenses` (zero FX/USD columns) while the `security_invoker = true` reporting views safely read `v_shipment_expenses_financial`.
3. **Explicit Privilege Grants & Server-Side Access:**
   - `REVOKE ALL ON v_invoice_balances, v_payment_summaries, v_loan_status, v_shipment_pnl, v_cancelled_shipments, v_contact_balances, v_contact_ledger, v_my_shipment_expenses, v_shipment_expenses_financial FROM PUBLIC, anon;`
   - `GRANT SELECT TO authenticated, service_role` enables Next.js SSR user-session queries (`WITH (security_invoker = true)` + top-level role/MFA gate) without bypassing RLS via `service_role`. *(If endpoints are later restricted exclusively to server-side `service_role` calls, `SELECT` on the `7` `v_*` reporting views can optionally be revoked from `authenticated` too.)*
4. **Operational Reports & Exports Separation:** Operational reports/exports for `operations_employee` and `read_only_employee` must query operational tables directly (`shipments`, `shipment_stage_events`, `shipment_notes`, `shipment_documents`, and non-financier `contacts`)—never these seven financial views.

> **Anti-Multiplication Guarantee:** Every reporting view below aggregates each child table (`sales_invoice_lines`, `credit_notes`, `payment_allocations`, `sales_invoices`, `purchases`, `shipment_expenses`, `loans`, `payments`, `opening_balances`) in its **own independent CTE** grouped by the parent key **before** joining to `sales_invoices`, `shipments`, or `contacts`. Multiple lines on an invoice never multiply header totals, credit notes, or allocations; multiple invoices on a shipment never multiply expenses or purchases.

### 7.1 `v_invoice_balances` *(Replaces `INVOICE_FLAT`; Answers Q2, Q10)*
- **Independent CTEs:**
  - `sil_agg` (`GROUP BY sales_invoice_id`): `line_count = COUNT(*)`, `lines_subtotal_original = SUM(line_total_original)` *(audit/parity check against `i.subtotal_original`)*.
  - `cn_agg` (`GROUP BY sales_invoice_id`): `credited_original = SUM(amount_original)`, `credited_usd = SUM(amount_usd)`.
  - `pa_agg` (`WHERE is_reversed = false AND sales_invoice_id IS NOT NULL GROUP BY sales_invoice_id`): `paid_original = SUM(settled_obligation_original)`, `paid_usd = SUM(settled_obligation_usd)`.
- **Per issued `sales_invoices` (`i`, `WHERE i.status = 'issued'`) joined to `contacts` (`c`), `LEFT JOIN contact_financial_profiles` (`cfp`), `shipments` (`s`), `LEFT JOIN sil_agg`, `LEFT JOIN cn_agg`, `LEFT JOIN pa_agg`:**
  - `line_count = COALESCE(sil_agg.line_count, 0)`
  - `subtotal_original = i.subtotal_original` / `subtotal_usd = i.subtotal_usd`
  - `net_invoiced_original = i.amount_original - COALESCE(cn_agg.credited_original, 0)`
  - `net_invoiced_usd = i.amount_usd - COALESCE(cn_agg.credited_usd, 0)`
  - `amount_paid_original = COALESCE(pa_agg.paid_original, 0)`
  - `amount_paid_usd = COALESCE(pa_agg.paid_usd, 0)` *(booked USD settled)*
  - `balance_original = net_invoiced_original - amount_paid_original`
  - `balance_usd = net_invoiced_usd - amount_paid_usd`
  - `settlement_status`: `'Settled'` **if and only if `balance_original <= 0`** (DB triggers prevent `balance_original < 0`; per Section 6.6's final-settlement rounding rule, reaching `balance_original = 0` also aligns `balance_usd = 0.00`, whereas an invoice with `balance_original > 0` is never marked `'Settled'` even if `balance_usd` rounds to `0.00`); `'Partially paid'` if `balance_original > 0 AND amount_paid_original > 0`; else `'Open'`
  - `excluded_from_chasing = (COALESCE(cfp.collection_policy, 'standard') = 'no_chase')`
  - `days_overdue = CASE WHEN excluded_from_chasing OR balance_original <= 0 OR i.due_date IS NULL OR CURRENT_DATE <= i.due_date THEN 0 ELSE (CURRENT_DATE - i.due_date) END`
  - `ageing_bucket`: `'Not chased'` if `excluded_from_chasing`; `'Not due'` if `days_overdue = 0`; `'1-30'`; `'31-60'`; `'61-90'`; `'90+'`

### 7.2 `v_payment_summaries` *(Replaces `PAYMENTS_FLAT`; Answers Q8, Q9)*
- **Independent CTE:**
  - `pa_agg` (`WHERE is_reversed = false AND payment_id IS NOT NULL GROUP BY payment_id`): `allocated_usd = SUM(amount_usd)`.
- **Per `payments` (`p`) joined to `contacts` (`c`), `LEFT JOIN loans` (`dl` on `p.disbursed_loan_id = dl.id`), and `LEFT JOIN pa_agg`:**
  - `disbursed_loan_id` / `disbursed_loan_ref` *(identifies the exact loan funded by each `loan_disbursement` receipt)*
  - `allocated_usd = COALESCE(pa_agg.allocated_usd, 0)`
  - `unapplied_usd = CASE WHEN p.payment_kind IN ('loan_disbursement', 'customer_refund', 'vendor_refund') THEN 0 ELSE p.amount_usd - allocated_usd END`
  - `application_status`:
    - `'Loan disbursement'` (`loan_disbursement`)
    - `'Refund payout'` (`customer_refund`)
    - `'Refund receipt'` (`vendor_refund`)
    - `'Fully applied'` (`unapplied_usd = 0`)
    - `'Partly applied'` (`allocated_usd > 0 AND unapplied_usd > 0`)
    - `'Unapplied / on account'` (`allocated_usd = 0`)

### 7.3 `v_loan_status` *(Replaces `LOAN_STATUS`; Answers Q7 — Interest-Free & Fee-Free Principal Only)*
- **Two Independent CTEs:**
  - `pa_agg` (`WHERE is_reversed = false AND loan_id IS NOT NULL GROUP BY loan_id`): `principal_repaid_usd = SUM(settled_obligation_usd)`.
  - `disb_agg` (`FROM payments WHERE payment_kind = 'loan_disbursement' AND disbursed_loan_id IS NOT NULL GROUP BY disbursed_loan_id`): `disbursed_principal_usd = SUM(amount_usd)`, `first_disbursement_date = MIN(payment_date)`, `disbursement_count = COUNT(*)`.
- **Per active `loans` (`l`, `WHERE l.status = 'active'`) joined to `contacts` (`c`), `shipments` (`s`, **including** `s.record_status = 'cancelled'` so loans linked to cancelled shipments stay tracked), `LEFT JOIN pa_agg`, `LEFT JOIN disb_agg`:**
  - `shipment_record_status = s.record_status` *(surfaces `'cancelled'` clearly without dropping or hiding the open liability)*
  - `approved_principal_usd = l.principal_usd`
  - `disbursed_principal_usd = COALESCE(disb_agg.disbursed_principal_usd, 0)`
  - `undisbursed_principal_usd = l.principal_usd - disbursed_principal_usd` *(contracted commitment only—never recognized as an existing liability)*
  - `principal_repaid_usd = COALESCE(pa_agg.principal_repaid_usd, 0)`
  - `outstanding_principal_usd = disbursed_principal_usd - principal_repaid_usd` *(Phase 1 loans are strictly interest-free and fee-free: loan balance always equals actual disbursed principal minus principal repayments)*
  - `disbursement_status`: `'Fully disbursed'` if `disbursed_principal_usd = l.principal_usd`; `'Partly disbursed'` if `disbursed_principal_usd > 0 AND disbursed_principal_usd < l.principal_usd`; else `'Pending disbursement'`
  - `loan_status` *(derived repayment state—never stored in `loans.status`, which remains `'active'`)*: `'Pending disbursement'` if `disbursed_principal_usd = 0`; `'Repaid'` if `disbursed_principal_usd = l.principal_usd AND outstanding_principal_usd <= 0`; `'Settled to date (Partly disbursed)'` if `disbursed_principal_usd > 0 AND disbursed_principal_usd < l.principal_usd AND outstanding_principal_usd <= 0`; `'Partly repaid'` if `principal_repaid_usd > 0`; else `'Outstanding'`
  - `days_past_due = CASE WHEN disbursed_principal_usd = 0 OR outstanding_principal_usd <= 0 OR l.due_date IS NULL OR CURRENT_DATE <= l.due_date THEN 0 ELSE (CURRENT_DATE - l.due_date) END`

### 7.4 `v_shipment_pnl` *(Active Operational Shipments Only — Replaces `SHIPMENT_PNL`; Answers Q3, Q4, Q6)*
- **Six Independent Pre-Aggregated CTEs (`GROUP BY shipment_id`):**
  1. `rev_agg` from `v_invoice_balances`: `revenue_usd = SUM(net_invoiced_usd)`, `amount_paid_usd = SUM(amount_paid_usd)`, `open_balance_usd = SUM(balance_usd)`, `invoice_count = COUNT(*)`, `open_invoices_count = COUNT(*) FILTER (WHERE balance_original > 0)`. *(Because `v_invoice_balances` emits `1` row per issued invoice header and aggregates `sales_invoice_lines` in its own CTE, invoice revenue is **never** double-counted across multi-line invoices.)*
  2. `pur_agg` from `purchases` (`WHERE status = 'active'`): `purchases_usd = SUM(amount_usd)`.
  3. `exp_agg` from `shipment_expenses` (`WHERE approval_status = 'approved'`): `expenses_usd = SUM(amount_usd)`.
  4. `loan_agg` from `v_loan_status` (`GROUP BY shipment_id`): `financing_used_usd = SUM(disbursed_principal_usd)` *(actual disbursed principal shown for Q6 financing dependency tracking only; undisbursed commitments excluded, and zero loan fees/interest exist in Phase 1)*.
  5. `first_vendor_pay_agg` from `payment_allocations` (`pa`) + `payments` (`p`) + (`purchases` / approved `shipment_expenses`): `first_vendor_payment = MIN(p.payment_date)` where `pa.is_reversed = false` and `p.payment_kind = 'vendor_payment'`.
  6. `last_client_pay_agg` from `payment_allocations` (`pa`) + `payments` (`p`) + `sales_invoices` (`i`): `last_client_cash_payment = MAX(p.payment_date)` where `pa.is_reversed = false` and `p.payment_kind = 'client_receipt'` and `i.status = 'issued'`.
- **Per active `shipments` (`s`, `WHERE s.record_status = 'active'`) `LEFT JOIN`ing all 6 CTEs:** *(Cancelled shipments are excluded from active operational P&L here and reported separately in `v_cancelled_shipments`.)*
  - `direct_cost_usd = COALESCE(pur_agg.purchases_usd, 0) + COALESCE(exp_agg.expenses_usd, 0)`
  - `gross_margin_usd = COALESCE(rev_agg.revenue_usd, 0) - direct_cost_usd` *(strictly excludes `realized_fx_entries`, cash flow timing, and interest-free/fee-free loan principal)*
  - `margin_pct = CASE WHEN COALESCE(rev_agg.revenue_usd, 0) > 0 THEN ROUND(gross_margin_usd / rev_agg.revenue_usd, 4) ELSE 0 END`
  - `fully_collected = (COALESCE(rev_agg.invoice_count, 0) > 0 AND COALESCE(rev_agg.open_invoices_count, 0) = 0)` *(multi-currency safe: checks original-currency settlement per invoice rather than summing mixed-currency `balance_original` or relying on USD rounding)*
  - `cash_gap_days`:
    - `NULL` if `first_vendor_payment IS NULL` *(no vendor cash paid yet; never defaults to `0`)*;
    - `NULL` if `fully_collected AND last_client_cash_payment IS NULL` *(shipment settled purely via `customer_credit` `opening_balances` and/or `credit_notes` with no client cash receipt)*;
    - `(last_client_cash_payment - first_vendor_payment)` if `fully_collected AND last_client_cash_payment IS NOT NULL` *(both cash dates exist)*;
    - `(CURRENT_DATE - first_vendor_payment)` if `NOT fully_collected` *(and `first_vendor_payment IS NOT NULL`)*.
    - *Aggregate Behavior:* PostgreSQL `AVG(cash_gap_days)` naturally excludes `NULL` values, ensuring unstarted shipments and non-cash credit settlements do not distort portfolio cash-gap averages.

### 7.5 `v_cancelled_shipments` *(Separate Cancelled-Shipment Financial & Sunk-Cost Report; Management & Finance Only)*
- **Purpose:** Provides authorized management (`operations_manager`) and finance (`system_admin`, `accountant`) full financial visibility into `record_status = 'cancelled'` shipments—completely separated from active `v_shipment_pnl` (`WHERE s.record_status = 'active'`)—preserving historical invoices, cancellations, credit notes, vendor payments/allocations, linked active loans, and non-recoverable sunk costs without erasing or double-counting financial history.
- **Independent Pre-Aggregated CTEs (`GROUP BY shipment_id`, zero cross-table join multiplication):**
  1. `cancel_req` (`financial_change_requests fcr` joined 1:1 via `s.cancellation_request_id = fcr.id`): `cancellation_request_ref`, `cancelled_at`, `reason`, `sunk_cost_exception_reason`.
  2. `inv_hist_agg`: first pre-aggregate `cn_by_inv` (`SELECT sales_invoice_id, SUM(amount_usd) AS credited_usd FROM credit_notes GROUP BY sales_invoice_id`), then `LEFT JOIN` to `sales_invoices i` and aggregate `GROUP BY i.shipment_id`: `gross_historical_invoiced_usd = SUM(i.amount_usd)`, `cancelled_invoices_gross_usd = SUM(i.amount_usd) FILTER (WHERE i.status = 'cancelled')`, `credited_on_issued_invoices_usd = SUM(COALESCE(cn_by_inv.credited_usd, 0)) FILTER (WHERE i.status = 'issued')`, `credited_on_cancelled_invoices_usd = SUM(COALESCE(cn_by_inv.credited_usd, 0)) FILTER (WHERE i.status = 'cancelled')`, and `residual_issued_net_invoiced_usd = SUM(i.amount_usd - COALESCE(cn_by_inv.credited_usd, 0)) FILTER (WHERE i.status = 'issued')` *(pre-aggregating `credit_notes` per invoice avoids multiplying `i.amount_usd` across multiple credit notes, and separating issued vs. cancelled invoice credits prevents combining full cancelled gross invoices with prior partial credits)*.
  3. `pur_agg` (`purchases`): `sunk_purchases_usd = SUM(amount_usd) FILTER (WHERE status = 'active')`, `cancelled_purchases_usd = SUM(amount_usd) FILTER (WHERE status = 'cancelled')`.
  4. `exp_agg` (`shipment_expenses`): `sunk_expenses_usd = SUM(amount_usd) FILTER (WHERE approval_status = 'approved')`, `reversed_expenses_usd = SUM(amount_usd) FILTER (WHERE approval_status = 'reversed')`, `rejected_expenses_usd = SUM(amount_usd) FILTER (WHERE approval_status = 'rejected')`.
  5. `pay_hist_agg`: `UNION ALL` of **three single-target subqueries** (`sales_invoices` allocations, `purchases` allocations, `shipment_expenses` allocations—joining `payment_allocations` to one parent table per branch before aggregating `GROUP BY shipment_id`, never across unrelated parents simultaneously): `active_client_allocations_usd`, `reversed_client_allocations_usd`, `active_vendor_allocations_usd` *(cash/credit applied to retained sunk costs)*, `reversed_vendor_allocations_usd`.
  6. `loan_agg` (`v_loan_status` `GROUP BY shipment_id`): `active_loans_count = COUNT(*)`, `active_loans_approved_principal_usd = SUM(approved_principal_usd)`, `active_loans_disbursed_principal_usd = SUM(disbursed_principal_usd)`, `active_loans_principal_repaid_usd = SUM(principal_repaid_usd)`, `active_loans_outstanding_principal_usd = SUM(outstanding_principal_usd)` *(confirms linked interest-free, fee-free loans stay active liabilities until repaid)*.
- **Per cancelled `shipments` (`s`, `WHERE s.record_status = 'cancelled'`):**
  - `non_recoverable_sunk_cost_usd = COALESCE(pur_agg.sunk_purchases_usd, 0) + COALESCE(exp_agg.sunk_expenses_usd, 0)` *(highlighted clearly alongside `sunk_cost_exception_reason`, `active_loans_outstanding_principal_usd`, and `v_shipment_pnl` strict `active` isolation)*.

### 7.6 `v_contact_balances` *(Replaces `ACCOUNT_SUMMARY`; Answers Q1, Q12 — Separated Balances & No Join Multiplication)*
- **Eight Independent Pre-Aggregated CTEs (`GROUP BY contact_id`):**
  1. `inv_agg` from `v_invoice_balances`: `invoiced_usd = SUM(net_invoiced_usd)`.
  2. `pay_agg` from `v_payment_summaries`: `client_receipts_usd`, `customer_refunds_usd`, `client_unapplied_usd`, `vendor_payments_usd`, `vendor_refunds_usd`, `vendor_unapplied_usd`, `loan_repayment_unapplied_usd` (summed via `CASE` on `payment_kind` inside one scan of `v_payment_summaries`).
  3. `pur_agg` from `purchases` (`WHERE status = 'active'`): `purchases_usd = SUM(amount_usd)`.
  4. `exp_agg` from `shipment_expenses` (`WHERE approval_status = 'approved'`): `expenses_usd = SUM(amount_usd)`.
  5. `loan_agg` from `v_loan_status` (`GROUP BY financier_id`): `loans_approved_principal_usd = SUM(approved_principal_usd)`, `loans_disbursed_principal_usd = SUM(disbursed_principal_usd)` *(recognizes **only** actual disbursed principal; undisbursed principal excluded; interest-free & fee-free)*.
  6. `loan_alloc_agg` from `payment_allocations` (`pa` `WHERE pa.is_reversed = false`) joined to `loans` (`l` `WHERE l.status = 'active'`) and `opening_balances` (`ob` `WHERE ob.balance_type = 'loan_payable' AND ob.approval_status = 'approved'`):
     - `loans_principal_repaid_allocated_usd = SUM(pa.settled_obligation_usd)` *(strictly counts **only** active principal repayment allocations against `loans` and `loan_payable` opening balances—never unapplied `loan_repayment` payments!)*.
  7. `ob_agg` from `opening_balances` (`WHERE approval_status = 'approved' GROUP BY contact_id`): sums multiple independent itemized rows per `(contact_id, balance_type)` into `ob_cust_recv_usd`, `ob_cust_cred_usd`, `ob_vend_pay_usd`, `ob_vend_cred_usd`, `ob_loan_pay_usd` with zero double-counting.
  8. `ob_cred_used_agg` from `payment_allocations` (`WHERE is_reversed = false AND source_opening_balance_id IS NOT NULL`) joined to `opening_balances` (`WHERE approval_status = 'approved'`, `GROUP BY ob.contact_id`): sums `ob_cust_cred_used_usd` and `ob_vend_cred_used_usd` across itemized opening credit records before joining to `contacts`.
- **Result Columns per `contacts` (`c`) + `LEFT JOIN contact_financial_profiles` (`cfp`):**
  1. **Customer Account:**
     - `total_invoiced_usd = COALESCE(inv_agg.invoiced_usd, 0) + COALESCE(ob_agg.ob_cust_recv_usd, 0)`
     - `total_received_net_usd = COALESCE(pay_agg.client_receipts_usd, 0) - COALESCE(pay_agg.customer_refunds_usd, 0) + COALESCE(ob_agg.ob_cust_cred_usd, 0)`
     - `customer_balance_usd = total_invoiced_usd - total_received_net_usd` *(positive = `Owes us`; negative = `In credit with us`; `0` = `Settled`)*
     - `customer_credit_available_usd = COALESCE(pay_agg.client_unapplied_usd, 0) + (COALESCE(ob_agg.ob_cust_cred_usd, 0) - COALESCE(ob_cred_used_agg.ob_cust_cred_used_usd, 0))`
     - `over_credit_limit_usd = CASE WHEN COALESCE(cfp.credit_limit_usd, 0) > 0 AND customer_balance_usd > cfp.credit_limit_usd THEN customer_balance_usd - cfp.credit_limit_usd ELSE 0 END`
   2. **Vendor Payable Account (Separated):**
      - `total_vendor_billed_usd = COALESCE(pur_agg.purchases_usd, 0) + COALESCE(exp_agg.expenses_usd, 0) + COALESCE(ob_agg.ob_vend_pay_usd, 0)` *(cancelled purchases and reversed expenses excluded)*
      - `total_vendor_paid_net_usd = COALESCE(pay_agg.vendor_payments_usd, 0) - COALESCE(pay_agg.vendor_refunds_usd, 0) + COALESCE(ob_agg.ob_vend_cred_usd, 0)` *(`vendor_refund` is cash returned by the vendor from a prior overpayment, reducing net cash paid out and consuming unapplied Vendor Credit—returning a negative payable toward `$0`; a non-cash vendor credit note / price reduction would instead reduce `total_vendor_billed_usd` via a separate future workflow)*
      - `vendor_payable_usd = total_vendor_billed_usd - total_vendor_paid_net_usd` *(positive = `We owe vendor`; negative = `Vendor credit with us`)*
      - `vendor_credit_available_usd = COALESCE(pay_agg.vendor_unapplied_usd, 0) + (COALESCE(ob_agg.ob_vend_cred_usd, 0) - COALESCE(ob_cred_used_agg.ob_vend_cred_used_usd, 0))` *(automatically rises when active purchase/expense allocations are soft-reversed, and decreases when consumed by `vendor_refund`)*
  3. **Loan Payable Account (Separated, Disbursement-Based & Interest/Fee-Free):**
     - `loans_approved_principal_usd = COALESCE(loan_agg.loans_approved_principal_usd, 0)` *(informational ceiling only—not a liability)*
     - `loans_disbursed_principal_usd = COALESCE(loan_agg.loans_disbursed_principal_usd, 0) + COALESCE(ob_agg.ob_loan_pay_usd, 0)` *(excludes undisbursed loan principal)*
     - `loans_principal_repaid_allocated_usd = COALESCE(loan_alloc_agg.loans_principal_repaid_allocated_usd, 0)`
     - `loans_outstanding_principal_usd = loans_disbursed_principal_usd - loans_principal_repaid_allocated_usd`
     - `loan_payable_usd = loans_outstanding_principal_usd` *(positive = `We owe financier`; always equals disbursed principal plus approved `loan_payable` opening balance minus principal repayments; unapplied loan-repayment cash is reported separately in `loan_repayment_unapplied_usd` and never reduces `loan_payable_usd`)*

### 7.7 `v_contact_ledger` *(Replaces `CONTACT_LEDGER`; Answers Q11)*

`UNION ALL` of independent event streams per `contact_id` (preserving each approved `opening_balances` row as its own itemized line with `entry_date = effective_date`, `opening_ref`, and `reference`/`notes` without merging), tagged with `account_bucket IN ('customer', 'vendor', 'loan')` and ordered by `(contact_id, account_bucket, entry_date, sort_order, event_id)`.

- **Unified Sign Convention Across All 3 Buckets (Matching Excel `CONTACT_LEDGER`):**
  - Every row carries `debit_usd >= 0`, `credit_usd >= 0`, and `signed_amount_usd = debit_usd - credit_usd`.
  - **Running Balance Formula (identical across all 3 buckets):**
    - `running_balance_usd = SUM(debit_usd - credit_usd) OVER (PARTITION BY contact_id, account_bucket ORDER BY entry_date, sort_order, event_id)`
  - **Interpretation:** Positive (`> 0`) = counterparty owes us (or we hold advance/credit with vendor); Negative (`< 0`) = we owe counterparty (customer credit / vendor payable / loan payable); `0` = settled.
- **Exact Bucket Rules & Reconciliation to `v_contact_balances`:**
  1. **`customer` bucket:**
     - **`debit_usd` (`+`):** approved `customer_receivable` `opening_balances`, issued `sales_invoices.amount_usd` (`WHERE status = 'issued'`), `customer_refund` `payments.amount_usd`.
     - **`credit_usd` (`-`):** approved `customer_credit` `opening_balances`, approved `credit_notes.amount_usd` **belonging to still-issued invoices** (`JOIN sales_invoices i ON i.id = cn.sales_invoice_id WHERE i.status = 'issued'`, matching `v_invoice_balances` so any credit note on a subsequently cancelled invoice excludes both the cancelled invoice and its credit note cleanly), `client_receipt` `payments.amount_usd`.
     - **Reconciliation:** `v_contact_balances.customer_balance_usd = +1 * final_customer_running_balance_usd` (`> 0` means `Owes us`; `< 0` means `In credit with us`).
  2. **`vendor` bucket:**
     - **`credit_usd` (`-`, increases what we owe vendor / clears our advance when cash is refunded):** approved `vendor_payable` `opening_balances`, active `purchases.amount_usd`, `approved` `shipment_expenses.amount_usd`, `vendor_refund` `payments.amount_usd` *(cash returned by vendor consuming our unapplied overpayment/Vendor Credit—moves a positive advance balance back toward `$0`; distinct from a non-cash vendor credit note/price reduction, which would debit payables instead in a future workflow)*.
     - **`debit_usd` (`+`, decreases what we owe vendor / increases advance with vendor):** approved `vendor_credit` `opening_balances`, `vendor_payment` `payments.amount_usd`.
     - **Reconciliation:** `v_contact_balances.vendor_payable_usd = -1 * final_vendor_running_balance_usd` *(e.g., a `$1,000` bill `[−$1,000 CR]` followed by a `$1,500` payment `[+$1,500 DR]` yields `running_balance_usd = +$500`, `vendor_payable_usd = −$500`, and `vendor_credit_available_usd = $500`; receiving a `$500` `vendor_refund` `[−$500 CR]` brings `total_vendor_paid_net_usd` to `$1,000`, `vendor_payable_usd` to `$0`, `vendor_credit_available_usd` to `$0`, and `running_balance_usd` to `$0`—keeping all three metrics reconciled 1:1)*.
  3. **`loan` bucket *(Interest-Free & Fee-Free Principal Only)*:**
     - **`credit_usd` (`-`, increases recognized loan principal liability):** approved `loan_payable` `opening_balances` and actual `loan_disbursement` cash tranches (`payments.amount_usd` where `disbursed_loan_id IS NOT NULL`, dated by `payments.payment_date`). No financing-fee, interest, markup, or accrual rows are generated.
     - **`debit_usd` (`+`, decreases what we owe financier):** active `payment_allocations.settled_obligation_usd` (principal repayments only) targeting `loans` or approved `loan_payable` `opening_balances` (dated by `payments.payment_date`).
     - **Reconciliation:** `v_contact_balances.loan_payable_usd = v_contact_balances.loans_outstanding_principal_usd = -1 * final_loan_running_balance_usd` *(always equals actual disbursed principal plus approved `loan_payable` opening balance minus principal repayments; undisbursed loan principal and unapplied `loan_repayment` cash are both excluded from this bucket)*.

---

## 8. Role-Based Access Control (RBAC), Auth/MFA & RLS Recommendations

All policies below are enforced **both in Next.js server actions/API routes (with mandatory `AAL2` MFA check for `system_admin` and `accountant`, optional MFA for other roles, plus session expiration and inactivity timeouts) and in PostgreSQL RLS** using the hardened `SECURITY DEFINER` helper `public.current_app_role()` (`SET search_path = ''`, controlled owner, `EXECUTE` granted only to `authenticated`, never reading client-editable `user_metadata`) paired with `public.is_mfa_satisfied()` (`AAL2` claim verification in RLS for `system_admin` and `accountant`):

| Role | `contacts` | `contact_financial_profiles` | `shipments` / `stages` / `notes` / `docs` | `expense_categories` | `shipment_expenses` | Financial Tables (`sales_invoices`, `sales_invoice_lines`, `purchases`, `loans`, `payments`, `payment_allocations`, `opening_balances`, `credit_notes`, `refunds`, `realized_fx_entries`, `fx_rates`, `financial_change_requests`) | `7` Reporting Views (`v_*`) & Exports (`PDF/Excel/CSV`) | `users` | `audit_logs` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`system_admin`** *(AAL2 MFA req.)* | Full | Full | Full *(sole approver for stage `'correction'` events; private docs `<= 10 MB`, `TTL <= 5m`)* | Full *(manage categories)* | Full via `v_shipment_expenses_financial` & RPCs *(base table locked; incl. approve/reject & `expense_reversal`; private receipts `TTL <= 5m`)* | Full (sole approver on `opening_balances` and all `financial_change_requests`) | `SELECT` & Export (server/RLS) | Full | `SELECT` all *(direct client `INSERT` revoked)* |
| **`operations_manager`** | `SELECT` | `SELECT` | `SELECT` *(private docs `TTL <= 5m`)* | `SELECT` | `SELECT` via `v_shipment_expenses_financial` *(private receipts `TTL <= 5m`)* | `SELECT` (read-only across all financial, P&L & cancelled-shipment data) | `SELECT` & Export (server/RLS) | Own row `SELECT` & own `preferred_language` only | **None** |
| **`accountant`** *(AAL2 MFA req.)* | Full | Full | `SELECT` *(private docs `TTL <= 5m`)* | `SELECT` | Full via `v_shipment_expenses_financial` & RPCs (review/adjust FX, approve/reject/escalate; prepare `expense_reversal`; private receipts `TTL <= 5m`) | Full for operational finance; may submit `pending` `opening_balances` & prepare `financial_change_requests`, **cannot** approve/reject either (no self-approval) | `SELECT` & Export (server/RLS) | Own row `SELECT` & own `preferred_language` only | `SELECT` (read-only; direct client `INSERT` revoked) |
| **`operations_employee`** | `SELECT`, `INSERT`, `UPDATE` *(client/vendor rows only; pure financiers hidden)* | **None** | `SELECT`, `INSERT`, `UPDATE` *(sequential stages only; no stage edit/delete/correction; private `PDF/JPG/PNG <= 10 MB` docs, `TTL <= 5m`)* | `SELECT` *(active categories only)* | Submit via `submit_pending_shipment_expense` RPC; `SELECT` own non-FX cols via `v_my_shipment_expenses` & own receipts (`TTL <= 5m`) *(base table `REVOKE ALL` — zero DB FX/USD access)* | **None** | **None** *(0 rows + revoked; ops exports only)* | Own row `SELECT` & own `preferred_language` only | **None** |
| **`read_only_employee`** | `SELECT` *(non-financier operational rows only)* | **None** | `SELECT` *(private docs `TTL <= 5m`)* | **None** | **None** *(no financial amounts)* | **None** | **None** *(0 rows + revoked; ops exports only)* | Own row `SELECT` & own `preferred_language` only | **None** |

---

## 9. Assumptions, Limitations, Future Extensions & Open Decisions Status

### Phase 1 Confirmed Architectural Baseline
1. **Single Role per User & Default Locale:** `users.role` assigns one primary role per user; interface defaults to **Turkish (`tr`)** with user-selectable **Arabic (`ar`, RTL)** support.
2. **Strict `1 : N` Shipment Ownership (`Purchases`, `Expenses` & `Loans`):** Every purchase, shipment expense, and USD clearing loan belongs to **exactly one shipment** (`NOT NULL shipment_id`). Matches all 68 shipments, 116 purchases, 493 expenses, and 34 loans in the Excel baseline (`Shipment 1 : N Loans`). Splitting an expense/purchase across shipments and general company overhead expenses are excluded from Phase 1.
3. **Detailed Multi-Line Sales Invoices, `One Sales Invoice = Exactly One Shipment`, No VAT/Tax, Warning-Only Credit Limits:** Every `sales_invoices` row references **exactly one** `shipment_id`, every `sales_invoice_lines` child references that exact same `shipment_id` (composite FK `(sales_invoice_id, shipment_id)`), cross-shipment invoices are excluded from Phase 1, `subtotal = total` (zero VAT/sales tax in Phase 1), credit-limit breaches warn & log without blocking, and printable invoice PDFs support Turkish (`LTR`) and Arabic (`RTL`).
4. **Vendor Credit Auto-Apply Scope:** Auto-applies to future `purchases` only (approved `shipment_expenses` are settled via direct allocation).

### Known Phase 1 Boundaries & Clean Future Extensions (Out of Phase 1 Scope)
1. **Cross-Currency Non-USD-to-Different-Non-USD Settlements:** Directly settling e.g. a `TRY` invoice with a `SYP` payment is intentionally blocked in Phase 1; supporting it later requires a two-currency triangulation rule.
2. **Customer Portal:** Add a `customer_users` link with RLS limited to `shipments`, `shipment_stage_events`, `sales_invoices`, `sales_invoice_lines`, `credit_notes`, and the `customer` bucket of `v_contact_ledger`.
3. **Read-Only AI Assistant:** Query the 7 reporting views (`v_*`) through a server-side service bound by `public.current_app_role()` and logged to `audit_logs`.
4. **Future VAT / Tax Support & Cross-Shipment Invoicing:** Phase 1 omits all tax columns, calculations, rates, and tax workflows while keeping header `subtotal` (`subtotal_original`, `subtotal_usd`) structurally distinct from `total` (`amount_original`, `amount_usd`). If legal/business tax requirements arise later, tax columns/rates can be added cleanly without redesigning `payment_allocations`, `v_contact_balances`, or `v_contact_ledger`. Supporting cross-shipment invoices in a future version would require nullable `sales_invoices.shipment_id`, dropping the composite same-shipment FK, and defining `credit_notes` pro-ration in `v_shipment_pnl`.
5. **Future M:N Multi-Shipment Loans or Split Expenses:** Phase 1 keeps `1:N` shipment linkage; supporting `M:N` loans or split expenses later requires adding `loan_shipments` or `expense_shipments` bridge tables without redesigning payments or ledgers.
6. **General Company Overhead Accounting Workflow:** Deferred to a separate future accounting workflow (keeping non-shipment overhead outside Phase 1 shipment costing, or adding nullable/separate overhead expense tables later).
7. **Loan Write-Off / Cancellation, Interest/Fee-Bearing Loan Contracts & Non-Cash Vendor Credit Notes:** Phase 1 keeps all `loans` strictly **interest-free, fee-free, and `'active'`** until fully repaid (omitting `'cancelled'`, loan write-offs, interest, financing fees, markups, and fee-accrual schedules), and supports cash `vendor_refund` against unapplied overpayments only. Adding interest/fee-bearing loan schedules, loan write-off/correction, or a non-cash vendor credit note / bill-reduction flow is outside Phase 1 scope and must be implemented cleanly as separate extensions later.

### Remaining Phase 1 Open Business Decisions (`TBD`)
- **None.** All Phase 1 business, accounting, multi-tranche interest-free/fee-free loan principal tracking, sunk-cost cancelled-shipment reporting, warning-only credit limit, stage correction, private document (`PDF`/`JPG`/`PNG <= 10 MB`, signed URL `TTL <= 5 min`), printable PDF (`TR`/`AR`), UI localization (`TR` default / `AR` RTL), export (`PDF`/`Excel`/`CSV`), configurable category (`expense_categories`), MFA/session timeout security, and FX/cash-gap decisions are finalized and synchronized across `PROJECT_REQUIREMENTS.md` and `DATABASE_DESIGN.md`.

---

## 10. Final Consistency Validation (`Draft v10` — Audited Final Phase 1 Specification)

- **22 Base Tables & 7 Reporting Views:** All table names (`sales_invoice_lines` #12, `expense_categories` #14, and `v_cancelled_shipments` #5 in views), PKs, FKs (`sales_invoice_id` standardized; `UNIQUE (id, shipment_id)` + composite FK `(sales_invoice_id, shipment_id)`; `payments.disbursed_loan_id -> loans(id)`; `shipment_expenses.category_id -> expense_categories(id)`; `shipment_stage_events.corrects_event_id -> shipment_stage_events(id)`), `audit_logs` columns (`entity_type`, `entity_id`, `occurred_at`, `before_values`, `after_values`, `metadata`), standardized cancellation constraints (`cancelled_by`, `cancelled_at`, `cancellation_request_id`), uniform `CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))` constraints, counterparty role/profile & active-shipment triggers, deterministic `FOR UPDATE` lock ordering (§ 6.9), and view formulas align across Sections 2–9 and the Mermaid ER diagram.
- **Multi-Line Invoice Reconciliation, Single-Shipment Rule, Tax Exclusion, Warning Credit Limit & Printable PDF:** `sales_invoices` preserves `subtotal` and `total` (`subtotal = total`, zero VAT/tax in Phase 1) reconciled strictly from `sales_invoice_lines` (`SUM(line_total_original) = subtotal_original`, without conflicting per-line USD sum constraint); `One Sales Invoice = Exactly One Shipment` eliminates cross-shipment ambiguity; `credit_notes` enforce matching `currency` and `fx_rate = sales_invoices.fx_rate`; credit-limit breaches trigger warnings & audit records without blocking; `PDF` invoices render cleanly in Turkish (`LTR`) and Arabic (`RTL`); `v_contact_ledger` excludes credit notes on cancelled invoices alongside cancelled invoices to stay 100% reconciled with `v_contact_balances` and `v_shipment_pnl`.
- **Interest-Free & Fee-Free Loans, Disbursements & Cancelled Shipments:** All Phase 1 loans are USD-only, strictly interest-free, and fee-free (`fee_pct`, `fee_usd`, `total_due_usd`, `loan_principal_usd`, `loan_fee_usd`, `recognized_fee_usd`, and `financing_fee_usd` removed); tracks strictly approved principal, actual disbursed principal, principal repayments, and outstanding principal (`disbursed_principal_usd - principal_repaid_usd`); supports single or multi-installment `loan_disbursement` tranches (`SUM <= principal_usd`); never recognizes undisbursed principal as liability; keeps `loans.status = 'active'` until fully repaid (even when linked shipment is cancelled); excludes cancelled shipments from active `v_shipment_pnl`; and surfaces historical balances, non-recoverable sunk costs, and active principal loan liabilities cleanly in `v_cancelled_shipments` with strictly pre-aggregated CTEs.
- **RBAC, MFA, Sessions, Private Docs, Configurable Categories & Pending Expense FX:** Enforces mandatory `AAL2` MFA (`Next.js` + PostgreSQL `public.is_mfa_satisfied()` RLS) for `system_admin` and `accountant`, optional MFA (others), session/inactivity timeouts, own-row `users` RLS isolation, revoked direct client `INSERT`/`UPDATE`/`DELETE` on `audit_logs`, private `PDF`/`JPG`/`PNG <= 10 MB` storage with short-lived signed URLs (`TTL <= 5 min`) for both shipment documents and expense receipts, blocked stage/financial additions on cancelled shipments, `expense_categories` with historical expense snapshots, and server-side FX lookup/snapshot (`fx_rates` = `None` and FX/USD masked for `operations_employee`; historical snapshots immutable).
- **Go-Live Data Policy, Cash Gap & Reconciliation:** Production starts empty (no Excel dummy import; itemized `opening_balances` approved solely by `system_admin` with duplicate-warning confirmation); `cash_gap_days` returns `NULL` when unpaid to vendor or settled without client cash (`AVG` unbiased); `vendor_refund` cash returns reconcile 1:1 across `v_contact_balances`, `v_contact_ledger`, and `vendor_credit_available_usd`.
- **Status:** Draft v10 (Audited Final Phase 1 Specification) — Ready for SQL Migration Implementation *(no SQL scripts, migrations, database tables, Supabase resources, or application code have been created yet)*.
