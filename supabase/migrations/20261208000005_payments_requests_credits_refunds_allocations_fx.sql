-- Migration 05: Payments, Financial Change Requests, Credit Notes, Refunds, Allocations & Realized FX
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 1. Base Table #17: public.payments
-- ---------------------------------------------------------------------------

CREATE TABLE public.payments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(payment_ref)) > 0),
  party_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  payment_kind TEXT NOT NULL CHECK (
    payment_kind IN (
      'client_receipt',
      'vendor_payment',
      'loan_disbursement',
      'loan_repayment',
      'customer_refund',
      'vendor_refund'
    )
  ),
  disbursed_loan_id BIGINT NULL REFERENCES public.loans(id) ON DELETE RESTRICT,
  method TEXT NOT NULL CHECK (method IN ('hawala', 'cheque', 'bank_transfer', 'cash')),
  payment_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  note TEXT NULL,
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_pay_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd)),
  CONSTRAINT chk_pay_amount_usd_math CHECK (amount_usd = ROUND(amount_original / fx_rate, 2)),
  CONSTRAINT chk_pay_direction_kind CHECK (
    (payment_kind IN ('client_receipt', 'loan_disbursement', 'vendor_refund') AND direction = 'in')
    OR (payment_kind IN ('vendor_payment', 'loan_repayment', 'customer_refund') AND direction = 'out')
  ),
  CONSTRAINT chk_pay_loans_usd_only CHECK (payment_kind NOT IN ('loan_disbursement', 'loan_repayment') OR currency = 'USD'),
  CONSTRAINT chk_pay_disbursed_loan_link CHECK (
    (payment_kind = 'loan_disbursement' AND disbursed_loan_id IS NOT NULL)
    OR (payment_kind <> 'loan_disbursement' AND disbursed_loan_id IS NULL)
  )
);

CREATE INDEX idx_payments_party_kind_date ON public.payments (party_id, payment_kind, payment_date);
CREATE INDEX idx_payments_date_kind ON public.payments (payment_date, payment_kind);
CREATE INDEX idx_payments_disbursed_loan ON public.payments (disbursed_loan_id) WHERE disbursed_loan_id IS NOT NULL;

CREATE TRIGGER trg_payments_no_delete
  BEFORE DELETE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 2. Base Table #20: public.financial_change_requests
-- ---------------------------------------------------------------------------

