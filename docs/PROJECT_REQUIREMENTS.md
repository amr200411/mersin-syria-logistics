# Mersin Syria Logistics Management System — Project Requirements

**Document Status:** Phase 1 Specification (Finalized Decisions A–K Applied) — Ready for Implementation Review *(no SQL migrations or code started)*  
**Date:** 2026-12-08  
**Project Root:** `mersin-syria-logistics`

---

## Inspection Findings (Repository & Workbook Data)

1. **Application Repository State:**
   - Freshly initialized Next.js `16.5.1` application with TypeScript `5.9.3`, Tailwind CSS `4.3.3`, ESLint `10.16.0`, App Router (`src/app`), `src/` directory, `@/*` import alias, and `npm`.
   - Contains only the starter files (`src/app/layout.tsx`, `src/app/page.tsx`, `src/app/globals.css`, `next.config.ts`, `tsconfig.json`, `eslint.config.mjs`). No business logic, database tables, or authentication exist yet.
2. **Excel Workbook Findings (Dummy/Test Baseline):**
   - **Confirmed Rule — Non-Production Data:** The existing Excel workbook contains **dummy/test data only**. It may be used for **development, testing, and reconciliation**, and **must not be imported or treated as production data**. Production must start with an **empty database**, with **real opening balances entered separately during onboarding**.
   - The workbook defines **10 core data tables** (`CONTACTS`, `SHIPMENTS`, `SHIPMENT_STAGE_EVENT`, `SALES`, `PURCHASES`, `SHIPMENT_EXPENSE`, `LOANS`, `PAYMENTS`, `PAYMENT_ALLOCATIONS`, `FX_RATE`) and **6 derived reporting/ledger views** (`ACCOUNT_SUMMARY`, `CONTACT_LEDGER`, `INVOICE_FLAT`, `SHIPMENT_PNL`, `PAYMENTS_FLAT`, `LOAN_STATUS`), plus **12 pivot-style business questions** and **17 reconciliation cross-checks**.
   - **Dummy Dataset Size Observed:** 35 contacts (`party_id` 1–35), 68 shipments (`MER-26-001` to `MER-26-068`), 378 stage events, 122 sales invoices (`SALE-1` to `SALE-122`), 116 purchases (`PUR-1` to `PUR-116`), 493 shipment expenses (`EXP-1` to `EXP-493`), 34 loans (`LOAN-1` to `LOAN-34`), 390 payments (`PAY-1` to `PAY-390`), 588 payment allocations, and weekly FX rates (`2026-01-05` to `2026-11-02`).
   - **Items Explicitly Excluded / Removed from Workbook:** Gold-backed loan functionality (`gold_backed`, `gold_price_at_start`, and `gold` as a loan payment/repayment method) is **removed** from the web system.
   - **Capabilities Absent from Excel (New Web System Functionality):** User accounts and authentication, 5-role RBAC, server-side authorization, opening-balance onboarding, pending-expense approval workflow, manual allocation overrides with audit reason, separate Vendor Payable vs. Loan Payable accounting, realized FX gain/loss tracking, cancellation/credit-note/refund workflows, and audit logging.

---

## 1. Project Overview and Business Goals

### 1.1 Overview
The **Mersin Syria Logistics Management System** is an internal web application for managing cross-border import/transit logistics through the **Mersin corridor** (Origin Country -> Sea Transit -> Port of Mersin -> Customs Clearance -> Syrian Border Crossing -> Syrian Destination City), along with multi-currency commercial billing, vendor payables, stage-based shipment expenses, USD-denominated shipment-linked financing, FIFO payment allocations, credit tracking, and running counterparty ledgers.

### 1.2 Business Goals
1. **Preserve & Automate Validated Financial Mechanics:** Implement the multi-currency, FIFO allocation, shipment P&L, cash-gap, and reconciliation logic modeled in the test workbook inside a reliable transactional web system.
2. **Eliminate Manual Spreadsheet Risks:** Replace manual spreadsheet editing with validated workflows, relational integrity, and multi-user concurrency.
3. **Operational & Financial Visibility:** Deliver real-time operational tracking and financial reporting (receivables/chase list, shipment profitability, cash-gap days, stage-level cost leakage, financing balances, currency exposure, credit limits, and separated vendor/loan statements).
4. **Enforce Multi-Role Governance & Controls:** Separate operational execution, accounting operations, read-only management oversight, and System Administrator approvals (cancellations, credit notes, refunds, expense escalations).
5. **Maintain Auditability & Future Readiness:** Record sensitive actions in an Audit Log and keep internal costs, margins, and financing isolated from customer-facing structures to support future scope cleanly.

### 1.3 Existing Excel Workbook vs. Proposed New Web System Functionality

