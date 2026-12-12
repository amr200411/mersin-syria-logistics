import type { Factor, SupabaseClient } from "@supabase/supabase-js";
import { verifySignedActivityCookie } from "@/lib/supabase/cookies";
import { AuthzError } from "./errors";
import {
  type AppRole,
  type PreferredLanguage,
  isMfaRequiredForRole,
  isValidAppRole,
  isValidPreferredLanguage,
} from "./roles";

export type AssuranceLevel = "aal1" | "aal2";

export type MfaStatus =
  | "verified"
  | "enrollment_required"
  | "verification_required"
  | "optional_available"
  | "not_required";

export interface UserProfile {
  id: string;
  email: string;
  full_name: string;
  role: AppRole;
  preferred_language: PreferredLanguage;
  is_active: boolean;
  last_login_at: string | null;
}

export interface MfaFactorSummary {
  id: string;
  friendlyName: string | null;
  factorType: string;
  status: "verified" | "unverified";
  createdAt: string | null;
}

export interface AuthContext {
  userId: string;
  email: string;
  profile: UserProfile;
  role: AppRole;
  aal: AssuranceLevel;
  nextLevel: AssuranceLevel;
  mfaRequired: boolean;
  mfaSatisfied: boolean;
  mfaStatus: MfaStatus;
  hasVerifiedTotpFactor: boolean;
  totpFactors: MfaFactorSummary[];
  supabase: SupabaseClient;
}

export interface PublicSessionInfo {
  authenticated: true;
  user: {
    id: string;
    email: string;
    fullName: string;
    role: AppRole;
    preferredLanguage: PreferredLanguage;
    isActive: boolean;
    lastLoginAt: string | null;
  };
  mfa: {
    aal: AssuranceLevel;
    nextLevel: AssuranceLevel;
    required: boolean;
    satisfied: boolean;
    status: MfaStatus;
    hasVerifiedTotpFactor: boolean;
    factors: MfaFactorSummary[];
  };
}

interface RawUserProfileRow {
  id: string;
  email: string;
  full_name: string;
  role: string;
  preferred_language: string;
  is_active: boolean;
  last_login_at: string | null;
}

function mapUserProfile(row: RawUserProfileRow): UserProfile {
  if (!isValidAppRole(row.role)) {
    throw new AuthzError(403, "FORBIDDEN", "Account role is not authorized.");
  }

  const preferredLanguage: PreferredLanguage = isValidPreferredLanguage(
    row.preferred_language,
  )
    ? row.preferred_language
    : "tr";

  return {
    id: row.id,
    email: row.email,
    full_name: row.full_name,
    role: row.role,
    preferred_language: preferredLanguage,
    is_active: row.is_active,
    last_login_at: row.last_login_at,
  };
}

function mapTotpFactors(allFactors: readonly Factor[]): MfaFactorSummary[] {
  return allFactors
    .filter((factor) => factor.factor_type === "totp")
    .map((factor) => ({
      id: factor.id,
      friendlyName: factor.friendly_name ?? null,
      factorType: factor.factor_type,
      status: factor.status === "verified" ? "verified" : "unverified",
      createdAt: factor.created_at ?? null,
    }));
}

/**
 * Validates the current Supabase session server-side, verifies the HMAC-signed
 * `msl_last_activity` cookie against the authenticated user ID, fetches the
 * canonical role exclusively from `public.users`, enforces active status,
 * and computes MFA assurance state (including unverified TOTP factors).
 */