CREATE TABLE public.financial_change_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(request_ref)) > 0),
  request_type TEXT NOT NULL CHECK (
    request_type IN (
      'invoice_cancellation',
      'credit_note',
      'customer_refund',
      'vendor_refund',
      'purchase_cancellation',
      'expense_reversal',
      'shipment_cancellation'
    )
  ),
  party_id BIGINT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  sales_invoice_id BIGINT NULL REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  purchase_id BIGINT NULL REFERENCES public.purchases(id) ON DELETE RESTRICT,
  shipment_expense_id BIGINT NULL REFERENCES public.shipment_expenses(id) ON DELETE RESTRICT,
  shipment_id BIGINT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  source_payment_id BIGINT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  source_opening_balance_id BIGINT NULL REFERENCES public.opening_balances(id) ON DELETE RESTRICT,
  currency TEXT NULL CHECK (currency IS NULL OR currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NULL CHECK (amount_original IS NULL OR amount_original > 0),
  fx_rate NUMERIC(18, 6) NULL CHECK (fx_rate IS NULL OR fx_rate > 0),
  amount_usd NUMERIC(18, 2) NULL CHECK (amount_usd IS NULL OR amount_usd > 0),
  impact_summary JSONB NULL,
  impact_snapshot_hash TEXT NULL,
  impact_snapshot_refreshed_at TIMESTAMPTZ NULL,
  impact_reviewed_confirmed BOOLEAN NOT NULL DEFAULT false,
  sunk_cost_exception_reason TEXT NULL,
  reason TEXT NOT NULL CHECK (LENGTH(BTRIM(reason)) > 0),
  status TEXT NOT NULL DEFAULT 'pending_admin_approval' CHECK (
    status IN ('pending_admin_approval', 'approved', 'rejected')
  ),
  requested_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ NULL,
  review_note TEXT NULL,
  CONSTRAINT chk_fcr_review_completeness CHECK (
    status = 'pending_admin_approval' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  ),
  CONSTRAINT chk_fcr_amount_usd_math CHECK (
    amount_original IS NULL OR (fx_rate IS NOT NULL AND amount_usd IS NOT NULL AND amount_usd = ROUND(amount_original / fx_rate, 2))
  ),
  CONSTRAINT chk_fcr_usd_parity CHECK (
    currency IS NULL OR currency <> 'USD' OR fx_rate IS NULL OR (fx_rate = 1 AND amount_original = amount_usd)
  ),
  CONSTRAINT chk_fcr_shipment_vs_party CHECK (
    (request_type = 'shipment_cancellation' AND party_id IS NULL AND currency IS NULL AND impact_summary IS NOT NULL AND impact_snapshot_hash IS NOT NULL AND impact_snapshot_refreshed_at IS NOT NULL)
    OR (request_type <> 'shipment_cancellation' AND party_id IS NOT NULL AND currency IS NOT NULL)
  ),
  CONSTRAINT chk_fcr_invoice_cancel_refs CHECK (
    request_type <> 'invoice_cancellation'
    OR (sales_invoice_id IS NOT NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL)
  ),
  CONSTRAINT chk_fcr_credit_note_refs CHECK (
    request_type <> 'credit_note'
    OR (sales_invoice_id IS NOT NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL AND amount_original IS NOT NULL AND fx_rate IS NOT NULL AND amount_usd IS NOT NULL)
  ),
  CONSTRAINT chk_fcr_refund_refs CHECK (
    request_type NOT IN ('customer_refund', 'vendor_refund')
    OR (num_nonnulls(source_payment_id, source_opening_balance_id) = 1 AND sales_invoice_id IS NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND amount_original IS NOT NULL AND fx_rate IS NOT NULL AND amount_usd IS NOT NULL)
  ),
  CONSTRAINT chk_fcr_purchase_cancel_refs CHECK (
    request_type <> 'purchase_cancellation'
    OR (purchase_id IS NOT NULL AND sales_invoice_id IS NULL AND shipment_expense_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL)
  ),
  CONSTRAINT chk_fcr_expense_reversal_refs CHECK (
    request_type <> 'expense_reversal'
    OR (shipment_expense_id IS NOT NULL AND sales_invoice_id IS NULL AND purchase_id IS NULL AND shipment_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL)
  ),
  CONSTRAINT chk_fcr_shipment_cancel_refs CHECK (
    request_type <> 'shipment_cancellation'
    OR (shipment_id IS NOT NULL AND sales_invoice_id IS NULL AND purchase_id IS NULL AND shipment_expense_id IS NULL AND source_payment_id IS NULL AND source_opening_balance_id IS NULL AND amount_original IS NULL AND fx_rate IS NULL AND amount_usd IS NULL)
  ),
  CONSTRAINT chk_fcr_shipment_cancel_confirmed CHECK (
    request_type <> 'shipment_cancellation' OR status <> 'approved' OR impact_reviewed_confirmed = true
  ),
  CONSTRAINT chk_fcr_sunk_reason_scope CHECK (
    request_type = 'shipment_cancellation' OR sunk_cost_exception_reason IS NULL
  )
);

CREATE UNIQUE INDEX uq_fcr_active_invoice_cancel
  ON public.financial_change_requests (sales_invoice_id)
  WHERE request_type = 'invoice_cancellation' AND status IN ('pending_admin_approval', 'approved');

CREATE UNIQUE INDEX uq_fcr_active_purchase_cancel
  ON public.financial_change_requests (purchase_id)
  WHERE request_type = 'purchase_cancellation' AND status IN ('pending_admin_approval', 'approved');

CREATE UNIQUE INDEX uq_fcr_active_expense_reversal
  ON public.financial_change_requests (shipment_expense_id)
  WHERE request_type = 'expense_reversal' AND status IN ('pending_admin_approval', 'approved');

CREATE UNIQUE INDEX uq_fcr_active_shipment_cancel
  ON public.financial_change_requests (shipment_id)
  WHERE request_type = 'shipment_cancellation' AND status IN ('pending_admin_approval', 'approved');

CREATE INDEX idx_fcr_status_requested ON public.financial_change_requests (status, requested_at DESC);
CREATE INDEX idx_fcr_party_status ON public.financial_change_requests (party_id, status);
CREATE INDEX idx_fcr_sales_invoice ON public.financial_change_requests (sales_invoice_id);
CREATE INDEX idx_fcr_purchase ON public.financial_change_requests (purchase_id);
CREATE INDEX idx_fcr_shipment_expense ON public.financial_change_requests (shipment_expense_id);