| Area | Existing Excel Workbook Functionality *(Dummy/Test Baseline)* | Proposed New Web System Functionality |
| :--- | :--- | :--- |
| **Data Purpose & Go-Live** | Contains dummy/test dataset only (35 contacts, 68 shipments, etc.). | **Start production with an empty database** (no dummy Excel import); workbook used only for dev/test/reconciliation; **real opening balances entered separately during onboarding**. |
| **Core Entities** | 10 tables: Contacts, Shipments, Stage Events, Sales, Purchases, Shipment Expenses, Loans, Payments, Allocations, FX Rates. | Relational database preserving core operational/financial entities (excluding gold-loan fields) and extending Sales Invoices with `1:N` detailed invoice line items (`sales_invoice_lines`), transactional integrity, and derived reports. |
| **Mersin Corridor Tracking** | 6 stages (`at_origin`, `at_sea`, `at_mersin`, `customs_clearance`, `crossing`, `delivered`) in `SHIPMENT_STAGE_EVENT`; expenses tagged by stage. | Sequential 6-stage progression (`System Administrator`-approved correction events with mandatory reason; no silent edits/deletes), operational notes, and private `PDF`/`JPG`/`PNG` document attachments (`<= 10 MB`). |
| **Expense Governance** | All recorded `EXP-*` rows flow directly into `SHIPMENT_PNL` and `CONTACT_LEDGER` without approval state. | **New:** Operations Employees submit shipment-linked expenses (`currency` + `amount_original`) using predefined/Admin-configurable categories; server snapshots historical FX rate; Accountant approves/rejects (or escalates to System Admin). Pending/rejected expenses are excluded from financial reports. |
| **Multi-Currency & FX** | Base reporting in **USD**; weekly `FX_RATE` (`USD`, `TRY`, `EUR`, `SYP`); `amount_original`, `fx_rate`, `amount_usd` per row; no separate realized FX gain/loss tracking. | **Preserved + Enhanced:** USD base reporting; `USD`, `TRY`, `EUR`, `SYP` supported; original currency, original amount, and immutable FX snapshot preserved; **realized FX gains and losses recorded separately from shipment profitability**. |
| **Customer Payments & Credit** | FIFO allocation; overpayments go negative (`In credit with us`); manual overrides not tracked. | Automatic FIFO allocation + automatic FIFO consumption of unallocated customer credit; **warning-only credit-limit policy with recorded traceability**; **Accountant manual overrides require mandatory audit-logged reason**. |
| **Vendor Payments & Credit** | Every sample vendor payment (`PAY-47` to `PAY-306`) is `Fully applied` to exact bills/expenses; no vendor credit balance flow. | **New:** Unallocated vendor payments stay as **Vendor Credit**, auto-applied FIFO to future `PURCHASES` only, with full allocation history and audited cash `vendor_refund` returns. |
| **Loans & Financing** | Shipment-clearing loans in USD with `fee_pct`/`fee_usd`/`total_due_usd`, plus optional `gold_backed`, `gold_price_at_start`, and `gold` repayment method. | **Confirmed (`Shipment 1 : N Loans`, USD only, strictly interest-free & fee-free):** Gold fields and all interest/fee fields (`fee_pct`, `fee_usd`, `total_due_usd`) removed; no interest, markup, extra charges, or fee accruals; single or multiple disbursement tranches (`<= principal_usd`); undisbursed principal **not** recognized as liability; tracks only approved, disbursed, repaid, and outstanding principal (`disbursed - repaid`). |
| **Multi-Role Contacts** | Unified `CONTACTS` flags (`is_client`, `is_vendor`, `is_financier`); `CONTACT_LEDGER` and `ACCOUNT_SUMMARY` merge vendor bills and loans into one balance per counterparty. | **Enhanced:** **Separate Vendor Payable from Loan Payable**, even when the same contact is both vendor and financier; a combined contact statement displays both balances separately. |
| **Cancellations, Credit Notes & Refunds** | **Not present in the Excel workbook.** | **New:** Direct atomic multi-line invoices (`subtotal = total`, no VAT in Phase 1); Accountant prepares cancellation/credit-note/refund/expense-reversal/shipment-cancellation requests; **only System Administrator approves**. Separate cancelled-shipments report tracks sunk costs and history. |
| **Users, RBAC, Security & Locale** | **Not present in the Excel workbook.** | Supabase Auth with mandatory MFA for System Admin & Accountant (optional for others), session expiration & inactivity timeouts, 5 RBAC roles, Turkish default + Arabic (RTL) UI, and role-gated PDF/Excel/CSV exports. |
| **Audit Logs** | **Not present in the Excel workbook.** | **New:** Records sensitive actions; visible to **System Administrator** (all) and **Accountant** (read-only); hidden from Operations Manager, Operations Employee, and Read-only Employee. |
| **Integrity Cross-Checks** | 17 formula checks (`Receivables cross-check = 0`, `Over-applied payments = 0`, `Over-paid invoices = 0`). | Automated server-side invariants and continuous reconciliation checks using the workbook rules as test/reconciliation benchmarks. |

---

## 2. Internal Users and Their Roles

The initial release supports **five internal roles** (all new web-system functionality):

1. **System Administrator**
   - Full system and business permissions, including managing users, system settings, **configurable expense categories**, operations, and financial records.
   - Sole approver for **invoice cancellations, credit notes, customer/vendor refunds, active purchase cancellations, approved expense reversals, shipment cancellations, opening balances, and exceptional shipment stage correction events**.
   - Escalation authority for **exceptional shipment expenses**.
   - **Mandatory MFA (2FA)** required.
   - **Audit Log Access:** View all audit logs.
2. **Operations Manager**
   - **Read-only access** to all operational and financial information, including shipments, active shipment profitability (`SHIPMENT_PNL`), the separate **Cancelled Shipments financial report**, customer/vendor balances, and loans.
   - **No create, edit, or delete permissions** anywhere in the system.
   - **MFA:** Available (optional).
   - **Audit Log Access:** **No access.**
3. **Accountant**
   - Manages financial operations: multi-line sales invoices (with warning-only credit-limit traceability), purchases, shipment expenses (reviewing, approving, or rejecting pending expenses submitted by Operations Employees, including pre-approval review of server-snapshotted FX), customer and vendor payments, FIFO allocations and manual allocation overrides (with mandatory reason), Vendor Credit, Customer Credit, interest-free/fee-free loans, disbursements, principal repayments, FX rates, customer/vendor balances, `Pending` opening balances, and financial reports (including Cancelled Shipments).
   - May **prepare** cancellation, credit note, refund, purchase cancellation, approved expense reversal, and shipment cancellation requests, and submit `Pending` opening balances, **but cannot approve** them.
   - **Cannot** manage system users, permissions, or expense category definitions.
   - **Mandatory MFA (2FA)** required.
   - **Audit Log Access:** **Read-only access** to audit logs.
