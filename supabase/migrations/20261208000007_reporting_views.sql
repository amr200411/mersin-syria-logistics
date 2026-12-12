-- Migration 07: Protected Expense Access Views + 7 Reporting Views (security_invoker = true, RBAC + AAL2 Gate)
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 0. Database-Level Column Isolation Views for public.shipment_expenses
--    (Base table public.shipment_expenses has REVOKE ALL FROM PUBLIC, anon, authenticated)
-- ---------------------------------------------------------------------------

-- Operational view for operations_employee own submissions:
-- Physically omits fx_rate, fx_rate_date, and amount_usd columns from schema.
-- Runs as view owner to read revoked base table while gating caller role/uid strictly.
CREATE OR REPLACE VIEW public.v_my_shipment_expenses
WITH (security_barrier = true)
AS
SELECT
  se.id,
  se.expense_ref,
  se.payee_id,
  se.shipment_id,
  se.stage,
  se.category_id,
  se.category,
  se.expense_date,
  se.currency,
  se.amount_original,
  se.approval_status,
  se.submitted_by,
  se.submitted_at,
  se.escalated_by,
  se.escalated_at,
  se.reviewed_by,
  se.reviewed_at,
  se.decision_note,
  se.receipt_storage_path,
  se.created_at,
  se.updated_at
FROM public.shipment_expenses se
WHERE public.current_app_role() = 'operations_employee'
  AND se.submitted_by = auth.uid();

-- Authorized finance/management view exposing full expense rows including FX & USD snapshots.
-- Feeds Next.js finance screens AND the security_invoker reporting views below.
CREATE OR REPLACE VIEW public.v_shipment_expenses_financial
WITH (security_barrier = true)
AS
SELECT
  se.*
FROM public.shipment_expenses se
WHERE public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
  AND public.is_mfa_satisfied();

-- ---------------------------------------------------------------------------
-- 1. View #1: public.v_invoice_balances
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_invoice_balances
WITH (security_invoker = true, security_barrier = true)
AS
WITH
sil_agg AS (
  SELECT
    sil.sales_invoice_id,
    COUNT(*)::INTEGER AS line_count,
    COALESCE(SUM(sil.line_total_original), 0)::NUMERIC(20, 2) AS lines_subtotal_original
  FROM public.sales_invoice_lines sil
  GROUP BY sil.sales_invoice_id
),
cn_agg AS (
  SELECT
    cn.sales_invoice_id,
    COALESCE(SUM(cn.amount_original), 0)::NUMERIC(20, 2) AS credited_original,
    COALESCE(SUM(cn.amount_usd), 0)::NUMERIC(18, 2) AS credited_usd
  FROM public.credit_notes cn
  GROUP BY cn.sales_invoice_id
),
pa_agg AS (
  SELECT
    pa.sales_invoice_id,
    COALESCE(SUM(pa.settled_obligation_original), 0)::NUMERIC(20, 2) AS paid_original,
    COALESCE(SUM(pa.settled_obligation_usd), 0)::NUMERIC(18, 2) AS paid_usd
  FROM public.payment_allocations pa
  WHERE NOT pa.is_reversed
    AND pa.sales_invoice_id IS NOT NULL
  GROUP BY pa.sales_invoice_id
),
base AS (
  SELECT
    i.id AS sales_invoice_id,
    i.invoice_ref,
    i.client_id,
    c.name AS client_name,
    i.shipment_id,
    s.ref_code AS shipment_ref_code,
    s.record_status AS shipment_record_status,
    i.invoice_date,
    i.due_date,
    i.payment_terms_days,
    i.currency,
    i.fx_rate,
    COALESCE(sil.line_count, 0) AS line_count,
    COALESCE(sil.lines_subtotal_original, 0)::NUMERIC(20, 2) AS lines_subtotal_original,
    i.subtotal_original,
    i.subtotal_usd,
    i.amount_original AS gross_invoiced_original,
    i.amount_usd AS gross_invoiced_usd,
    COALESCE(cn.credited_original, 0)::NUMERIC(20, 2) AS credited_original,
    COALESCE(cn.credited_usd, 0)::NUMERIC(18, 2) AS credited_usd,
    (i.amount_original - COALESCE(cn.credited_original, 0))::NUMERIC(20, 2) AS net_invoiced_original,
    (i.amount_usd - COALESCE(cn.credited_usd, 0))::NUMERIC(18, 2) AS net_invoiced_usd,
    COALESCE(pa.paid_original, 0)::NUMERIC(20, 2) AS amount_paid_original,
    COALESCE(pa.paid_usd, 0)::NUMERIC(18, 2) AS amount_paid_usd,
    (i.amount_original - COALESCE(cn.credited_original, 0) - COALESCE(pa.paid_original, 0))::NUMERIC(20, 2) AS balance_original,
    (i.amount_usd - COALESCE(cn.credited_usd, 0) - COALESCE(pa.paid_usd, 0))::NUMERIC(18, 2) AS balance_usd,
    (COALESCE(cfp.collection_policy, 'standard') = 'no_chase') AS excluded_from_chasing,
    i.credit_limit_warning_triggered
  FROM public.sales_invoices i
  JOIN public.contacts c ON c.id = i.client_id
  LEFT JOIN public.contact_financial_profiles cfp ON cfp.contact_id = i.client_id
  JOIN public.shipments s ON s.id = i.shipment_id
  LEFT JOIN sil_agg sil ON sil.sales_invoice_id = i.id
  LEFT JOIN cn_agg cn ON cn.sales_invoice_id = i.id
  LEFT JOIN pa_agg pa ON pa.sales_invoice_id = i.id
  WHERE i.status = 'issued'
    AND public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
),
with_overdue AS (
  SELECT
    b.*,
    CASE
      WHEN b.balance_original <= 0 THEN 'Settled'
      WHEN b.amount_paid_original > 0 THEN 'Partially paid'
      ELSE 'Open'
    END AS settlement_status,
    CASE
      WHEN b.excluded_from_chasing OR b.balance_original <= 0 OR b.due_date IS NULL OR CURRENT_DATE <= b.due_date THEN 0
      ELSE (CURRENT_DATE - b.due_date)::INTEGER
    END AS days_overdue
  FROM base b
)
SELECT
  w.*,
  CASE
    WHEN w.excluded_from_chasing THEN 'Not chased'
    WHEN w.days_overdue = 0 THEN 'Not due'
    WHEN w.days_overdue BETWEEN 1 AND 30 THEN '1-30'
    WHEN w.days_overdue BETWEEN 31 AND 60 THEN '31-60'
    WHEN w.days_overdue BETWEEN 61 AND 90 THEN '61-90'
    ELSE '90+'
  END AS ageing_bucket