CREATE TRIGGER trg_fcr_no_delete
  BEFORE DELETE ON public.financial_change_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- Wire circular cancellation/reversal request FKs now that financial_change_requests exists.
ALTER TABLE public.shipments
  ADD CONSTRAINT fk_shipments_cancel_request
  FOREIGN KEY (cancellation_request_id) REFERENCES public.financial_change_requests(id) ON DELETE RESTRICT;

ALTER TABLE public.sales_invoices
  ADD CONSTRAINT fk_sales_invoices_cancel_request
  FOREIGN KEY (cancellation_request_id) REFERENCES public.financial_change_requests(id) ON DELETE RESTRICT;

ALTER TABLE public.purchases
  ADD CONSTRAINT fk_purchases_cancel_request
  FOREIGN KEY (cancellation_request_id) REFERENCES public.financial_change_requests(id) ON DELETE RESTRICT;

ALTER TABLE public.shipment_expenses
  ADD CONSTRAINT fk_shipment_expenses_reversal_request
  FOREIGN KEY (reversal_request_id) REFERENCES public.financial_change_requests(id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- 3. Base Table #21: public.credit_notes
-- ---------------------------------------------------------------------------

CREATE TABLE public.credit_notes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  credit_note_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(credit_note_ref)) > 0),
  request_id BIGINT NOT NULL UNIQUE REFERENCES public.financial_change_requests(id) ON DELETE RESTRICT,
  sales_invoice_id BIGINT NOT NULL REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  client_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  issue_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  reason TEXT NOT NULL CHECK (LENGTH(BTRIM(reason)) > 0),
  approved_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_cn_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd)),
  CONSTRAINT chk_cn_amount_usd_math CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))
);

CREATE INDEX idx_cn_sales_invoice ON public.credit_notes (sales_invoice_id);
CREATE INDEX idx_cn_client_issue_date ON public.credit_notes (client_id, issue_date);

-- ---------------------------------------------------------------------------
-- 4. Base Table #22: public.refunds
-- ---------------------------------------------------------------------------

CREATE TABLE public.refunds (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  refund_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(refund_ref)) > 0),
  request_id BIGINT NOT NULL UNIQUE REFERENCES public.financial_change_requests(id) ON DELETE RESTRICT,
  party_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
  source_payment_id BIGINT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  source_opening_balance_id BIGINT NULL REFERENCES public.opening_balances(id) ON DELETE RESTRICT,
  credit_note_id BIGINT NULL REFERENCES public.credit_notes(id) ON DELETE RESTRICT,
  cash_payment_id BIGINT NOT NULL UNIQUE REFERENCES public.payments(id) ON DELETE RESTRICT,
  refund_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  reason TEXT NOT NULL CHECK (LENGTH(BTRIM(reason)) > 0),
  approved_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_ref_single_source CHECK (num_nonnulls(source_payment_id, source_opening_balance_id) = 1),
  CONSTRAINT chk_ref_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd)),
  CONSTRAINT chk_ref_amount_usd_math CHECK (amount_usd = ROUND(amount_original / fx_rate, 2))
);

CREATE INDEX idx_refunds_party_date ON public.refunds (party_id, refund_date);
CREATE INDEX idx_refunds_source_payment ON public.refunds (source_payment_id);
CREATE INDEX idx_refunds_source_ob ON public.refunds (source_opening_balance_id);
CREATE INDEX idx_refunds_credit_note ON public.refunds (credit_note_id);

-- ---------------------------------------------------------------------------
-- 5. Base Table #18: public.payment_allocations (Principal-Only Loans)
-- ---------------------------------------------------------------------------