4. **Operations Employee**
   - Creates and updates shipments, logs sequential shipment stages (`SHIPMENT_STAGE_EVENT`), operational notes, and private operational documents (`PDF`/`JPG`/`PNG`, max `10 MB`). Cannot silently edit/delete historical stage events or approve stage corrections.
   - **Contacts Permissions:** Can **view, create, and edit operational contact details** (name, phone, address, and contact information); **cannot edit credit limits, balances, or financial information**.
   - Can record shipment expenses (`currency` and `amount_original` only, using active predefined/configurable categories), which remain **Pending** until reviewed and approved by the Accountant (or escalated to the System Administrator in exceptional cases), with server-side FX conversion kept hidden from operational responses.
   - **MFA:** Available (optional).
   - **No access to sensitive financial information** (no access to sales invoices, purchases, payments/allocations, customer/vendor balances, credit limits, loans, shipment profitability/P&L, cancelled-shipment financial reports, `fx_rates`, financial reports/exports, or audit logs).
5. **Read-only Employee**
   - Views permitted shipment and operational information only (including permitted operational reports/exports).
   - **MFA:** Available (optional).
   - **Cannot** create, edit, or delete records and **cannot** access financial information or audit logs.

### Confirmed Role Capability Matrix

> `Full` = Create/Read/Update (subject to non-deletion financial history rules) | `Ops Only` = View/Create/Edit operational contact fields only (no credit limits, balances, or financial fields) | `Prep/Submit` = Prepare/Submit only (requires approval) | `Read` = View Only | `None` = No Access

| Module / Capability | System Admin | Operations Manager | Accountant | Operations Employee | Read-only Employee |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Contacts (Operational Details: name, phone, address, contact info)** | Full | Read | Full | Ops Only (View/Create/Edit) | Read *(Ops view)* |
| **Contacts (Credit Limits, Balances & Financial Info)** | Full | Read | Full | None | None |
| **Shipments, Stages, Notes & Docs** | Full *(incl. stage corrections)* | Read | Read | Full *(sequential stages; `PDF/JPG/PNG <= 10 MB`)* | Read |
| **Expense Categories (`expense_categories`)** | Full *(Configure)* | Read | Read | Read *(Active categories)* | None |
| **Shipment Expenses (Entry)** | Full | Read | Full | Submit (`Pending` only; currency + original amount) | None |
| **Shipment Expenses (Approve/Reject)** | Full *(Escalations)* | Read | Full | None | None |
| **Sales Invoices (`SALES` + Lines + Print PDF)** | Full *(Warning-only credit limit)* | Read | Full *(Warning-only credit limit)* | None | None |
| **Purchases (`PURCHASES`)** | Full | Read | Full | None | None |
| **Payments & Allocations (FIFO + Override)** | Full | Read | Full *(Reason req. on override)* | None | None |
| **Balances & Statements (Vendor / Loan / Client)** | Full | Read | Full | None | None |
| **Loans & Financing (`LOANS` & Disbursements)** | Full | Read | Full | None | None |
| **Foreign Exchange Rates (`FX_RATE`)** | Full | Read | Full | None *(no direct access; server snapshots FX on submission)* | None |
| **Financial, P&L & Cancelled-Shipment Reports** | Full *(Export PDF/Excel/CSV)* | Read *(Export PDF/Excel/CSV)* | Full *(Export PDF/Excel/CSV)* | None | None |
| **Operational Reports** | Full *(Export PDF/Excel/CSV)* | Read *(Export PDF/Excel/CSV)* | Read *(Export PDF/Excel/CSV)* | Read *(Export PDF/Excel/CSV)* | Read *(Export PDF/Excel/CSV)* |
| **Cancellations, Credit Notes, Refunds & Reversals** | Full *(Sole Approver)* | Read | Prepare Request Only | None | None |
| **Users, Roles & Permissions** | Full | None | None | None | None |
| **Audit Logs** | Read (All) | None | Read | None | None |

---

## 3. Main Business Modules

### 3.1 Contacts (Customers, Vendors, Financiers)
- **Excel Baseline (`CONTACTS`):** Unified counterparty directory (`party_id`, `name`, `phone`, `country`, `city`, `is_client`, `is_vendor`, `is_financier`, `default_currency`, `collection_policy` [`standard`, `relationship`, `no_chase`], `credit_limit_usd`, `relationship_since`).
- **Confirmed Web Rules & Enhancements:**
  - Supports multi-role contacts (e.g., a party that is both `vendor` and `financier`) and operational address/contact details.
  - `Operations Employee` can view, create, and edit **operational contact details** (name, phone, address, and contact information), but **cannot edit credit limits, balances, or financial information**.
  - **Separate Vendor Payable from Loan Payable** even when the same contact holds both roles.

### 3.2 Shipments and Shipment Stage Tracking
- **Excel Baseline (`SHIPMENTS`, `SHIPMENT_STAGE_EVENT`):**
  - Mersin corridor shipment fields (`ref_code` e.g., `MER-26-001`, `origin_country`, `port_of_entry = Mersin`, `border_crossing`, `destination_city`, `destination_country = Syria`, `carrier`, `containers`, `weight_kg`, `goods_description`, milestone dates `etd_origin`, `ata_mersin`, `customs_cleared_date`, `border_crossed_date`, `delivered_date`, `current_stage`).
  - 6-stage lifecycle: `at_origin` -> `at_sea` -> `at_mersin` -> `customs_clearance` -> `crossing` -> `delivered`.
