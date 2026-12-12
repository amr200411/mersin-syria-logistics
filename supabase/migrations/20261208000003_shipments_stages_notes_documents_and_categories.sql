-- Migration 03: Shipments, Stage Events, Notes, Documents & Predefined Expense Categories
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 1. Base Table #7: public.shipments
-- ---------------------------------------------------------------------------

CREATE TABLE public.shipments (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ref_code TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(ref_code)) > 0),
  origin_country TEXT NOT NULL CHECK (LENGTH(BTRIM(origin_country)) > 0),
  port_of_entry TEXT NOT NULL DEFAULT 'Mersin',
  border_crossing TEXT NULL,
  destination_city TEXT NOT NULL CHECK (LENGTH(BTRIM(destination_city)) > 0),
  destination_country TEXT NOT NULL DEFAULT 'Syria',
  carrier_contact_id BIGINT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  containers INTEGER NOT NULL DEFAULT 0 CHECK (containers >= 0),
  weight_kg NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (weight_kg >= 0),
  goods_description TEXT NOT NULL CHECK (LENGTH(BTRIM(goods_description)) > 0),
  etd_origin DATE NULL,
  ata_mersin DATE NULL,
  customs_cleared_date DATE NULL,
  border_crossed_date DATE NULL,
  delivered_date DATE NULL,
  current_stage TEXT NOT NULL DEFAULT 'at_origin' CHECK (
    current_stage IN (
      'at_origin',
      'at_sea',
      'at_mersin',
      'customs_clearance',
      'crossing',
      'delivered'
    )
  ),
  record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'cancelled')),
  cancelled_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  cancelled_at TIMESTAMPTZ NULL,
  cancellation_request_id BIGINT NULL, -- FK -> financial_change_requests(id) added in Migration 05
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_shipments_cancel_consistency CHECK (
    (record_status = 'active' AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancellation_request_id IS NULL)
    OR (record_status = 'cancelled' AND cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL AND cancellation_request_id IS NOT NULL)
  )
);

CREATE INDEX idx_shipments_stage_status ON public.shipments (current_stage, record_status);
CREATE INDEX idx_shipments_dest_etd ON public.shipments (destination_city, etd_origin DESC);
CREATE INDEX idx_shipments_carrier ON public.shipments (carrier_contact_id);

CREATE TRIGGER trg_shipments_updated_at
  BEFORE UPDATE ON public.shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_shipments_no_delete
  BEFORE DELETE ON public.shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 2. Base Table #8: public.shipment_stage_events (Append-Only + Admin Corrections)
-- ---------------------------------------------------------------------------

CREATE TABLE public.shipment_stage_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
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
  event_date DATE NOT NULL,
  event_kind TEXT NOT NULL DEFAULT 'progression' CHECK (event_kind IN ('progression', 'correction')),
  corrects_event_id BIGINT NULL REFERENCES public.shipment_stage_events(id) ON DELETE RESTRICT,
  correction_reason TEXT NULL,
  approved_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  note TEXT NULL,
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_sse_kind_consistency CHECK (
    (event_kind = 'progression' AND corrects_event_id IS NULL AND approved_by IS NULL)
    OR (
      event_kind = 'correction'
      AND corrects_event_id IS NOT NULL
      AND approved_by IS NOT NULL
      AND NULLIF(BTRIM(correction_reason), '') IS NOT NULL
    )
  )
);

CREATE INDEX idx_sse_shipment_date_id ON public.shipment_stage_events (shipment_id, event_date, id);

CREATE TRIGGER trg_sse_immutable
  BEFORE UPDATE OR DELETE ON public.shipment_stage_events
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_update_or_delete();

