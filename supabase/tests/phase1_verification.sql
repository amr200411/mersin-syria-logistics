-- Phase 1 Database Verification & Security Test Suite (Non-Destructive: Rolled Back)
-- Run in psql / Supabase SQL verification ONLY after applying Migrations 01-09.
-- Strictly uses synthetic UUIDs and rolls back cleanly inside BEGIN ... ROLLBACK.

BEGIN;

-- ---------------------------------------------------------------------------
-- 0. Schema Object Count, Category Seed & Column Isolation Schema Check
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_table_count INTEGER;
  v_view_count INTEGER;
  v_cat_count INTEGER;
  v_fx_col_count INTEGER;
  v_bad_priv_count INTEGER;
  v_seq_count INTEGER;
  v_seq_missing_usage INTEGER;
  v_seq_bad_auth_priv INTEGER;
  v_seq_bad_anon_pub INTEGER;
BEGIN
  SELECT COUNT(*) INTO v_table_count
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE';

  SELECT COUNT(*) INTO v_view_count
  FROM information_schema.views
  WHERE table_schema = 'public'
    AND table_name IN (
      'v_my_shipment_expenses',
      'v_shipment_expenses_financial',
      'v_invoice_balances',
      'v_payment_summaries',
      'v_loan_status',
      'v_shipment_pnl',
      'v_cancelled_shipments',
      'v_contact_balances',
      'v_contact_ledger'
    );

  SELECT COUNT(*) INTO v_cat_count
  FROM public.expense_categories
  WHERE is_system_seeded = true;

  SELECT COUNT(*) INTO v_fx_col_count
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'v_my_shipment_expenses'
    AND column_name IN ('fx_rate', 'fx_rate_date', 'amount_usd');

  SELECT COUNT(*) INTO v_bad_priv_count
  FROM information_schema.table_privileges
  WHERE table_schema = 'public'
    AND (
      grantee IN ('anon', 'PUBLIC')
      OR (grantee = 'authenticated' AND privilege_type IN ('DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'))
      OR (grantee = 'authenticated' AND table_name = 'shipment_expenses')
    );

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE NOT has_sequence_privilege('authenticated', c.oid, 'USAGE')),
    COUNT(*) FILTER (
      WHERE has_sequence_privilege('authenticated', c.oid, 'SELECT')
         OR has_sequence_privilege('authenticated', c.oid, 'UPDATE')
    ),
    COUNT(*) FILTER (
      WHERE has_sequence_privilege('anon', c.oid, 'USAGE')
         OR has_sequence_privilege('anon', c.oid, 'SELECT')
         OR has_sequence_privilege('anon', c.oid, 'UPDATE')
         OR (
           c.relacl IS NOT NULL
           AND EXISTS (
             SELECT 1
             FROM aclexplode(c.relacl) AS acl
             WHERE acl.grantee = 0
               AND acl.privilege_type IN ('USAGE', 'SELECT', 'UPDATE')
           )
         )
    )
  INTO v_seq_count, v_seq_missing_usage, v_seq_bad_auth_priv, v_seq_bad_anon_pub
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relkind = 'S';

  IF v_table_count <> 22 THEN
    RAISE EXCEPTION 'Expected 22 base tables in public schema, found %.', v_table_count;
  END IF;
  IF v_view_count <> 9 THEN
    RAISE EXCEPTION 'Expected all 9 public views (2 expense views + 7 reporting views), found %.', v_view_count;
  END IF;
  IF v_cat_count <> 14 THEN
    RAISE EXCEPTION 'Expected 14 predefined expense categories, found %.', v_cat_count;
  END IF;
  IF v_fx_col_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAIL: v_my_shipment_expenses exposed % FX/USD columns.', v_fx_col_count;
  END IF;
  IF v_bad_priv_count <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAIL: Found % disallowed anon/TRUNCATE/DELETE/shipment_expenses grants.', v_bad_priv_count;
  END IF;
  IF v_seq_count <> 20 THEN
    RAISE EXCEPTION 'Expected 20 public identity sequences across base tables, found %.', v_seq_count;
  END IF;
  IF v_seq_missing_usage <> 0 THEN
    RAISE EXCEPTION 'FAIL: authenticated missing USAGE privilege on % public sequence(s).', v_seq_missing_usage;
  END IF;
  IF v_seq_bad_auth_priv <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAIL: authenticated retains SELECT or UPDATE on % public sequence(s).', v_seq_bad_auth_priv;
  END IF;
  IF v_seq_bad_anon_pub <> 0 THEN
    RAISE EXCEPTION 'SECURITY FAIL: anon or PUBLIC retains privileges on % public sequence(s).', v_seq_bad_anon_pub;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 1. Seed Test Auth Identities & 5 RBAC Users (Rolled Back at End)
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id UUID := '11111111-1111-4111-8111-111111111111';
  v_acct_id  UUID := '22222222-2222-4222-8222-222222222222';
  v_mgr_id   UUID := '33333333-3333-4333-8333-333333333333';
  v_ops_id   UUID := '44444444-4444-4444-8444-444444444444';
  v_ro_id    UUID := '55555555-5555-4555-8555-555555555555';