- **Confirmed Web Rules & Functionality:**
  - **Sequential Progression & Immutable History:** Normal shipment progression follows the sequential 6-stage order. Historical `SHIPMENT_STAGE_EVENT` rows are **never silently edited or deleted**. Incorrect stage entries are corrected only via a **documented correction event** with a **mandatory reason**, restricted exclusively to **`System Administrator`** approval, preserving full chronological history and actor attribution.
  - **Operational Notes & Private Documents:** Operations Employees and System Administrators attach operational notes and documents supporting **`PDF`, `JPG`, and `PNG` files up to `10 MB` per file**, stored in **private storage** with **role-based access** and controlled signed/proxied access (never public document URLs), keeping metadata and shipment links in the database.
  - **Cancelled Shipments:** Cancelled shipments are excluded from active operational `SHIPMENT_PNL` while preserving all historical revenue, expenses, payments, allocations, liabilities, and non-recoverable sunk costs in a separate management/finance report (Section 3.10 & Section 4.10). Operations Managers, Accountants, and Read-only Employees retain permitted read visibility.

### 3.3 Sales Invoices
- **Excel Baseline (`SALES`, `INVOICE_FLAT`):**
  - Consolidated shipments supported (multiple client invoices per shipment via `weight_share_kg` and `container_share`), `invoice_date`, `currency`, `amount_original`, `fx_rate`, `amount_usd`, `payment_terms_days` (`0` for `no_chase`, else e.g. `30`/`45`/`60`/`90`), `due_date`.
  - Derived tracking: `amount_paid_usd`, `balance_usd`, `settlement_status` (`Open`, `Partially paid`, `Settled`), `days_overdue`, `ageing_bucket` (`Not due`, `Not chased`, `1-30`, `31-60`, `61-90`, `90+`), `excluded_from_chasing`.
- **Confirmed Web Rules:**
  - **Multiple Detailed Line Items:** Each invoice supports multiple line items (`description`, `quantity`, `unit`, `unit_price`, `line_total`), plus optional links to the relevant shipment and client allocation (`shipment_id`, `weight_share_kg`, `container_share`, allocation share/note) where applicable.
  - **Calculated Header Subtotal & Total:** Invoice-level `subtotal` and `total` (`amount_original`, `amount_usd`) are preserved on the invoice header and calculated directly from its line items.
  - **One Sales Invoice = Exactly One Shipment (Cross-Shipment Invoices Excluded in Phase 1):** Every sales invoice must reference **exactly one** shipment, and every line item on that invoice must reference the **exact same shipment** as its parent invoice. Cross-shipment invoices (bundling multiple shipments onto one invoice) are **explicitly out of scope for Phase 1** (issue separate invoices per shipment instead), keeping credit notes, invoice cancellations, and `SHIPMENT_PNL` profitability unambiguous per shipment.
  - **No VAT / Sales Tax in Phase 1:** Sales invoices are issued **without VAT or other sales tax** in Phase 1. Invoice `subtotal` equals invoice `total` (calculated strictly from the sum of line items), and no tax columns, tax calculations, tax rates, or tax-related workflows exist in Phase 1 (preserving clean extensibility if business or legal tax requirements arise in a future version).
  - **Warning-Only Credit Limit Policy:** When a new invoice causes a customer's balance to exceed `credit_limit_usd`, the system displays a **warning** and **records the warning for traceability and audit logging**, **without blocking** invoice issuance solely due to the credit limit.
  - **Printable Invoice PDF:** Supports a professional, printable invoice PDF including company details, invoice number, issue date, customer details, shipment reference, detailed line items, `subtotal`, and `total` (zero VAT/sales tax in Phase 1), supporting **Turkish** (`LTR`) and **Arabic** (`RTL` right-to-left rendering), reconciled directly with database figures.
  - **Full Accounting & P&L Compatibility:** Partial payments, FIFO payment allocations, customer credit balances, credit notes, invoice cancellations, customer statements, and `SHIPMENT_PNL` revenue calculations remain reconciled against the invoice total with **zero double-counting** of line items.
  - **Keep the invoice workflow simple**—do **not** introduce an unnecessarily complex approval workflow for issuing invoices (header and line items are saved atomically on issuance).
  - Managed by `Accountant` and `System Administrator`; read-only for `Operations Manager`; hidden from `Operations Employee` and `Read-only Employee`.
  - Preserves original currency, original amount, transaction-time FX rate, and full financial history (cancellations/credit notes/refunds require System Administrator approval and never silently delete issued records or line items).

### 3.4 Purchases
- **Excel Baseline (`PURCHASES`):** Vendor bills linked to shipments (`vendor_id`, `shipment_id`, `purchase_date`, `currency`, `amount_original`, `fx_rate`, `amount_usd`, `due_date`, `description` such as `vendor advance`, `service contract`, `freight invoice`).
- **Confirmed Web Rules & Enhancements:**
  - Every purchase in Phase 1 belongs to **exactly one shipment** (`NOT NULL shipment_id`; splitting across multiple shipments and general non-shipment overhead are out of Phase 1 scope).
  - Managed by `Accountant` and `System Administrator`; derives remaining balance and payable status (`Open`, `Partially paid`, `Settled`) from active payment allocations; supports automatic FIFO application of **Vendor Credit** to future purchase invoices with preserved allocation history; active purchases cannot be silently edited or deleted (`purchase_cancellation` requires Accountant preparation + `System Administrator` approval).

