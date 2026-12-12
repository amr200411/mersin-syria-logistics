import { AuthzError } from "./errors";
import type { AuthContext, MfaFactorSummary } from "./session";

export interface TotpEnrollmentResult {
  factorId: string;
  type: "totp";
  friendlyName: string | null;
  qrCode: string;
  secret: string;
  uri: string;
}

export interface TotpChallengeResult {
  challengeId: string;
  factorId: string;
  expiresAt: number;
}

export interface TotpVerifyResult {
  aal: "aal2";
  mfaSatisfied: true;
}

/**
 * Starts TOTP MFA enrollment for the current authenticated user.
 * Blocks enrolling an additional factor at AAL1 if the user already has a verified factor.
 */
export async function enrollTotpFactor(
  ctx: AuthContext,
  friendlyName?: string,
): Promise<TotpEnrollmentResult> {
  if (ctx.hasVerifiedTotpFactor && ctx.aal !== "aal2") {
    throw new AuthzError(
      403,
      "MFA_VERIFICATION_REQUIRED",
      "Verify your existing TOTP factor before enrolling another factor.",
    );
  }

  const { data, error } = await ctx.supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName,
  });

  if (error || !data) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "Unable to enroll TOTP factor for this account.",
    );
  }

  return {
    factorId: data.id,
    type: "totp",
    friendlyName: data.friendly_name ?? null,
    qrCode: data.totp.qr_code,
    secret: data.totp.secret,
    uri: data.totp.uri,
  };
}

/**
 * Creates a TOTP challenge for an enrolled factor belonging to the authenticated user.
 */
export async function createTotpChallenge(
  ctx: AuthContext,
  requestedFactorId?: string,
): Promise<TotpChallengeResult> {
  let targetFactor: MfaFactorSummary | undefined;

  if (requestedFactorId) {
    targetFactor = ctx.totpFactors.find((f) => f.id === requestedFactorId);
  } else {
    targetFactor = ctx.totpFactors.find((f) => f.status === "verified");
  }

  if (!targetFactor) {
    throw new AuthzError(
      404,
      "NOT_FOUND",
      "No matching enrolled TOTP factor found for this account.",
    );
  }

  const { data, error } = await ctx.supabase.auth.mfa.challenge({
    factorId: targetFactor.id,
  });

  if (error || !data) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "Unable to issue MFA challenge for the selected factor.",
    );
  }

  return {
    challengeId: data.id,
    factorId: targetFactor.id,
    expiresAt: data.expires_at,
  };
}

/**
 * Verifies a TOTP code against an existing challenge (`verify`) or creates+verifies
 * a challenge in one step (`challengeAndVerify`) and confirms the session reached AAL2.
 */
export async function verifyTotpChallenge(
  ctx: AuthContext,
  input: { factorId: string; code: string; challengeId?: string },
): Promise<TotpVerifyResult> {
  const ownsFactor = ctx.totpFactors.some((f) => f.id === input.factorId);
  if (!ownsFactor) {
    throw new AuthzError(
      404,
      "NOT_FOUND",
      "Specified MFA factor does not belong to the authenticated user.",
    );
  }

  const verifyResult = input.challengeId
    ? await ctx.supabase.auth.mfa.verify({
        factorId: input.factorId,
        challengeId: input.challengeId,
        code: input.code,
      })
    : await ctx.supabase.auth.mfa.challengeAndVerify({
        factorId: input.factorId,
        code: input.code,
      });

  if (verifyResult.error || !verifyResult.data) {
    throw new AuthzError(
      401,
      "MFA_VERIFICATION_FAILED",
      "Invalid or expired TOTP verification code.",
    );
  }

  const verifiedAccessToken = verifyResult.data.access_token;
  if (!verifiedAccessToken) {
    throw new AuthzError(
      401,
      "MFA_VERIFICATION_FAILED",
      "MFA verification did not return a valid session token.",
    );
  }

  const { data: aalData, error: aalError } =
    await ctx.supabase.auth.mfa.getAuthenticatorAssuranceLevel(
      verifiedAccessToken,
    );

  if (aalError || aalData?.currentLevel !== "aal2") {
    throw new AuthzError(
      401,
      "MFA_VERIFICATION_FAILED",
      "MFA verification did not establish an AAL2 session.",
    );
  }

  return {
    aal: "aal2",
    mfaSatisfied: true,
  };
}
