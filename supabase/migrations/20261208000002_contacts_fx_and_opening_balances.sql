-- Migration 02: Contacts, Financial Profiles, Opening Balances & FX Rates
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 1. Base Table #3: public.contacts
-- ---------------------------------------------------------------------------

CREATE TABLE public.contacts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL CHECK (LENGTH(BTRIM(name)) > 0),
  phone TEXT NULL,
  country TEXT NULL,
  city TEXT NULL,
  address TEXT NULL,
  operational_notes TEXT NULL,
  is_client BOOLEAN NOT NULL DEFAULT false,
  is_vendor BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_contacts_name_normalized ON public.contacts (LOWER(BTRIM(name)));
CREATE INDEX idx_contacts_flags_active ON public.contacts (is_client, is_vendor, is_active);

CREATE TRIGGER trg_contacts_updated_at
  BEFORE UPDATE ON public.contacts
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_contacts_no_delete
  BEFORE DELETE ON public.contacts
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 2. Base Table #4: public.contact_financial_profiles (Optional 1:0..1 split)
-- ---------------------------------------------------------------------------

CREATE TABLE public.contact_financial_profiles (
  contact_id BIGINT PRIMARY KEY REFERENCES public.contacts(id) ON DELETE RESTRICT,
  is_financier BOOLEAN NOT NULL DEFAULT false,
  default_currency TEXT NOT NULL DEFAULT 'USD' CHECK (default_currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  collection_policy TEXT NOT NULL DEFAULT 'standard' CHECK (collection_policy IN ('standard', 'relationship', 'no_chase')),
  credit_limit_usd NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (credit_limit_usd >= 0),
  relationship_since SMALLINT NULL CHECK (relationship_since IS NULL OR (relationship_since BETWEEN 1950 AND 2100)),
  financial_notes TEXT NULL,
  updated_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_cfp_financier_policy ON public.contact_financial_profiles (is_financier, collection_policy);

CREATE TRIGGER trg_cfp_updated_at
  BEFORE UPDATE ON public.contact_financial_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_cfp_no_delete
  BEFORE DELETE ON public.contact_financial_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 3. Base Table #5: public.opening_balances
-- ---------------------------------------------------------------------------

CREATE TABLE public.opening_balances (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  opening_ref TEXT NOT NULL UNIQUE CHECK (LENGTH(BTRIM(opening_ref)) > 0),
  contact_id BIGINT NOT NULL REFERENCES public.contacts(id) ON DELETE RESTRICT,
  balance_type TEXT NOT NULL CHECK (
    balance_type IN (
      'customer_receivable',
      'customer_credit',
      'vendor_payable',
      'vendor_credit',
      'loan_payable'
    )
  ),
  effective_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  amount_original NUMERIC(20, 2) NOT NULL CHECK (amount_original > 0),
  fx_rate NUMERIC(18, 6) NOT NULL CHECK (fx_rate > 0),
  amount_usd NUMERIC(18, 2) NOT NULL CHECK (amount_usd > 0),
  reference TEXT NULL,
  notes TEXT NULL,
  duplicate_warning_acknowledged BOOLEAN NOT NULL DEFAULT false,
  duplicate_warning_note TEXT NULL,
  approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_by UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ NULL,
  approval_note TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_ob_loan_usd_only CHECK (balance_type <> 'loan_payable' OR currency = 'USD'),
  CONSTRAINT chk_ob_usd_parity CHECK (currency <> 'USD' OR (fx_rate = 1 AND amount_original = amount_usd)),
  CONSTRAINT chk_ob_amount_usd_math CHECK (amount_usd = ROUND(amount_original / fx_rate, 2)),
  CONSTRAINT chk_ob_ref_or_notes CHECK (NULLIF(BTRIM(reference), '') IS NOT NULL OR NULLIF(BTRIM(notes), '') IS NOT NULL),
  CONSTRAINT chk_ob_approval_completeness CHECK (approval_status = 'pending' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  CONSTRAINT chk_ob_rejection_note CHECK (approval_status <> 'rejected' OR NULLIF(BTRIM(approval_note), '') IS NOT NULL)
);

CREATE INDEX idx_ob_contact_type_status_date ON public.opening_balances (contact_id, balance_type, approval_status, effective_date);
CREATE INDEX idx_ob_contact_type_amount ON public.opening_balances (contact_id, balance_type, amount_original);
CREATE INDEX idx_ob_status_date ON public.opening_balances (approval_status, effective_date);

CREATE TRIGGER trg_opening_balances_updated_at
  BEFORE UPDATE ON public.opening_balances
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TRIGGER trg_opening_balances_no_delete
  BEFORE DELETE ON public.opening_balances
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

-- ---------------------------------------------------------------------------
-- 4. Base Table #6: public.fx_rates
-- ---------------------------------------------------------------------------

CREATE TABLE public.fx_rates (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rate_date DATE NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'TRY', 'EUR', 'SYP')),
  units_per_usd NUMERIC(18, 6) NOT NULL CHECK (units_per_usd > 0),
  entered_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_fx_rates_date_currency UNIQUE (rate_date, currency),
  CONSTRAINT chk_fx_rates_usd_one CHECK (currency <> 'USD' OR units_per_usd = 1)
);

CREATE INDEX idx_fx_rates_currency_date ON public.fx_rates (currency, rate_date DESC);

CREATE TRIGGER trg_fx_rates_no_delete
  BEFORE DELETE ON public.fx_rates
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_delete();

CREATE OR REPLACE FUNCTION public.tg_fx_rates_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.write_audit_log(
      'fx_rate_created',
      'fx_rates',
      NEW.id::TEXT,
      NULL,
      NULL,
      jsonb_build_object('rate_date', NEW.rate_date, 'currency', NEW.currency, 'units_per_usd', NEW.units_per_usd)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM public.write_audit_log(
      'fx_rate_updated',
      'fx_rates',
      NEW.id::TEXT,
      NULL,
      jsonb_build_object('rate_date', OLD.rate_date, 'currency', OLD.currency, 'units_per_usd', OLD.units_per_usd),
      jsonb_build_object('rate_date', NEW.rate_date, 'currency', NEW.currency, 'units_per_usd', NEW.units_per_usd)
    );
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_fx_rates_audit
  AFTER INSERT OR UPDATE ON public.fx_rates
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_fx_rates_audit();