### 3.5 Shipment Expenses
- **Excel Baseline (`SHIPMENT_EXPENSE`):** Stage-tagged expenses (`at_mersin`, `customs_clearance`, `crossing`, `delivered`), categories (`demurrage`, `terminal_fee`, `unloading`, `port_handling`, `customs_duty`, `inspection`, `warehouse_storage`, `broker_fee`, `transit_permit`, `escort`, `border_fee`, `offloading`, `last_mile_delivery`, `inland_trucking`), `currency`, `amount_original`, `fx_rate`, `amount_usd`.
- **Confirmed Web Rules (New Governance Workflow):**
  - Every shipment expense in Phase 1 belongs to **exactly one shipment** (splitting across multiple shipments and general company overhead are outside Phase 1 shipment costing; general overhead is deferred to a separate future-version accounting workflow).
  - **Predefined & Admin-Configurable Categories:** Phase 1 includes predefined expense categories managed cleanly in `expense_categories`, allowing the `System Administrator` to configure categories while preserving every historical expense's stage, shipment, vendor, currency, original amount, and FX snapshot.
  - `Operations Employee` submits shipment expenses (`currency` and `amount_original` only, zero `fx_rates` access) as **`Pending`**; `Accountant` reviews and approves or rejects (no fixed monetary threshold; exceptional cases escalated to `System Administrator`).
  - **Pending expenses must not appear as approved expenses in final financial reports** (`SHIPMENT_PNL`, vendor balances, or finalized cost totals).
  - **Pending Expense Server-Side FX Snapshot:** The Next.js server retrieves the applicable official FX rate using `expense_date`, stores the exact `fx_rate`, effective rate date, and USD equivalent at submission time, enables the `Accountant` to review and make an audited FX adjustment before approval, and never silently changes historical FX snapshots when official rates are updated. Reversing an `Approved` expense requires `System Administrator` approval via `financial_change_requests`.

### 3.6 Payments and Payment Allocations
- **Excel Baseline (`PAYMENTS`, `PAYMENT_ALLOCATIONS`, `PAYMENTS_FLAT`):**
  - Inbound and outbound cash movements (`hawala`, `cheque`, `bank transfer`, `cash` — excluding `gold`, which is removed) with `currency`, `amount_original`, `fx_rate`, `amount_usd`.
  - Allocations link payments to invoices, purchases, approved expenses, or loans, enforcing zero over-applied payments and zero over-settled obligations.
- **Confirmed Web Rules:**
  - **Customer Payments & Credit:** Allocated automatically using **FIFO**; unallocated customer credit is **automatically applied to future invoices using FIFO**; the `Accountant` (and `System Administrator`) may **manually override allocations** only by providing a **mandatory reason**, and **every override must be recorded in the Audit Log**.
  - **Vendor Payments & Credit:** Unallocated vendor payments stay as **Vendor Credit** and are **automatically applied FIFO to future `PURCHASES` only** in Phase 1 (approved `SHIPMENT_EXPENSE` items are settled via direct allocation); full **allocation history must be preserved**.

### 3.7 Customer and Vendor Account Balances
- **Excel Baseline (`ACCOUNT_SUMMARY`, `CONTACT_LEDGER`):** Tracks net position (`Owes us` / `They owe us` vs. `In credit with us` / `We owe them`), running balance over time, and credit-limit exposure.
- **Confirmed Web Rules (Enhancement over Excel):**
  - **Separate Vendor Payable from Loan Payable**, even when the same contact is both a vendor and a financier.
  - A **combined contact statement** displays **both balances separately**.
  - Production starts with an empty database, with **real itemized opening balances entered separately during onboarding** (Accountant submits `Pending`; solely `System Administrator` approves/rejects).

### 3.8 Loans and Financing
- **Excel Baseline (`LOANS`, `LOAN_STATUS`):** Shipment-clearing loans (`financier_id`, `shipment_id`, `purpose`, `loan_date`, `currency`, `principal_usd`, `fee_pct`, `fee_usd`, `total_due_usd`, `repaid_usd`, `outstanding_usd`, `status`, `due_date`, `days_past_due`, plus dummy `gold_backed`, `gold_price_at_start`, and `gold` repayments).
- **Confirmed Web Rules:**
  - **USD only.**
  - **Strictly Interest-Free & Fee-Free:** All company loans in Phase 1 are **strictly interest-free and fee-free** (e.g., receiving `USD 10,000` in disbursed loan principal means repaying **exactly `USD 10,000`**). No interest, financing fees, markup, additional charges, or fee accruals are allowed in Phase 1.
  - **Excluded Excel Fields:** Gold-backed loan functionality (`gold_backed`, `gold_price_at_start`, `gold` repayment method) **and** all financing-fee fields/formulas (`fee_pct`, `fee_usd`, `total_due_usd`) are removed from Phase 1.
  - **`Shipment 1 : N Loans` Relationship:** Each loan belongs to **exactly one** shipment, and **one shipment can have multiple loans** (multi-shipment loans spanning multiple shipments are excluded in Phase 1).
  - **Single & Multiple Disbursement Tranches:** Supports both single and multiple disbursement tranches; each disbursement is recorded separately in `payments` and linked to its loan; total disbursed principal must **never** exceed the approved `principal_usd`.
  - **Principal-Only Liability Recognition (Four Tracked Figures Only):** Phase 1 tracks strictly: **(1) Approved loan principal**, **(2) Actual disbursed principal**, **(3) Principal repayments**, and **(4) Outstanding principal**. **Undisbursed principal is never recognized as an existing liability.** Outstanding principal always equals **actual disbursed principal minus principal repayments** (`disbursed_principal_usd - principal_repaid_usd`). Partial disbursements and partial repayments reconcile strictly on principal alone.
  - **Active Until Repaid & Cancelled Shipments:** `loans.status` stays `'active'` in Phase 1 (no loan cancellation/write-off workflow in Phase 1), repayment states (`Pending disbursement`, `Outstanding`, `Partly repaid`, `Repaid`) are derived in reporting, and loans remain active principal liabilities even if their linked shipment is cancelled.
  - Managed by `Accountant` and `System Administrator`; read-only for `Operations Manager`; hidden from `Operations Employee` and `Read-only Employee`. Loan Payable is tracked separately from Vendor Payable.