FROM with_overdue w;

-- ---------------------------------------------------------------------------
-- 2. View #2: public.v_payment_summaries
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_payment_summaries
WITH (security_invoker = true, security_barrier = true)
AS
WITH
pa_agg AS (
  SELECT
    pa.payment_id,
    COALESCE(SUM(pa.amount_usd), 0)::NUMERIC(18, 2) AS allocated_usd
  FROM public.payment_allocations pa
  WHERE NOT pa.is_reversed
    AND pa.payment_id IS NOT NULL
  GROUP BY pa.payment_id
),
base AS (
  SELECT
    p.id AS payment_id,
    p.payment_ref,
    p.party_id,
    c.name AS party_name,
    p.direction,
    p.payment_kind,
    p.disbursed_loan_id,
    dl.loan_ref AS disbursed_loan_ref,
    p.method,
    p.payment_date,
    p.currency,
    p.amount_original,
    p.fx_rate,
    p.amount_usd,
    COALESCE(pa.allocated_usd, 0)::NUMERIC(18, 2) AS allocated_usd,
    CASE
      WHEN p.payment_kind IN ('loan_disbursement', 'customer_refund', 'vendor_refund') THEN 0::NUMERIC(18, 2)
      ELSE (p.amount_usd - COALESCE(pa.allocated_usd, 0))::NUMERIC(18, 2)
    END AS unapplied_usd,
    p.note
  FROM public.payments p
  JOIN public.contacts c ON c.id = p.party_id
  LEFT JOIN public.loans dl ON dl.id = p.disbursed_loan_id
  LEFT JOIN pa_agg pa ON pa.payment_id = p.id
  WHERE public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
)
SELECT
  b.*,
  CASE
    WHEN b.payment_kind = 'loan_disbursement' THEN 'Loan disbursement'
    WHEN b.payment_kind = 'customer_refund' THEN 'Refund payout'
    WHEN b.payment_kind = 'vendor_refund' THEN 'Refund receipt'
    WHEN b.unapplied_usd = 0 THEN 'Fully applied'
    WHEN b.allocated_usd > 0 AND b.unapplied_usd > 0 THEN 'Partly applied'
    ELSE 'Unapplied / on account'
  END AS application_status
FROM base b;

-- ---------------------------------------------------------------------------
-- 3. View #3: public.v_loan_status (Strictly Interest-Free & Fee-Free Principal Only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_loan_status
WITH (security_invoker = true, security_barrier = true)
AS
WITH
pa_agg AS (
  SELECT
    pa.loan_id,
    COALESCE(SUM(pa.settled_obligation_usd), 0)::NUMERIC(18, 2) AS principal_repaid_usd
  FROM public.payment_allocations pa
  WHERE NOT pa.is_reversed
    AND pa.loan_id IS NOT NULL
  GROUP BY pa.loan_id
),
disb_agg AS (
  SELECT
    p.disbursed_loan_id AS loan_id,
    COALESCE(SUM(p.amount_usd), 0)::NUMERIC(18, 2) AS disbursed_principal_usd,
    MIN(p.payment_date) AS first_disbursement_date,
    COUNT(*)::INTEGER AS disbursement_count
  FROM public.payments p
  WHERE p.payment_kind = 'loan_disbursement'
    AND p.disbursed_loan_id IS NOT NULL
  GROUP BY p.disbursed_loan_id
),
base AS (
  SELECT
    l.id AS loan_id,
    l.loan_ref,
    l.financier_id,
    c.name AS financier_name,
    l.shipment_id,
    s.ref_code AS shipment_ref_code,
    s.record_status AS shipment_record_status,
    l.purpose,
    l.loan_date,
    l.due_date,
    l.currency,
    l.status AS record_status,
    l.principal_usd AS approved_principal_usd,
    COALESCE(d.disbursed_principal_usd, 0)::NUMERIC(18, 2) AS disbursed_principal_usd,
    (l.principal_usd - COALESCE(d.disbursed_principal_usd, 0))::NUMERIC(18, 2) AS undisbursed_principal_usd,
    COALESCE(pa.principal_repaid_usd, 0)::NUMERIC(18, 2) AS principal_repaid_usd,
    (COALESCE(d.disbursed_principal_usd, 0) - COALESCE(pa.principal_repaid_usd, 0))::NUMERIC(18, 2) AS outstanding_principal_usd,
    d.first_disbursement_date,
    COALESCE(d.disbursement_count, 0) AS disbursement_count
  FROM public.loans l
  JOIN public.contacts c ON c.id = l.financier_id
  JOIN public.shipments s ON s.id = l.shipment_id
  LEFT JOIN pa_agg pa ON pa.loan_id = l.id
  LEFT JOIN disb_agg d ON d.loan_id = l.id
  WHERE l.status = 'active'
    AND public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
)
SELECT
  b.*,
  CASE
    WHEN b.disbursed_principal_usd = b.approved_principal_usd THEN 'Fully disbursed'
    WHEN b.disbursed_principal_usd > 0 THEN 'Partly disbursed'
    ELSE 'Pending disbursement'
  END AS disbursement_status,
  CASE
    WHEN b.disbursed_principal_usd = 0 THEN 'Pending disbursement'
    WHEN b.disbursed_principal_usd = b.approved_principal_usd AND b.outstanding_principal_usd <= 0 THEN 'Repaid'
    WHEN b.disbursed_principal_usd > 0 AND b.disbursed_principal_usd < b.approved_principal_usd AND b.outstanding_principal_usd <= 0 THEN 'Settled to date (Partly disbursed)'
    WHEN b.principal_repaid_usd > 0 THEN 'Partly repaid'
    ELSE 'Outstanding'
  END AS loan_status,
  CASE
    WHEN b.disbursed_principal_usd = 0 OR b.outstanding_principal_usd <= 0 OR b.due_date IS NULL OR CURRENT_DATE <= b.due_date THEN 0
    ELSE (CURRENT_DATE - b.due_date)::INTEGER
  END AS days_past_due
