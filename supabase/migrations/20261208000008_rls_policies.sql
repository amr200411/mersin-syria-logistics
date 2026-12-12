-- Migration 08: Hardened Grants, Least-Privilege Table Revokes & RLS Policies for All 22 Base Tables
-- Phase 1 Audited Specification (Draft v10 - 5 Roles + Mandatory AAL2 MFA + DB-Level FX Column Isolation)

-- ---------------------------------------------------------------------------
-- 0. Defense-in-Depth Table, View & Sequence Privilege Lockdown
-- ---------------------------------------------------------------------------

-- Strip ALL default privileges (including TRUNCATE/REFERENCES/TRIGGER/DELETE)
-- across all public tables and views from PUBLIC, anon, and authenticated.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;

-- Grant service_role full administrative privileges on tables/sequences
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO authenticated;

-- Re-grant strictly minimum required SQL privileges to authenticated (subject to RLS).
-- Zero tables grant DELETE or TRUNCATE to authenticated.

-- Read-only system/ledger tables (written strictly by triggers / SECURITY DEFINER)
GRANT SELECT ON
  public.audit_logs,
  public.realized_fx_entries
TO authenticated;

-- Append-only / posted-immutable tables (SELECT + INSERT only; no UPDATE/DELETE)
GRANT SELECT, INSERT ON
  public.shipment_stage_events,
  public.shipment_documents,
  public.sales_invoice_lines,
  public.payments,
  public.credit_notes,
  public.refunds
TO authenticated;

-- Mutable/workflow-state tables (SELECT + INSERT + UPDATE; DELETE blocked; triggers lock immutable fields)
GRANT SELECT, INSERT, UPDATE ON
  public.users,
  public.contacts,
  public.contact_financial_profiles,
  public.opening_balances,
  public.fx_rates,
  public.shipments,
  public.shipment_notes,
  public.expense_categories,
  public.sales_invoices,
  public.purchases,
  public.loans,
  public.payment_allocations,
  public.financial_change_requests
TO authenticated;

-- Base table public.shipment_expenses intentionally receives ZERO grants for authenticated!
-- operations_employee reads v_my_shipment_expenses & calls submit_pending_shipment_expense();
-- accountant/system_admin/operations_manager read v_shipment_expenses_financial & call finance RPCs.

-- Grant SELECT on all 9 views (2 expense views + 7 security_invoker reporting views)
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
TO authenticated;

-- Enable RLS across all 22 base tables
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_financial_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opening_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fx_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_stage_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_invoice_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.realized_fx_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_change_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.refunds ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 1. public.users (Own-row SELECT + preferred_language UPDATE; Admin Full AAL2)
-- ---------------------------------------------------------------------------

CREATE POLICY users_select_admin
  ON public.users FOR SELECT TO authenticated
  USING (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());

CREATE POLICY users_select_own
  ON public.users FOR SELECT TO authenticated
  USING (id = auth.uid() AND is_active = true);

CREATE POLICY users_insert_admin
  ON public.users FOR INSERT TO authenticated
  WITH CHECK (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());

CREATE POLICY users_update_admin
  ON public.users FOR UPDATE TO authenticated
  USING (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());

CREATE POLICY users_update_own_language
  ON public.users FOR UPDATE TO authenticated
  USING (id = auth.uid() AND is_active = true)
  WITH CHECK (id = auth.uid() AND is_active = true);

-- ---------------------------------------------------------------------------
-- 2. public.audit_logs (Admin All & Accountant Read-Only at AAL2; Zero Client Writes)
-- ---------------------------------------------------------------------------

CREATE POLICY audit_logs_select_admin_accountant
  ON public.audit_logs FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied());

-- ---------------------------------------------------------------------------
-- 3. public.contacts (Operational Roles Blocked from Pure Financiers)
-- ---------------------------------------------------------------------------

CREATE POLICY contacts_select_finance_mgmt
  ON public.contacts FOR SELECT TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY contacts_select_ops
  ON public.contacts FOR SELECT TO authenticated
  USING (
    public.current_app_role() IN ('operations_employee', 'read_only_employee')
    AND (is_client = true OR is_vendor = true)
  );

CREATE POLICY contacts_insert_admin_accountant
  ON public.contacts FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY contacts_insert_ops_employee
  ON public.contacts FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'operations_employee'
    AND (is_client = true OR is_vendor = true)
    AND created_by = auth.uid()
  );