### 3.9 Foreign Exchange Rates
- **Excel Baseline (`FX_RATE`):** Weekly USD rates (`units_per_usd`) for `USD`, `TRY`, `EUR`, and `SYP`.
- **Confirmed Web Rules:**
  - **USD** is the base reporting currency; supported currencies are **USD, TRY, EUR, SYP**.
  - Preserve original transaction currency, original amount, and the exact FX rate snapshot used at transaction time. Historical FX snapshots must **never** change when official `fx_rates` are updated.
  - **Realized FX Gains & Losses:** Recorded separately from shipment profitability whenever non-USD obligations (`sales_invoices`, `purchases`, `shipment_expenses`, `opening_balances`) settle at a `settlement_fx_rate` differing from the original booked `fx_rate` (Customer: `cash_usd_collected - booked_usd_settled`; Vendor: `booked_usd_settled - cash_usd_paid`), with unsupported non-USD-to-different-non-USD settlements blocked in Phase 1.
  - **Pending Expense FX Isolation & Snapshot:** `Operations Employee` submits only the original currency and amount (no direct `fx_rates` table access); the Next.js server fetches the applicable official rate from `fx_rates` using `expense_date`, stores the exact rate, effective rate date, and USD equivalent at submission time, allows the `Accountant` to review and make an audited adjustment prior to approval, and never alters historical FX snapshots when official rates are updated.

### 3.10 Financial and Operational Reports, Languages & Exports
- **Excel Baseline:** Supports the 12 core business pivot views and 17 integrity checks (`ACCOUNT_SUMMARY`, `INVOICE_FLAT`, `SHIPMENT_PNL`, `SHIPMENT_EXPENSE`, `LOAN_STATUS`, `PAYMENTS_FLAT`, `CONTACT_LEDGER`).
- **Confirmed Web Rules:**
  - **Pending, rejected, and reversed expenses** never appear as approved expenses in final financial reports.
  - **Active Shipment P&L vs. Cash Flow & Realized FX:** Active `SHIPMENT_PNL` includes `record_status = 'active'` shipments only (`gross_margin_usd = revenue_usd - approved direct_cost_usd`), keeping cash flow (`cash_gap_days`), realized FX, and interest-free/fee-free loan principal outside shipment profitability (loan principal is a liability, and Phase 1 has no loan fees/interest). `cash_gap_days` returns `NULL` when `first_vendor_payment IS NULL` or when settled via non-cash credits with no client cash receipt (`last_client_cash_payment IS NULL`), else `last_client_cash_payment - first_vendor_payment` or `CURRENT_DATE - first_vendor_payment`.
  - **Cancelled Shipments Financial Report (`v_cancelled_shipments`):** Separate report for authorized management (`Operations Manager`) and finance (`Accountant`, `System Administrator`) preserving historical revenue, cancelled/credited amounts, payments, allocations, active liabilities, and **non-recoverable sunk costs**.
  - **Interface Languages:** Supports **Turkish** (initial default language) and **Arabic** (with RTL layout) in Phase 1, with a user-selectable language setting.
  - **Exports:** Supports **PDF, Excel (`.xlsx`), and CSV** exports for authorized reports, enforcing user RBAC permissions server-side.
  - Access gated by role: `Operations Employee` and `Read-only Employee` see operational reports/exports only (`None` on financial reports/P&L/cancelled-shipment reports); `Operations Manager` has read-only access to both operational and financial reports without audit logs.

### 3.11 Users, Roles, and Permissions *(New Web System Functionality)*
- Managed exclusively by the `System Administrator`. Supports user creation, role assignment across the 5 defined roles, and account activation/deactivation.

### 3.12 Audit Logs *(New Web System Functionality)*
- **Confirmed Rules:**
  - Record sensitive actions (authentication events, user/role updates, expense approvals/rejections/escalations, manual payment allocation overrides with reason, FX updates, opening-balance entries, invoice cancellations, credit notes, customer refunds, and key operational/financial changes) with **actor, timestamp, action, and relevant before/after values**.
  - **Visibility:**
    - `System Administrator`: view all audit logs.
    - `Accountant`: read-only access to audit logs.
    - `Operations Manager`, `Operations Employee`, and `Read-only Employee`: **no audit log access**.
  - **Ordinary users must not be able to modify or delete audit records.**
  - *Technical Design Note:* Requirements do not claim absolute immutability unless explicitly enforced by the technical/database design in a later phase.

---

## 4. Important Business Workflows

### 4.1 Creating a Customer (or Contact)
- `Operations Employee` can view, create, and edit **operational contact details** (name, phone, address, and contact information), but **cannot edit credit limits, balances, or financial information**.
- `Accountant` and `System Administrator` manage full contact profiles including `credit_limit_usd`, `collection_policy` (`standard` / `relationship` / `no_chase`), financial role flags, and onboarding opening balances.

### 4.2 Creating and Tracking a Shipment
- `Operations Employee` (or `System Administrator`) creates shipment (`ref_code`, `origin_country`, `port_of_entry = Mersin`, `border_crossing`, `destination_city`, `carrier`, `containers`, `weight_kg`, `goods_description`, `etd_origin`) -> advances sequentially through stages (`at_origin` -> `at_sea` -> `at_mersin` -> `customs_clearance` -> `crossing` -> `delivered`) in append-only `SHIPMENT_STAGE_EVENT` -> attaches operational notes and private `PDF`/`JPG`/`PNG` documents (`<= 10 MB`).
- Historical stage events are never silently edited or deleted; exceptional stage corrections require a documented correction event with a mandatory reason approved solely by the `System Administrator`.
- `Operations Manager`, `Accountant`, and `Read-only Employee` have permitted read visibility.

