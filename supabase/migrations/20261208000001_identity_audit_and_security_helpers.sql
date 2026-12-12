-- Migration 01: Identity, Security Helpers, RBAC Role Resolution & Append-Only Audit Logs
-- Phase 1 Audited Specification (Draft v10 - Interest-Free & Fee-Free Loans)

-- ---------------------------------------------------------------------------
-- 1. Generic Trigger Helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_block_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Hard DELETE is prohibited on %; use controlled cancellation, reversal, or deactivation workflows.', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_block_update_or_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION '% records are strictly append-only/immutable and cannot be modified or deleted.', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Base Table #1: public.users (1:1 with auth.users)
-- ---------------------------------------------------------------------------

CREATE TABLE public.users (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL CHECK (LENGTH(BTRIM(full_name)) > 0),
  role TEXT NOT NULL CHECK (
    role IN (
      'system_admin',
      'operations_manager',
      'accountant',
      'operations_employee',
      'read_only_employee'
    )
  ),
  preferred_language TEXT NOT NULL DEFAULT 'tr' CHECK (preferred_language IN ('tr', 'ar')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  last_login_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_users_email_lower ON public.users (LOWER(email));
CREATE INDEX idx_users_role_active ON public.users (role, is_active);

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Security Helpers (Owned by migration role; never reads user_metadata)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.current_app_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.role
  FROM public.users AS u
  WHERE u.id = auth.uid()
    AND u.is_active = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_app_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_app_role() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_mfa_satisfied()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN public.current_app_role() IS NULL THEN false
    WHEN public.current_app_role() IN ('system_admin', 'accountant') THEN
      COALESCE(auth.jwt() ->> 'aal', '') = 'aal2'
    ELSE true
  END;
$$;

REVOKE ALL ON FUNCTION public.is_mfa_satisfied() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_mfa_satisfied() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_authenticated_request()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (
    COALESCE(
      NULLIF(current_setting('role', true), 'none'),
      auth.jwt() ->> 'role',
      ''
    ) = 'authenticated'
    OR auth.uid() IS NOT NULL
  );
$$;

REVOKE ALL ON FUNCTION public.is_authenticated_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_authenticated_request() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Base Table #2: public.audit_logs (Append-Only)
-- ---------------------------------------------------------------------------

CREATE TABLE public.audit_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_user_id UUID NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_role TEXT NULL,
  action TEXT NOT NULL CHECK (LENGTH(BTRIM(action)) > 0),
  entity_type TEXT NOT NULL CHECK (LENGTH(BTRIM(entity_type)) > 0),
  entity_id TEXT NOT NULL CHECK (LENGTH(BTRIM(entity_id)) > 0),
  reason TEXT NULL,
  before_values JSONB NULL,
  after_values JSONB NULL,
  metadata JSONB NULL
);

CREATE INDEX idx_audit_logs_occurred_at ON public.audit_logs (occurred_at DESC);
CREATE INDEX idx_audit_logs_entity ON public.audit_logs (entity_type, entity_id, occurred_at DESC);
CREATE INDEX idx_audit_logs_actor ON public.audit_logs (actor_user_id, occurred_at DESC);
CREATE INDEX idx_audit_logs_action ON public.audit_logs (action, occurred_at DESC);

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_block_update_or_delete();

-- Revoke direct client writes on audit_logs; inserts happen strictly via SECURITY DEFINER helpers/triggers.
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.write_audit_log(
  p_action TEXT,
  p_entity_type TEXT,
  p_entity_id TEXT,
  p_reason TEXT DEFAULT NULL,
  p_before_values JSONB DEFAULT NULL,
  p_after_values JSONB DEFAULT NULL,
  p_metadata JSONB DEFAULT NULL,
  p_actor_user_id UUID DEFAULT auth.uid(),
  p_actor_role TEXT DEFAULT public.current_app_role()
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.audit_logs (
    actor_user_id,
    actor_role,
    action,
    entity_type,
    entity_id,
    reason,
    before_values,
    after_values,
    metadata
  )
  VALUES (
    p_actor_user_id,
    p_actor_role,
    p_action,
    p_entity_type,
    p_entity_id,
    p_reason,
    p_before_values,
    p_after_values,
    p_metadata
  );
END;
$$;

REVOKE ALL ON FUNCTION public.write_audit_log(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, JSONB, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_audit_log(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB, JSONB, UUID, TEXT) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. User Governance, Self-Elevation Guard & Audit Logging Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.tg_users_before_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_caller_role TEXT := public.current_app_role();
  v_is_authenticated_client BOOLEAN := public.is_authenticated_request();
  v_remaining_admins INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Hard DELETE on public.users is prohibited; set is_active = false instead.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_is_authenticated_client AND (v_caller_role IS DISTINCT FROM 'system_admin' OR NOT public.is_mfa_satisfied()) THEN
      RAISE EXCEPTION 'Only an AAL2-verified system_admin may create user profiles.'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Immutable user identity fields cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  IF v_is_authenticated_client THEN
    IF v_caller_role = 'system_admin' AND public.is_mfa_satisfied() THEN
      NULL; -- Permitted to administer accounts, subject to last-admin guard below.
    ELSIF v_caller_id IS NOT NULL AND v_caller_id = OLD.id THEN
      -- Self-update allowed strictly for preferred_language only.
      IF NEW.role IS DISTINCT FROM OLD.role
         OR NEW.is_active IS DISTINCT FROM OLD.is_active
         OR NEW.email IS DISTINCT FROM OLD.email
         OR NEW.full_name IS DISTINCT FROM OLD.full_name
         OR NEW.last_login_at IS DISTINCT FROM OLD.last_login_at THEN
        RAISE EXCEPTION 'Users may only modify their own preferred_language; role, activation, email, name, and login metadata require system_admin.'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unauthorized update to public.users.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Prevent leaving the system with zero active system_admin accounts (lock rows against concurrent demotions).
  IF OLD.role = 'system_admin' AND OLD.is_active = true AND (NEW.role <> 'system_admin' OR NEW.is_active = false) THEN
    PERFORM 1 FROM public.users u WHERE u.role = 'system_admin' AND u.is_active = true FOR UPDATE;

    SELECT COUNT(*) INTO v_remaining_admins
    FROM public.users u
    WHERE u.role = 'system_admin'
      AND u.is_active = true
      AND u.id <> OLD.id;

    IF v_remaining_admins < 1 THEN
      RAISE EXCEPTION 'Cannot demote or deactivate the last active system_admin.'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_users_before_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_users_before_write();

CREATE OR REPLACE FUNCTION public.tg_users_audit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.write_audit_log(
      'user_created',
      'users',
      NEW.id::TEXT,
      NULL,
      NULL,
      jsonb_build_object('email', NEW.email, 'full_name', NEW.full_name, 'role', NEW.role, 'is_active', NEW.is_active, 'preferred_language', NEW.preferred_language)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.is_active IS DISTINCT FROM OLD.is_active
       OR NEW.preferred_language IS DISTINCT FROM OLD.preferred_language
       OR NEW.email IS DISTINCT FROM OLD.email
       OR NEW.full_name IS DISTINCT FROM OLD.full_name THEN
      PERFORM public.write_audit_log(
        CASE
          WHEN NEW.role IS DISTINCT FROM OLD.role THEN 'user_role_changed'
          WHEN NEW.is_active IS DISTINCT FROM OLD.is_active THEN 'user_status_changed'
          ELSE 'user_updated'
        END,
        'users',
        NEW.id::TEXT,
        NULL,
        jsonb_build_object('email', OLD.email, 'full_name', OLD.full_name, 'role', OLD.role, 'is_active', OLD.is_active, 'preferred_language', OLD.preferred_language),
        jsonb_build_object('email', NEW.email, 'full_name', NEW.full_name, 'role', NEW.role, 'is_active', NEW.is_active, 'preferred_language', NEW.preferred_language)
      );
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_users_audit
  AFTER INSERT OR UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_users_audit();