CREATE OR REPLACE FUNCTION public.stage_rank(p_stage TEXT)
RETURNS SMALLINT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE p_stage
    WHEN 'at_origin' THEN 1
    WHEN 'at_sea' THEN 2
    WHEN 'at_mersin' THEN 3
    WHEN 'customs_clearance' THEN 4
    WHEN 'crossing' THEN 5
    WHEN 'delivered' THEN 6
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION public.stage_rank(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stage_rank(TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.tg_sse_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_shipment public.shipments%ROWTYPE;
  v_target_event public.shipment_stage_events%ROWTYPE;
  v_event_count BIGINT;
  v_caller_role TEXT := public.current_app_role();
  v_is_authenticated_client BOOLEAN := public.is_authenticated_request();
BEGIN
  SELECT * INTO v_shipment
  FROM public.shipments s
  WHERE s.id = NEW.shipment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target shipment % does not exist.', NEW.shipment_id;
  END IF;

  IF v_shipment.record_status <> 'active' THEN
    RAISE EXCEPTION 'Cannot add stage events to cancelled shipment %.', v_shipment.ref_code
      USING ERRCODE = '23514';
  END IF;

  IF NEW.event_kind = 'progression' THEN
    IF v_is_authenticated_client AND v_caller_role NOT IN ('system_admin', 'operations_employee') THEN
      RAISE EXCEPTION 'Only operations_employee or system_admin may record stage progression events.'
        USING ERRCODE = '42501';
    END IF;

    SELECT COUNT(*) INTO v_event_count
    FROM public.shipment_stage_events sse
    WHERE sse.shipment_id = NEW.shipment_id;

    IF v_event_count = 0 AND NEW.stage = v_shipment.current_stage THEN
      NULL; -- Allows recording the initial stage event matching newly created shipment.current_stage.
    ELSIF public.stage_rank(NEW.stage) <> public.stage_rank(v_shipment.current_stage) + 1 THEN
      RAISE EXCEPTION 'Invalid stage progression from % to % on shipment %; sequential order required.',
        v_shipment.current_stage, NEW.stage, v_shipment.ref_code
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.shipments
    SET current_stage = NEW.stage
    WHERE id = NEW.shipment_id;
  ELSE
    -- event_kind = 'correction'
    IF v_is_authenticated_client AND (v_caller_role IS DISTINCT FROM 'system_admin' OR NOT public.is_mfa_satisfied()) THEN
      RAISE EXCEPTION 'Exceptional stage correction events require an AAL2-verified system_admin.'
        USING ERRCODE = '42501';
    END IF;

    IF auth.uid() IS NOT NULL THEN
      NEW.approved_by := auth.uid();
    END IF;

    SELECT * INTO v_target_event
    FROM public.shipment_stage_events sse
    WHERE sse.id = NEW.corrects_event_id;

    IF NOT FOUND OR v_target_event.shipment_id <> NEW.shipment_id THEN
      RAISE EXCEPTION 'corrects_event_id % must belong to shipment %.', NEW.corrects_event_id, NEW.shipment_id
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.shipments
    SET current_stage = NEW.stage
    WHERE id = NEW.shipment_id;

    PERFORM public.write_audit_log(
      'shipment_stage_corrected',
      'shipment_stage_events',
      v_shipment.ref_code,
      NEW.correction_reason,
      jsonb_build_object('previous_stage', v_shipment.current_stage, 'corrected_event_id', NEW.corrects_event_id, 'corrected_event_stage', v_target_event.stage),
      jsonb_build_object('new_stage', NEW.stage, 'event_date', NEW.event_date),
      jsonb_build_object('shipment_id', NEW.shipment_id, 'corrects_event_id', NEW.corrects_event_id, 'approved_by', NEW.approved_by)
    );
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sse_before_insert
  BEFORE INSERT ON public.shipment_stage_events
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_sse_before_insert();

-- ---------------------------------------------------------------------------
-- 3. Base Table #9: public.shipment_notes
-- ---------------------------------------------------------------------------

CREATE TABLE public.shipment_notes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  content TEXT NOT NULL CHECK (LENGTH(BTRIM(content)) > 0),
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shipment_notes_shipment_created ON public.shipment_notes (shipment_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.tg_require_active_shipment()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_status TEXT;
BEGIN
  SELECT s.record_status INTO v_status
  FROM public.shipments s
  WHERE s.id = NEW.shipment_id;

  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'Operation blocked: shipment % is not active.', NEW.shipment_id
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'shipment_notes' THEN
    IF NEW.shipment_id IS DISTINCT FROM OLD.shipment_id
       OR NEW.created_by IS DISTINCT FROM OLD.created_by
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Immutable shipment_notes authorship and parent linkage cannot be modified.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_shipment_notes_active_shipment
  BEFORE INSERT OR UPDATE ON public.shipment_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_require_active_shipment();

CREATE TRIGGER trg_shipment_notes_updated_at
  BEFORE UPDATE ON public.shipment_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_shipment_notes_no_delete
  BEFORE DELETE ON public.shipment_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 4. Base Table #10: public.shipment_documents (Private Bucket Only)
-- ---------------------------------------------------------------------------

CREATE TABLE public.shipment_documents (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id BIGINT NOT NULL REFERENCES public.shipments(id) ON DELETE RESTRICT,
  file_name TEXT NOT NULL CHECK (LENGTH(BTRIM(file_name)) > 0),
  document_type TEXT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  file_size_bytes BIGINT NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 10485760),
  storage_path TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(storage_path)) > 0),
  uploaded_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_shipment_docs_shipment_created ON public.shipment_documents (shipment_id, created_at DESC);

CREATE TRIGGER trg_shipment_docs_active_shipment
  BEFORE INSERT ON public.shipment_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_require_active_shipment();

CREATE TRIGGER trg_shipment_docs_no_delete
  BEFORE DELETE ON public.shipment_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 5. Base Table #14: public.expense_categories + Predefined Phase 1 Seed
-- ---------------------------------------------------------------------------

CREATE TABLE public.expense_categories (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(code)) > 0),
  name_tr TEXT NOT NULL CHECK (LENGTH(BTRIM(name_tr)) > 0),
  name_ar TEXT NOT NULL CHECK (LENGTH(BTRIM(name_ar)) > 0),
  default_stage TEXT NULL CHECK (
    default_stage IS NULL
    OR default_stage IN (
      'at_origin',
      'at_sea',
      'at_mersin',
      'customs_clearance',
      'crossing',
      'delivered'
    )
  ),
  is_system_seeded BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_expense_categories_updated_at
  BEFORE UPDATE ON public.expense_categories
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_expense_categories_no_delete
  BEFORE DELETE ON public.expense_categories
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