BEGIN
  INSERT INTO auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, aud, role, created_at, updated_at)
  VALUES
    (v_admin_id, '00000000-0000-0000-0000-000000000000', 'test.admin@local.test', '', now(), 'authenticated', 'authenticated', now(), now()),
    (v_acct_id,  '00000000-0000-0000-0000-000000000000', 'test.acct@local.test',  '', now(), 'authenticated', 'authenticated', now(), now()),
    (v_mgr_id,   '00000000-0000-0000-0000-000000000000', 'test.mgr@local.test',   '', now(), 'authenticated', 'authenticated', now(), now()),
    (v_ops_id,   '00000000-0000-0000-0000-000000000000', 'test.ops@local.test',   '', now(), 'authenticated', 'authenticated', now(), now()),
    (v_ro_id,    '00000000-0000-0000-0000-000000000000', 'test.ro@local.test',    '', now(), 'authenticated', 'authenticated', now(), now());

  INSERT INTO public.users (id, email, full_name, role, preferred_language)
  VALUES
    (v_admin_id, 'test.admin@local.test', 'Test Admin',      'system_admin',        'tr'),
    (v_acct_id,  'test.acct@local.test',  'Test Accountant', 'accountant',          'ar'),
    (v_mgr_id,   'test.mgr@local.test',   'Test Manager',    'operations_manager',  'tr'),
    (v_ops_id,   'test.ops@local.test',   'Test Ops Emp',    'operations_employee', 'tr'),
    (v_ro_id,    'test.ro@local.test',    'Test ReadOnly',   'read_only_employee',  'tr');
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Test Financial Integrity, Multi-Line Invoices, Realized FX, Interest-Free Loans & Cancellation
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id UUID := '11111111-1111-4111-8111-111111111111';
  v_acct_id  UUID := '22222222-2222-4222-8222-222222222222';
  v_ops_id   UUID := '44444444-4444-4444-8444-444444444444';

  v_client_id BIGINT;
  v_dual_vendor_fin_id BIGINT;
  v_pure_fin_id BIGINT;
  v_ship_active_id BIGINT;
  v_ship_other_id BIGINT;
  v_ship_cancel_id BIGINT;
  v_cat_id BIGINT;

  v_inv_id BIGINT;
  v_pur_id BIGINT;
  v_exp_id BIGINT;
  v_loan_id BIGINT;
  v_pay_client_id BIGINT;
  v_pay_disb1_id BIGINT;
  v_pay_disb2_id BIGINT;
  v_pay_repay_id BIGINT;
  v_fcr_cn_id BIGINT;
  v_fcr_sc_id BIGINT;
  v_ob1_id BIGINT;
  v_ob2_id BIGINT;

  v_err_caught BOOLEAN;
  v_bal_rec RECORD;
  v_loan_rec RECORD;
  v_pnl_rec RECORD;
  v_cancel_rec RECORD;
  v_ledger_bal NUMERIC(18, 2);
