-- Migration 04: Sales Invoices, Sales Invoice Lines, Purchases, Shipment Expenses & Interest-Free Loans
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 1. Base Table #11: public.sales_invoices (1 Invoice = 1 Shipment; 0 VAT)
-- ---------------------------------------------------------------------------

CREATE TABLE public.sales_invoices (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(invoice_ref)) > 0),
  client_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  invoice_date DATE NOT NULL,
  weight_share_kg NUMERIC(14, 2) NULL CHECK (weight_share_kg IS NULL OR weight_share_kg >= 0),
  container_share NUMERIC(10, 2) NULL CHECK (container_share IS NULL OR container_share >= 0),
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  subtotal_original NUMERIC(20, 2) NOT NULL CHECK (subtotal_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  subtotal_usd NUMERIC(18, 2) NOT NULL CHECK (subtotal_usd > 0),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  payment_terms_days SMALLINT NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  due_date DATE NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'cancelled')),
  cancelled_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  cancellation_request_id BIGINT NULL, -- FK -> financial_change_requests(id) added in Migration 05
  credit_limit_warning_triggered BOOLEAN NOT NULL DEFAULT false,
  credit_limit_at_issue_usd NUMERIC(18, 2) NULL,
  projected_balance_at_issue_usd NUMERIC(18, 2) NULL,
  notes TEXT NULL,
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_sales_invoices_id_shipment UNIQUE (id, shipment_id),
  CONSTRAINT chk_si_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND subtotal_original = subtotal_usd AND amount_original = amount_usd)),
  CONSTRAINT chk_si_fx_math CHECK (subtotal_usd = ROUND(subtotal_original / fx_rate, 2) AND amount_usd = ROUND(amount_original / fx_rate, 2)),
  CONSTRAINT chk_si_zero_vat CHECK (amount_original = subtotal_original AND amount_usd = subtotal_usd),
  CONSTRAINT chk_si_credit_warning_fields CHECK (
    NOT credit_limit_warning_triggered
    OR (credit_limit_at_issue_usd IS NOT NULL AND projected_balance_at_issue_usd IS NOT NULL)
  ),
  CONSTRAINT chk_si_cancel_consistency CHECK (
    (status = 'issued' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancellation_request_id IS NULL)
    OR (status = 'cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_request_id IS NOT NULL)
  )
);

CREATE INDEX idx_sales_invoices_client_status_date ON public.sales_invoices (client_id, status, invoice_date);
CREATE INDEX idx_sales_invoices_shipment_status ON public.sales_invoices (shipment_id, status);
CREATE INDEX idx_sales_invoices_status_due ON public.sales_invoices (status, due_date);

CREATE TRIGGER trg_sales_invoices_updated_at
  BEFORE UPDATE ON public.sales_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_sales_invoices_no_delete
  BEFORE DELETE ON public.sales_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 2. Base Table #12: public.sales_invoice_lines (1:N Detail Lines)
-- ---------------------------------------------------------------------------

CREATE TABLE public.sales_invoice_lines (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sales_invoice_id BIGINT NOT NULL REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  line_number INTEGER NOT NULL CHECK (line_number > 0),
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  description TEXT NOT NULL CHECK (LENGTH(BTRIM(description)) > 0),
  quantity NUMERIC(14, 4) NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL CHECK (LENGTH(BTRIM(unit)) > 0),
  unit_price_original NUMERIC(20, 4) NOT NULL CHECK (unit_price_original > 0),
  line_total_original NUMERIC(20, 2) NOT NULL CHECK (line_total_original > 0 AND line_total_original = ROUND(quantity * unit_price_original, 2)),
  line_total_usd NUMERIC(18, 2) NOT NULL CHECK (line_total_usd > 0),
  weight_share_kg NUMERIC(14, 2) NULL CHECK (weight_share_kg IS NULL OR weight_share_kg >= 0),
  container_share NUMERIC(10, 2) NULL CHECK (container_share IS NULL OR container_share >= 0),
  client_allocation_pct NUMERIC(7, 4) NULL CHECK (client_allocation_pct IS NULL OR (client_allocation_pct > 0 AND client_allocation_pct <= 100)),
  client_allocation_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fk_sil_same_shipment FOREIGN KEY (sales_invoice_id, shipment_id)
    REFERENCES public.sales_invoices(id, shipment_id) ON DELETE RESTRICT,
  CONSTRAINT uq_sil_invoice_line_no UNIQUE (sales_invoice_id, line_number)
);