FROM base b;

-- ---------------------------------------------------------------------------
-- 4. View #4: public.v_shipment_pnl (Active Shipments Only; Excludes Cancelled, FX & Loans)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_shipment_pnl
WITH (security_invoker = true, security_barrier = true)
AS
WITH
rev_agg AS (
  SELECT
    vb.shipment_id,
    COALESCE(SUM(vb.net_invoiced_usd), 0)::NUMERIC(18, 2) AS revenue_usd,
    COALESCE(SUM(vb.amount_paid_usd), 0)::NUMERIC(18, 2) AS amount_paid_usd,
    COALESCE(SUM(vb.balance_usd), 0)::NUMERIC(18, 2) AS open_balance_usd,
    COUNT(*)::INTEGER AS invoice_count,
    COUNT(*) FILTER (WHERE vb.balance_original > 0)::INTEGER AS open_invoices_count
  FROM public.v_invoice_balances vb
  GROUP BY vb.shipment_id
),
pur_agg AS (
  SELECT
    p.shipment_id,
    COALESCE(SUM(p.amount_usd), 0)::NUMERIC(18, 2) AS purchases_usd
  FROM public.purchases p
  WHERE p.status = 'active'
  GROUP BY p.shipment_id
),
exp_agg AS (
  SELECT
    se.shipment_id,
    COALESCE(SUM(se.amount_usd), 0)::NUMERIC(18, 2) AS expenses_usd
  FROM public.v_shipment_expenses_financial se
  WHERE se.approval_status = 'approved'
  GROUP BY se.shipment_id
),
loan_agg AS (
  SELECT
    vl.shipment_id,
    COALESCE(SUM(vl.disbursed_principal_usd), 0)::NUMERIC(18, 2) AS financing_used_usd
  FROM public.v_loan_status vl
  GROUP BY vl.shipment_id
),
first_vendor_pay_agg AS (
  SELECT
    x.shipment_id,
    MIN(x.payment_date) AS first_vendor_payment
  FROM (
    SELECT pur.shipment_id, pay.payment_date
    FROM public.payment_allocations pa
    JOIN public.payments pay ON pay.id = pa.payment_id
    JOIN public.purchases pur ON pur.id = pa.purchase_id
    WHERE NOT pa.is_reversed
      AND pay.payment_kind = 'vendor_payment'
      AND pur.status = 'active'
    UNION ALL
    SELECT se.shipment_id, pay.payment_date
    FROM public.payment_allocations pa
    JOIN public.payments pay ON pay.id = pa.payment_id
    JOIN public.v_shipment_expenses_financial se ON se.id = pa.shipment_expense_id
    WHERE NOT pa.is_reversed
      AND pay.payment_kind = 'vendor_payment'
      AND se.approval_status = 'approved'
  ) x
  GROUP BY x.shipment_id
),
last_client_pay_agg AS (
  SELECT
    si.shipment_id,
    MAX(pay.payment_date) AS last_client_cash_payment
  FROM public.payment_allocations pa
  JOIN public.payments pay ON pay.id = pa.payment_id
  JOIN public.sales_invoices si ON si.id = pa.sales_invoice_id
  WHERE NOT pa.is_reversed
    AND pay.payment_kind = 'client_receipt'
    AND si.status = 'issued'
  GROUP BY si.shipment_id
),
base AS (
  SELECT
    s.id AS shipment_id,
    s.ref_code,
    s.origin_country,
    s.port_of_entry,
    s.border_crossing,
    s.destination_city,
    s.destination_country,
    s.current_stage,
    s.etd_origin,
    s.ata_mersin,
    s.customs_cleared_date,
    s.border_crossed_date,
    s.delivered_date,
    COALESCE(rev.revenue_usd, 0)::NUMERIC(18, 2) AS revenue_usd,
    COALESCE(rev.amount_paid_usd, 0)::NUMERIC(18, 2) AS amount_paid_usd,
    COALESCE(rev.open_balance_usd, 0)::NUMERIC(18, 2) AS open_balance_usd,
    COALESCE(pur.purchases_usd, 0)::NUMERIC(18, 2) AS purchases_usd,
    COALESCE(exp.expenses_usd, 0)::NUMERIC(18, 2) AS expenses_usd,
    (COALESCE(pur.purchases_usd, 0) + COALESCE(exp.expenses_usd, 0))::NUMERIC(18, 2) AS direct_cost_usd,
    COALESCE(ln.financing_used_usd, 0)::NUMERIC(18, 2) AS financing_used_usd,
    (COALESCE(rev.invoice_count, 0) > 0 AND COALESCE(rev.open_invoices_count, 0) = 0) AS fully_collected,
    fvp.first_vendor_payment,
    lcp.last_client_cash_payment
  FROM public.shipments s
  LEFT JOIN rev_agg rev ON rev.shipment_id = s.id
  LEFT JOIN pur_agg pur ON pur.shipment_id = s.id
  LEFT JOIN exp_agg exp ON exp.shipment_id = s.id
  LEFT JOIN loan_agg ln ON ln.shipment_id = s.id
  LEFT JOIN first_vendor_pay_agg fvp ON fvp.shipment_id = s.id
  LEFT JOIN last_client_pay_agg lcp ON lcp.shipment_id = s.id
  WHERE s.record_status = 'active'
    AND public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
)
SELECT
  b.*,
  (b.revenue_usd - b.direct_cost_usd)::NUMERIC(18, 2) AS gross_margin_usd,
  CASE
    WHEN b.revenue_usd > 0 THEN ROUND((b.revenue_usd - b.direct_cost_usd) / b.revenue_usd, 4)
    ELSE 0::NUMERIC(10, 4)
  END AS margin_pct,
  CASE
    WHEN b.first_vendor_payment IS NULL THEN NULL
    WHEN b.fully_collected AND b.last_client_cash_payment IS NULL THEN NULL
    WHEN b.fully_collected THEN (b.last_client_cash_payment - b.first_vendor_payment)::INTEGER
    ELSE (CURRENT_DATE - b.first_vendor_payment)::INTEGER
  END AS cash_gap_days