BEGIN
  -- Impersonate AAL2 Admin for setup & view queries
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}',
    true
  );

  -- Setup Contacts, Financial Profiles & Official FX Rates
  INSERT INTO public.fx_rates (rate_date, currency, units_per_usd, entered_by)
  VALUES ('2026-12-01', 'TRY', 30.000000, v_acct_id);

  INSERT INTO public.contacts (name, is_client, is_vendor, created_by)
  VALUES ('Client Alpha Co', true, false, v_acct_id) RETURNING id INTO v_client_id;
  INSERT INTO public.contact_financial_profiles (contact_id, is_financier, default_currency, collection_policy, credit_limit_usd, updated_by)
  VALUES (v_client_id, false, 'TRY', 'standard', 5000.00, v_acct_id);

  INSERT INTO public.contacts (name, is_client, is_vendor, created_by)
  VALUES ('Dual Vendor & Financier Ltd', false, true, v_acct_id) RETURNING id INTO v_dual_vendor_fin_id;
  INSERT INTO public.contact_financial_profiles (contact_id, is_financier, default_currency, updated_by)
  VALUES (v_dual_vendor_fin_id, true, 'USD', v_acct_id);

  INSERT INTO public.contacts (name, is_client, is_vendor, created_by)
  VALUES ('Pure Financier Capital', false, false, v_acct_id) RETURNING id INTO v_pure_fin_id;
  INSERT INTO public.contact_financial_profiles (contact_id, is_financier, default_currency, updated_by)
  VALUES (v_pure_fin_id, true, 'USD', v_acct_id);

  -- Shipments
  INSERT INTO public.shipments (ref_code, origin_country, destination_city, goods_description, created_by)
  VALUES ('MER-TEST-001', 'China', 'Damascus', 'Solar Panels', v_ops_id) RETURNING id INTO v_ship_active_id;
  INSERT INTO public.shipments (ref_code, origin_country, destination_city, goods_description, created_by)
  VALUES ('MER-TEST-002', 'Italy', 'Aleppo', 'Machinery', v_ops_id) RETURNING id INTO v_ship_other_id;
  INSERT INTO public.shipments (ref_code, origin_country, destination_city, goods_description, created_by)
  VALUES ('MER-TEST-003', 'Spain', 'Homs', 'Cancelled Tiles', v_ops_id) RETURNING id INTO v_ship_cancel_id;

  -- Test Sequential Stage Events
  INSERT INTO public.shipment_stage_events (shipment_id, stage, event_date, note, created_by)
  VALUES (v_ship_active_id, 'at_origin', '2026-12-01', 'Loaded', v_ops_id);
  INSERT INTO public.shipment_stage_events (shipment_id, stage, event_date, note, created_by)
  VALUES (v_ship_active_id, 'at_sea', '2026-12-02', 'Departed', v_ops_id);

  v_err_caught := false;
  BEGIN
    INSERT INTO public.shipment_stage_events (shipment_id, stage, event_date, note, created_by)
    VALUES (v_ship_active_id, 'customs_clearance', '2026-12-03', 'Skip at_mersin', v_ops_id);
  EXCEPTION WHEN OTHERS THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'FAIL: Skipping sequential stage should have been rejected.';
  END IF;

  -- Test Multi-Line Invoice + 1-Invoice=1-Shipment + FX Variance
  INSERT INTO public.sales_invoices (
    invoice_ref, client_id, shipment_id, invoice_date, currency,
    subtotal_original, fx_rate, subtotal_usd, amount_original, amount_usd,
    payment_terms_days, due_date, created_by
  )
  VALUES (
    'SALE-T1', v_client_id, v_ship_active_id, '2026-12-01', 'TRY',
    30000.00, 30.000000, 1000.00, 30000.00, 1000.00,
    30, '2026-12-31', v_acct_id
  ) RETURNING id INTO v_inv_id;

  INSERT INTO public.sales_invoice_lines (
    sales_invoice_id, line_number, shipment_id, description, quantity, unit,
    unit_price_original, line_total_original, line_total_usd
  )
  VALUES
    (v_inv_id, 1, v_ship_active_id, 'Freight Service', 1, 'container', 20000.00, 20000.00, 666.67),
    (v_inv_id, 2, v_ship_active_id, 'Port Handling',   2, 'pallet',     5000.00, 10000.00, 333.33);

  -- Composite FK must reject cross-shipment line
  v_err_caught := false;
  BEGIN
    INSERT INTO public.sales_invoice_lines (
      sales_invoice_id, line_number, shipment_id, description, quantity, unit,
      unit_price_original, line_total_original, line_total_usd
    )
    VALUES (v_inv_id, 3, v_ship_other_id, 'Wrong shipment', 1, 'unit', 100.00, 100.00, 3.33);
  EXCEPTION WHEN OTHERS THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'FAIL: Cross-shipment invoice line should have been blocked.';
  END IF;

  -- Customer Payment (TRY at FX 25 -> 32,500 TRY worth $1,300)
  INSERT INTO public.payments (
    payment_ref, party_id, direction, payment_kind, method, payment_date,
    currency, amount_original, fx_rate, amount_usd, created_by
  )
  VALUES (
    'PAY-CL-1', v_client_id, 'in', 'client_receipt', 'bank_transfer', '2026-12-03',
    'TRY', 32500.00, 25.000000, 1300.00, v_acct_id
  ) RETURNING id INTO v_pay_client_id;

  -- Settle 15,000 TRY ($600 cash vs $500 booked = +$100 realized FX gain)
  INSERT INTO public.payment_allocations (
    payment_id, sales_invoice_id, amount_usd, settlement_fx_rate,
    settled_obligation_original, settled_obligation_usd, allocation_type, allocated_by
  )
  VALUES (
    v_pay_client_id, v_inv_id, 600.00, 25.000000,
    15000.00, 500.00, 'fifo_auto', v_acct_id
  );

  IF (SELECT gain_loss_usd FROM public.realized_fx_entries WHERE source_id = v_inv_id) <> 100.00 THEN
    RAISE EXCEPTION 'FAIL: Expected +$100.00 realized FX gain.';
  END IF;

  -- Credit Note test (must enforce invoice fx_rate = 30.000000)
  v_err_caught := false;
  BEGIN
    INSERT INTO public.financial_change_requests (
      request_ref, request_type, party_id, sales_invoice_id, currency,
      amount_original, fx_rate, amount_usd, reason, requested_by
    )
    VALUES (
      'FCR-BAD-CN', 'credit_note', v_client_id, v_inv_id, 'TRY',
      3000.00, 25.000000, 120.00, 'Wrong FX rate', v_acct_id
    );
  EXCEPTION WHEN OTHERS THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'FAIL: Credit note with mismatched fx_rate should have been rejected.';
  END IF;

  INSERT INTO public.financial_change_requests (
    request_ref, request_type, party_id, sales_invoice_id, currency,
    amount_original, fx_rate, amount_usd, reason, requested_by
  )
  VALUES (
    'FCR-CN-1', 'credit_note', v_client_id, v_inv_id, 'TRY',
    3000.00, 30.000000, 100.00, 'Volume discount', v_acct_id
  ) RETURNING id INTO v_fcr_cn_id;

  UPDATE public.financial_change_requests
  SET status = 'approved', reviewed_by = v_admin_id, reviewed_at = now()
  WHERE id = v_fcr_cn_id;

  INSERT INTO public.credit_notes (
    credit_note_ref, request_id, sales_invoice_id, client_id, issue_date,
    currency, amount_original, fx_rate, amount_usd, reason, approved_by, approved_at
  )
  VALUES (
    'CN-T1', v_fcr_cn_id, v_inv_id, v_client_id, '2026-12-04',
    'TRY', 3000.00, 30.000000, 100.00, 'Volume discount', v_admin_id, now()
  );

  -- Purchases + Operations Employee Submitted Expense (non-USD TRY auto-FX via RPC!)
  SELECT id INTO v_cat_id FROM public.expense_categories WHERE code = 'port_handling';
  INSERT INTO public.purchases (
    purchase_ref, vendor_id, shipment_id, purchase_date, currency,
    amount_original, fx_rate, amount_usd, description, created_by
  )
  VALUES (
    'PUR-T1', v_dual_vendor_fin_id, v_ship_active_id, '2026-12-01', 'USD',
    250.00, 1.0, 250.00, 'Sea Freight Share', v_acct_id
  ) RETURNING id INTO v_pur_id;

  -- Simulate operations_employee submitting 1,500 TRY expense via submit_pending_shipment_expense()
  SET LOCAL ROLE authenticated;
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated","aal":"aal1"}',
    true
  );

  SELECT s.id INTO v_exp_id
  FROM public.submit_pending_shipment_expense(
    'EXP-T1',
    v_dual_vendor_fin_id,
    v_ship_active_id,
    'at_mersin',
    v_cat_id,
    '2026-12-02',
    'TRY',
    1500.00,
    '44444444-4444-4444-8444-444444444444/exp-t1.pdf'
  ) AS s;

  RESET ROLE;
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}',
    true
  );

  -- Verify server snapshotted FX (1,500 TRY / 30 = $50.00) in v_shipment_expenses_financial
  IF (SELECT amount_usd FROM public.v_shipment_expenses_financial WHERE id = v_exp_id) <> 50.00 THEN
    RAISE EXCEPTION 'FAIL: Server-side FX lookup did not compute $50.00 for 1,500 TRY.';
  END IF;

  -- Pending expense cannot enter v_shipment_pnl yet
  SELECT * INTO v_pnl_rec FROM public.v_shipment_pnl WHERE shipment_id = v_ship_active_id;
  IF v_pnl_rec.revenue_usd <> 900.00 OR v_pnl_rec.direct_cost_usd <> 250.00 OR v_pnl_rec.gross_margin_usd <> 650.00 THEN
    RAISE EXCEPTION 'FAIL: v_shipment_pnl mismatch before expense approval (rev=%, cost=%, margin=%).',
      v_pnl_rec.revenue_usd, v_pnl_rec.direct_cost_usd, v_pnl_rec.gross_margin_usd;
  END IF;

  -- Approve via Accountant AAL2 RPC
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}',
    true
  );
  PERFORM public.review_shipment_expense(v_exp_id, 'approved', 'Verified official rate.');

  -- Switch back to Admin AAL2
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal2"}',
    true
  );

  -- ---------------------------------------------------------------------------
  -- Interest-Free, Fee-Free USD $10,000 Loan + Multi-Tranche + Sunk-Cost Cancel Test
  -- ---------------------------------------------------------------------------
  INSERT INTO public.loans (
    loan_ref, financier_id, shipment_id, purpose, loan_date, principal_usd, created_by
  )
  VALUES (
    'LOAN-T1', v_dual_vendor_fin_id, v_ship_cancel_id, 'Clear customs', '2026-12-01', 10000.00, v_acct_id
  ) RETURNING id INTO v_loan_id;

  SELECT * INTO v_loan_rec FROM public.v_loan_status WHERE loan_id = v_loan_id;
  IF v_loan_rec.disbursed_principal_usd <> 0 OR v_loan_rec.outstanding_principal_usd <> 0 OR v_loan_rec.loan_status <> 'Pending disbursement' THEN
    RAISE EXCEPTION 'FAIL: Undisbursed loan must carry $0 liability.';
  END IF;

  INSERT INTO public.payments (
    payment_ref, party_id, direction, payment_kind, disbursed_loan_id, method,
    payment_date, currency, amount_original, fx_rate, amount_usd, created_by
  )
  VALUES (
    'PAY-LD-1', v_dual_vendor_fin_id, 'in', 'loan_disbursement', v_loan_id, 'bank_transfer',
    '2026-12-02', 'USD', 4000.00, 1.0, 4000.00, v_acct_id
  ) RETURNING id INTO v_pay_disb1_id;

  -- Partial disbursement check: repaying $4,500 while only $4,000 is disbursed MUST fail
  INSERT INTO public.payments (
    payment_ref, party_id, direction, payment_kind, method, payment_date,
    currency, amount_original, fx_rate, amount_usd, created_by
  )
  VALUES (
    'PAY-LR-1', v_dual_vendor_fin_id, 'out', 'loan_repayment', 'bank_transfer', '2026-12-06',
    'USD', 4500.00, 1.0, 4500.00, v_acct_id
  ) RETURNING id INTO v_pay_repay_id;

  v_err_caught := false;
  BEGIN
    INSERT INTO public.payment_allocations (
      payment_id, loan_id, amount_usd, settlement_fx_rate,
      settled_obligation_original, settled_obligation_usd, allocation_type, allocated_by
    )
    VALUES (
      v_pay_repay_id, v_loan_id, 4500.00, 1.0, 4500.00, 4500.00, 'loan_repayment', v_acct_id
    );
  EXCEPTION WHEN OTHERS THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'FAIL: Repaying above disbursed principal ($4,500 > $4,000) should fail.';
  END IF;

  INSERT INTO public.payments (
    payment_ref, party_id, direction, payment_kind, disbursed_loan_id, method,
    payment_date, currency, amount_original, fx_rate, amount_usd, created_by
  )
  VALUES (
    'PAY-LD-2', v_dual_vendor_fin_id, 'in', 'loan_disbursement', v_loan_id, 'bank_transfer',
    '2026-12-04', 'USD', 6000.00, 1.0, 6000.00, v_acct_id
  ) RETURNING id INTO v_pay_disb2_id;

  -- Partial principal repayment ($3,500 from PAY-LR-1) -> outstanding must equal $6,500.00 ($1,000 unapplied)
  INSERT INTO public.payment_allocations (
    payment_id, loan_id, amount_usd, settlement_fx_rate,
    settled_obligation_original, settled_obligation_usd, allocation_type, allocated_by
  )
  VALUES (
    v_pay_repay_id, v_loan_id, 3500.00, 1.0, 3500.00, 3500.00, 'loan_repayment', v_acct_id
  );

  SELECT * INTO v_loan_rec FROM public.v_loan_status WHERE loan_id = v_loan_id;
  IF v_loan_rec.approved_principal_usd <> 10000.00
     OR v_loan_rec.disbursed_principal_usd <> 10000.00
     OR v_loan_rec.principal_repaid_usd <> 3500.00
     OR v_loan_rec.outstanding_principal_usd <> 6500.00 THEN
    RAISE EXCEPTION 'FAIL: Loan status reconciliation mismatch (outstanding=%).', v_loan_rec.outstanding_principal_usd;
  END IF;

  -- Sunk cost + Cancelled shipment test (keeps loan active!)
  INSERT INTO public.purchases (
    purchase_ref, vendor_id, shipment_id, purchase_date, currency,
    amount_original, fx_rate, amount_usd, description, created_by
  )
  VALUES (
    'PUR-SUNK-1', v_dual_vendor_fin_id, v_ship_cancel_id, '2026-12-02', 'USD',
    120.00, 1.0, 120.00, 'Non-refundable port charge', v_acct_id
  );

  INSERT INTO public.financial_change_requests (
    request_ref, request_type, shipment_id,
    impact_summary, impact_snapshot_hash, impact_snapshot_refreshed_at,
    impact_reviewed_confirmed, sunk_cost_exception_reason, reason, requested_by
  )
  VALUES (
    'FCR-SC-1', 'shipment_cancellation', v_ship_cancel_id,
    '{"sunk_purchases_usd": 120.00, "active_loans_outstanding_principal_usd": 6500.00}'::JSONB,
    'hash-v1', now(),
    true, 'Port fee non-recoverable per port authority receipt.', 'Supplier cancelled shipment.', v_acct_id
  ) RETURNING id INTO v_fcr_sc_id;

  UPDATE public.financial_change_requests
  SET status = 'approved', reviewed_by = v_admin_id, reviewed_at = now()
  WHERE id = v_fcr_sc_id;

  UPDATE public.shipments
  SET record_status = 'cancelled', cancelled_by = v_admin_id, cancelled_at = now(), cancellation_request_id = v_fcr_sc_id
  WHERE id = v_ship_cancel_id;

  IF EXISTS (SELECT 1 FROM public.v_shipment_pnl WHERE shipment_id = v_ship_cancel_id) THEN
    RAISE EXCEPTION 'FAIL: Cancelled shipment appeared in active v_shipment_pnl.';
  END IF;

  SELECT * INTO v_cancel_rec FROM public.v_cancelled_shipments WHERE shipment_id = v_ship_cancel_id;
  IF v_cancel_rec.non_recoverable_sunk_cost_usd <> 120.00 OR v_cancel_rec.active_loans_outstanding_principal_usd <> 6500.00 THEN
    RAISE EXCEPTION 'FAIL: v_cancelled_shipments sunk cost (%) or active loan (%) mismatch.',
      v_cancel_rec.non_recoverable_sunk_cost_usd, v_cancel_rec.active_loans_outstanding_principal_usd;
  END IF;

  -- Dual-role balances & 1:1 ledger reconciliation
  SELECT * INTO v_bal_rec FROM public.v_contact_balances WHERE contact_id = v_dual_vendor_fin_id;
  IF v_bal_rec.vendor_payable_usd <> 420.00 OR v_bal_rec.loan_payable_usd <> 6500.00 THEN
    RAISE EXCEPTION 'FAIL: Dual-role contact balance isolation mismatch (vendor=%, loan=%).',
      v_bal_rec.vendor_payable_usd, v_bal_rec.loan_payable_usd;
  END IF;

  SELECT running_balance_usd INTO v_ledger_bal
  FROM public.v_contact_ledger
  WHERE contact_id = v_dual_vendor_fin_id AND account_bucket = 'loan'
  ORDER BY entry_date DESC, sort_order DESC, event_id DESC
  LIMIT 1;
  IF v_bal_rec.loan_payable_usd <> (-1 * v_ledger_bal) THEN
    RAISE EXCEPTION 'FAIL: Loan balance (%) != -1 * loan ledger running balance (%).',
      v_bal_rec.loan_payable_usd, v_ledger_bal;
  END IF;

  SELECT running_balance_usd INTO v_ledger_bal
  FROM public.v_contact_ledger
  WHERE contact_id = v_dual_vendor_fin_id AND account_bucket = 'vendor'
  ORDER BY entry_date DESC, sort_order DESC, event_id DESC
  LIMIT 1;
  IF v_bal_rec.vendor_payable_usd <> (-1 * v_ledger_bal) THEN
    RAISE EXCEPTION 'FAIL: Vendor balance (%) != -1 * vendor ledger running balance (%).',
      v_bal_rec.vendor_payable_usd, v_ledger_bal;
  END IF;

  SELECT * INTO v_bal_rec FROM public.v_contact_balances WHERE contact_id = v_client_id;
  SELECT running_balance_usd INTO v_ledger_bal
  FROM public.v_contact_ledger
  WHERE contact_id = v_client_id AND account_bucket = 'customer'
  ORDER BY entry_date DESC, sort_order DESC, event_id DESC
  LIMIT 1;
  IF v_bal_rec.customer_balance_usd <> v_ledger_bal OR v_bal_rec.customer_credit_available_usd <> 700.00 THEN
    RAISE EXCEPTION 'FAIL: Customer balance/credit mismatch (bal=%, ledger=%, cred=%).',
      v_bal_rec.customer_balance_usd, v_ledger_bal, v_bal_rec.customer_credit_available_usd;
  END IF;

  -- Duplicate Opening Balances Guard
  INSERT INTO public.opening_balances (
    opening_ref, contact_id, balance_type, effective_date, currency,
    amount_original, fx_rate, amount_usd, reference, created_by
  )
  VALUES (
    'OB-T1', v_client_id, 'customer_receivable', '2026-01-01', 'USD',
    500.00, 1.0, 500.00, 'HIST-001', v_acct_id
  ) RETURNING id INTO v_ob1_id;

  INSERT INTO public.opening_balances (
    opening_ref, contact_id, balance_type, effective_date, currency,
    amount_original, fx_rate, amount_usd, reference, duplicate_warning_acknowledged, duplicate_warning_note, created_by
  )
  VALUES (
    'OB-T2', v_client_id, 'customer_receivable', '2026-01-01', 'USD',
    500.00, 1.0, 500.00, 'HIST-001', true, 'Separate historical balance voucher', v_acct_id
  ) RETURNING id INTO v_ob2_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Exhaustive Direct PostgREST / Authenticated Role Access & Column Isolation Tests
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_count INTEGER;
  v_err_caught BOOLEAN;
  v_any_exp_id BIGINT;
  v_any_payee_id BIGINT;
  v_any_ship_id BIGINT;
  v_any_cat_id BIGINT;