CREATE INDEX idx_sil_invoice_line ON public.sales_invoice_lines (sales_invoice_id, line_number);
CREATE INDEX idx_sil_shipment ON public.sales_invoice_lines (shipment_id);

CREATE OR REPLACE FUNCTION public.tg_sil_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_header public.sales_invoices%ROWTYPE;
BEGIN
  SELECT * INTO v_header
  FROM public.sales_invoices si
  WHERE si.id = NEW.sales_invoice_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parent sales_invoice % not found.', NEW.sales_invoice_id;
  END IF;

  IF NEW.shipment_id IS NULL THEN
    NEW.shipment_id := v_header.shipment_id;
  ELSIF NEW.shipment_id <> v_header.shipment_id THEN
    RAISE EXCEPTION 'Invoice line shipment_id (%) must match parent invoice shipment_id (%).', NEW.shipment_id, v_header.shipment_id
      USING ERRCODE = '23514';
  END IF;

  IF NEW.line_total_usd <> ROUND(NEW.line_total_original / v_header.fx_rate, 2) THEN
    RAISE EXCEPTION 'line_total_usd (%) must equal ROUND(line_total_original / invoice.fx_rate, 2) (%).',
      NEW.line_total_usd, ROUND(NEW.line_total_original / v_header.fx_rate, 2)
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sil_before_insert
  BEFORE INSERT ON public.sales_invoice_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_sil_before_insert();

CREATE TRIGGER trg_sil_immutable
  BEFORE UPDATE OR DELETE ON public.sales_invoice_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_update_or_delete();

-- Deferred constraint trigger verifying every invoice has >= 1 line and SUM(line_total_original) = subtotal_original = amount_original.
CREATE OR REPLACE FUNCTION public.tg_si_reconcile_lines_deferred()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_invoice_id BIGINT;
  v_header public.sales_invoices%ROWTYPE;
  v_line_count INTEGER;
  v_sum_original NUMERIC(20, 2);
BEGIN
  IF TG_TABLE_NAME = 'sales_invoices' THEN
    v_invoice_id := NEW.id;
  ELSE
    v_invoice_id := COALESCE(NEW.sales_invoice_id, OLD.sales_invoice_id);
  END IF;

  SELECT * INTO v_header
  FROM public.sales_invoices si
  WHERE si.id = v_invoice_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*), COALESCE(SUM(l.line_total_original), 0)
  INTO v_line_count, v_sum_original
  FROM public.sales_invoice_lines l
  WHERE l.sales_invoice_id = v_invoice_id;

  IF v_line_count < 1 THEN
    RAISE EXCEPTION 'Sales invoice % must contain at least 1 sales_invoice_lines item.', v_header.invoice_ref
      USING ERRCODE = '23514';
  END IF;

  IF v_sum_original <> v_header.subtotal_original OR v_header.subtotal_original <> v_header.amount_original THEN
    RAISE EXCEPTION 'Sales invoice % header totals (subtotal=%, amount=%) must equal SUM(sales_invoice_lines.line_total_original) (%).',
      v_header.invoice_ref, v_header.subtotal_original, v_header.amount_original, v_sum_original
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_si_lines_reconcile_on_invoice
  AFTER INSERT OR UPDATE ON public.sales_invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_si_reconcile_lines_deferred();

CREATE CONSTRAINT TRIGGER trg_si_lines_reconcile_on_line
  AFTER INSERT ON public.sales_invoice_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_si_reconcile_lines_deferred();

-- ---------------------------------------------------------------------------
-- 3. Base Table #13: public.purchases
-- ---------------------------------------------------------------------------

CREATE TABLE public.purchases (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  purchase_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(purchase_ref)) > 0),
  vendor_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  purchase_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  due_date DATE NULL,
  description TEXT NOT NULL CHECK (LENGTH(BTRIM(description)) > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  cancelled_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  cancellation_request_id BIGINT NULL, -- FK -> financial_change_requests(id) added in Migration 05
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_pur_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd)),
  CONSTRAINT chk_pur_amount_usd_math CHECK (amount_usd = ROUND(amount_original / fx_rate, 2)),
  CONSTRAINT chk_pur_cancel_consistency CHECK (
    (status = 'active' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancellation_request_id IS NULL)
    OR (status = 'cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_request_id IS NOT NULL)
  )
);