FROM base b;

-- ---------------------------------------------------------------------------
-- 5. View #5: public.v_cancelled_shipments
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_cancelled_shipments
WITH (security_invoker = true, security_barrier = true)
AS
WITH
cn_by_inv AS (
  SELECT
    cn.sales_invoice_id,
    COALESCE(SUM(cn.amount_usd), 0)::NUMERIC(18, 2) AS credited_usd
  FROM public.credit_notes cn
  GROUP BY cn.sales_invoice_id
),
inv_hist_agg AS (
  SELECT
    i.shipment_id,
    COALESCE(SUM(i.amount_usd), 0)::NUMERIC(18, 2) AS gross_historical_invoiced_usd,
    COALESCE(SUM(i.amount_usd) FILTER (WHERE i.status = 'cancelled'), 0)::NUMERIC(18, 2) AS cancelled_invoices_gross_usd,
    COALESCE(SUM(COALESCE(cni.credited_usd, 0)) FILTER (WHERE i.status = 'issued'), 0)::NUMERIC(18, 2) AS credited_on_issued_invoices_usd,
    COALESCE(SUM(COALESCE(cni.credited_usd, 0)) FILTER (WHERE i.status = 'cancelled'), 0)::NUMERIC(18, 2) AS credited_on_cancelled_invoices_usd,
    COALESCE(SUM(i.amount_usd - COALESCE(cni.credited_usd, 0)) FILTER (WHERE i.status = 'issued'), 0)::NUMERIC(18, 2) AS residual_issued_net_invoiced_usd
  FROM public.sales_invoices i
  LEFT JOIN cn_by_inv cni ON cni.sales_invoice_id = i.id
  GROUP BY i.shipment_id
),
pur_agg AS (
  SELECT
    p.shipment_id,
    COALESCE(SUM(p.amount_usd) FILTER (WHERE p.status = 'active'), 0)::NUMERIC(18, 2) AS sunk_purchases_usd,
    COALESCE(SUM(p.amount_usd) FILTER (WHERE p.status = 'cancelled'), 0)::NUMERIC(18, 2) AS cancelled_purchases_usd
  FROM public.purchases p
  GROUP BY p.shipment_id
),
exp_agg AS (
  SELECT
    se.shipment_id,
    COALESCE(SUM(se.amount_usd) FILTER (WHERE se.approval_status = 'approved'), 0)::NUMERIC(18, 2) AS sunk_expenses_usd,
    COALESCE(SUM(se.amount_usd) FILTER (WHERE se.approval_status = 'reversed'), 0)::NUMERIC(18, 2) AS reversed_expenses_usd,
    COALESCE(SUM(se.amount_usd) FILTER (WHERE se.approval_status = 'rejected'), 0)::NUMERIC(18, 2) AS rejected_expenses_usd
  FROM public.v_shipment_expenses_financial se
  GROUP BY se.shipment_id
),
pay_hist_agg AS (
  SELECT
    u.shipment_id,
    COALESCE(SUM(u.amount_usd) FILTER (WHERE u.side = 'client' AND NOT u.is_reversed), 0)::NUMERIC(18, 2) AS active_client_allocations_usd,
    COALESCE(SUM(u.amount_usd) FILTER (WHERE u.side = 'client' AND u.is_reversed), 0)::NUMERIC(18, 2) AS reversed_client_allocations_usd,
    COALESCE(SUM(u.amount_usd) FILTER (WHERE u.side = 'vendor' AND NOT u.is_reversed), 0)::NUMERIC(18, 2) AS active_vendor_allocations_usd,
    COALESCE(SUM(u.amount_usd) FILTER (WHERE u.side = 'vendor' AND u.is_reversed), 0)::NUMERIC(18, 2) AS reversed_vendor_allocations_usd
  FROM (
    SELECT si.shipment_id, 'client'::TEXT AS side, pa.amount_usd, pa.is_reversed
    FROM public.payment_allocations pa
    JOIN public.sales_invoices si ON si.id = pa.sales_invoice_id
    UNION ALL
    SELECT p.shipment_id, 'vendor'::TEXT AS side, pa.amount_usd, pa.is_reversed
    FROM public.payment_allocations pa
    JOIN public.purchases p ON p.id = pa.purchase_id
    UNION ALL
    SELECT se.shipment_id, 'vendor'::TEXT AS side, pa.amount_usd, pa.is_reversed
    FROM public.payment_allocations pa
    JOIN public.v_shipment_expenses_financial se ON se.id = pa.shipment_expense_id
  ) u
  GROUP BY u.shipment_id
),
loan_agg AS (
  SELECT
    vl.shipment_id,
    COUNT(*)::INTEGER AS active_loans_count,
    COALESCE(SUM(vl.approved_principal_usd), 0)::NUMERIC(18, 2) AS active_loans_approved_principal_usd,
    COALESCE(SUM(vl.disbursed_principal_usd), 0)::NUMERIC(18, 2) AS active_loans_disbursed_principal_usd,
    COALESCE(SUM(vl.principal_repaid_usd), 0)::NUMERIC(18, 2) AS active_loans_principal_repaid_usd,
    COALESCE(SUM(vl.outstanding_principal_usd), 0)::NUMERIC(18, 2) AS active_loans_outstanding_principal_usd
  FROM public.v_loan_status vl
  GROUP BY vl.shipment_id
)
SELECT
  s.id AS shipment_id,
  s.ref_code,
  s.origin_country,
  s.destination_city,
  fcr.request_ref AS cancellation_request_ref,
  s.cancelled_at,
  fcr.reason AS cancellation_reason,
  fcr.sunk_cost_exception_reason,
  COALESCE(ih.gross_historical_invoiced_usd, 0)::NUMERIC(18, 2) AS gross_historical_invoiced_usd,
  COALESCE(ih.cancelled_invoices_gross_usd, 0)::NUMERIC(18, 2) AS cancelled_invoices_gross_usd,
  COALESCE(ih.credited_on_issued_invoices_usd, 0)::NUMERIC(18, 2) AS credited_on_issued_invoices_usd,
  COALESCE(ih.credited_on_cancelled_invoices_usd, 0)::NUMERIC(18, 2) AS credited_on_cancelled_invoices_usd,
  COALESCE(ih.residual_issued_net_invoiced_usd, 0)::NUMERIC(18, 2) AS residual_issued_net_invoiced_usd,
  COALESCE(pur.sunk_purchases_usd, 0)::NUMERIC(18, 2) AS sunk_purchases_usd,
  COALESCE(pur.cancelled_purchases_usd, 0)::NUMERIC(18, 2) AS cancelled_purchases_usd,
  COALESCE(exp.sunk_expenses_usd, 0)::NUMERIC(18, 2) AS sunk_expenses_usd,
  COALESCE(exp.reversed_expenses_usd, 0)::NUMERIC(18, 2) AS reversed_expenses_usd,
  COALESCE(exp.rejected_expenses_usd, 0)::NUMERIC(18, 2) AS rejected_expenses_usd,
  (COALESCE(pur.sunk_purchases_usd, 0) + COALESCE(exp.sunk_expenses_usd, 0))::NUMERIC(18, 2) AS non_recoverable_sunk_cost_usd,
  COALESCE(ph.active_client_allocations_usd, 0)::NUMERIC(18, 2) AS active_client_allocations_usd,
  COALESCE(ph.reversed_client_allocations_usd, 0)::NUMERIC(18, 2) AS reversed_client_allocations_usd,
  COALESCE(ph.active_vendor_allocations_usd, 0)::NUMERIC(18, 2) AS active_vendor_allocations_usd,
  COALESCE(ph.reversed_vendor_allocations_usd, 0)::NUMERIC(18, 2) AS reversed_vendor_allocations_usd,
  COALESCE(ln.active_loans_count, 0) AS active_loans_count,
  COALESCE(ln.active_loans_approved_principal_usd, 0)::NUMERIC(18, 2) AS active_loans_approved_principal_usd,
  COALESCE(ln.active_loans_disbursed_principal_usd, 0)::NUMERIC(18, 2) AS active_loans_disbursed_principal_usd,
  COALESCE(ln.active_loans_principal_repaid_usd, 0)::NUMERIC(18, 2) AS active_loans_principal_repaid_usd,
  COALESCE(ln.active_loans_outstanding_principal_usd, 0)::NUMERIC(18, 2) AS active_loans_outstanding_principal_usd