BEGIN
  SELECT id, payee_id, shipment_id, category_id
  INTO v_any_exp_id, v_any_payee_id, v_any_ship_id, v_any_cat_id
  FROM public.shipment_expenses LIMIT 1;

  -- Seed private storage test objects as postgres before switching to authenticated
  INSERT INTO storage.objects (bucket_id, name, owner, metadata)
  VALUES
    ('expense-receipts', '44444444-4444-4444-8444-444444444444/exp-t1.pdf', '44444444-4444-4444-8444-444444444444', '{"mimetype":"application/pdf"}'),
    ('expense-receipts', '22222222-2222-4222-8222-222222222222/acct-only.pdf', '22222222-2222-4222-8222-222222222222', '{"mimetype":"application/pdf"}')
  ON CONFLICT DO NOTHING;

  SET LOCAL ROLE authenticated;

  -- A) Admin at AAL1 (before MFA) must see 0 rows in views, audit_logs & blocked from all 4 expense RPCs
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated","aal":"aal1"}',
    true
  );
  SELECT COUNT(*) INTO v_count FROM public.v_contact_balances;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: AAL1 admin saw % rows in v_contact_balances.', v_count; END IF;
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_expenses_financial;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: AAL1 admin saw % rows in v_shipment_expenses_financial.', v_count; END IF;
  SELECT COUNT(*) INTO v_count FROM public.audit_logs;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: AAL1 admin saw % rows in audit_logs.', v_count; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM public.review_shipment_expense(v_any_exp_id, 'rejected', 'Should fail at AAL1');
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'FAIL: AAL1 admin executed review_shipment_expense.'; END IF;

  -- B) Accountant at AAL2: full views (via v_shipment_expenses_financial), ZERO direct base table access, blocked from admin RPCs
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated","aal":"aal2"}',
    true
  );
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_expenses_financial;
  IF v_count < 1 THEN RAISE EXCEPTION 'FAIL: AAL2 accountant should read v_shipment_expenses_financial.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_pnl;
  IF v_count < 1 THEN RAISE EXCEPTION 'FAIL: AAL2 accountant should read v_shipment_pnl (security_invoker).'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM id FROM public.shipment_expenses;
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'FAIL: Accountant queried base public.shipment_expenses directly.'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM public.reverse_approved_shipment_expense(v_any_exp_id, 1);
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'FAIL: Accountant executed reverse_approved_shipment_expense.'; END IF;

  v_err_caught := false;
  BEGIN
    UPDATE public.opening_balances
    SET approval_status = 'approved', approved_by = '22222222-2222-4222-8222-222222222222', approved_at = now()
    WHERE opening_ref = 'OB-T1';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_err_caught := true; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN
    RAISE EXCEPTION 'FAIL: Accountant was able to approve opening balance.';
  END IF;

  -- C) Operations Employee: ZERO direct access to shipment_expenses, ZERO FX/USD columns, ZERO finance RPCs, ZERO other-user receipts
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated","aal":"aal1"}',
    true
  );

  -- C1. Direct query & insert on base public.shipment_expenses + TRUNCATE MUST fail 42501
  v_err_caught := false;
  BEGIN
    PERFORM id, fx_rate, fx_rate_date, amount_usd FROM public.shipment_expenses;
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee queried public.shipment_expenses directly!'; END IF;

  v_err_caught := false;
  BEGIN
    INSERT INTO public.shipment_expenses (
      expense_ref, payee_id, shipment_id, stage, category_id, category,
      expense_date, currency, amount_original, fx_rate, amount_usd, submitted_by
    )
    VALUES ('EXP-FORGE', v_any_payee_id, v_any_ship_id, 'at_mersin', v_any_cat_id, 'port_handling', '2026-12-02', 'USD', 10, 1, 10, '44444444-4444-4444-8444-444444444444');
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee inserted directly into public.shipment_expenses!'; END IF;

  v_err_caught := false;
  BEGIN
    TRUNCATE TABLE public.sales_invoices CASCADE;
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: authenticated could TRUNCATE sales_invoices!'; END IF;

  -- Verify authenticated cannot SELECT (currval/last_value) or UPDATE (setval) any public sequence
  v_err_caught := false;
  BEGIN
    PERFORM last_value FROM public.sales_invoices_id_seq;
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: authenticated could SELECT public.sales_invoices_id_seq!'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM setval('public.sales_invoices_id_seq', 999999);
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: authenticated could UPDATE/setval public.sales_invoices_id_seq!'; END IF;

  -- C2. Confirm v_my_shipment_expenses has NO fx_rate column at runtime SQL execution
  v_err_caught := false;
  BEGIN
    EXECUTE 'SELECT fx_rate FROM public.v_my_shipment_expenses LIMIT 1';
  EXCEPTION WHEN undefined_column THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: fx_rate column existed on v_my_shipment_expenses!'; END IF;

  -- C3. Receipt storage path hijacking in submit_pending_shipment_expense blocked
  v_err_caught := false;
  BEGIN
    PERFORM * FROM public.submit_pending_shipment_expense(
      'EXP-HIJACK', v_any_payee_id, v_any_ship_id, 'at_mersin', v_any_cat_id,
      '2026-12-02', 'USD', 10.00, '22222222-2222-4222-8222-222222222222/acct-only.pdf'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    v_err_caught := true;
  END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee claimed another user receipt path!'; END IF;

  -- C4. All finance RPCs blocked for operations_employee
  v_err_caught := false;
  BEGIN
    PERFORM public.adjust_pending_expense_fx(v_any_exp_id, 35.0, '2026-12-02', 'Hack');
  EXCEPTION WHEN insufficient_privilege THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: ops called adjust_pending_expense_fx.'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM public.review_shipment_expense(v_any_exp_id, 'approved', 'Hack');
  EXCEPTION WHEN insufficient_privilege THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: ops called review_shipment_expense.'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM public.reverse_approved_shipment_expense(v_any_exp_id, 1);
  EXCEPTION WHEN insufficient_privilege THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: ops called reverse_approved_shipment_expense.'; END IF;

  -- C5. Financial tables, views & other-user storage blocked
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_expenses_financial;
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee read v_shipment_expenses_financial.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_pnl;
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee read v_shipment_pnl.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.fx_rates;
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee read fx_rates.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.contact_financial_profiles;
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee read contact_financial_profiles.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.audit_logs;
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee read audit_logs.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.contacts WHERE name = 'Pure Financier Capital';
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee read pure financier contact.'; END IF;
  SELECT COUNT(*) INTO v_count FROM storage.objects WHERE bucket_id = 'expense-receipts' AND name LIKE '22222222%';
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: operations_employee saw another user receipt in storage.objects.'; END IF;

  -- C6. Own non-FX view & own storage folder work cleanly
  SELECT COUNT(*) INTO v_count FROM public.v_my_shipment_expenses;
  IF v_count < 1 THEN RAISE EXCEPTION 'FAIL: operations_employee could not read own rows from v_my_shipment_expenses.'; END IF;
  SELECT COUNT(*) INTO v_count FROM storage.objects WHERE bucket_id = 'expense-receipts' AND name LIKE '44444444%';
  IF v_count < 1 THEN RAISE EXCEPTION 'FAIL: operations_employee could not read own receipt in storage.objects.'; END IF;

  -- C7. Self-elevation & last_login_at tamper blocked
  v_err_caught := false;
  BEGIN
    UPDATE public.users SET role = 'system_admin' WHERE id = '44444444-4444-4444-8444-444444444444';
  EXCEPTION WHEN OTHERS THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'FAIL: operations_employee escalated own role.'; END IF;

  v_err_caught := false;
  BEGIN
    UPDATE public.users SET last_login_at = now() WHERE id = '44444444-4444-4444-8444-444444444444';
  EXCEPTION WHEN OTHERS THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'FAIL: operations_employee modified last_login_at.'; END IF;

  -- D) Operations Manager: reads all financial views, blocked from all mutation RPCs & audit_logs
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated","aal":"aal1"}',
    true
  );
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_pnl;
  IF v_count < 1 THEN RAISE EXCEPTION 'FAIL: operations_manager should view v_shipment_pnl.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_expenses_financial;
  IF v_count < 1 THEN RAISE EXCEPTION 'FAIL: operations_manager should view v_shipment_expenses_financial.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.audit_logs;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: operations_manager must not see audit_logs.'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM * FROM public.submit_pending_shipment_expense(
      'EXP-MGR', v_any_payee_id, v_any_ship_id, 'at_mersin', v_any_cat_id, '2026-12-02', 'USD', 10.00, NULL
    );
  EXCEPTION WHEN insufficient_privilege THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: operations_manager called submit_pending_shipment_expense.'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM public.review_shipment_expense(v_any_exp_id, 'rejected', 'Mgr read-only');
  EXCEPTION WHEN insufficient_privilege THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: operations_manager called review_shipment_expense.'; END IF;

  -- E) Read-only Employee: zero expenses, zero storage receipts, zero views, zero RPCs
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated","aal":"aal1"}',
    true
  );
  SELECT COUNT(*) INTO v_count FROM public.v_my_shipment_expenses;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: read_only_employee accessed v_my_shipment_expenses.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.v_shipment_expenses_financial;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: read_only_employee accessed v_shipment_expenses_financial.'; END IF;
  SELECT COUNT(*) INTO v_count FROM public.v_contact_balances;
  IF v_count <> 0 THEN RAISE EXCEPTION 'FAIL: read_only_employee accessed v_contact_balances.'; END IF;
  SELECT COUNT(*) INTO v_count FROM storage.objects WHERE bucket_id = 'expense-receipts';
  IF v_count <> 0 THEN RAISE EXCEPTION 'SECURITY FAIL: read_only_employee saw expense-receipts in storage.'; END IF;

  v_err_caught := false;
  BEGIN
    PERFORM * FROM public.submit_pending_shipment_expense(
      'EXP-RO', v_any_payee_id, v_any_ship_id, 'at_mersin', v_any_cat_id, '2026-12-02', 'USD', 10.00, NULL
    );
  EXCEPTION WHEN insufficient_privilege THEN v_err_caught := true; END;
  IF NOT v_err_caught THEN RAISE EXCEPTION 'SECURITY FAIL: read_only_employee called submit_pending_shipment_expense.'; END IF;

  RESET ROLE;
END;
$$;

ROLLBACK;