export async function resolveAuthContext(
  supabase: SupabaseClient,
  options?: {
    lastActivityCookie?: string;
    nowMs?: number;
    skipActivityCookieCheck?: boolean;
  },
): Promise<AuthContext> {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData?.user) {
    throw new AuthzError(401, "UNAUTHENTICATED", "Authentication required.");
  }

  const authUser = userData.user;

  if (!options?.skipActivityCookieCheck) {
    const verification = verifySignedActivityCookie(
      options?.lastActivityCookie,
      authUser.id,
      options?.nowMs,
    );

    if (!verification.valid) {
      if (verification.reason === "secret_invalid") {
        throw new AuthzError(
          500,
          "INTERNAL_ERROR",
          "Server session security configuration is incomplete.",
        );
      }

      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
      throw new AuthzError(
        401,
        "SESSION_EXPIRED",
        "Session is missing or expired due to inactivity. Please sign in again.",
      );
    }
  }

  const { data: profileRow, error: profileError } = await supabase
    .from("users")
    .select(
      "id, email, full_name, role, preferred_language, is_active, last_login_at",
    )
    .eq("id", authUser.id)
    .maybeSingle<RawUserProfileRow>();

  if (profileError) {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Unable to verify application user profile.",
    );
  }

  if (!profileRow) {
    throw new AuthzError(
      403,
      "PROFILE_MISSING",
      "Account does not have an active application profile.",
    );
  }

  if (!profileRow.is_active) {
    throw new AuthzError(
      403,
      "ACCOUNT_INACTIVE",
      "Account has been deactivated.",
    );
  }

  const profile = mapUserProfile(profileRow);

  // Reuse `authUser.factors` when provided by `getUser()` to avoid a duplicate `getUser()` call;
  // otherwise inspect `factorsResult.data.all` (which includes unverified TOTP factors).
  const rawFactorsPromise: Promise<Factor[]> = Array.isArray(authUser.factors)
    ? Promise.resolve(authUser.factors)
    : supabase.auth.mfa.listFactors().then((res) => {
        if (res.error || !res.data) {
          throw new AuthzError(
            500,
            "INTERNAL_ERROR",
            "Unable to inspect enrolled MFA factors.",
          );
        }
        return res.data.all ?? [];
      });

  const [aalResult, allFactors] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    rawFactorsPromise,
  ]);

  if (aalResult.error || !aalResult.data) {
    throw new AuthzError(
      401,
      "UNAUTHENTICATED",
      "Unable to verify authentication assurance level.",
    );
  }

  const aal: AssuranceLevel =
    aalResult.data.currentLevel === "aal2" ? "aal2" : "aal1";
  const nextLevel: AssuranceLevel =
    aalResult.data.nextLevel === "aal2" ? "aal2" : "aal1";

  const totpFactors = mapTotpFactors(allFactors);

  const hasVerifiedTotpFactor = totpFactors.some(
    (factor) => factor.status === "verified",
  );
  const mfaRequired = isMfaRequiredForRole(profile.role);
  const mfaSatisfied = !mfaRequired || aal === "aal2";

  let mfaStatus: MfaStatus;
  if (aal === "aal2") {
    mfaStatus = "verified";
  } else if (mfaRequired) {
    mfaStatus = hasVerifiedTotpFactor
      ? "verification_required"
      : "enrollment_required";
  } else {
    mfaStatus = hasVerifiedTotpFactor ? "optional_available" : "not_required";
  }

  return {
    userId: authUser.id,
    email: profile.email,
    profile,
    role: profile.role,
    aal,
    nextLevel,
    mfaRequired,
    mfaSatisfied,
    mfaStatus,
    hasVerifiedTotpFactor,
    totpFactors,
    supabase,
  };
}

export function toPublicSessionInfo(ctx: AuthContext): PublicSessionInfo {
  return {
    authenticated: true,
    user: {
      id: ctx.profile.id,
      email: ctx.profile.email,
      fullName: ctx.profile.full_name,
      role: ctx.role,
      preferredLanguage: ctx.profile.preferred_language,
      isActive: ctx.profile.is_active,
      lastLoginAt: ctx.profile.last_login_at,
    },
    mfa: {
      aal: ctx.aal,
      nextLevel: ctx.nextLevel,
      required: ctx.mfaRequired,
      satisfied: ctx.mfaSatisfied,
      status: ctx.mfaStatus,
      hasVerifiedTotpFactor: ctx.hasVerifiedTotpFactor,
      factors: ctx.totpFactors,
    },
  };
}

/**
 * Authenticates via email and password, verifies an active `public.users` profile,
 * revokes the session if profile validation fails, and optionally records `last_login_at`.
 */
export async function authenticateWithPassword(
  supabase: SupabaseClient,
  adminClient: SupabaseClient | null,
  credentials: { email: string; password: string },
): Promise<AuthContext> {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: credentials.email,
    password: credentials.password,
  });

  if (error || !data?.user) {
    throw new AuthzError(
      401,
      "INVALID_CREDENTIALS",
      "Invalid email or password.",
    );
  }

  let context: AuthContext;
  try {
    context = await resolveAuthContext(supabase, {
      skipActivityCookieCheck: true,
    });
  } catch (err) {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw err;
  }

  if (adminClient) {
    await adminClient
      .from("users")
      .update({ last_login_at: new Date().toISOString() })
      .eq("id", context.profile.id);
  }

  return context;
}

export async function signOutSession(
  supabase: SupabaseClient,
  scope: "local" | "global" = "local",
): Promise<void> {
  const { error } = await supabase.auth.signOut({ scope });
  if (error) {
    throw new AuthzError(500, "INTERNAL_ERROR", "Unable to sign out session.");
  }
}

/**
 * Allows an authenticated, active user to update only their own `preferred_language`.
 */
export async function updateOwnPreferredLanguage(
  ctx: AuthContext,
  preferredLanguage: PreferredLanguage,
): Promise<UserProfile> {
  const { data, error } = await ctx.supabase
    .from("users")
    .update({ preferred_language: preferredLanguage })
    .eq("id", ctx.profile.id)
    .select(
      "id, email, full_name, role, preferred_language, is_active, last_login_at",
    )
    .single<RawUserProfileRow>();

  if (error || !data) {
    throw new AuthzError(
      403,
      "FORBIDDEN",
      "Unable to update preferred language for this profile.",
    );
  }

  return mapUserProfile(data);
}