FROM public.shipments s
LEFT JOIN public.financial_change_requests fcr ON fcr.id = s.cancellation_request_id
LEFT JOIN inv_hist_agg ih ON ih.shipment_id = s.id
LEFT JOIN pur_agg pur ON pur.shipment_id = s.id
LEFT JOIN exp_agg exp ON exp.shipment_id = s.id
LEFT JOIN pay_hist_agg ph ON ph.shipment_id = s.id
LEFT JOIN loan_agg ln ON ln.shipment_id = s.id
WHERE s.record_status = 'cancelled'
  AND public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
  AND public.is_mfa_satisfied();

-- ---------------------------------------------------------------------------
-- 6. View #6: public.v_contact_balances (Separated Customer, Vendor & Principal Loan Accounts)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_contact_balances
WITH (security_invoker = true, security_barrier = true)
AS
WITH
inv_agg AS (
  SELECT
    vb.client_id AS contact_id,
    COALESCE(SUM(vb.net_invoiced_usd), 0)::NUMERIC(18, 2) AS invoiced_usd
  FROM public.v_invoice_balances vb
  GROUP BY vb.client_id
),
pay_agg AS (
  SELECT
    vp.party_id AS contact_id,
    COALESCE(SUM(vp.amount_usd) FILTER (WHERE vp.payment_kind = 'client_receipt'), 0)::NUMERIC(18, 2) AS client_receipts_usd,
    COALESCE(SUM(vp.amount_usd) FILTER (WHERE vp.payment_kind = 'customer_refund'), 0)::NUMERIC(18, 2) AS customer_refunds_usd,
    COALESCE(SUM(vp.unapplied_usd) FILTER (WHERE vp.payment_kind = 'client_receipt'), 0)::NUMERIC(18, 2) AS client_unapplied_usd,
    COALESCE(SUM(vp.amount_usd) FILTER (WHERE vp.payment_kind = 'vendor_payment'), 0)::NUMERIC(18, 2) AS vendor_payments_usd,
    COALESCE(SUM(vp.amount_usd) FILTER (WHERE vp.payment_kind = 'vendor_refund'), 0)::NUMERIC(18, 2) AS vendor_refunds_usd,
    COALESCE(SUM(vp.unapplied_usd) FILTER (WHERE vp.payment_kind = 'vendor_payment'), 0)::NUMERIC(18, 2) AS vendor_unapplied_usd,
    COALESCE(SUM(vp.unapplied_usd) FILTER (WHERE vp.payment_kind = 'loan_repayment'), 0)::NUMERIC(18, 2) AS loan_repayment_unapplied_usd
  FROM public.v_payment_summaries vp
  GROUP BY vp.party_id
),
pur_agg AS (
  SELECT
    p.vendor_id AS contact_id,
    COALESCE(SUM(p.amount_usd), 0)::NUMERIC(18, 2) AS purchases_usd
  FROM public.purchases p
  WHERE p.status = 'active'
  GROUP BY p.vendor_id
),
exp_agg AS (
  SELECT
    se.payee_id AS contact_id,
    COALESCE(SUM(se.amount_usd), 0)::NUMERIC(18, 2) AS expenses_usd
  FROM public.v_shipment_expenses_financial se
  WHERE se.approval_status = 'approved'
  GROUP BY se.payee_id
),
loan_agg AS (
  SELECT
    vl.financier_id AS contact_id,
    COALESCE(SUM(vl.approved_principal_usd), 0)::NUMERIC(18, 2) AS loans_approved_principal_usd,
    COALESCE(SUM(vl.disbursed_principal_usd), 0)::NUMERIC(18, 2) AS loans_disbursed_principal_usd
  FROM public.v_loan_status vl
  GROUP BY vl.financier_id
),
loan_alloc_agg AS (
  SELECT
    x.contact_id,
    COALESCE(SUM(x.settled_obligation_usd), 0)::NUMERIC(18, 2) AS loans_principal_repaid_allocated_usd
  FROM (
    SELECT l.financier_id AS contact_id, pa.settled_obligation_usd
    FROM public.payment_allocations pa
    JOIN public.loans l ON l.id = pa.loan_id
    WHERE NOT pa.is_reversed
      AND l.status = 'active'
    UNION ALL
    SELECT ob.contact_id, pa.settled_obligation_usd
    FROM public.payment_allocations pa
    JOIN public.opening_balances ob ON ob.id = pa.target_opening_balance_id
    WHERE NOT pa.is_reversed
      AND ob.balance_type = 'loan_payable'
      AND ob.approval_status = 'approved'
  ) x
  GROUP BY x.contact_id
),
ob_agg AS (
  SELECT
    ob.contact_id,
    COALESCE(SUM(ob.amount_usd) FILTER (WHERE ob.balance_type = 'customer_receivable'), 0)::NUMERIC(18, 2) AS ob_cust_recv_usd,
    COALESCE(SUM(ob.amount_usd) FILTER (WHERE ob.balance_type = 'customer_credit'), 0)::NUMERIC(18, 2) AS ob_cust_cred_usd,
    COALESCE(SUM(ob.amount_usd) FILTER (WHERE ob.balance_type = 'vendor_payable'), 0)::NUMERIC(18, 2) AS ob_vend_pay_usd,
    COALESCE(SUM(ob.amount_usd) FILTER (WHERE ob.balance_type = 'vendor_credit'), 0)::NUMERIC(18, 2) AS ob_vend_cred_usd,
    COALESCE(SUM(ob.amount_usd) FILTER (WHERE ob.balance_type = 'loan_payable'), 0)::NUMERIC(18, 2) AS ob_loan_pay_usd
  FROM public.opening_balances ob
  WHERE ob.approval_status = 'approved'
  GROUP BY ob.contact_id
),
ob_cred_used_agg AS (
  SELECT
    ob.contact_id,
    COALESCE(SUM(pa.amount_usd) FILTER (WHERE ob.balance_type = 'customer_credit'), 0)::NUMERIC(18, 2) AS ob_cust_cred_used_usd,
    COALESCE(SUM(pa.amount_usd) FILTER (WHERE ob.balance_type = 'vendor_credit'), 0)::NUMERIC(18, 2) AS ob_vend_cred_used_usd
  FROM public.payment_allocations pa
  JOIN public.opening_balances ob ON ob.id = pa.source_opening_balance_id
  WHERE NOT pa.is_reversed
    AND pa.source_opening_balance_id IS NOT NULL
    AND ob.approval_status = 'approved'
  GROUP BY ob.contact_id
),
calc AS (
  SELECT
    c.id AS contact_id,
    c.name AS contact_name,
    c.is_client,
    c.is_vendor,
    COALESCE(cfp.is_financier, false) AS is_financier,
    COALESCE(cfp.default_currency, 'USD') AS default_currency,
    COALESCE(cfp.collection_policy, 'standard') AS collection_policy,
    COALESCE(cfp.credit_limit_usd, 0)::NUMERIC(18, 2) AS credit_limit_usd,
    -- Customer Account
    (COALESCE(inv.invoiced_usd, 0) + COALESCE(ob.ob_cust_recv_usd, 0))::NUMERIC(18, 2) AS total_invoiced_usd,
    (COALESCE(pay.client_receipts_usd, 0) - COALESCE(pay.customer_refunds_usd, 0) + COALESCE(ob.ob_cust_cred_usd, 0))::NUMERIC(18, 2) AS total_received_net_usd,
    (
      COALESCE(pay.client_unapplied_usd, 0)
      + (COALESCE(ob.ob_cust_cred_usd, 0) - COALESCE(ocu.ob_cust_cred_used_usd, 0))
    )::NUMERIC(18, 2) AS customer_credit_available_usd,
    -- Vendor Payable Account
    (COALESCE(pur.purchases_usd, 0) + COALESCE(exp.expenses_usd, 0) + COALESCE(ob.ob_vend_pay_usd, 0))::NUMERIC(18, 2) AS total_vendor_billed_usd,
    (COALESCE(pay.vendor_payments_usd, 0) - COALESCE(pay.vendor_refunds_usd, 0) + COALESCE(ob.ob_vend_cred_usd, 0))::NUMERIC(18, 2) AS total_vendor_paid_net_usd,
    (
      COALESCE(pay.vendor_unapplied_usd, 0)
      + (COALESCE(ob.ob_vend_cred_usd, 0) - COALESCE(ocu.ob_vend_cred_used_usd, 0))
    )::NUMERIC(18, 2) AS vendor_credit_available_usd,
    -- Interest-Free & Fee-Free Loan Payable Account
    COALESCE(ln.loans_approved_principal_usd, 0)::NUMERIC(18, 2) AS loans_approved_principal_usd,
    (COALESCE(ln.loans_disbursed_principal_usd, 0) + COALESCE(ob.ob_loan_pay_usd, 0))::NUMERIC(18, 2) AS loans_disbursed_principal_usd,
    COALESCE(la.loans_principal_repaid_allocated_usd, 0)::NUMERIC(18, 2) AS loans_principal_repaid_allocated_usd,
    COALESCE(pay.loan_repayment_unapplied_usd, 0)::NUMERIC(18, 2) AS loan_repayment_unapplied_usd
  FROM public.contacts c
  LEFT JOIN public.contact_financial_profiles cfp ON cfp.contact_id = c.id
  LEFT JOIN inv_agg inv ON inv.contact_id = c.id
  LEFT JOIN pay_agg pay ON pay.contact_id = c.id
  LEFT JOIN pur_agg pur ON pur.contact_id = c.id
  LEFT JOIN exp_agg exp ON exp.contact_id = c.id
  LEFT JOIN loan_agg ln ON ln.contact_id = c.id
  LEFT JOIN loan_alloc_agg la ON la.contact_id = c.id
  LEFT JOIN ob_agg ob ON ob.contact_id = c.id
  LEFT JOIN ob_cred_used_agg ocu ON ocu.contact_id = c.id
  WHERE public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
)
SELECT
  x.*,
  (x.total_invoiced_usd - x.total_received_net_usd)::NUMERIC(18, 2) AS customer_balance_usd,
  CASE
    WHEN x.credit_limit_usd > 0 AND (x.total_invoiced_usd - x.total_received_net_usd) > x.credit_limit_usd
      THEN ((x.total_invoiced_usd - x.total_received_net_usd) - x.credit_limit_usd)::NUMERIC(18, 2)
    ELSE 0::NUMERIC(18, 2)
  END AS over_credit_limit_usd,
  (x.total_vendor_billed_usd - x.total_vendor_paid_net_usd)::NUMERIC(18, 2) AS vendor_payable_usd,
  (x.loans_disbursed_principal_usd - x.loans_principal_repaid_allocated_usd)::NUMERIC(18, 2) AS loans_outstanding_principal_usd,
  (x.loans_disbursed_principal_usd - x.loans_principal_repaid_allocated_usd)::NUMERIC(18, 2) AS loan_payable_usd
