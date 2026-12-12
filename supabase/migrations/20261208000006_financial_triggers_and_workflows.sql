-- Migration 06: Cross-Table Financial Integrity Triggers, State Machine Enforcement & Realized FX Automation
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 1. Counterparty Profile & Role Verification Helper
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.assert_contact_role_and_profile(
  p_contact_id BIGINT,
  p_required_role TEXT, -- 'client' | 'vendor' | 'financier'
  p_require_profile BOOLEAN DEFAULT true
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_contact public.contacts%ROWTYPE;
  v_cfp public.contact_financial_profiles%ROWTYPE;
  v_has_profile BOOLEAN := false;
BEGIN
  SELECT * INTO v_contact
  FROM public.contacts c
  WHERE c.id = p_contact_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Contact % does not exist.', p_contact_id;
  END IF;

  SELECT * INTO v_cfp
  FROM public.contact_financial_profiles p
  WHERE p.contact_id = p_contact_id;
  v_has_profile := FOUND;

  IF p_require_profile AND NOT v_has_profile THEN
    RAISE EXCEPTION 'Contact % (%) must have a contact_financial_profiles record before financial transactions.',
      v_contact.name, p_contact_id
      USING ERRCODE = '23514';
  END IF;

  IF p_required_role = 'client' AND NOT v_contact.is_client THEN
    RAISE EXCEPTION 'Contact % (%) is not flagged as is_client = true.', v_contact.name, p_contact_id
      USING ERRCODE = '23514';
  ELSIF p_required_role = 'vendor' AND NOT v_contact.is_vendor THEN
    RAISE EXCEPTION 'Contact % (%) is not flagged as is_vendor = true.', v_contact.name, p_contact_id
      USING ERRCODE = '23514';
  ELSIF p_required_role = 'financier' AND (NOT v_has_profile OR NOT v_cfp.is_financier) THEN
    RAISE EXCEPTION 'Contact % (%) is not flagged as is_financier = true in contact_financial_profiles.', v_contact.name, p_contact_id
      USING ERRCODE = '23514';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_contact_role_and_profile(BIGINT, TEXT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assert_contact_role_and_profile(BIGINT, TEXT, BOOLEAN) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Opening Balances Governance, Duplicate-Warning & Audit Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_ob_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role TEXT := public.current_app_role();
  v_is_client BOOLEAN := (public.is_authenticated_request());
  v_dup_exists BOOLEAN := false;
  v_req_role TEXT;
BEGIN
  v_req_role := CASE NEW.balance_type
    WHEN 'customer_receivable' THEN 'client'
    WHEN 'customer_credit' THEN 'client'
    WHEN 'vendor_payable' THEN 'vendor'
    WHEN 'vendor_credit' THEN 'vendor'
    WHEN 'loan_payable' THEN 'financier'
  END;

  PERFORM public.assert_contact_role_and_profile(NEW.contact_id, v_req_role, true);

  IF TG_OP = 'INSERT' THEN
    IF v_is_client THEN
      IF v_role NOT IN ('accountant', 'system_admin') OR NOT public.is_mfa_satisfied() THEN
        RAISE EXCEPTION 'Only AAL2-verified accountant or system_admin may create opening_balances.'
          USING ERRCODE = '42501';
      END IF;
      IF v_role = 'accountant' AND (NEW.approval_status <> 'pending' OR NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL) THEN
        RAISE EXCEPTION 'Accountant opening_balances submissions must start as pending with no approval metadata.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    -- UPDATE
    IF OLD.approval_status IN ('approved', 'rejected') THEN
      RAISE EXCEPTION 'Opening balance % is already % and is strictly immutable.', OLD.opening_ref, OLD.approval_status
        USING ERRCODE = '42501';
    END IF;

    IF NEW.opening_ref IS DISTINCT FROM OLD.opening_ref
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Opening balance immutable header identifiers cannot be changed.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.approval_status IN ('approved', 'rejected') THEN
      IF v_is_client AND (v_role IS DISTINCT FROM 'system_admin' OR NOT public.is_mfa_satisfied()) THEN
        RAISE EXCEPTION 'Only an AAL2-verified system_admin may approve or reject opening_balances.'
          USING ERRCODE = '42501';
      END IF;

      -- Stamp reviewer if running under auth session.
      IF auth.uid() IS NOT NULL THEN
        NEW.approved_by := auth.uid();
      END IF;
      IF NEW.approved_at IS NULL THEN
        NEW.approved_at := now();
      END IF;

      -- Enforce no self-approval when submitted by an accountant.
      IF EXISTS (
        SELECT 1 FROM public.users u
        WHERE u.id = OLD.created_by AND u.role = 'accountant'
      ) AND NEW.approved_by = OLD.created_by THEN
        RAISE EXCEPTION 'Accountant submissions cannot be approved/rejected by the submitter.'
          USING ERRCODE = '42501';
      END IF;
    ELSIF v_is_client AND (v_role NOT IN ('accountant', 'system_admin') OR NOT public.is_mfa_satisfied()) THEN
      RAISE EXCEPTION 'Unauthorized edit of pending opening_balances.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Duplicate-warning confirmation guard while still pending / on insert.
  IF NEW.approval_status = 'pending' THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.opening_balances ob
      WHERE ob.id IS DISTINCT FROM NEW.id
        AND ob.contact_id = NEW.contact_id
        AND ob.balance_type = NEW.balance_type
        AND ob.approval_status IN ('pending', 'approved')
        AND (
          (ob.effective_date = NEW.effective_date AND ob.currency = NEW.currency AND ob.amount_original = NEW.amount_original)
          OR (
            NULLIF(LOWER(BTRIM(ob.reference)), '') IS NOT NULL
            AND NULLIF(LOWER(BTRIM(NEW.reference)), '') IS NOT NULL
            AND LOWER(BTRIM(ob.reference)) = LOWER(BTRIM(NEW.reference))
          )
        )
    ) INTO v_dup_exists;

    IF v_dup_exists AND NOT NEW.duplicate_warning_acknowledged THEN
      RAISE EXCEPTION 'Potential duplicate opening balance detected for contact % (%). Explicit duplicate_warning_acknowledged = true is required.',
        NEW.contact_id, NEW.balance_type
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_ob_before_write
  BEFORE INSERT OR UPDATE ON public.opening_balances
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_ob_before_write();

CREATE OR REPLACE FUNCTION public.tg_ob_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.write_audit_log(
      'opening_balance_created',
      'opening_balances',
      NEW.opening_ref,
      NEW.duplicate_warning_note,
      NULL,
      to_jsonb(NEW),
      jsonb_build_object('duplicate_warning_acknowledged', NEW.duplicate_warning_acknowledged),
      NEW.created_by
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.approval_status <> OLD.approval_status THEN
      PERFORM public.write_audit_log(
        CASE NEW.approval_status WHEN 'approved' THEN 'opening_balance_approved' ELSE 'opening_balance_rejected' END,
        'opening_balances',
        NEW.opening_ref,
        NEW.approval_note,
        to_jsonb(OLD),
        to_jsonb(NEW),
        jsonb_build_object('duplicate_warning_acknowledged', NEW.duplicate_warning_acknowledged),
        NEW.approved_by
      );
    ELSE
      PERFORM public.write_audit_log(
        'opening_balance_updated',
        'opening_balances',
        NEW.opening_ref,
        NEW.duplicate_warning_note,
        to_jsonb(OLD),
        to_jsonb(NEW),
        jsonb_build_object('duplicate_warning_acknowledged', NEW.duplicate_warning_acknowledged)
      );
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_ob_audit
  AFTER INSERT OR UPDATE ON public.opening_balances
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_ob_audit();

-- ---------------------------------------------------------------------------
-- 3. Sales Invoices, Purchases, Shipment Expenses & Loans Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_si_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_shipment_status TEXT;
  v_fcr public.financial_change_requests%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_contact_role_and_profile(NEW.client_id, 'client', true);

    SELECT s.record_status INTO v_shipment_status
    FROM public.shipments s WHERE s.id = NEW.shipment_id;

    IF v_shipment_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Cannot issue sales invoice against non-active shipment %.', NEW.shipment_id
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE on issued invoice
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled sales invoice % is strictly immutable.', OLD.invoice_ref
      USING ERRCODE = '42501';
  END IF;

  IF NEW.invoice_ref IS DISTINCT FROM OLD.invoice_ref
     OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.shipment_id IS DISTINCT FROM OLD.shipment_id
     OR NEW.invoice_date IS DISTINCT FROM OLD.invoice_date
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.subtotal_original IS DISTINCT FROM OLD.subtotal_original
     OR NEW.fx_rate IS DISTINCT FROM OLD.fx_rate
     OR NEW.subtotal_usd IS DISTINCT FROM OLD.subtotal_usd
     OR NEW.amount_original IS DISTINCT FROM OLD.amount_original
     OR NEW.amount_usd IS DISTINCT FROM OLD.amount_usd
     OR NEW.payment_terms_days IS DISTINCT FROM OLD.payment_terms_days
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Monetary and identity fields on issued sales invoice % are strictly immutable.', OLD.invoice_ref
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'cancelled' AND OLD.status = 'issued' THEN
    SELECT * INTO v_fcr
    FROM public.financial_change_requests r
    WHERE r.id = NEW.cancellation_request_id;

    IF NOT FOUND
       OR v_fcr.request_type <> 'invoice_cancellation'
       OR v_fcr.status <> 'approved'
       OR v_fcr.sales_invoice_id <> NEW.id
       OR NEW.cancelled_by IS DISTINCT FROM v_fcr.reviewed_by
       OR NEW.cancelled_at < v_fcr.reviewed_at THEN
      RAISE EXCEPTION 'Sales invoice % cancellation requires an approved invoice_cancellation request matching cancelled_by.', OLD.invoice_ref
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_si_before_write
  BEFORE INSERT OR UPDATE ON public.sales_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_si_before_write();

CREATE OR REPLACE FUNCTION public.tg_si_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.credit_limit_warning_triggered THEN
    PERFORM public.write_audit_log(
      'credit_limit_warning_triggered',
      'sales_invoices',
      NEW.invoice_ref,
      'Customer credit limit exceeded at invoice issuance (warning-only).',
      NULL,
      jsonb_build_object(
        'client_id', NEW.client_id,
        'amount_usd', NEW.amount_usd,
        'credit_limit_at_issue_usd', NEW.credit_limit_at_issue_usd,
        'projected_balance_at_issue_usd', NEW.projected_balance_at_issue_usd
      ),
      NULL,
      NEW.created_by
    );
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'issued' AND NEW.status = 'cancelled' THEN
    PERFORM public.write_audit_log(
      'invoice_cancelled',
      'sales_invoices',
      NEW.invoice_ref,
      NULL,
      to_jsonb(OLD),
      to_jsonb(NEW),
      jsonb_build_object('cancellation_request_id', NEW.cancellation_request_id),
      NEW.cancelled_by
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_si_audit
  AFTER INSERT OR UPDATE ON public.sales_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_si_audit();

CREATE OR REPLACE FUNCTION public.tg_pur_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_shipment_status TEXT;
  v_fcr public.financial_change_requests%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_contact_role_and_profile(NEW.vendor_id, 'vendor', true);

    SELECT s.record_status INTO v_shipment_status
    FROM public.shipments s WHERE s.id = NEW.shipment_id;

    IF v_shipment_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Cannot record purchase against non-active shipment %.', NEW.shipment_id
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cancelled purchase % is strictly immutable.', OLD.purchase_ref
      USING ERRCODE = '42501';
  END IF;

  IF NEW.purchase_ref IS DISTINCT FROM OLD.purchase_ref
     OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
     OR NEW.shipment_id IS DISTINCT FROM OLD.shipment_id
     OR NEW.purchase_date IS DISTINCT FROM OLD.purchase_date
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.amount_original IS DISTINCT FROM OLD.amount_original
     OR NEW.fx_rate IS DISTINCT FROM OLD.fx_rate
     OR NEW.amount_usd IS DISTINCT FROM OLD.amount_usd
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Monetary and identity fields on active purchase % are immutable.', OLD.purchase_ref
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status = 'cancelled' AND OLD.status = 'active' THEN
    SELECT * INTO v_fcr
    FROM public.financial_change_requests r
    WHERE r.id = NEW.cancellation_request_id;

    IF NOT FOUND
       OR v_fcr.request_type <> 'purchase_cancellation'
       OR v_fcr.status <> 'approved'
       OR v_fcr.purchase_id <> NEW.id
       OR NEW.cancelled_by IS DISTINCT FROM v_fcr.reviewed_by
       OR NEW.cancelled_at < v_fcr.reviewed_at THEN
      RAISE EXCEPTION 'Purchase % cancellation requires an approved purchase_cancellation request.', OLD.purchase_ref
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pur_before_write
  BEFORE INSERT OR UPDATE ON public.purchases
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_pur_before_write();

CREATE OR REPLACE FUNCTION public.tg_se_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_shipment_status TEXT;
  v_cat public.expense_categories%ROWTYPE;
  v_fcr public.financial_change_requests%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Allow operational submission when contact is a vendor even before financial profile is created;
    -- financial profile is required upon approval.
    PERFORM public.assert_contact_role_and_profile(NEW.payee_id, 'vendor', false);

    SELECT s.record_status INTO v_shipment_status
    FROM public.shipments s WHERE s.id = NEW.shipment_id;

    IF v_shipment_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Cannot submit expense against non-active shipment %.', NEW.shipment_id
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_cat
    FROM public.expense_categories c
    WHERE c.id = NEW.category_id AND c.is_active = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Expense category % must exist and be active at submission.', NEW.category_id
        USING ERRCODE = '23514';
    END IF;

    NEW.category := v_cat.code;

    IF NEW.approval_status <> 'pending' THEN
      RAISE EXCEPTION 'New shipment_expenses rows must start with approval_status = ''pending''.'
        USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- UPDATE rules
  IF OLD.approval_status IN ('rejected', 'reversed') THEN
    RAISE EXCEPTION 'Shipment expense % in status % is strictly immutable.', OLD.expense_ref, OLD.approval_status
      USING ERRCODE = '42501';
  END IF;

  IF OLD.approval_status = 'approved' THEN
    -- Only 'approved' -> 'reversed' via approved expense_reversal request is permitted.
    IF NEW.approval_status <> 'reversed' THEN
      RAISE EXCEPTION 'Approved shipment expense % cannot be edited directly; submit expense_reversal.', OLD.expense_ref
        USING ERRCODE = '42501';
    END IF;

    IF NEW.payee_id IS DISTINCT FROM OLD.payee_id
       OR NEW.shipment_id IS DISTINCT FROM OLD.shipment_id
       OR NEW.stage IS DISTINCT FROM OLD.stage
       OR NEW.category_id IS DISTINCT FROM OLD.category_id
       OR NEW.category IS DISTINCT FROM OLD.category
       OR NEW.expense_date IS DISTINCT FROM OLD.expense_date
       OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.amount_original IS DISTINCT FROM OLD.amount_original
       OR NEW.fx_rate IS DISTINCT FROM OLD.fx_rate
       OR NEW.amount_usd IS DISTINCT FROM OLD.amount_usd THEN
      RAISE EXCEPTION 'Monetary/identity fields cannot be altered during reversal of %.', OLD.expense_ref
        USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_fcr
    FROM public.financial_change_requests r
    WHERE r.id = NEW.reversal_request_id;

    IF NOT FOUND
       OR v_fcr.request_type <> 'expense_reversal'
       OR v_fcr.status <> 'approved'
       OR v_fcr.shipment_expense_id <> NEW.id
       OR NEW.reversed_by IS DISTINCT FROM v_fcr.reviewed_by
       OR NEW.reversed_at < v_fcr.reviewed_at THEN
      RAISE EXCEPTION 'Expense % reversal requires an approved expense_reversal request.', OLD.expense_ref
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  -- OLD.approval_status IN ('pending', 'escalated')
  IF NEW.approval_status = 'approved' THEN
    SELECT s.record_status INTO v_shipment_status
    FROM public.shipments s WHERE s.id = NEW.shipment_id;

    IF v_shipment_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Cannot approve expense % for non-active shipment.', NEW.expense_ref
        USING ERRCODE = '23514';
    END IF;

    PERFORM public.assert_contact_role_and_profile(NEW.payee_id, 'vendor', true);
  END IF;

  IF OLD.approval_status = 'escalated'
     AND NEW.approval_status IN ('approved', 'rejected')
     AND public.is_authenticated_request()
     AND (public.current_app_role() IS DISTINCT FROM 'system_admin' OR NOT public.is_mfa_satisfied()) THEN
    RAISE EXCEPTION 'Escalated shipment expenses can only be decided by an AAL2-verified system_admin.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_se_before_write
  BEFORE INSERT OR UPDATE ON public.shipment_expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_se_before_write();

CREATE OR REPLACE FUNCTION public.tg_se_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.write_audit_log(
      'shipment_expense_submitted',
      'shipment_expenses',
      NEW.expense_ref,
      NULL,
      NULL,
      jsonb_build_object(
        'shipment_id', NEW.shipment_id,
        'payee_id', NEW.payee_id,
        'stage', NEW.stage,
        'category', NEW.category,
        'currency', NEW.currency,
        'amount_original', NEW.amount_original,
        'fx_rate', NEW.fx_rate,
        'fx_rate_date', NEW.fx_rate_date,
        'amount_usd', NEW.amount_usd
      ),
      NULL,
      NEW.submitted_by
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.fx_rate IS DISTINCT FROM OLD.fx_rate OR NEW.amount_usd IS DISTINCT FROM OLD.amount_usd THEN
      PERFORM public.write_audit_log(
        'shipment_expense_fx_adjusted',
        'shipment_expenses',
        NEW.expense_ref,
        NEW.decision_note,
        jsonb_build_object('fx_rate', OLD.fx_rate, 'fx_rate_date', OLD.fx_rate_date, 'amount_usd', OLD.amount_usd),
        jsonb_build_object('fx_rate', NEW.fx_rate, 'fx_rate_date', NEW.fx_rate_date, 'amount_usd', NEW.amount_usd)
      );
    END IF;

    IF NEW.approval_status IS DISTINCT FROM OLD.approval_status THEN
      PERFORM public.write_audit_log(
        'shipment_expense_' || NEW.approval_status,
        'shipment_expenses',
        NEW.expense_ref,
        NEW.decision_note,
        to_jsonb(OLD),
        to_jsonb(NEW)
      );
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_se_audit
  AFTER INSERT OR UPDATE ON public.shipment_expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_se_audit();

CREATE OR REPLACE FUNCTION public.tg_loans_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_shipment_status TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_contact_role_and_profile(NEW.financier_id, 'financier', true);

    SELECT s.record_status INTO v_shipment_status
    FROM public.shipments s WHERE s.id = NEW.shipment_id;

    IF v_shipment_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'Cannot originate loan against non-active shipment %.', NEW.shipment_id
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.loan_ref IS DISTINCT FROM OLD.loan_ref
     OR NEW.financier_id IS DISTINCT FROM OLD.financier_id
     OR NEW.shipment_id IS DISTINCT FROM OLD.shipment_id
     OR NEW.loan_date IS DISTINCT FROM OLD.loan_date
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.principal_usd IS DISTINCT FROM OLD.principal_usd
     OR NEW.due_date IS DISTINCT FROM OLD.due_date
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Monetary, counterparty, date, and status fields on posted loan % are immutable.', OLD.loan_ref
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_loans_before_write
  BEFORE INSERT OR UPDATE ON public.loans
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_loans_before_write();

-- ---------------------------------------------------------------------------
-- 4. Payments Trigger (Counterparty Flags + Multi-Tranche Loan Disbursement Cap)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_payments_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_req_role TEXT;
  v_loan public.loans%ROWTYPE;
  v_disbursed_so_far NUMERIC(18, 2);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Posted payment % cannot be edited silently; use allocations or refunds.', OLD.payment_ref
      USING ERRCODE = '42501';
  END IF;

  v_req_role := CASE NEW.payment_kind
    WHEN 'client_receipt' THEN 'client'
    WHEN 'customer_refund' THEN 'client'
    WHEN 'vendor_payment' THEN 'vendor'
    WHEN 'vendor_refund' THEN 'vendor'
    WHEN 'loan_disbursement' THEN 'financier'
    WHEN 'loan_repayment' THEN 'financier'
  END;

  PERFORM public.assert_contact_role_and_profile(NEW.party_id, v_req_role, true);

  IF NEW.payment_kind = 'loan_disbursement' THEN
    SELECT * INTO v_loan
    FROM public.loans l
    WHERE l.id = NEW.disbursed_loan_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Disbursed loan % does not exist.', NEW.disbursed_loan_id;
    END IF;

    IF v_loan.status <> 'active' THEN
      RAISE EXCEPTION 'Disbursements are permitted only for active loans (loan % is %).', v_loan.loan_ref, v_loan.status
        USING ERRCODE = '23514';
    END IF;

    IF NEW.party_id <> v_loan.financier_id THEN
      RAISE EXCEPTION 'Loan disbursement party_id (%) must match loan financier_id (%).', NEW.party_id, v_loan.financier_id
        USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(p.amount_usd), 0)
    INTO v_disbursed_so_far
    FROM public.payments p
    WHERE p.payment_kind = 'loan_disbursement'
      AND p.disbursed_loan_id = NEW.disbursed_loan_id;

    IF v_disbursed_so_far + NEW.amount_usd > v_loan.principal_usd THEN
      RAISE EXCEPTION 'Loan disbursement exceeds approved principal_usd (% + % > %) for loan %.',
        v_disbursed_so_far, NEW.amount_usd, v_loan.principal_usd, v_loan.loan_ref
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_payments_before_write
  BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_payments_before_write();

CREATE OR REPLACE FUNCTION public.tg_payments_after_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_loan public.loans%ROWTYPE;
  v_total_disbursed NUMERIC(18, 2);
BEGIN
  IF NEW.payment_kind = 'loan_disbursement' THEN
    SELECT * INTO v_loan FROM public.loans l WHERE l.id = NEW.disbursed_loan_id;
    SELECT COALESCE(SUM(p.amount_usd), 0) INTO v_total_disbursed
    FROM public.payments p
    WHERE p.payment_kind = 'loan_disbursement'
      AND p.disbursed_loan_id = NEW.disbursed_loan_id;

    PERFORM public.write_audit_log(
      'loan_disbursement_recorded',
      'payments',
      NEW.payment_ref,
      NULL,
      NULL,
      jsonb_build_object(
        'payment_ref', NEW.payment_ref,
        'loan_ref', v_loan.loan_ref,
        'disbursed_amount_usd', NEW.amount_usd,
        'cumulative_disbursed_usd', v_total_disbursed,
        'approved_principal_usd', v_loan.principal_usd
      ),
      NULL,
      NEW.created_by
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_payments_after_insert
  AFTER INSERT ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_payments_after_insert();

-- ---------------------------------------------------------------------------
-- 5. Shipment Cancellation Validation & Financial Change Requests Workflow
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_shipments_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fcr public.financial_change_requests%ROWTYPE;
  v_open_invoices INTEGER;
  v_pending_expenses INTEGER;
  v_sunk_cost_count INTEGER;
BEGIN
  IF NEW.ref_code IS DISTINCT FROM OLD.ref_code
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Immutable shipment identity/audit fields cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.record_status = 'cancelled' THEN
    IF NEW.record_status <> 'cancelled'
       OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancellation_request_id IS DISTINCT FROM OLD.cancellation_request_id THEN
      RAISE EXCEPTION 'Cancelled shipment % cannot revert to active or alter cancellation metadata.', OLD.ref_code
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.record_status = 'cancelled' AND OLD.record_status = 'active' THEN
    SELECT * INTO v_fcr
    FROM public.financial_change_requests r
    WHERE r.id = NEW.cancellation_request_id;

    IF NOT FOUND
       OR v_fcr.request_type <> 'shipment_cancellation'
       OR v_fcr.status <> 'approved'
       OR v_fcr.shipment_id <> NEW.id
       OR NOT v_fcr.impact_reviewed_confirmed
       OR NEW.cancelled_by IS DISTINCT FROM v_fcr.reviewed_by
       OR NEW.cancelled_at < v_fcr.reviewed_at THEN
      RAISE EXCEPTION 'Shipment % cancellation requires an approved shipment_cancellation request with confirmed impact review.', OLD.ref_code
        USING ERRCODE = '42501';
    END IF;

    -- Verify zero open issued invoices with remaining balance.
    SELECT COUNT(*) INTO v_open_invoices
    FROM public.sales_invoices si
    WHERE si.shipment_id = NEW.id
      AND si.status = 'issued'
      AND (
        si.amount_original
        - COALESCE((SELECT SUM(cn.amount_original) FROM public.credit_notes cn WHERE cn.sales_invoice_id = si.id), 0)
        - COALESCE((SELECT SUM(pa.settled_obligation_original) FROM public.payment_allocations pa WHERE pa.sales_invoice_id = si.id AND NOT pa.is_reversed), 0)
      ) > 0;

    IF v_open_invoices > 0 THEN
      RAISE EXCEPTION 'Shipment % has % unresolved open issued sales invoice(s); cancel/credit/settle them first.', OLD.ref_code, v_open_invoices
        USING ERRCODE = '23514';
    END IF;

    SELECT COUNT(*) INTO v_pending_expenses
    FROM public.shipment_expenses se
    WHERE se.shipment_id = NEW.id
      AND se.approval_status IN ('pending', 'escalated');

    IF v_pending_expenses > 0 THEN
      RAISE EXCEPTION 'Shipment % has % pending/escalated expense(s); resolve them before shipment cancellation.', OLD.ref_code, v_pending_expenses
        USING ERRCODE = '23514';
    END IF;

    SELECT (
      (SELECT COUNT(*) FROM public.purchases p WHERE p.shipment_id = NEW.id AND p.status = 'active')
      + (SELECT COUNT(*) FROM public.shipment_expenses se WHERE se.shipment_id = NEW.id AND se.approval_status = 'approved')
    ) INTO v_sunk_cost_count;

    IF v_sunk_cost_count > 0 AND NULLIF(BTRIM(v_fcr.sunk_cost_exception_reason), '') IS NULL THEN
      RAISE EXCEPTION 'Shipment % retains % non-recoverable active purchase/expense items; sunk_cost_exception_reason is mandatory.', OLD.ref_code, v_sunk_cost_count
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_shipments_before_update
  BEFORE UPDATE ON public.shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_shipments_before_update();

CREATE OR REPLACE FUNCTION public.tg_fcr_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_role TEXT := public.current_app_role();
  v_is_client BOOLEAN := (public.is_authenticated_request());
  v_inv public.sales_invoices%ROWTYPE;
  v_pur public.purchases%ROWTYPE;
  v_exp public.shipment_expenses%ROWTYPE;
  v_ship public.shipments%ROWTYPE;
  v_src_pay public.payments%ROWTYPE;
  v_src_ob public.opening_balances%ROWTYPE;
  v_src_currency TEXT;
  v_src_fx NUMERIC(18, 6);
  v_src_party BIGINT;
  v_src_unapplied NUMERIC(18, 2);
  v_uncredited NUMERIC(20, 2);
  v_open_invoices INTEGER;
  v_pending_expenses INTEGER;
  v_sunk_cost_count INTEGER;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF v_is_client THEN
      IF v_role NOT IN ('accountant', 'system_admin') OR NOT public.is_mfa_satisfied() THEN
        RAISE EXCEPTION 'Only AAL2-verified accountant or system_admin may create financial_change_requests.'
          USING ERRCODE = '42501';
      END IF;
      IF v_role = 'accountant' AND (NEW.status <> 'pending_admin_approval' OR NEW.impact_reviewed_confirmed) THEN
        RAISE EXCEPTION 'Accountant requests must start pending_admin_approval with impact_reviewed_confirmed = false.'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    -- UPDATE
    IF OLD.status IN ('approved', 'rejected') THEN
      RAISE EXCEPTION 'Financial change request % is already % and cannot be modified.', OLD.request_ref, OLD.status
        USING ERRCODE = '42501';
    END IF;

    IF NEW.status IN ('approved', 'rejected') THEN
      IF v_is_client AND (v_role IS DISTINCT FROM 'system_admin' OR NOT public.is_mfa_satisfied()) THEN
        RAISE EXCEPTION 'Only an AAL2-verified system_admin may approve or reject financial_change_requests.'
          USING ERRCODE = '42501';
      END IF;
      IF auth.uid() IS NOT NULL THEN
        NEW.reviewed_by := auth.uid();
      END IF;
      IF NEW.reviewed_at IS NULL THEN
        NEW.reviewed_at := now();
      END IF;
    ELSIF NEW.request_type = 'shipment_cancellation' THEN
      -- Pending snapshot refresh resets confirmation; only system_admin may confirm impact review.
      IF NEW.impact_reviewed_confirmed AND NOT OLD.impact_reviewed_confirmed THEN
        IF v_is_client AND (v_role IS DISTINCT FROM 'system_admin' OR NOT public.is_mfa_satisfied()) THEN
          RAISE EXCEPTION 'Only system_admin may confirm shipment_cancellation impact review.'
            USING ERRCODE = '42501';
        END IF;
      END IF;
      IF NEW.impact_snapshot_hash IS DISTINCT FROM OLD.impact_snapshot_hash THEN
        NEW.impact_reviewed_confirmed := false;
      END IF;
    ELSE
      RAISE EXCEPTION 'Pending non-shipment requests can only transition to approved or rejected.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Cross-table checks whenever pending_admin_approval (insert) or transitioning to 'approved'
  IF NEW.status IN ('pending_admin_approval', 'approved') THEN
    IF NEW.request_type IN ('invoice_cancellation', 'credit_note') THEN
      SELECT * INTO v_inv FROM public.sales_invoices si WHERE si.id = NEW.sales_invoice_id FOR UPDATE;
      IF NOT FOUND OR v_inv.status <> 'issued' OR v_inv.client_id <> NEW.party_id THEN
        RAISE EXCEPTION 'Target sales_invoice % must be issued and belong to party_id %.', NEW.sales_invoice_id, NEW.party_id
          USING ERRCODE = '23514';
      END IF;
      IF NEW.request_type = 'credit_note' THEN
        IF NEW.currency <> v_inv.currency OR NEW.fx_rate <> v_inv.fx_rate THEN
          RAISE EXCEPTION 'Credit note request currency (%) and fx_rate (%) must match invoice currency (%) and fx_rate (%).',
            NEW.currency, NEW.fx_rate, v_inv.currency, v_inv.fx_rate
            USING ERRCODE = '23514';
        END IF;
        SELECT v_inv.amount_original - COALESCE(SUM(cn.amount_original), 0) INTO v_uncredited
        FROM public.credit_notes cn WHERE cn.sales_invoice_id = v_inv.id;
        IF NEW.amount_original > v_uncredited THEN
          RAISE EXCEPTION 'Credit note amount (%) exceeds remaining uncredited invoice amount (%).', NEW.amount_original, v_uncredited
            USING ERRCODE = '23514';
        END IF;
      END IF;
    ELSIF NEW.request_type IN ('customer_refund', 'vendor_refund') THEN
      IF NEW.source_payment_id IS NOT NULL THEN
        SELECT * INTO v_src_pay FROM public.payments p WHERE p.id = NEW.source_payment_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Refund source payment % not found.', NEW.source_payment_id;
        END IF;
        IF NEW.request_type = 'customer_refund' AND v_src_pay.payment_kind <> 'client_receipt' THEN
          RAISE EXCEPTION 'customer_refund requires a client_receipt payment source.' USING ERRCODE = '23514';
        ELSIF NEW.request_type = 'vendor_refund' AND v_src_pay.payment_kind <> 'vendor_payment' THEN
          RAISE EXCEPTION 'vendor_refund requires a vendor_payment payment source.' USING ERRCODE = '23514';
        END IF;
        v_src_party := v_src_pay.party_id;
        v_src_currency := v_src_pay.currency;
        v_src_fx := v_src_pay.fx_rate;
        SELECT v_src_pay.amount_usd - COALESCE(SUM(pa.amount_usd), 0) INTO v_src_unapplied
        FROM public.payment_allocations pa WHERE pa.payment_id = v_src_pay.id AND NOT pa.is_reversed;
      ELSE
        SELECT * INTO v_src_ob FROM public.opening_balances ob WHERE ob.id = NEW.source_opening_balance_id FOR UPDATE;
        IF NOT FOUND OR v_src_ob.approval_status <> 'approved' THEN
          RAISE EXCEPTION 'Refund source opening balance % must exist and be approved.', NEW.source_opening_balance_id
            USING ERRCODE = '23514';
        END IF;
        IF NEW.request_type = 'customer_refund' AND v_src_ob.balance_type <> 'customer_credit' THEN
          RAISE EXCEPTION 'customer_refund requires a customer_credit opening balance source.' USING ERRCODE = '23514';
        ELSIF NEW.request_type = 'vendor_refund' AND v_src_ob.balance_type <> 'vendor_credit' THEN
          RAISE EXCEPTION 'vendor_refund requires a vendor_credit opening balance source.' USING ERRCODE = '23514';
        END IF;
        v_src_party := v_src_ob.contact_id;
        v_src_currency := v_src_ob.currency;
        v_src_fx := v_src_ob.fx_rate;
        SELECT v_src_ob.amount_usd - COALESCE(SUM(pa.amount_usd), 0) INTO v_src_unapplied
        FROM public.payment_allocations pa WHERE pa.source_opening_balance_id = v_src_ob.id AND NOT pa.is_reversed;
      END IF;

      IF NEW.party_id <> v_src_party THEN
        RAISE EXCEPTION 'Refund party_id (%) must match source party_id (%).', NEW.party_id, v_src_party
          USING ERRCODE = '23514';
      END IF;
      IF NEW.currency <> v_src_currency AND NEW.currency <> 'USD' THEN
        RAISE EXCEPTION 'Non-USD-to-different-non-USD refund (% from %) is unsupported in Phase 1.', NEW.currency, v_src_currency
          USING ERRCODE = '23514';
      END IF;
      IF NEW.currency = v_src_currency AND NEW.fx_rate <> v_src_fx THEN
        RAISE EXCEPTION 'Same-currency refund fx_rate (%) must match source fx_rate (%).', NEW.fx_rate, v_src_fx
          USING ERRCODE = '23514';
      END IF;
      IF NEW.amount_usd > v_src_unapplied THEN
        RAISE EXCEPTION 'Refund amount_usd (%) exceeds source available unapplied_usd (%).', NEW.amount_usd, v_src_unapplied
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.request_type = 'purchase_cancellation' THEN
      SELECT * INTO v_pur FROM public.purchases p WHERE p.id = NEW.purchase_id FOR UPDATE;
      IF NOT FOUND OR v_pur.status <> 'active' OR v_pur.vendor_id <> NEW.party_id OR v_pur.currency <> NEW.currency THEN
        RAISE EXCEPTION 'Purchase cancellation request must target an active purchase with matching vendor and currency.'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.request_type = 'expense_reversal' THEN
      SELECT * INTO v_exp FROM public.shipment_expenses e WHERE e.id = NEW.shipment_expense_id FOR UPDATE;
      IF NOT FOUND OR v_exp.approval_status <> 'approved' OR v_exp.payee_id <> NEW.party_id OR v_exp.currency <> NEW.currency THEN
        RAISE EXCEPTION 'Expense reversal request must target an approved expense with matching payee and currency.'
          USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.request_type = 'shipment_cancellation' THEN
      SELECT * INTO v_ship FROM public.shipments s WHERE s.id = NEW.shipment_id FOR UPDATE;
      IF NOT FOUND OR v_ship.record_status <> 'active' THEN
        RAISE EXCEPTION 'Shipment cancellation request must target an active shipment.'
          USING ERRCODE = '23514';
      END IF;

      IF NEW.status = 'approved' THEN
        SELECT COUNT(*) INTO v_open_invoices
        FROM public.sales_invoices si
        WHERE si.shipment_id = v_ship.id
          AND si.status = 'issued'
          AND (
            si.amount_original
            - COALESCE((SELECT SUM(cn.amount_original) FROM public.credit_notes cn WHERE cn.sales_invoice_id = si.id), 0)
            - COALESCE((SELECT SUM(pa.settled_obligation_original) FROM public.payment_allocations pa WHERE pa.sales_invoice_id = si.id AND NOT pa.is_reversed), 0)
          ) > 0;
        IF v_open_invoices > 0 THEN
          RAISE EXCEPTION 'Cannot approve shipment_cancellation: % unresolved issued invoice(s) remain.', v_open_invoices
            USING ERRCODE = '23514';
        END IF;

        SELECT COUNT(*) INTO v_pending_expenses
        FROM public.shipment_expenses se
        WHERE se.shipment_id = v_ship.id AND se.approval_status IN ('pending', 'escalated');
        IF v_pending_expenses > 0 THEN
          RAISE EXCEPTION 'Cannot approve shipment_cancellation: % pending/escalated expense(s) remain.', v_pending_expenses
            USING ERRCODE = '23514';
        END IF;

        SELECT (
          (SELECT COUNT(*) FROM public.purchases p WHERE p.shipment_id = v_ship.id AND p.status = 'active')
          + (SELECT COUNT(*) FROM public.shipment_expenses se WHERE se.shipment_id = v_ship.id AND se.approval_status = 'approved')
        ) INTO v_sunk_cost_count;
        IF v_sunk_cost_count > 0 AND NULLIF(BTRIM(NEW.sunk_cost_exception_reason), '') IS NULL THEN
          RAISE EXCEPTION 'sunk_cost_exception_reason is required when active purchases/expenses remain as sunk costs.'
            USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_fcr_before_write
  BEFORE INSERT OR UPDATE ON public.financial_change_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_fcr_before_write();

CREATE OR REPLACE FUNCTION public.tg_fcr_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.write_audit_log(
      'financial_change_request_created',
      'financial_change_requests',
      NEW.request_ref,
      NEW.reason,
      NULL,
      to_jsonb(NEW),
      NULL,
      NEW.requested_by
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status IN ('approved', 'rejected') THEN
      PERFORM public.write_audit_log(
        'financial_change_request_' || NEW.status,
        'financial_change_requests',
        NEW.request_ref,
        COALESCE(NEW.review_note, NEW.reason),
        to_jsonb(OLD),
        to_jsonb(NEW),
        NULL,
        NEW.reviewed_by
      );
    ELSIF NEW.impact_snapshot_hash IS DISTINCT FROM OLD.impact_snapshot_hash THEN
      PERFORM public.write_audit_log(
        'shipment_cancellation_impact_refreshed',
        'financial_change_requests',
        NEW.request_ref,
        NULL,
        jsonb_build_object('impact_snapshot_hash', OLD.impact_snapshot_hash, 'impact_reviewed_confirmed', OLD.impact_reviewed_confirmed),
        jsonb_build_object('impact_snapshot_hash', NEW.impact_snapshot_hash, 'impact_reviewed_confirmed', NEW.impact_reviewed_confirmed)
      );
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_fcr_audit
  AFTER INSERT OR UPDATE ON public.financial_change_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_fcr_audit();

-- ---------------------------------------------------------------------------
-- 6. Credit Notes & Refunds Triggers
-- ---------------------------------------------------------------------------

CREATE TRIGGER trg_credit_notes_immutable
  BEFORE UPDATE OR DELETE ON public.credit_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_update_or_delete();

CREATE OR REPLACE FUNCTION public.tg_credit_notes_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fcr public.financial_change_requests%ROWTYPE;
  v_inv public.sales_invoices%ROWTYPE;
  v_sum_orig NUMERIC(20, 2);
  v_sum_usd NUMERIC(18, 2);
BEGIN
  SELECT * INTO v_fcr
  FROM public.financial_change_requests r
  WHERE r.id = NEW.request_id;

  IF NOT FOUND
     OR v_fcr.request_type <> 'credit_note'
     OR v_fcr.status <> 'approved'
     OR v_fcr.sales_invoice_id <> NEW.sales_invoice_id
     OR v_fcr.party_id <> NEW.client_id
     OR v_fcr.currency <> NEW.currency
     OR v_fcr.amount_original <> NEW.amount_original
     OR v_fcr.fx_rate <> NEW.fx_rate
     OR v_fcr.amount_usd <> NEW.amount_usd
     OR NEW.approved_by IS DISTINCT FROM v_fcr.reviewed_by
     OR NEW.approved_at < v_fcr.reviewed_at THEN
    RAISE EXCEPTION 'Credit note % must match an approved credit_note financial_change_requests record.', NEW.credit_note_ref
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_inv
  FROM public.sales_invoices si
  WHERE si.id = NEW.sales_invoice_id
  FOR UPDATE;

  IF NOT FOUND OR v_inv.status <> 'issued' THEN
    RAISE EXCEPTION 'Target sales invoice % must be issued.', NEW.sales_invoice_id
      USING ERRCODE = '23514';
  END IF;

  IF NEW.client_id <> v_inv.client_id OR NEW.currency <> v_inv.currency OR NEW.fx_rate <> v_inv.fx_rate THEN
    RAISE EXCEPTION 'Credit note % client, currency, and fx_rate must match invoice %.', NEW.credit_note_ref, v_inv.invoice_ref
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(SUM(cn.amount_original), 0), COALESCE(SUM(cn.amount_usd), 0)
  INTO v_sum_orig, v_sum_usd
  FROM public.credit_notes cn
  WHERE cn.sales_invoice_id = v_inv.id;

  IF v_sum_orig + NEW.amount_original > v_inv.amount_original
     OR v_sum_usd + NEW.amount_usd > v_inv.amount_usd THEN
    RAISE EXCEPTION 'Cumulative credit notes on invoice % cannot exceed invoice amount.', v_inv.invoice_ref
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_credit_notes_before_insert
  BEFORE INSERT ON public.credit_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_credit_notes_before_insert();

CREATE OR REPLACE FUNCTION public.tg_credit_notes_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.write_audit_log(
    'credit_note_approved',
    'credit_notes',
    NEW.credit_note_ref,
    NEW.reason,
    NULL,
    to_jsonb(NEW),
    jsonb_build_object('request_id', NEW.request_id, 'sales_invoice_id', NEW.sales_invoice_id),
    NEW.approved_by
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_credit_notes_audit
  AFTER INSERT ON public.credit_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_credit_notes_audit();

CREATE TRIGGER trg_refunds_immutable
  BEFORE UPDATE OR DELETE ON public.refunds
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_update_or_delete();

CREATE OR REPLACE FUNCTION public.tg_refunds_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fcr public.financial_change_requests%ROWTYPE;
  v_cash public.payments%ROWTYPE;
  v_src_pay public.payments%ROWTYPE;
  v_src_ob public.opening_balances%ROWTYPE;
  v_src_party BIGINT;
  v_src_currency TEXT;
  v_src_fx NUMERIC(18, 6);
  v_unapplied NUMERIC(18, 2);
BEGIN
  SELECT * INTO v_fcr
  FROM public.financial_change_requests r
  WHERE r.id = NEW.request_id;

  IF NOT FOUND
     OR v_fcr.status <> 'approved'
     OR (NEW.direction = 'out' AND v_fcr.request_type <> 'customer_refund')
     OR (NEW.direction = 'in' AND v_fcr.request_type <> 'vendor_refund')
     OR v_fcr.party_id <> NEW.party_id
     OR v_fcr.source_payment_id IS DISTINCT FROM NEW.source_payment_id
     OR v_fcr.source_opening_balance_id IS DISTINCT FROM NEW.source_opening_balance_id
     OR v_fcr.currency <> NEW.currency
     OR v_fcr.amount_original <> NEW.amount_original
     OR v_fcr.fx_rate <> NEW.fx_rate
     OR v_fcr.amount_usd <> NEW.amount_usd
     OR NEW.approved_by IS DISTINCT FROM v_fcr.reviewed_by
     OR NEW.approved_at < v_fcr.reviewed_at THEN
    RAISE EXCEPTION 'Refund % must match an approved refund financial_change_requests record.', NEW.refund_ref
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_cash FROM public.payments p WHERE p.id = NEW.cash_payment_id;
  IF NOT FOUND
     OR v_cash.party_id <> NEW.party_id
     OR v_cash.direction <> NEW.direction
     OR ((NEW.direction = 'out' AND v_cash.payment_kind <> 'customer_refund')
         OR (NEW.direction = 'in' AND v_cash.payment_kind <> 'vendor_refund'))
     OR v_cash.currency <> NEW.currency
     OR v_cash.amount_original <> NEW.amount_original
     OR v_cash.fx_rate <> NEW.fx_rate
     OR v_cash.amount_usd <> NEW.amount_usd THEN
    RAISE EXCEPTION 'Refund % cash_payment_id must match party, direction, payment_kind, currency, fx_rate, and amounts.', NEW.refund_ref
      USING ERRCODE = '23514';
  END IF;

  IF NEW.source_payment_id IS NOT NULL THEN
    SELECT * INTO v_src_pay FROM public.payments p WHERE p.id = NEW.source_payment_id FOR UPDATE;
    v_src_party := v_src_pay.party_id;
    v_src_currency := v_src_pay.currency;
    v_src_fx := v_src_pay.fx_rate;
    SELECT v_src_pay.amount_usd - COALESCE(SUM(pa.amount_usd), 0) INTO v_unapplied
    FROM public.payment_allocations pa WHERE pa.payment_id = v_src_pay.id AND NOT pa.is_reversed;
  ELSE
    SELECT * INTO v_src_ob FROM public.opening_balances ob WHERE ob.id = NEW.source_opening_balance_id FOR UPDATE;
    v_src_party := v_src_ob.contact_id;
    v_src_currency := v_src_ob.currency;
    v_src_fx := v_src_ob.fx_rate;
    SELECT v_src_ob.amount_usd - COALESCE(SUM(pa.amount_usd), 0) INTO v_unapplied
    FROM public.payment_allocations pa WHERE pa.source_opening_balance_id = v_src_ob.id AND NOT pa.is_reversed;
  END IF;

  IF NEW.party_id <> v_src_party
     OR (NEW.currency <> v_src_currency AND NEW.currency <> 'USD')
     OR (NEW.currency = v_src_currency AND NEW.fx_rate <> v_src_fx)
     OR NEW.amount_usd > v_unapplied THEN
    RAISE EXCEPTION 'Refund % fails source party, currency, fx_rate, or available unapplied_usd (%) cap.', NEW.refund_ref, v_unapplied
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_refunds_before_insert
  BEFORE INSERT ON public.refunds
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_refunds_before_insert();

CREATE OR REPLACE FUNCTION public.tg_refunds_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.write_audit_log(
    'refund_approved',
    'refunds',
    NEW.refund_ref,
    NEW.reason,
    NULL,
    to_jsonb(NEW),
    jsonb_build_object('request_id', NEW.request_id, 'cash_payment_id', NEW.cash_payment_id),
    NEW.approved_by
  );
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_refunds_audit
  AFTER INSERT ON public.refunds
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_refunds_audit();

-- ---------------------------------------------------------------------------
-- 7. Payment Allocations Integrity & Realized FX Mirroring Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_pa_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_src_party BIGINT;
  v_src_currency TEXT;
  v_src_fx NUMERIC(18, 6);
  v_src_kind TEXT; -- 'client_src' | 'vendor_src' | 'loan_src'
  v_src_cap_usd NUMERIC(18, 2);
  v_src_used_usd NUMERIC(18, 2);

  v_tgt_party BIGINT;
  v_tgt_currency TEXT;
  v_tgt_fx NUMERIC(18, 6);
  v_tgt_orig_cap NUMERIC(20, 2);
  v_tgt_usd_cap NUMERIC(18, 2);
  v_tgt_used_orig NUMERIC(20, 2);
  v_tgt_used_usd NUMERIC(18, 2);

  v_pay public.payments%ROWTYPE;
  v_ob_src public.opening_balances%ROWTYPE;
  v_si public.sales_invoices%ROWTYPE;
  v_pur public.purchases%ROWTYPE;
  v_se public.shipment_expenses%ROWTYPE;
  v_loan public.loans%ROWTYPE;
  v_ob_tgt public.opening_balances%ROWTYPE;
  v_ref public.refunds%ROWTYPE;
BEGIN
  IF NEW.is_reversed THEN
    RAISE EXCEPTION 'New payment_allocations row cannot be inserted already reversed.'
      USING ERRCODE = '23514';
  END IF;

  -- Lock & inspect source
  IF NEW.payment_id IS NOT NULL THEN
    SELECT * INTO v_pay FROM public.payments p WHERE p.id = NEW.payment_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Source payment % not found.', NEW.payment_id;
    END IF;
    v_src_party := v_pay.party_id;
    v_src_currency := v_pay.currency;
    v_src_fx := v_pay.fx_rate;
    v_src_cap_usd := v_pay.amount_usd;
    IF v_pay.payment_kind = 'client_receipt' THEN
      v_src_kind := 'client_src';
    ELSIF v_pay.payment_kind = 'vendor_payment' THEN
      v_src_kind := 'vendor_src';
    ELSIF v_pay.payment_kind = 'loan_repayment' THEN
      v_src_kind := 'loan_src';
    ELSE
      RAISE EXCEPTION 'Payment kind % (%) cannot be an allocation source.', v_pay.payment_kind, v_pay.payment_ref
        USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(pa.amount_usd), 0) INTO v_src_used_usd
    FROM public.payment_allocations pa
    WHERE pa.payment_id = v_pay.id AND NOT pa.is_reversed;
  ELSE
    SELECT * INTO v_ob_src FROM public.opening_balances ob WHERE ob.id = NEW.source_opening_balance_id FOR UPDATE;
    IF NOT FOUND OR v_ob_src.approval_status <> 'approved' THEN
      RAISE EXCEPTION 'Source opening balance % must exist and be approved.', NEW.source_opening_balance_id
        USING ERRCODE = '23514';
    END IF;
    v_src_party := v_ob_src.contact_id;
    v_src_currency := v_ob_src.currency;
    v_src_fx := v_ob_src.fx_rate;
    v_src_cap_usd := v_ob_src.amount_usd;
    IF v_ob_src.balance_type = 'customer_credit' THEN
      v_src_kind := 'client_src';
    ELSIF v_ob_src.balance_type = 'vendor_credit' THEN
      v_src_kind := 'vendor_src';
    ELSE
      RAISE EXCEPTION 'Opening balance type % cannot be an allocation source.', v_ob_src.balance_type
        USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(pa.amount_usd), 0) INTO v_src_used_usd
    FROM public.payment_allocations pa
    WHERE pa.source_opening_balance_id = v_ob_src.id AND NOT pa.is_reversed;
  END IF;

  IF v_src_used_usd + NEW.amount_usd > v_src_cap_usd THEN
    RAISE EXCEPTION 'Allocation amount_usd (%) exceeds remaining source unapplied_usd (%).',
      NEW.amount_usd, (v_src_cap_usd - v_src_used_usd)
      USING ERRCODE = '23514';
  END IF;

  -- Lock & inspect target + source/target compatibility
  IF NEW.sales_invoice_id IS NOT NULL THEN
    IF v_src_kind <> 'client_src' THEN
      RAISE EXCEPTION 'Only client_receipt or customer_credit sources may allocate to sales_invoices.' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO v_si FROM public.sales_invoices si WHERE si.id = NEW.sales_invoice_id FOR UPDATE;
    IF NOT FOUND OR v_si.status <> 'issued' THEN
      RAISE EXCEPTION 'Target sales_invoice % must exist with status = ''issued''.', NEW.sales_invoice_id USING ERRCODE = '23514';
    END IF;
    v_tgt_party := v_si.client_id;
    v_tgt_currency := v_si.currency;
    v_tgt_fx := v_si.fx_rate;
    v_tgt_orig_cap := v_si.amount_original - COALESCE((SELECT SUM(cn.amount_original) FROM public.credit_notes cn WHERE cn.sales_invoice_id = v_si.id), 0);
    v_tgt_usd_cap := v_si.amount_usd - COALESCE((SELECT SUM(cn.amount_usd) FROM public.credit_notes cn WHERE cn.sales_invoice_id = v_si.id), 0);
    SELECT COALESCE(SUM(pa.settled_obligation_original), 0), COALESCE(SUM(pa.settled_obligation_usd), 0)
    INTO v_tgt_used_orig, v_tgt_used_usd
    FROM public.payment_allocations pa WHERE pa.sales_invoice_id = v_si.id AND NOT pa.is_reversed;

  ELSIF NEW.purchase_id IS NOT NULL THEN
    IF v_src_kind <> 'vendor_src' THEN
      RAISE EXCEPTION 'Only vendor_payment or vendor_credit sources may allocate to purchases.' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO v_pur FROM public.purchases p WHERE p.id = NEW.purchase_id FOR UPDATE;
    IF NOT FOUND OR v_pur.status <> 'active' THEN
      RAISE EXCEPTION 'Target purchase % must exist with status = ''active''.', NEW.purchase_id USING ERRCODE = '23514';
    END IF;
    v_tgt_party := v_pur.vendor_id;
    v_tgt_currency := v_pur.currency;
    v_tgt_fx := v_pur.fx_rate;
    v_tgt_orig_cap := v_pur.amount_original;
    v_tgt_usd_cap := v_pur.amount_usd;
    SELECT COALESCE(SUM(pa.settled_obligation_original), 0), COALESCE(SUM(pa.settled_obligation_usd), 0)
    INTO v_tgt_used_orig, v_tgt_used_usd
    FROM public.payment_allocations pa WHERE pa.purchase_id = v_pur.id AND NOT pa.is_reversed;

  ELSIF NEW.shipment_expense_id IS NOT NULL THEN
    IF v_src_kind <> 'vendor_src' THEN
      RAISE EXCEPTION 'Only vendor_payment or vendor_credit sources may allocate to shipment_expenses.' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO v_se FROM public.shipment_expenses se WHERE se.id = NEW.shipment_expense_id FOR UPDATE;
    IF NOT FOUND OR v_se.approval_status <> 'approved' THEN
      RAISE EXCEPTION 'Target shipment_expense % must be approved before allocation.', NEW.shipment_expense_id USING ERRCODE = '23514';
    END IF;
    v_tgt_party := v_se.payee_id;
    v_tgt_currency := v_se.currency;
    v_tgt_fx := v_se.fx_rate;
    v_tgt_orig_cap := v_se.amount_original;
    v_tgt_usd_cap := v_se.amount_usd;
    SELECT COALESCE(SUM(pa.settled_obligation_original), 0), COALESCE(SUM(pa.settled_obligation_usd), 0)
    INTO v_tgt_used_orig, v_tgt_used_usd
    FROM public.payment_allocations pa WHERE pa.shipment_expense_id = v_se.id AND NOT pa.is_reversed;

  ELSIF NEW.loan_id IS NOT NULL THEN
    IF v_src_kind <> 'loan_src' THEN
      RAISE EXCEPTION 'Only loan_repayment payments may allocate to loans.' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO v_loan FROM public.loans l WHERE l.id = NEW.loan_id FOR UPDATE;
    IF NOT FOUND OR v_loan.status <> 'active' THEN
      RAISE EXCEPTION 'Target loan % must exist with status = ''active''.', NEW.loan_id USING ERRCODE = '23514';
    END IF;
    v_tgt_party := v_loan.financier_id;
    v_tgt_currency := 'USD';
    v_tgt_fx := 1;
    SELECT COALESCE(SUM(p.amount_usd), 0) INTO v_tgt_usd_cap
    FROM public.payments p WHERE p.payment_kind = 'loan_disbursement' AND p.disbursed_loan_id = v_loan.id;
    v_tgt_orig_cap := v_tgt_usd_cap;
    SELECT COALESCE(SUM(pa.settled_obligation_original), 0), COALESCE(SUM(pa.settled_obligation_usd), 0)
    INTO v_tgt_used_orig, v_tgt_used_usd
    FROM public.payment_allocations pa WHERE pa.loan_id = v_loan.id AND NOT pa.is_reversed;

  ELSIF NEW.target_opening_balance_id IS NOT NULL THEN
    SELECT * INTO v_ob_tgt FROM public.opening_balances ob WHERE ob.id = NEW.target_opening_balance_id FOR UPDATE;
    IF NOT FOUND OR v_ob_tgt.approval_status <> 'approved' THEN
      RAISE EXCEPTION 'Target opening balance % must be approved.', NEW.target_opening_balance_id USING ERRCODE = '23514';
    END IF;
    IF (v_ob_tgt.balance_type = 'customer_receivable' AND v_src_kind <> 'client_src')
       OR (v_ob_tgt.balance_type = 'vendor_payable' AND v_src_kind <> 'vendor_src')
       OR (v_ob_tgt.balance_type = 'loan_payable' AND v_src_kind <> 'loan_src')
       OR v_ob_tgt.balance_type IN ('customer_credit', 'vendor_credit') THEN
      RAISE EXCEPTION 'Incompatible allocation source (%) for target opening_balance % (%).',
        v_src_kind, v_ob_tgt.opening_ref, v_ob_tgt.balance_type
        USING ERRCODE = '23514';
    END IF;
    v_tgt_party := v_ob_tgt.contact_id;
    v_tgt_currency := v_ob_tgt.currency;
    v_tgt_fx := v_ob_tgt.fx_rate;
    v_tgt_orig_cap := v_ob_tgt.amount_original;
    v_tgt_usd_cap := v_ob_tgt.amount_usd;
    SELECT COALESCE(SUM(pa.settled_obligation_original), 0), COALESCE(SUM(pa.settled_obligation_usd), 0)
    INTO v_tgt_used_orig, v_tgt_used_usd
    FROM public.payment_allocations pa WHERE pa.target_opening_balance_id = v_ob_tgt.id AND NOT pa.is_reversed;

  ELSE
    -- refund_id IS NOT NULL
    SELECT * INTO v_ref FROM public.refunds r WHERE r.id = NEW.refund_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target refund % not found.', NEW.refund_id;
    END IF;
    IF (v_ref.direction = 'out' AND v_src_kind <> 'client_src')
       OR (v_ref.direction = 'in' AND v_src_kind <> 'vendor_src') THEN
      RAISE EXCEPTION 'Incompatible source for refund %.', v_ref.refund_ref USING ERRCODE = '23514';
    END IF;
    IF NEW.payment_id IS DISTINCT FROM v_ref.source_payment_id
       OR NEW.source_opening_balance_id IS DISTINCT FROM v_ref.source_opening_balance_id
       OR NEW.amount_usd <> v_ref.amount_usd THEN
      RAISE EXCEPTION 'Refund consumption allocation must match refund source and amount_usd.' USING ERRCODE = '23514';
    END IF;
    IF v_src_party <> v_ref.party_id THEN
      RAISE EXCEPTION 'Refund counterparty mismatch.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- Counterparty equality
  IF v_src_party <> v_tgt_party THEN
    RAISE EXCEPTION 'Allocation counterparty mismatch: source party % <> target party %.', v_src_party, v_tgt_party
      USING ERRCODE = '23514';
  END IF;

  -- Currency pairing & settlement FX checks
  IF v_src_currency <> 'USD' AND v_tgt_currency <> 'USD' AND v_src_currency <> v_tgt_currency THEN
    RAISE EXCEPTION 'Cross-currency allocation between % and % is blocked in Phase 1.', v_src_currency, v_tgt_currency
      USING ERRCODE = '23514';
  END IF;

  IF v_tgt_currency = 'USD' THEN
    IF NEW.settled_obligation_original <> NEW.amount_usd OR NEW.settled_obligation_usd <> NEW.amount_usd THEN
      RAISE EXCEPTION 'USD obligation settlement requires settled_obligation_original = settled_obligation_usd = amount_usd.'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.settlement_fx_rate IS NULL THEN
      RAISE EXCEPTION 'Non-USD obligation (%) requires settlement_fx_rate.', v_tgt_currency USING ERRCODE = '23514';
    END IF;
    IF v_src_currency = v_tgt_currency AND NEW.settlement_fx_rate <> v_src_fx THEN
      RAISE EXCEPTION 'Same-currency non-USD settlement requires settlement_fx_rate (%) = source fx_rate (%).',
        NEW.settlement_fx_rate, v_src_fx USING ERRCODE = '23514';
    END IF;
    IF ABS(NEW.amount_usd - ROUND(NEW.settled_obligation_original / NEW.settlement_fx_rate, 2)) > 0.01 THEN
      RAISE EXCEPTION 'Settlement amount_usd (%) must reconcile with settled_obligation_original (%) at settlement_fx_rate (%).',
        NEW.amount_usd, NEW.settled_obligation_original, NEW.settlement_fx_rate USING ERRCODE = '23514';
    END IF;
    IF v_tgt_used_orig + NEW.settled_obligation_original = v_tgt_orig_cap THEN
      -- Final settlement clears remaining booked USD balance down to exact $0.00
      IF NEW.settled_obligation_usd <> (v_tgt_usd_cap - v_tgt_used_usd) THEN
        RAISE EXCEPTION 'Final non-USD settlement must set settled_obligation_usd (%) to exact remaining booked USD (%).',
          NEW.settled_obligation_usd, (v_tgt_usd_cap - v_tgt_used_usd) USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.settled_obligation_usd <> ROUND(NEW.settled_obligation_original / v_tgt_fx, 2) THEN
      RAISE EXCEPTION 'Partial non-USD settlement settled_obligation_usd (%) must equal ROUND(settled_obligation_original / obligation.fx_rate, 2) (%).',
        NEW.settled_obligation_usd, ROUND(NEW.settled_obligation_original / v_tgt_fx, 2) USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Target balance cap checks (prevents over-settling obligations or repaying undisbursed loans)
  IF v_tgt_used_orig + NEW.settled_obligation_original > v_tgt_orig_cap
     OR v_tgt_used_usd + NEW.settled_obligation_usd > v_tgt_usd_cap THEN
    RAISE EXCEPTION 'Allocation exceeds remaining target obligation balance (orig: % / %, usd: % / %).',
      v_tgt_used_orig + NEW.settled_obligation_original, v_tgt_orig_cap,
      v_tgt_used_usd + NEW.settled_obligation_usd, v_tgt_usd_cap
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pa_before_insert
  BEFORE INSERT ON public.payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_pa_before_insert();

CREATE OR REPLACE FUNCTION public.tg_pa_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.is_reversed THEN
    RAISE EXCEPTION 'Reversed payment allocation % is immutable.', OLD.id USING ERRCODE = '42501';
  END IF;

  IF NOT NEW.is_reversed
     OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.source_opening_balance_id IS DISTINCT FROM OLD.source_opening_balance_id
     OR NEW.sales_invoice_id IS DISTINCT FROM OLD.sales_invoice_id
     OR NEW.purchase_id IS DISTINCT FROM OLD.purchase_id
     OR NEW.shipment_expense_id IS DISTINCT FROM OLD.shipment_expense_id
     OR NEW.loan_id IS DISTINCT FROM OLD.loan_id
     OR NEW.target_opening_balance_id IS DISTINCT FROM OLD.target_opening_balance_id
     OR NEW.refund_id IS DISTINCT FROM OLD.refund_id
     OR NEW.amount_usd IS DISTINCT FROM OLD.amount_usd
     OR NEW.settlement_fx_rate IS DISTINCT FROM OLD.settlement_fx_rate
     OR NEW.settled_obligation_original IS DISTINCT FROM OLD.settled_obligation_original
     OR NEW.settled_obligation_usd IS DISTINCT FROM OLD.settled_obligation_usd
     OR NEW.allocation_type IS DISTINCT FROM OLD.allocation_type THEN
    RAISE EXCEPTION 'Payment allocation amounts, sources, and targets are immutable; only is_reversed false -> true is permitted.'
      USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    NEW.reversed_by := auth.uid();
  END IF;
  IF NEW.reversed_at IS NULL THEN
    NEW.reversed_at := now();
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pa_before_update
  BEFORE UPDATE ON public.payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_pa_before_update();

CREATE OR REPLACE FUNCTION public.tg_pa_after_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_src_type TEXT;
  v_src_id BIGINT;
  v_party_id BIGINT;
  v_currency TEXT;
  v_orig_fx NUMERIC(18, 6);
  v_realized_date DATE;
  v_gain_loss NUMERIC(18, 2);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.allocation_type = 'manual_override' THEN
      PERFORM public.write_audit_log(
        'allocation_override',
        'payment_allocations',
        NEW.id::TEXT,
        NEW.override_reason,
        NULL,
        to_jsonb(NEW),
        NULL,
        NEW.allocated_by
      );
    END IF;

    -- Generate realized_fx_entries when non-USD obligation settles at differing FX rate.
    IF NEW.refund_id IS NULL AND NEW.loan_id IS NULL THEN
      IF NEW.sales_invoice_id IS NOT NULL THEN
        SELECT 'sales_invoice', si.id, si.client_id, si.currency, si.fx_rate
        INTO v_src_type, v_src_id, v_party_id, v_currency, v_orig_fx
        FROM public.sales_invoices si WHERE si.id = NEW.sales_invoice_id;
      ELSIF NEW.purchase_id IS NOT NULL THEN
        SELECT 'purchase', p.id, p.vendor_id, p.currency, p.fx_rate
        INTO v_src_type, v_src_id, v_party_id, v_currency, v_orig_fx
        FROM public.purchases p WHERE p.id = NEW.purchase_id;
      ELSIF NEW.shipment_expense_id IS NOT NULL THEN
        SELECT 'shipment_expense', se.id, se.payee_id, se.currency, se.fx_rate
        INTO v_src_type, v_src_id, v_party_id, v_currency, v_orig_fx
        FROM public.shipment_expenses se WHERE se.id = NEW.shipment_expense_id;
      ELSIF NEW.target_opening_balance_id IS NOT NULL THEN
        SELECT 'opening_balance', ob.id, ob.contact_id, ob.currency, ob.fx_rate
        INTO v_src_type, v_src_id, v_party_id, v_currency, v_orig_fx
        FROM public.opening_balances ob WHERE ob.id = NEW.target_opening_balance_id;
      END IF;

      IF v_currency IN ('TRY', 'EUR', 'SYP')
         AND NEW.settlement_fx_rate IS NOT NULL
         AND NEW.settlement_fx_rate <> v_orig_fx THEN
        IF NEW.payment_id IS NOT NULL THEN
          SELECT p.payment_date INTO v_realized_date FROM public.payments p WHERE p.id = NEW.payment_id;
        ELSE
          v_realized_date := CURRENT_DATE;
        END IF;

        IF v_src_type = 'sales_invoice'
           OR (v_src_type = 'opening_balance' AND EXISTS (
             SELECT 1 FROM public.opening_balances ob WHERE ob.id = v_src_id AND ob.balance_type = 'customer_receivable'
           )) THEN
          v_gain_loss := NEW.amount_usd - NEW.settled_obligation_usd;
        ELSE
          v_gain_loss := NEW.settled_obligation_usd - NEW.amount_usd;
        END IF;

        IF v_gain_loss <> 0 THEN
          INSERT INTO public.realized_fx_entries (
            party_id,
            payment_allocation_id,
            source_type,
            source_id,
            currency,
            settled_amount_original,
            original_fx_rate,
            settlement_fx_rate,
            gain_loss_usd,
            realized_date
          )
          VALUES (
            v_party_id,
            NEW.id,
            v_src_type,
            v_src_id,
            v_currency,
            NEW.settled_obligation_original,
            v_orig_fx,
            NEW.settlement_fx_rate,
            v_gain_loss,
            v_realized_date
          );
        END IF;
      END IF;
    END IF;

  ELSIF TG_OP = 'UPDATE' AND NOT OLD.is_reversed AND NEW.is_reversed THEN
    UPDATE public.realized_fx_entries
    SET is_reversed = true
    WHERE payment_allocation_id = NEW.id
      AND NOT is_reversed;

    PERFORM public.write_audit_log(
      'allocation_reversed',
      'payment_allocations',
      NEW.id::TEXT,
      NEW.reversal_reason,
      jsonb_build_object('is_reversed', OLD.is_reversed),
      jsonb_build_object('is_reversed', NEW.is_reversed, 'reversed_at', NEW.reversed_at),
      NULL,
      NEW.reversed_by
    );
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_pa_after_write
  AFTER INSERT OR UPDATE ON public.payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_pa_after_write();

-- Guard realized_fx_entries against direct manual edits; only allow is_reversed false -> true mirroring parent allocation.
CREATE OR REPLACE FUNCTION public.tg_rfx_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.is_reversed
     OR NOT NEW.is_reversed
     OR NEW.party_id IS DISTINCT FROM OLD.party_id
     OR NEW.payment_allocation_id IS DISTINCT FROM OLD.payment_allocation_id
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_id IS DISTINCT FROM OLD.source_id
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.settled_amount_original IS DISTINCT FROM OLD.settled_amount_original
     OR NEW.original_fx_rate IS DISTINCT FROM OLD.original_fx_rate
     OR NEW.settlement_fx_rate IS DISTINCT FROM OLD.settlement_fx_rate
     OR NEW.gain_loss_usd IS DISTINCT FROM OLD.gain_loss_usd
     OR NEW.realized_date IS DISTINCT FROM OLD.realized_date THEN
    RAISE EXCEPTION 'realized_fx_entries can only mirror parent allocation reversal (is_reversed false -> true).'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_rfx_before_update
  BEFORE UPDATE ON public.realized_fx_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_rfx_before_update();

-- ---------------------------------------------------------------------------
-- 8. Hardened Security Functions for shipment_expenses (Database-Level FX Isolation)
-- ---------------------------------------------------------------------------

-- Allows operations_employee (plus AAL2 accountant/system_admin) to submit pending
-- shipment expenses WITHOUT passing, reading, or receiving fx_rate / fx_rate_date / amount_usd.
CREATE OR REPLACE FUNCTION public.submit_pending_shipment_expense(
  p_expense_ref TEXT,
  p_payee_id BIGINT,
  p_shipment_id BIGINT,
  p_stage TEXT,
  p_category_id BIGINT,
  p_expense_date DATE,
  p_currency TEXT,
  p_amount_original NUMERIC(20, 2),
  p_receipt_storage_path TEXT DEFAULT NULL
)
RETURNS TABLE (
  id BIGINT,
  expense_ref TEXT,
  payee_id BIGINT,
  shipment_id BIGINT,
  stage TEXT,
  category_id BIGINT,
  category TEXT,
  expense_date DATE,
  currency TEXT,
  amount_original NUMERIC(20, 2),
  approval_status TEXT,
  submitted_by UUID,
  submitted_at TIMESTAMPTZ,
  receipt_storage_path TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_role TEXT := public.current_app_role();
  v_fx_rate NUMERIC(18, 6);
  v_fx_rate_date DATE;
  v_amount_usd NUMERIC(18, 2);
  v_cat_code TEXT;
  v_row public.shipment_expenses%ROWTYPE;
BEGIN
  IF v_caller_role NOT IN ('operations_employee', 'accountant', 'system_admin')
     OR NOT public.is_mfa_satisfied()
     OR v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized to submit shipment expenses.'
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_role = 'operations_employee'
     AND p_receipt_storage_path IS NOT NULL
     AND p_receipt_storage_path NOT LIKE (v_caller_id::TEXT || '/%') THEN
    RAISE EXCEPTION 'Receipt storage path must reside inside the submitting user folder.'
      USING ERRCODE = '42501';
  END IF;

  SELECT c.code INTO v_cat_code
  FROM public.expense_categories c
  WHERE c.id = p_category_id AND c.is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active expense category % not found.', p_category_id
      USING ERRCODE = '23514';
  END IF;

  IF p_currency = 'USD' THEN
    v_fx_rate := 1.000000;
    v_fx_rate_date := NULL;
    v_amount_usd := p_amount_original;
  ELSE
    SELECT f.units_per_usd, f.rate_date
    INTO v_fx_rate, v_fx_rate_date
    FROM public.fx_rates f
    WHERE f.currency = p_currency
      AND f.rate_date <= p_expense_date
    ORDER BY f.rate_date DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'No official FX rate available for % on or before %.', p_currency, p_expense_date
        USING ERRCODE = '23514';
    END IF;

    v_amount_usd := ROUND(p_amount_original / v_fx_rate, 2);
  END IF;

  INSERT INTO public.shipment_expenses (
    expense_ref,
    payee_id,
    shipment_id,
    stage,
    category_id,
    category,
    expense_date,
    currency,
    amount_original,
    fx_rate,
    fx_rate_date,
    amount_usd,
    approval_status,
    submitted_by,
    receipt_storage_path
  )
  VALUES (
    p_expense_ref,
    p_payee_id,
    p_shipment_id,
    p_stage,
    p_category_id,
    v_cat_code,
    p_expense_date,
    p_currency,
    p_amount_original,
    v_fx_rate,
    v_fx_rate_date,
    v_amount_usd,
    'pending',
    v_caller_id,
    p_receipt_storage_path
  )
  RETURNING * INTO v_row;

  RETURN QUERY
  SELECT
    v_row.id,
    v_row.expense_ref,
    v_row.payee_id,
    v_row.shipment_id,
    v_row.stage,
    v_row.category_id,
    v_row.category,
    v_row.expense_date,
    v_row.currency,
    v_row.amount_original,
    v_row.approval_status,
    v_row.submitted_by,
    v_row.submitted_at,
    v_row.receipt_storage_path;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_pending_shipment_expense(TEXT, BIGINT, BIGINT, TEXT, BIGINT, DATE, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_pending_shipment_expense(TEXT, BIGINT, BIGINT, TEXT, BIGINT, DATE, TEXT, NUMERIC, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.adjust_pending_expense_fx(
  p_expense_id BIGINT,
  p_fx_rate NUMERIC(18, 6),
  p_fx_rate_date DATE DEFAULT NULL,
  p_decision_note TEXT DEFAULT NULL
)
RETURNS public.shipment_expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT := public.current_app_role();
  v_row public.shipment_expenses%ROWTYPE;
BEGIN
  IF v_caller_role NOT IN ('accountant', 'system_admin')
     OR NOT public.is_mfa_satisfied() THEN
    RAISE EXCEPTION 'Only AAL2-verified accountant or system_admin may adjust pending expense FX rates.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.shipment_expenses se WHERE se.id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment expense % not found.', p_expense_id;
  END IF;

  IF v_row.approval_status NOT IN ('pending', 'escalated') THEN
    RAISE EXCEPTION 'Cannot adjust FX once shipment expense % is %.', v_row.expense_ref, v_row.approval_status
      USING ERRCODE = '42501';
  END IF;

  IF v_row.currency = 'USD' THEN
    RAISE EXCEPTION 'Cannot adjust FX rate on a USD-denominated expense (%).', v_row.expense_ref
      USING ERRCODE = '23514';
  END IF;

  IF p_fx_rate IS NULL OR p_fx_rate <= 0 THEN
    RAISE EXCEPTION 'FX rate must be positive (> 0).'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.shipment_expenses
  SET
    fx_rate = p_fx_rate,
    fx_rate_date = p_fx_rate_date,
    amount_usd = ROUND(amount_original / p_fx_rate, 2),
    decision_note = COALESCE(p_decision_note, decision_note)
  WHERE id = p_expense_id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_pending_expense_fx(BIGINT, NUMERIC, DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_pending_expense_fx(BIGINT, NUMERIC, DATE, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.review_shipment_expense(
  p_expense_id BIGINT,
  p_decision TEXT, -- 'approved' | 'rejected' | 'escalated'
  p_decision_note TEXT DEFAULT NULL
)
RETURNS public.shipment_expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_role TEXT := public.current_app_role();
  v_row public.shipment_expenses%ROWTYPE;
BEGIN
  IF v_caller_role NOT IN ('accountant', 'system_admin')
     OR NOT public.is_mfa_satisfied()
     OR v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Only AAL2-verified accountant or system_admin may review shipment expenses.'
      USING ERRCODE = '42501';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected', 'escalated') THEN
    RAISE EXCEPTION 'Invalid review decision: %.', p_decision USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_row FROM public.shipment_expenses se WHERE se.id = p_expense_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment expense % not found.', p_expense_id;
  END IF;

  IF v_row.approval_status NOT IN ('pending', 'escalated') THEN
    RAISE EXCEPTION 'Shipment expense % is already % and cannot be re-decided.', v_row.expense_ref, v_row.approval_status
      USING ERRCODE = '42501';
  END IF;

  IF p_decision = 'escalated' THEN
    IF v_row.approval_status <> 'pending' THEN
      RAISE EXCEPTION 'Only pending expenses can be escalated.' USING ERRCODE = '23514';
    END IF;
    UPDATE public.shipment_expenses
    SET
      approval_status = 'escalated',
      escalated_by = v_caller_id,
      escalated_at = now(),
      decision_note = COALESCE(p_decision_note, decision_note)
    WHERE id = p_expense_id
    RETURNING * INTO v_row;
  ELSE
    IF v_row.approval_status = 'escalated' AND v_caller_role <> 'system_admin' THEN
      RAISE EXCEPTION 'Only AAL2-verified system_admin may decide escalated shipment expenses.'
        USING ERRCODE = '42501';
    END IF;

    UPDATE public.shipment_expenses
    SET
      approval_status = p_decision,
      reviewed_by = v_caller_id,
      reviewed_at = now(),
      decision_note = COALESCE(p_decision_note, decision_note)
    WHERE id = p_expense_id
    RETURNING * INTO v_row;
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.review_shipment_expense(BIGINT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_shipment_expense(BIGINT, TEXT, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reverse_approved_shipment_expense(
  p_expense_id BIGINT,
  p_reversal_request_id BIGINT
)
RETURNS public.shipment_expenses
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_role TEXT := public.current_app_role();
  v_row public.shipment_expenses%ROWTYPE;
BEGIN
  IF v_caller_role IS DISTINCT FROM 'system_admin'
     OR NOT public.is_mfa_satisfied()
     OR v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Only AAL2-verified system_admin may execute approved expense reversals.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.shipment_expenses
  SET
    approval_status = 'reversed',
    reversed_by = v_caller_id,
    reversed_at = now(),
    reversal_request_id = p_reversal_request_id
  WHERE id = p_expense_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shipment expense % not found.', p_expense_id;
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_approved_shipment_expense(BIGINT, BIGINT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_approved_shipment_expense(BIGINT, BIGINT) TO authenticated, service_role;
