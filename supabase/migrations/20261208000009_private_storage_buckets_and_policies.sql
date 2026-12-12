-- Migration 09: Private Storage Buckets & Role-Verified RLS Policies
-- Phase 1 Audited Specification (Draft v10 - PDF/JPG/PNG <= 10 MB; Zero Public URLs; Signed URL TTL <= 5 min)

-- ---------------------------------------------------------------------------
-- 1. Create / Enforce Private Storage Buckets
-- ---------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'shipment-documents',
    'shipment-documents',
    false,
    10485760,
    ARRAY['application/pdf', 'image/jpeg', 'image/png']::TEXT[]
  ),
  (
    'expense-receipts',
    'expense-receipts',
    false,
    10485760,
    ARRAY['application/pdf', 'image/jpeg', 'image/png']::TEXT[]
  )
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png']::TEXT[];

-- ---------------------------------------------------------------------------
-- 2. Storage Object RLS: shipment-documents (Private Operational Docs)
-- ---------------------------------------------------------------------------

CREATE POLICY storage_shipment_docs_select
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'shipment-documents'
    AND public.current_app_role() IN (
      'system_admin',
      'operations_manager',
      'accountant',
      'operations_employee',
      'read_only_employee'
    )
    AND public.is_mfa_satisfied()
  );

CREATE POLICY storage_shipment_docs_insert
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'shipment-documents'
    AND public.current_app_role() IN ('system_admin', 'operations_employee')
    AND public.is_mfa_satisfied()
  );

-- ---------------------------------------------------------------------------
-- 3. Storage Object RLS: expense-receipts (Private Expense Receipts)
-- ---------------------------------------------------------------------------

CREATE POLICY storage_expense_receipts_select_finance_mgmt
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'expense-receipts'
    AND public.current_app_role() IN ('system_admin', 'operations_manager', 'accountant')
    AND public.is_mfa_satisfied()
  );

CREATE POLICY storage_expense_receipts_select_ops_own
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'expense-receipts'
    AND public.current_app_role() = 'operations_employee'
    AND public.is_mfa_satisfied()
    AND (storage.foldername(name))[1] = auth.uid()::TEXT
  );

CREATE POLICY storage_expense_receipts_insert
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'expense-receipts'
    AND (
      (public.current_app_role() IN ('system_admin', 'accountant') AND public.is_mfa_satisfied())
      OR (
        public.current_app_role() = 'operations_employee'
        AND public.is_mfa_satisfied()
        AND (storage.foldername(name))[1] = auth.uid()::TEXT
      )
    )
  );