FROM calc x;

-- ---------------------------------------------------------------------------
-- 7. View #7: public.v_contact_ledger (3 Buckets Reconciling 1:1 to v_contact_balances)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.v_contact_ledger
WITH (security_invoker = true, security_barrier = true)
AS
WITH
entries AS (
  -- ======================== CUSTOMER BUCKET ========================
  SELECT
    ob.contact_id,
    'customer'::TEXT AS account_bucket,
    ob.effective_date AS entry_date,
    1 AS sort_order,
    'OB-' || ob.id::TEXT AS event_id,
    'opening_customer_receivable'::TEXT AS event_type,
    ob.opening_ref AS reference,
    COALESCE(ob.reference || ' - ', '') || COALESCE(ob.notes, '') AS notes,
    NULL::BIGINT AS shipment_id,
    ob.amount_usd AS debit_usd,
    0::NUMERIC(18, 2) AS credit_usd
  FROM public.opening_balances ob
  WHERE ob.approval_status = 'approved' AND ob.balance_type = 'customer_receivable'

  UNION ALL
  SELECT
    ob.contact_id,
    'customer'::TEXT,
    ob.effective_date,
    1,
    'OB-' || ob.id::TEXT,
    'opening_customer_credit'::TEXT,
    ob.opening_ref,
    COALESCE(ob.reference || ' - ', '') || COALESCE(ob.notes, ''),
    NULL::BIGINT,
    0::NUMERIC(18, 2),
    ob.amount_usd
  FROM public.opening_balances ob
  WHERE ob.approval_status = 'approved' AND ob.balance_type = 'customer_credit'

  UNION ALL
  SELECT
    si.client_id,
    'customer'::TEXT,
    si.invoice_date,
    2,
    'SI-' || si.id::TEXT,
    'sales_invoice'::TEXT,
    si.invoice_ref,
    si.notes,
    si.shipment_id,
    si.amount_usd,
    0::NUMERIC(18, 2)
  FROM public.sales_invoices si
  WHERE si.status = 'issued'

  UNION ALL
  SELECT
    cn.client_id,
    'customer'::TEXT,
    cn.issue_date,
    3,
    'CN-' || cn.id::TEXT,
    'credit_note'::TEXT,
    cn.credit_note_ref,
    cn.reason,
    si.shipment_id,
    0::NUMERIC(18, 2),
    cn.amount_usd
  FROM public.credit_notes cn
  JOIN public.sales_invoices si ON si.id = cn.sales_invoice_id
  WHERE si.status = 'issued'

  UNION ALL
  SELECT
    p.party_id,
    'customer'::TEXT,
    p.payment_date,
    4,
    'PAY-' || p.id::TEXT,
    'client_receipt'::TEXT,
    p.payment_ref,
    p.note,
    NULL::BIGINT,
    0::NUMERIC(18, 2),
    p.amount_usd
  FROM public.payments p
  WHERE p.payment_kind = 'client_receipt'

  UNION ALL
  SELECT
    p.party_id,
    'customer'::TEXT,
    p.payment_date,
    5,
    'PAY-' || p.id::TEXT,
    'customer_refund'::TEXT,
    p.payment_ref,
    p.note,
    NULL::BIGINT,
    p.amount_usd,
    0::NUMERIC(18, 2)
  FROM public.payments p
  WHERE p.payment_kind = 'customer_refund'

  -- ======================== VENDOR BUCKET ========================
  UNION ALL
  SELECT
    ob.contact_id,
    'vendor'::TEXT,
    ob.effective_date,
    1,
    'OB-' || ob.id::TEXT,
    'opening_vendor_payable'::TEXT,
    ob.opening_ref,
    COALESCE(ob.reference || ' - ', '') || COALESCE(ob.notes, ''),
    NULL::BIGINT,
    0::NUMERIC(18, 2),
    ob.amount_usd
  FROM public.opening_balances ob
  WHERE ob.approval_status = 'approved' AND ob.balance_type = 'vendor_payable'

  UNION ALL
  SELECT
    ob.contact_id,
    'vendor'::TEXT,
    ob.effective_date,
    1,
    'OB-' || ob.id::TEXT,
    'opening_vendor_credit'::TEXT,
    ob.opening_ref,
    COALESCE(ob.reference || ' - ', '') || COALESCE(ob.notes, ''),
    NULL::BIGINT,
    ob.amount_usd,
    0::NUMERIC(18, 2)
  FROM public.opening_balances ob
  WHERE ob.approval_status = 'approved' AND ob.balance_type = 'vendor_credit'

  UNION ALL
  SELECT
    pur.vendor_id,
    'vendor'::TEXT,
    pur.purchase_date,
    2,
    'PUR-' || pur.id::TEXT,
    'purchase'::TEXT,
    pur.purchase_ref,
    pur.description,
    pur.shipment_id,
    0::NUMERIC(18, 2),
    pur.amount_usd
  FROM public.purchases pur
  WHERE pur.status = 'active'

  UNION ALL
  SELECT
    se.payee_id,
    'vendor'::TEXT,
    se.expense_date,
    3,
    'EXP-' || se.id::TEXT,
    'shipment_expense'::TEXT,
    se.expense_ref,
    se.category,
    se.shipment_id,
    0::NUMERIC(18, 2),
    se.amount_usd
  FROM public.v_shipment_expenses_financial se
  WHERE se.approval_status = 'approved'

  UNION ALL
  SELECT
    p.party_id,
    'vendor'::TEXT,
    p.payment_date,
    4,
    'PAY-' || p.id::TEXT,
    'vendor_payment'::TEXT,
    p.payment_ref,
    p.note,
    NULL::BIGINT,
    p.amount_usd,
    0::NUMERIC(18, 2)
  FROM public.payments p
  WHERE p.payment_kind = 'vendor_payment'

  UNION ALL
  SELECT
    p.party_id,
    'vendor'::TEXT,
    p.payment_date,
    5,
    'PAY-' || p.id::TEXT,
    'vendor_refund'::TEXT,
    p.payment_ref,
    p.note,
    NULL::BIGINT,
    0::NUMERIC(18, 2),
    p.amount_usd
  FROM public.payments p
  WHERE p.payment_kind = 'vendor_refund'

  -- ======================== LOAN BUCKET (INTEREST-FREE & FEE-FREE) ========================
  UNION ALL
  SELECT
    ob.contact_id,
    'loan'::TEXT,
    ob.effective_date,
    1,
    'OB-' || ob.id::TEXT,
    'opening_loan_payable'::TEXT,
    ob.opening_ref,
    COALESCE(ob.reference || ' - ', '') || COALESCE(ob.notes, ''),
    NULL::BIGINT,
    0::NUMERIC(18, 2),
    ob.amount_usd
  FROM public.opening_balances ob
  WHERE ob.approval_status = 'approved' AND ob.balance_type = 'loan_payable'

  UNION ALL
  SELECT
    p.party_id,
    'loan'::TEXT,
    p.payment_date,
    2,
    'LD-' || p.id::TEXT,
    'loan_disbursement'::TEXT,
    p.payment_ref || ' (' || l.loan_ref || ')',
    p.note,
    l.shipment_id,
    0::NUMERIC(18, 2),
    p.amount_usd
  FROM public.payments p
  JOIN public.loans l ON l.id = p.disbursed_loan_id
  WHERE p.payment_kind = 'loan_disbursement'
    AND l.status = 'active'

  UNION ALL
  SELECT
    l.financier_id,
    'loan'::TEXT,
    pay.payment_date,
    3,
    'LR-' || pa.id::TEXT,
    'loan_principal_repayment'::TEXT,
    pay.payment_ref || ' -> ' || l.loan_ref,
    pay.note,
    l.shipment_id,
    pa.settled_obligation_usd,
    0::NUMERIC(18, 2)
  FROM public.payment_allocations pa
  JOIN public.loans l ON l.id = pa.loan_id
  JOIN public.payments pay ON pay.id = pa.payment_id
  WHERE NOT pa.is_reversed
    AND l.status = 'active'

  UNION ALL
  SELECT
    ob.contact_id,
    'loan'::TEXT,
    pay.payment_date,
    3,
    'LR-' || pa.id::TEXT,
    'opening_loan_principal_repayment'::TEXT,
    pay.payment_ref || ' -> ' || ob.opening_ref,
    pay.note,
    NULL::BIGINT,
    pa.settled_obligation_usd,
    0::NUMERIC(18, 2)
  FROM public.payment_allocations pa
  JOIN public.opening_balances ob ON ob.id = pa.target_opening_balance_id
  JOIN public.payments pay ON pay.id = pa.payment_id
  WHERE NOT pa.is_reversed
    AND ob.approval_status = 'approved'
    AND ob.balance_type = 'loan_payable'
)
SELECT
  e.contact_id,
  c.name AS contact_name,
  e.account_bucket,
  e.entry_date,
  e.sort_order,
  e.event_id,
  e.event_type,
  e.reference,
  e.notes,
  e.shipment_id,
  e.debit_usd,
  e.credit_usd,
  (e.debit_usd - e.credit_usd)::NUMERIC(18, 2) AS signed_amount_usd,
  SUM(e.debit_usd - e.credit_usd) OVER (
    PARTITION BY e.contact_id, e.account_bucket
    ORDER BY e.entry_date, e.sort_order, e.event_id
    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
  )::NUMERIC(18, 2) AS running_balance_usd
FROM entries e
JOIN public.contacts c ON c.id = e.contact_id
WHERE public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
  AND public.is_mfa_satisfied();

-- ---------------------------------------------------------------------------
-- 8. View Grants (security_invoker + top-level RBAC/AAL2 gate)
-- ---------------------------------------------------------------------------

REVOKE ALL ON
  public.v_my_shipment_expenses,
  public.v_shipment_expenses_financial,
  public.v_invoice_balances,
  public.v_payment_summaries,
  public.v_loan_status,
  public.v_shipment_pnl,
  public.v_cancelled_shipments,
  public.v_contact_balances,
  public.v_contact_ledger
FROM PUBLIC, anon;

GRANT SELECT ON
  public.v_my_shipment_expenses,
  public.v_shipment_expenses_financial,
  public.v_invoice_balances,
  public.v_payment_summaries,
  public.v_loan_status,
  public.v_shipment_pnl,
  public.v_cancelled_shipments,
  public.v_contact_balances,
  public.v_contact_ledger
TO authenticated, service_role;