CREATE POLICY contacts_update_admin_accountant
  ON public.contacts FOR UPDATE TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
  )
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY contacts_update_ops_employee
  ON public.contacts FOR UPDATE TO authenticated
  USING (
    public.current_app_role() = 'operations_employee'
    AND (is_client = true OR is_vendor = true)
  )
  WITH CHECK (
    public.current_app_role() = 'operations_employee'
    AND (is_client = true OR is_vendor = true)
  );

-- ---------------------------------------------------------------------------
-- 4. public.contact_financial_profiles (Zero Access for Ops & Read-Only)
-- ---------------------------------------------------------------------------

CREATE POLICY cfp_select_finance_mgmt
  ON public.contact_financial_profiles FOR SELECT TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY cfp_write_admin_accountant
  ON public.contact_financial_profiles FOR ALL TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
  )
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND updated_by = auth.uid()
  );

-- ---------------------------------------------------------------------------
-- 5. public.opening_balances (Accountant Pending Only; Admin Sole Approver)
-- ---------------------------------------------------------------------------

CREATE POLICY ob_select_finance_mgmt
  ON public.opening_balances FOR SELECT TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY ob_insert_accountant
  ON public.opening_balances FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'accountant'
    AND public.is_mfa_satisfied()
    AND approval_status = 'pending'
    AND approved_by IS NULL
    AND approved_at IS NULL
    AND created_by = auth.uid()
  );

CREATE POLICY ob_insert_admin
  ON public.opening_balances FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'system_admin'
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY ob_update_accountant_pending
  ON public.opening_balances FOR UPDATE TO authenticated
  USING (
    public.current_app_role() = 'accountant'
    AND public.is_mfa_satisfied()
    AND approval_status = 'pending'
  )
  WITH CHECK (
    public.current_app_role() = 'accountant'
    AND public.is_mfa_satisfied()
    AND approval_status = 'pending'
    AND approved_by IS NULL
    AND approved_at IS NULL
  );

CREATE POLICY ob_update_admin
  ON public.opening_balances FOR UPDATE TO authenticated
  USING (
    public.current_app_role() = 'system_admin'
    AND public.is_mfa_satisfied()
  )
  WITH CHECK (
    public.current_app_role() = 'system_admin'
    AND public.is_mfa_satisfied()
  );

-- ---------------------------------------------------------------------------
-- 6. public.fx_rates (Zero Access for Operations & Read-Only)
-- ---------------------------------------------------------------------------

CREATE POLICY fx_select_finance_mgmt
  ON public.fx_rates FOR SELECT TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY fx_write_admin_accountant
  ON public.fx_rates FOR ALL TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
  )
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND entered_by = auth.uid()
  );

-- ---------------------------------------------------------------------------
-- 7. Operational Tables: shipments, stages, notes, documents
-- ---------------------------------------------------------------------------

CREATE POLICY shipments_select_all_active_roles
  ON public.shipments FOR SELECT TO authenticated
  USING (public.current_app_role() IS NOT NULL AND public.is_mfa_satisfied());

CREATE POLICY shipments_insert_ops_admin
  ON public.shipments FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
    AND record_status = 'active'
  );

CREATE POLICY shipments_update_ops_admin
  ON public.shipments FOR UPDATE TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
  )
  WITH CHECK (
    (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied())
    OR (
      public.current_app_role() = 'operations_employee'
      AND record_status = 'active'
      AND cancelled_by IS NULL
      AND cancelled_at IS NULL
      AND cancellation_request_id IS NULL
    )
  );

CREATE POLICY sse_select_all_active_roles
  ON public.shipment_stage_events FOR SELECT TO authenticated
  USING (public.current_app_role() IS NOT NULL AND public.is_mfa_satisfied());

CREATE POLICY sse_insert_ops_progression
  ON public.shipment_stage_events FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'operations_employee'
    AND event_kind = 'progression'
    AND created_by = auth.uid()
  );

CREATE POLICY sse_insert_admin
  ON public.shipment_stage_events FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'system_admin'
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY notes_select_all_active_roles
  ON public.shipment_notes FOR SELECT TO authenticated
  USING (public.current_app_role() IS NOT NULL AND public.is_mfa_satisfied());