### 4.3 Issuing an Invoice
- **Simple Workflow:** `Accountant` (or `System Administrator`) creates and issues a sales invoice directly in one atomic step without an unnecessary multi-step approval workflow, linking `client_id` and **exactly one `shipment_id`** (cross-shipment invoices are out of scope in Phase 1), entering `1..N` **detailed line items** (`description`, `quantity`, `unit`, `unit_price`, `line_total`, all tied to that exact same `shipment_id`, plus optional client allocation fields such as `weight_share_kg` / `container_share`), and calculating header `subtotal` and `total` (`amount_original` in `USD`/`TRY`/`EUR`/`SYP`, `fx_rate`, `amount_usd`, `payment_terms_days`, `due_date`; `no_chase` clients have `payment_terms_days = 0` and no `due_date`).
- **Warning-Only Credit Limit:** If `projected_balance_usd > credit_limit_usd`, the system displays a warning and logs it for traceability without blocking invoice issuance.
- **Printable PDF:** Generates printable `Turkish` (`LTR`) / `Arabic` (`RTL`) invoice PDFs matching database figures.
- If the client has existing **unallocated customer credit**, it is **automatically applied FIFO** to the new invoice total.
- Issued financial history (both invoice header and line items) is preserved; cancellations, credit notes, and refunds follow Section 4.10. *(Sales invoices are issued without VAT or sales tax in Phase 1—header `subtotal` equals `total`—with clean extensibility if tax support is needed in a future version.)*

### 4.4 Partial and Full Payments
- `Accountant` (or `System Administrator`) records customer payment (`currency`, `amount_original`, `fx_rate`, `amount_usd`, `method`).
- System allocates automatically **FIFO** across open invoices (`Settled` when fully paid, `Partially paid` when partial).
- Accountant may **manually override** allocations by entering a **mandatory reason**; every override is logged in the **Audit Log**.

### 4.5 Unpaid and Overdue Invoices
- Invoices with `balance_usd > 0` remain `Open` or `Partially paid`.
- Non-`no_chase` clients past `due_date` accrue `days_overdue` and fall into ageing buckets (`1-30`, `31-60`, `61-90`, `90+`); `no_chase` clients remain `Not chased` (`excluded_from_chasing = Yes`).

### 4.6 Unallocated and Excess Payments
- Any customer payment remainder after FIFO invoice settlement stays as **unallocated customer credit** (client balance goes negative / `In credit with us`).
- Unallocated customer credit is **automatically applied FIFO to future invoices** (unless refunded via the System Administrator-approved refund workflow).

### 4.7 Vendor Payments and Outstanding Balances
- Vendor obligations (`PURCHASES` and approved `SHIPMENT_EXPENSE` items) track separately from `Loan Payable`.
- `Accountant` (or `System Administrator`) records outgoing vendor payments allocated to purchase invoices and/or approved expenses.
- Any unallocated vendor payment may be recorded as **Vendor Credit**, which is **automatically applied to future purchase invoices**, with **full allocation history preserved**.

### 4.8 Shipment Expenses and Profitability
- **Submission & Approval:** `Operations Employee` submits shipment-linked expense (choosing an active category from `expense_categories` and entering `currency` and original amount only, with zero direct access to `fx_rates`) -> Next.js server retrieves the applicable official FX rate using `expense_date` and snapshots the exact FX rate, effective rate date, and USD equivalent as `Pending` -> `Accountant` reviews the submitted details, recorded rate, and USD equivalent (and may apply an audit-logged FX adjustment before approval) to approve or reject (no fixed monetary threshold; exceptional cases may be escalated to `System Administrator`). Historical snapshots never change when official `fx_rates` are updated.
- **Reporting Rule:** **Pending** (and rejected or reversed) expenses must **not** appear as approved expenses in final financial reports.
- **Profitability (`SHIPMENT_PNL` vs. Cash Flow & Sunk Costs):** Active operational `SHIPMENT_PNL` evaluates active shipments only (`gross_margin_usd = revenue_usd - approved direct_cost_usd`), keeping cash flow (`cash_gap_days`), realized FX, and interest-free/fee-free loan principal outside profitability. Cancelled shipments are excluded from active operational P&L and reported in a separate Cancelled Shipments financial report highlighting non-recoverable sunk costs and active principal loan liabilities.

### 4.9 Loans, Disbursements and Repayments
- `Accountant` (or `System Administrator`) records **USD-only, strictly interest-free and fee-free** shipment-clearing loans (`financier_id`, `shipment_id`, approved `principal_usd`, `due_date`) under a **`Shipment 1 : N Loans`** structure (one shipment may have multiple loans; each loan belongs to exactly one shipment; zero interest, financing fees, markup, extra charges, fee accruals, or gold fields).
- **Disbursements & Principal-Only Liability Recognition:** Supports single or multiple disbursement tranches per loan, each linked separately to its loan (`SUM(disbursements) <= principal_usd`). Tracks strictly **approved principal**, **actual disbursed principal**, **principal repayments**, and **outstanding principal**. Receiving `USD 10,000` in disbursements obligates repaying **exactly `USD 10,000`**; **undisbursed principal is never recognized as an existing liability**, and outstanding loan balance always equals **actual disbursed principal minus principal repayments**.
- **Loan Payable** is kept **separate from Vendor Payable** even when the financier is also a vendor, while a combined contact statement displays both balances separately. Loans stay active principal liabilities even if their linked shipment is cancelled.