CREATE INDEX idx_purchases_vendor_status_date ON public.purchases (vendor_id, status, purchase_date);
CREATE INDEX idx_purchases_shipment_status ON public.purchases (shipment_id, status);
CREATE INDEX idx_purchases_due_date ON public.purchases (due_date);

CREATE TRIGGER trg_purchases_updated_at
  BEFORE UPDATE ON public.purchases
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_purchases_no_delete
  BEFORE DELETE ON public.purchases
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 4. Base Table #15: public.shipment_expenses (Category & Server-Side FX Snapshots)
-- ---------------------------------------------------------------------------

CREATE TABLE public.shipment_expenses (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  expense_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(expense_ref)) > 0),
  payee_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  stage TEXT NOT NULL CHECK (
    stage IN (
      'at_origin',
      'at_sea',
      'at_mersin',
      'customs_clearance',
      'crossing',
      'delivered'
    )
  ),
  category_id BIGINT NOT NULL REFERENCES public.expense_categories(id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (LENGTH(BTRIM(category)) > 0),
  expense_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  fx_rate_date DATE NULL,
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (
    approval_status IN ('pending', 'escalated', 'approved', 'rejected', 'reversed')
  ),
  submitted_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  escalated_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  escalated_at TIMESTAMPTZ NULL,
  reviewed_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ NULL,
  decision_note TEXT NULL,
  reversed_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reversed_at TIMESTAMPTZ NULL,
  reversal_request_id BIGINT NULL, -- FK -> financial_change_requests(id) added in Migration 05
  receipt_storage_path TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_se_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd)),
  CONSTRAINT chk_se_amount_usd_math CHECK (amount_usd = ROUND(amount_original / fx_rate, 2)),
  CONSTRAINT chk_se_reviewed_by CHECK (approval_status IN ('pending', 'escalated') OR reviewed_by IS NOT NULL),
  CONSTRAINT chk_se_escalated_by CHECK (approval_status <> 'escalated' OR escalated_by IS NOT NULL),
  CONSTRAINT chk_se_reversal_consistency CHECK (
    (approval_status <> 'reversed' AND reversed_by IS NULL AND reversed_at IS NULL AND reversal_request_id IS NULL)
    OR (approval_status = 'reversed' AND reversed_by IS NOT NULL AND reversed_at IS NOT NULL AND reversal_request_id IS NOT NULL)
  )
);

CREATE INDEX idx_se_status_date ON public.shipment_expenses (approval_status, expense_date DESC);
CREATE INDEX idx_se_shipment_stage_status ON public.shipment_expenses (shipment_id, stage, approval_status);
CREATE INDEX idx_se_payee_status ON public.shipment_expenses (payee_id, approval_status);
CREATE INDEX idx_se_submitted_created ON public.shipment_expenses (submitted_by, created_at DESC);

CREATE TRIGGER trg_se_updated_at
  BEFORE UPDATE ON public.shipment_expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_se_no_delete
  BEFORE DELETE ON public.shipment_expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 5. Base Table #16: public.loans (USD-Only, Strictly Interest-Free & Fee-Free)
-- ---------------------------------------------------------------------------

CREATE TABLE public.loans (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  loan_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(loan_ref)) > 0),
  financier_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  purpose TEXT NOT NULL DEFAULT 'clear shipment costs' CHECK (LENGTH(BTRIM(purpose)) > 0),
  loan_date DATE NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  principal_usd NUMERIC(18, 2) NOT NULL CHECK (principal_usd > 0),
  due_date DATE NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status = 'active'),
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_loans_financier_status_date ON public.loans (financier_id, status, loan_date);
CREATE INDEX idx_loans_shipment_status ON public.loans (shipment_id, status);
CREATE INDEX idx_loans_due_date ON public.loans (due_date);

CREATE TRIGGER trg_loans_updated_at
  BEFORE UPDATE ON public.loans
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_loans_no_delete
  BEFORE DELETE ON public.loans
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();