CREATE POLICY notes_insert_ops_admin
  ON public.shipment_notes FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY notes_update_ops_admin
  ON public.shipment_notes FOR UPDATE TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
  )
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY docs_select_all_active_roles
  ON public.shipment_documents FOR SELECT TO authenticated
  USING (public.current_app_role() IS NOT NULL AND public.is_mfa_satisfied());

CREATE POLICY docs_insert_ops_admin
  ON public.shipment_documents FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
    AND uploaded_by = auth.uid()
  );

-- ---------------------------------------------------------------------------
-- 8. public.expense_categories & public.shipment_expenses
--    (shipment_expenses has REVOKE ALL FROM authenticated and zero TO authenticated RLS policies)
-- ---------------------------------------------------------------------------

CREATE POLICY ec_select_admin_mgmt_acct
  ON public.expense_categories FOR SELECT TO authenticated
  USING (
    public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY ec_select_ops_active_only
  ON public.expense_categories FOR SELECT TO authenticated
  USING (public.current_app_role() = 'operations_employee' AND is_active = true);

CREATE POLICY ec_write_admin
  ON public.expense_categories FOR ALL TO authenticated
  USING (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());

-- ---------------------------------------------------------------------------
-- 9. Core Financial Tables (Zero Access for Operations & Read-Only)
-- ---------------------------------------------------------------------------

-- sales_invoices & sales_invoice_lines
CREATE POLICY si_select_finance_mgmt
  ON public.sales_invoices FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY si_insert_admin_accountant
  ON public.sales_invoices FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY si_update_admin_accountant
  ON public.sales_invoices FOR UPDATE TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY sil_select_finance_mgmt
  ON public.sales_invoice_lines FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY sil_insert_admin_accountant
  ON public.sales_invoice_lines FOR INSERT TO authenticated
  WITH CHECK (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied());

-- purchases
CREATE POLICY pur_select_finance_mgmt
  ON public.purchases FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY pur_insert_admin_accountant
  ON public.purchases FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY pur_update_admin_accountant
  ON public.purchases FOR UPDATE TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied());

-- loans
CREATE POLICY loans_select_finance_mgmt
  ON public.loans FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY loans_insert_admin_accountant
  ON public.loans FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

CREATE POLICY loans_update_admin_accountant
  ON public.loans FOR UPDATE TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied());

-- payments
CREATE POLICY pay_select_finance_mgmt
  ON public.payments FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY pay_insert_admin_accountant
  ON public.payments FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND created_by = auth.uid()
  );

-- payment_allocations
CREATE POLICY pa_select_finance_mgmt
  ON public.payment_allocations FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY pa_insert_admin_accountant
  ON public.payment_allocations FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() IN ('system_admin', 'accountant')
    AND public.is_mfa_satisfied()
    AND allocated_by = auth.uid()
  );

CREATE POLICY pa_update_admin_accountant
  ON public.payment_allocations FOR UPDATE TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied());

-- realized_fx_entries
CREATE POLICY rfx_select_finance_mgmt
  ON public.realized_fx_entries FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

-- financial_change_requests (Accountant prepares pending; Admin sole approver)
CREATE POLICY fcr_select_finance_mgmt
  ON public.financial_change_requests FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY fcr_insert_accountant
  ON public.financial_change_requests FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'accountant'
    AND public.is_mfa_satisfied()
    AND status = 'pending_admin_approval'
    AND impact_reviewed_confirmed = false
    AND requested_by = auth.uid()
  );

CREATE POLICY fcr_insert_admin
  ON public.financial_change_requests FOR INSERT TO authenticated
  WITH CHECK (
    public.current_app_role() = 'system_admin'
    AND public.is_mfa_satisfied()
    AND requested_by = auth.uid()
  );

CREATE POLICY fcr_update_admin
  ON public.financial_change_requests FOR UPDATE TO authenticated
  USING (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied())
  WITH CHECK (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());

-- credit_notes & refunds (Admin execution only after request approval)
CREATE POLICY cn_select_finance_mgmt
  ON public.credit_notes FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY cn_insert_admin
  ON public.credit_notes FOR INSERT TO authenticated
  WITH CHECK (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());

CREATE POLICY ref_select_finance_mgmt
  ON public.refunds FOR SELECT TO authenticated
  USING (public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant') AND public.is_mfa_satisfied());

CREATE POLICY ref_insert_admin
  ON public.refunds FOR INSERT TO authenticated
  WITH CHECK (public.current_app_role() = 'system_admin' AND public.is_mfa_satisfied());