### 4.10 Cancellations, Returns, Refunds, Reversals & History *(New Web System Workflow)*
- **Role Segregation:**
  - `Accountant` prepares requests for invoice cancellations, credit notes, customer refunds, vendor refunds, active purchase cancellations, approved expense reversals, and shipment cancellations, **but cannot approve them**.
  - **Only the `System Administrator`** approves or rejects these requests (after live-re-query impact review for shipment cancellations).
- **Shipment Cancellation & History Preservation:** Financial history must be preserved; issued financial records must **never** be silently deleted. Shipment cancellations never auto-cancel linked invoices, purchases, expenses, or loans; linked obligations must be resolved explicitly (with a documented, `System Administrator`-approved exception for non-recoverable sunk costs), and linked loans remain active liabilities.
- **Audit Trail:** All requests, approvals, sunk-cost exceptions, and resulting adjustments/refunds are recorded in the **Audit Log** with actor, timestamp, action, and before/after values.

### 4.11 Opening Balances Onboarding *(New Web System Workflow)*
- Production launches with an **empty database** (no dummy Excel data imported).
- During onboarding, `Accountant` prepares/submits itemized real opening balances (preserving unique references, `effective_date`, `currency`, FX, and USD equivalent—never auto-merged, with duplicate warnings requiring explicit user confirmation) as `Pending`, and **only the `System Administrator`** approves or rejects them (no Accountant self-approval), recorded in the Audit Log.

---

## 5. Security Requirements

All security controls are **mandatory for the initial release** and represent **new web-system functionality**:

1. **Authentication, MFA & Session Management:** Individual Supabase Auth user accounts (`users` linked `1:1` to `auth.users` without local password storage), **mandatory MFA (2FA) required for `System Administrator` and `Accountant`** and **optional MFA available for all other users**, secure **session expiration and inactivity timeout policies**, login rate limiting, and immediate access revocation upon deactivation.
2. **Role-Based Access Control (RBAC):** Server- and PostgreSQL-RLS-enforced separation across `System Administrator`, `Operations Manager` (strictly read-only, no audit logs), `Accountant` (financial operations + read-only audit logs, no user/category admin, no cancellation/refund/opening-balance approval), `Operations Employee` (ops + operational contact details + private docs + pending expenses without FX rate access), and `Read-only Employee` (permitted operational read-only, no financial info or audit logs).
3. **Server-Side & Database Authorization:** Every Server Action, API route, file download, report export, and data query/mutation independently verifies authentication, `AAL2` MFA status (enforced in both Next.js middleware/server actions and PostgreSQL RLS for `System Administrator` and `Accountant`), active status, own-profile `users` read isolation for non-admin roles, and exact RBAC permissions—never relying solely on UI checks.
4. **Private Storage & File Controls:** Shipment documents and expense receipts (`PDF`, `JPG`, `PNG`, max `10 MB`) live in private storage with zero public URLs, served exclusively via role-verified short-lived signed URLs (`TTL <= 5 minutes`) or authenticated server-side proxy.
5. **Audit Logging:** Sensitive actions (auth/MFA events, user/role/category edits, opening-balance submissions & admin decisions, expense submissions/FX adjustments/approvals/rejections/escalations, manual payment allocation overrides with reason, FX updates, credit-limit warnings, exceptional stage corrections, and `System Administrator` approvals for cancellations/credit notes/refunds/reversals) are logged with actor, timestamp, action, and before/after values. Visible only to `System Administrator` (all) and `Accountant` (read-only), with direct client `INSERT`, `UPDATE`, and `DELETE` blocked by database triggers and role revokes.
6. **Secure Handling of Secrets:** All database credentials, auth signing keys, and secrets are stored strictly in server-side environment variables / secret stores—never committed to Git or exposed via `NEXT_PUBLIC_*` client variables or error responses.

---

## 6. Future Scope (Excluded from Initial Release)

1. **Customer Portal (Future Phase):** External customer access to view their own shipment stages, invoices, and account statements—isolated from internal vendor costs, `SHIPMENT_PNL` profitability, and `LOANS`.
2. **AI Assistant (Read-Only Initially, Future Phase):** Internal natural-language assistant strictly read-only and bound by the authenticated user's server-side RBAC permissions (e.g., Operations Employees cannot query financial data via AI).
3. **General Company Overhead & Multi-Shipment Cost Splits:** Separate overhead accounting workflow for non-shipment bills/expenses, and splitting one purchase/expense across multiple shipments.
4. **Cross-Shipment Consolidated Invoicing & Tax/VAT Rules:** Multi-shipment sales invoices (`M:N`) and VAT/tax rate columns/calculations if legal or business requirements change.
5. **Non-Cash Vendor Credit Notes, Loan Write-Offs & Interest/Fee-Bearing Loan Contracts:** All Phase 1 loans are strictly interest-free and fee-free; support for loan interest, financing fees, markups, fee-accrual schedules, loan write-offs/cancellations, or non-cash vendor credit notes is explicitly excluded from Phase 1 and deferred to future scope if ever required.

---

## 7. Phase 1 Open Decisions Status

- **None.** All Phase 1 business, accounting, multi-tranche interest-free/fee-free loan principal tracking, sunk-cost cancelled-shipment reporting, operational localization (`Turkish` default + `Arabic` RTL), export (`PDF`/`Excel`/`CSV`), storage (`PDF`/`JPG`/`PNG <= 10 MB`, signed URL `TTL <= 5 minutes`), and security (`AAL2` MFA + session/inactivity timeouts) decisions have been finalized and audited (`Draft v10` — Ready for SQL Migration). Explicitly deferred capabilities appear strictly in **Section 6 (Future Scope)**.