CREATE TABLE public.payment_allocations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id BIGINT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
  source_opening_balance_id BIGINT NULL REFERENCES public.opening_balances(id) ON DELETE RESTRICT,
  sales_invoice_id BIGINT NULL REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  purchase_id BIGINT NULL REFERENCES public.purchases(id) ON DELETE RESTRICT,
  shipment_expense_id BIGINT NULL REFERENCES public.shipment_expenses(id) ON DELETE RESTRICT,
  loan_id BIGINT NULL REFERENCES public.loans(id) ON DELETE RESTRICT,
  target_opening_balance_id BIGINT NULL REFERENCES public.opening_balances(id) ON DELETE RESTRICT,
  refund_id BIGINT NULL REFERENCES public.refunds(id) ON DELETE RESTRICT,
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  settlement_fx_rate NUMERIC(18, 6) NULL CHECK (settlement_fx_rate IS NULL OR settlement_fx_rate > 0),
  settled_obligation_original NUMERIC(20, 2) NULL CHECK (settled_obligation_original IS NULL OR settled_obligation_original > 0),
  settled_obligation_usd NUMERIC(18, 2) NULL CHECK (settled_obligation_usd IS NULL OR settled_obligation_usd > 0),
  allocation_type TEXT NOT NULL CHECK (
    allocation_type IN (
      'fifo_auto',
      'credit_auto_apply',
      'manual_override',
      'direct_match',
      'loan_repayment',
      'refund_consumption'
    )
  ),
  override_reason TEXT NULL,
  is_reversed BOOLEAN NOT NULL DEFAULT false,
  reversed_at TIMESTAMPTZ NULL,
  reversed_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reversal_reason TEXT NULL,
  allocated_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  allocated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_pa_single_source CHECK (num_nonnulls(payment_id, source_opening_balance_id) = 1),
  CONSTRAINT chk_pa_single_target CHECK (
    num_nonnulls(
      sales_invoice_id,
      purchase_id,
      shipment_expense_id,
      loan_id,
      target_opening_balance_id,
      refund_id
    ) = 1
  ),
  CONSTRAINT chk_pa_obligation_settled CHECK (
    refund_id IS NOT NULL OR (settled_obligation_original IS NOT NULL AND settled_obligation_usd IS NOT NULL)
  ),
  CONSTRAINT chk_pa_override_reason CHECK (
    allocation_type <> 'manual_override'
    OR (override_reason IS NOT NULL AND LENGTH(BTRIM(override_reason)) > 0)
  ),
  CONSTRAINT chk_pa_refund_type_align CHECK (
    (refund_id IS NULL AND allocation_type <> 'refund_consumption')
    OR (refund_id IS NOT NULL AND allocation_type = 'refund_consumption')
  ),
  CONSTRAINT chk_pa_reversal_fields CHECK (
    NOT is_reversed OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL)
  )
);

CREATE INDEX idx_pa_payment_rev ON public.payment_allocations (payment_id, is_reversed);
CREATE INDEX idx_pa_source_ob_rev ON public.payment_allocations (source_opening_balance_id, is_reversed);
CREATE INDEX idx_pa_invoice_rev ON public.payment_allocations (sales_invoice_id, is_reversed);
CREATE INDEX idx_pa_purchase_rev ON public.payment_allocations (purchase_id, is_reversed);
CREATE INDEX idx_pa_expense_rev ON public.payment_allocations (shipment_expense_id, is_reversed);
CREATE INDEX idx_pa_loan_rev ON public.payment_allocations (loan_id, is_reversed);
CREATE INDEX idx_pa_target_ob_rev ON public.payment_allocations (target_opening_balance_id, is_reversed);
CREATE INDEX idx_pa_refund_rev ON public.payment_allocations (refund_id, is_reversed);

CREATE TRIGGER trg_pa_no_delete
  BEFORE DELETE ON public.payment_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 6. Base Table #19: public.realized_fx_entries
-- ---------------------------------------------------------------------------

CREATE TABLE public.realized_fx_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  party_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  payment_allocation_id BIGINT NOT NULL UNIQUE REFERENCES public.payment_allocations(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('sales_invoice', 'purchase', 'shipment_expense', 'opening_balance')
  ),
  source_id BIGINT NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('TRY', 'EUR', 'SYP')),
  settled_amount_original NUMERIC(20, 2) NOT NULL CHECK (settled_amount_original > 0),
  original_fx_rate NUMERIC(18, 6) NOT NULL CHECK (original_fx_rate > 0),
  settlement_fx_rate NUMERIC(18, 6) NOT NULL CHECK (settlement_fx_rate > 0),
  gain_loss_usd NUMERIC(18, 2) NOT NULL,
  realized_date DATE NOT NULL,
  is_reversed BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_rfx_date_rev ON public.realized_fx_entries (realized_date, is_reversed);
CREATE INDEX idx_rfx_party_date ON public.realized_fx_entries (party_id, realized_date);

CREATE TRIGGER trg_rfx_no_delete
  BEFORE DELETE ON public.realized_fx_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();
