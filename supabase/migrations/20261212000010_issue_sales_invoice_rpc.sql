-- Additive RPC Migration 10: Atomic Sales Invoice Issuance
-- Wraps sales_invoices + sales_invoice_lines inserts inside a single PostgreSQL
-- transaction to satisfy deferred constraint trigger trg_si_lines_reconcile_on_invoice
-- over PostgREST HTTP RPC without weakening any existing table constraints, triggers, or RLS.

CREATE OR REPLACE FUNCTION public.issue_sales_invoice(
  p_invoice_ref TEXT,
  p_client_id BIGINT,
  p_shipment_id BIGINT,
  p_invoice_date DATE,
  p_currency TEXT,
  p_payment_terms_days SMALLINT DEFAULT 0,
  p_due_date DATE DEFAULT NULL,
  p_weight_share_kg NUMERIC(14, 2) DEFAULT NULL,
  p_container_share NUMERIC(10, 2) DEFAULT NULL,
  p_notes TEXT DEFAULT NULL,
  p_lines JSONB DEFAULT '[]'::JSONB
)
RETURNS public.sales_invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_role TEXT := public.current_app_role();
  v_fx_rate NUMERIC(18, 6);
  v_subtotal_original NUMERIC(20, 2) := 0;
  v_subtotal_usd NUMERIC(18, 2);
  v_due_date DATE;
  v_credit_limit NUMERIC(18, 2);
  v_current_balance NUMERIC(18, 2);
  v_projected_balance NUMERIC(18, 2);
  v_credit_warning BOOLEAN := false;
  v_invoice public.sales_invoices%ROWTYPE;
  v_line JSONB;
  v_idx INTEGER := 0;
  v_qty NUMERIC(14, 4);
  v_unit_price NUMERIC(20, 4);
  v_line_total_orig NUMERIC(20, 2);
  v_line_total_usd NUMERIC(18, 2);
  v_desc TEXT;
  v_unit TEXT;