CREATE OR REPLACE FUNCTION public.tg_expense_categories_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NOT NEW.is_system_seeded THEN
    PERFORM public.write_audit_log(
      'expense_category_created',
      'expense_categories',
      NEW.code,
      NULL,
      NULL,
      jsonb_build_object('code', NEW.code, 'name_tr', NEW.name_tr, 'name_ar', NEW.name_ar, 'default_stage', NEW.default_stage, 'is_active', NEW.is_active)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM public.write_audit_log(
      'expense_category_updated',
      'expense_categories',
      NEW.code,
      NULL,
      jsonb_build_object('code', OLD.code, 'name_tr', OLD.name_tr, 'name_ar', OLD.name_ar, 'default_stage', OLD.default_stage, 'is_active', OLD.is_active),
      jsonb_build_object('code', NEW.code, 'name_tr', NEW.name_tr, 'name_ar', NEW.name_ar, 'default_stage', NEW.default_stage, 'is_active', NEW.is_active)
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_expense_categories_audit
  AFTER INSERT OR UPDATE ON public.expense_categories
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_expense_categories_audit();

INSERT INTO public.expense_categories (code, name_tr, name_ar, default_stage, is_system_seeded, is_active, created_by)
VALUES
  ('demurrage',          'Demoraj / Ardiye Cezası',       'أرضية وغرامة تأخير (ديموراج)', 'at_mersin',         true, true, NULL),
  ('terminal_fee',       'Terminal Ücreti',               'رسوم المحطة / التيرمينال',     'at_mersin',         true, true, NULL),
  ('unloading',          'Tahliye Ücreti',                'أجور التفريغ',                  'at_mersin',         true, true, NULL),
  ('port_handling',      'Liman Elleçleme',               'مناولة الميناء',                'at_mersin',         true, true, NULL),
  ('customs_duty',       'Gümrük Vergisi ve Harçlar',     'الرسوم والضرائب الجمركية',     'customs_clearance', true, true, NULL),
  ('inspection',         'Muayene ve Kontrol',            'رسوم الفحص والتفتيش',           'customs_clearance', true, true, NULL),
  ('warehouse_storage',  'Antrepo / Depolama',            'تخزين المستودع / الأنتريبو',    'customs_clearance', true, true, NULL),
  ('broker_fee',         'Gümrük Müşavirlik Ücreti',      'أتعاب المخلص الجمركي',          'customs_clearance', true, true, NULL),
  ('transit_permit',     'Transit Geçiş İzni',            'تصريح العبور (ترانزيت)',       'crossing',          true, true, NULL),
  ('escort',             'Eskort / Refakat Ücreti',       'أجور المرافقة والحماية',        'crossing',          true, true, NULL),
  ('border_fee',         'Sınır Kapısı Ücreti',           'رسوم المعبر الحدودي',           'crossing',          true, true, NULL),
  ('offloading',         'Varış Boşaltma Ücreti',         'أجور التنزيل عند الوصول',       'delivered',         true, true, NULL),
  ('last_mile_delivery', 'Son Aşama Dağıtım',             'التوصيل النهائي',               'delivered',         true, true, NULL),
  ('inland_trucking',    'Karayolu İç Nakliye',           'النقل البري الداخلي',           'crossing',          true, true, NULL)
ON CONFLICT (code) DO NOTHING;
