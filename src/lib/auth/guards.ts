import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { ACTIVITY_COOKIE_NAME } from "@/lib/supabase/cookies";
import { createClient } from "@/lib/supabase/server";
import { AuthzError } from "./errors";
import { type AppRole } from "./roles";
import { type AuthContext, resolveAuthContext } from "./session";

export interface RequireAuthOptions {
  /**
   * Set true ONLY on MFA enrollment/challenge/verify/session-inspection/logout endpoints
   * so AAL1 privileged users can complete MFA without gaining access to application operations.
   */
  allowUnverifiedMfa?: boolean;
  supabase?: SupabaseClient;
  lastActivityCookie?: string;
}

export interface RequireRoleOptions extends RequireAuthOptions {
  /**
   * Forces AAL2 even if a role only has optional MFA (e.g. step-up confirmation).
   */
  requireAal2?: boolean;
}

async function resolveContextFromOptions(
  options?: RequireAuthOptions,
): Promise<AuthContext> {
  if (options?.supabase) {
    return resolveAuthContext(options.supabase, {
      lastActivityCookie: options.lastActivityCookie,
    });
  }

  const [supabase, cookieStore] = await Promise.all([createClient(), cookies()]);
  const lastActivityCookie =
    options?.lastActivityCookie ?? cookieStore.get(ACTIVITY_COOKIE_NAME)?.value;

  return resolveAuthContext(supabase, { lastActivityCookie });
}

export function assertMfaSatisfied(ctx: AuthContext): void {
  if (ctx.mfaSatisfied) {
    return;
  }

  if (ctx.mfaStatus === "enrollment_required") {
    throw new AuthzError(
      403,
      "MFA_ENROLLMENT_REQUIRED",
      "TOTP multi-factor authentication enrollment is required before accessing protected resources.",
    );
  }

  throw new AuthzError(
    403,
    "MFA_VERIFICATION_REQUIRED",
    "AAL2 multi-factor authentication verification is required before performing this operation.",
  );
}

/**
 * Default authentication + active-profile + mandatory-MFA gate (deny by default).
 */
export async function requireAuth(
  options?: RequireAuthOptions,
): Promise<AuthContext> {
  const ctx = await resolveContextFromOptions(options);

  if (!options?.allowUnverifiedMfa) {
    assertMfaSatisfied(ctx);
  }

  return ctx;
}

/**
 * Centralized RBAC authorization helper enforcing active status, mandatory AAL2 MFA
 * for privileged roles, and explicit role allow-list membership.
 */
export async function requireRole(
  allowedRoles: readonly AppRole[],
  options?: RequireRoleOptions,
): Promise<AuthContext> {
  const ctx = await requireAuth({
    ...options,
    allowUnverifiedMfa: false,
  });

  if (!allowedRoles.includes(ctx.role)) {
    throw new AuthzError(
      403,
      "FORBIDDEN",
      "You do not have permission to perform this operation.",
    );
  }

  if (options?.requireAal2 && ctx.aal !== "aal2") {
    throw new AuthzError(
      403,
      "MFA_VERIFICATION_REQUIRED",
      "AAL2 multi-factor authentication verification is required.",
    );
  }

  return ctx;
}

/**
 * Restricts access strictly to an active, AAL2-verified `system_admin`.
 */
export async function requireAdmin(
  options?: RequireAuthOptions,
): Promise<AuthContext> {
  return requireRole(["system_admin"], {
    ...options,
    requireAal2: true,
  });
}

/**
 * Restricts access to finance/management roles permitted to view financial reports
 * (`system_admin` and `accountant` require AAL2; `operations_manager` is read-only).
 */
export async function requireFinanceOrManagement(
  options?: RequireAuthOptions,
): Promise<AuthContext> {
  return requireRole(
    ["system_admin", "operations_manager", "accountant"],
    options,
  );
}