BEGIN
  IF v_caller_role NOT IN ('system_admin', 'accountant')
     OR NOT public.is_mfa_satisfied()
     OR v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Only AAL2-verified system_admin or accountant may issue sales invoices.'
      USING ERRCODE = '42501';
  END IF;

  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 1 THEN
    RAISE EXCEPTION 'Sales invoice must contain at least 1 line item.'
      USING ERRCODE = '23514';
  END IF;

  IF p_currency = 'USD' THEN
    v_fx_rate := 1.000000;
  ELSE
    SELECT f.units_per_usd
    INTO v_fx_rate
    FROM public.fx_rates f
    WHERE f.currency = p_currency
      AND f.rate_date <= p_invoice_date
    ORDER BY f.rate_date DESC
    LIMIT 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'No official FX rate available for % on or before %.', p_currency, p_invoice_date
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Sum line totals in original currency first so header and line sum reconcile exactly
  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_qty := (v_line->>'quantity')::NUMERIC(14, 4);
    v_unit_price := (v_line->>'unit_price_original')::NUMERIC(20, 4);
    IF v_qty IS NULL OR v_qty <= 0 OR v_unit_price IS NULL OR v_unit_price <= 0 THEN
      RAISE EXCEPTION 'Each invoice line requires positive quantity and unit_price_original.'
        USING ERRCODE = '23514';
    END IF;
    v_line_total_orig := ROUND(v_qty * v_unit_price, 2);
    IF v_line_total_orig <= 0 THEN
      RAISE EXCEPTION 'Invoice line_total_original must be greater than 0.'
        USING ERRCODE = '23514';
    END IF;
    v_subtotal_original := v_subtotal_original + v_line_total_orig;
  END LOOP;

  v_subtotal_usd := ROUND(v_subtotal_original / v_fx_rate, 2);
  v_due_date := COALESCE(p_due_date, (p_invoice_date + COALESCE(p_payment_terms_days, 0))::DATE);

  SELECT cfp.credit_limit_usd
  INTO v_credit_limit
  FROM public.contact_financial_profiles cfp
  WHERE cfp.contact_id = p_client_id;

  IF v_credit_limit IS NOT NULL THEN
    SELECT COALESCE(vb.customer_balance_usd, 0)
    INTO v_current_balance
    FROM public.v_contact_balances vb
    WHERE vb.contact_id = p_client_id;

    v_projected_balance := COALESCE(v_current_balance, 0) + v_subtotal_usd;
    IF v_projected_balance > v_credit_limit THEN
      v_credit_warning := true;
    END IF;
  END IF;

  INSERT INTO public.sales_invoices (
    invoice_ref,
    client_id,
    shipment_id,
    invoice_date,
    weight_share_kg,
    container_share,
    currency,
    subtotal_original,
    fx_rate,
    subtotal_usd,
    amount_original,
    amount_usd,
    payment_terms_days,
    due_date,
    status,
    credit_limit_warning_triggered,
    credit_limit_at_issue_usd,
    projected_balance_at_issue_usd,
    notes,
    created_by
  ) VALUES (
    BTRIM(p_invoice_ref),
    p_client_id,
    p_shipment_id,
    p_invoice_date,
    p_weight_share_kg,
    p_container_share,
    p_currency,
    v_subtotal_original,
    v_fx_rate,
    v_subtotal_usd,
    v_subtotal_original,
    v_subtotal_usd,
    COALESCE(p_payment_terms_days, 0),
    v_due_date,
    'issued',
    v_credit_warning,
    CASE WHEN v_credit_warning THEN v_credit_limit ELSE NULL END,
    CASE WHEN v_credit_warning THEN v_projected_balance ELSE NULL END,
    p_notes,
    v_caller_id
  )
  RETURNING * INTO v_invoice;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_idx := v_idx + 1;
    v_desc := NULLIF(BTRIM(v_line->>'description'), '');
    v_unit := NULLIF(BTRIM(v_line->>'unit'), '');
    IF v_desc IS NULL OR v_unit IS NULL THEN
      RAISE EXCEPTION 'Each invoice line requires description and unit.'
        USING ERRCODE = '23514';
    END IF;

    v_qty := (v_line->>'quantity')::NUMERIC(14, 4);
    v_unit_price := (v_line->>'unit_price_original')::NUMERIC(20, 4);
    v_line_total_orig := ROUND(v_qty * v_unit_price, 2);
    v_line_total_usd := ROUND(v_line_total_orig / v_fx_rate, 2);

    INSERT INTO public.sales_invoice_lines (
      sales_invoice_id,
      line_number,
      shipment_id,
      description,
      quantity,
      unit,
      unit_price_original,
      line_total_original,
      line_total_usd,
      weight_share_kg,
      container_share,
      client_allocation_pct,
      client_allocation_note
    ) VALUES (
      v_invoice.id,
      v_idx,
      p_shipment_id,
      v_desc,
      v_qty,
      v_unit,
      v_unit_price,
      v_line_total_orig,
      v_line_total_usd,
      NULLIF(v_line->>'weight_share_kg', '')::NUMERIC(14, 2),
      NULLIF(v_line->>'container_share', '')::NUMERIC(10, 2),
      NULLIF(v_line->>'client_allocation_pct', '')::NUMERIC(7, 4),
      NULLIF(BTRIM(v_line->>'client_allocation_note'), '')
    );
  END LOOP;

  RETURN v_invoice;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_sales_invoice(
  TEXT, BIGINT, BIGINT, DATE, TEXT, SMALLINT, DATE, NUMERIC, NUMERIC, TEXT, JSONB
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.issue_sales_invoice(
  TEXT, BIGINT, BIGINT, DATE, TEXT, SMALLINT, DATE, NUMERIC, NUMERIC, TEXT, JSONB
) TO authenticated, service_role;
