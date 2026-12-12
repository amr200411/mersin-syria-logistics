import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { AuthzError, toAuthErrorResponse } from "@/lib/auth/errors";
import {
  requireAdmin,
  requireAuth,
  requireFinanceOrManagement,
  requireRole,
} from "@/lib/auth/guards";
import {
  assertSameOrigin,
  clearAllAuthCookies,
} from "@/lib/auth/http";
import {
  createTotpChallenge,
  enrollTotpFactor,
  verifyTotpChallenge,
} from "@/lib/auth/mfa";
import {
  listUsersAsAdmin,
  provisionUserAsAdmin,
  updateUserAsAdmin,
} from "@/lib/auth/provisioning";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import type { AppRole } from "@/lib/auth/roles";
import {
  authenticateWithPassword,
  resolveAuthContext,
  signOutSession,
  updateOwnPreferredLanguage,
} from "@/lib/auth/session";
import {
  parseCreateUserPayload,
  parseLoginPayload,
  parseSelfProfileUpdatePayload,
  parseUpdateUserPayload,
  parseVerifyMfaPayload,
} from "@/lib/auth/validation";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  ACTIVITY_COOKIE_NAME,
  createSignedActivityCookie,
  verifySignedActivityCookie,
} from "@/lib/supabase/cookies";

const TEST_COOKIE_SECRET =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

process.env.AUTH_COOKIE_SECRET = TEST_COOKIE_SECRET;

interface MockFactor {
  id: string;
  friendly_name?: string;
  factor_type: string;
  status: "verified" | "unverified";
  created_at?: string;
}

interface MockUserConfig {
  authUser: {
    id: string;
    email: string;
    factors?: MockFactor[];
    user_metadata?: Record<string, unknown>;
    app_metadata?: Record<string, unknown>;
  } | null;
  profileRow: {
    id: string;
    email: string;
    full_name: string;
    role: string;
    preferred_language: string;
    is_active: boolean;
    last_login_at: string | null;
  } | null;
  aal?: "aal1" | "aal2";
  nextLevel?: "aal1" | "aal2";
  factors?: MockFactor[];
  signInError?: boolean;
  signOutError?: boolean;
  insertProfileError?: { code?: string; message: string } | null;
  updateProfileError?: { code?: string; message: string } | null;
  revertProfileError?: { code?: string; message: string } | null;
  deleteAuthUserError?: boolean;
  updateAuthUserError?: boolean;
}

function createMockSupabaseClient(config: MockUserConfig) {
  let signOutCalls = 0;
  let getUserCalls = 0;
  let currentAal: "aal1" | "aal2" = config.aal ?? "aal1";
  let currentFactors: MockFactor[] = [...(config.factors ?? [])];
  const lastLoginUpdates: Array<{ id: string; last_login_at: string }> = [];
  const deletedAuthUsers: string[] = [];
  const updatedAuthUsers: Array<{ id: string; attrs: Record<string, unknown> }> = [];
  const aalCheckedJwts: Array<string | undefined> = [];
  let updateCallCount = 0;

  const client = {
    auth: {
      async getUser() {
        getUserCalls += 1;
        if (!config.authUser) {
          return { data: { user: null }, error: { message: "Invalid JWT" } };
        }
        return {
          data: {
            user: {
              ...config.authUser,
              ...(config.authUser.factors !== undefined
                ? { factors: currentFactors }
                : {}),
            },
          },
          error: null,
        };
      },
      async signInWithPassword() {
        if (config.signInError || !config.authUser) {
          return {
            data: { user: null, session: null },
            error: { message: "Invalid login credentials" },
          };
        }
        return {
          data: { user: config.authUser, session: { access_token: "aal1-jwt" } },
          error: null,
        };
      },
      async signOut() {
        signOutCalls += 1;
        if (config.signOutError) {
          return { error: { message: "Sign out failed" } };
        }
        return { error: null };
      },
      mfa: {
        async getAuthenticatorAssuranceLevel(jwt?: string) {
          aalCheckedJwts.push(jwt);
          const effectiveLevel =
            jwt === "aal2-verified-jwt" ? "aal2" : currentAal;
          return {
            data: {
              currentLevel: effectiveLevel,
              nextLevel: config.nextLevel ?? effectiveLevel,
              currentAuthenticationMethods: [],
            },
            error: null,
          };
        },
        // Mirrors real GoTrueClient._listFactors(): `totp` includes ONLY verified factors;
        // `all` includes both verified and unverified factors.
        async listFactors() {
          const verifiedTotp = currentFactors.filter(
            (f) => f.factor_type === "totp" && f.status === "verified",
          );
          return {
            data: {
              all: currentFactors,
              totp: verifiedTotp,
              phone: [],
              webauthn: [],
            },
            error: null,
          };
        },
        async enroll(params: { factorType: "totp"; friendlyName?: string }) {
          const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
          currentFactors.push({
            id,
            friendly_name: params.friendlyName ?? "Authenticator",
            factor_type: "totp",
            status: "unverified",
            created_at: "2026-12-10T00:00:00Z",
          });
          return {
            data: {
              id,
              type: "totp",
              friendly_name: params.friendlyName ?? "Authenticator",
              totp: {
                qr_code: "data:image/svg+xml;utf8,<svg></svg>",
                secret: "JBSWY3DPEHPK3PXP",
                uri: "otpauth://totp/Mersin:test?secret=JBSWY3DPEHPK3PXP",
              },
            },
            error: null,
          };
        },
        async challenge(params: { factorId: string }) {
          return {
            data: {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              type: "totp",
              expires_at: Math.floor(Date.now() / 1000) + 300,
              factor_id: params.factorId,
            },
            error: null,
          };
        },
        async verify(params: {
          factorId: string;
          challengeId: string;
          code: string;
        }) {
          if (params.code !== "123456") {
            return { data: null, error: { message: "Invalid TOTP" } };
          }
          currentFactors = currentFactors.map((f) =>
            f.id === params.factorId ? { ...f, status: "verified" as const } : f,
          );
          currentAal = "aal2";
          return { data: { access_token: "aal2-verified-jwt" }, error: null };
        },
        async challengeAndVerify(params: { factorId: string; code: string }) {
          if (params.code !== "123456") {
            return { data: null, error: { message: "Invalid TOTP" } };
          }
          currentAal = "aal2";
          return { data: { access_token: "aal2-verified-jwt" }, error: null };
        },
      },
      admin: {
        async createUser(attrs: { email: string }) {
          return {
            data: {
              user: {
                id: "99999999-9999-4999-8999-999999999999",
                email: attrs.email,
              },
            },
            error: null,
          };
        },
        async deleteUser(id: string) {
          if (config.deleteAuthUserError) {
            return { data: { user: null }, error: { message: "Auth delete failed" } };
          }
          deletedAuthUsers.push(id);
          return { data: { user: null }, error: null };
        },
        async updateUserById(id: string, attrs: Record<string, unknown>) {
          if (config.updateAuthUserError) {
            return { data: { user: null }, error: { message: "Auth ban sync failed" } };
          }
          updatedAuthUsers.push({ id, attrs });
          return { data: { user: { id } }, error: null };
        },
      },
    },
    from(table: string) {
      assert.equal(table, "users");
      return {
        select() {
          return {
            eq() {
              return {
                async maybeSingle() {
                  return { data: config.profileRow, error: null };
                },
              };
            },
            order() {
              return {
                async returns() {
                  return {
                    data: config.profileRow ? [config.profileRow] : [],
                    error: null,
                  };
                },
              };
            },
          };
        },
        insert(payload: Record<string, unknown>) {
          return {
            select() {
              return {
                async single() {
                  if (config.insertProfileError) {
                    return { data: null, error: config.insertProfileError };
                  }
                  return {
                    data: {
                      id: payload.id,
                      email: payload.email,
                      full_name: payload.full_name,
                      role: payload.role,
                      preferred_language: payload.preferred_language,
                      is_active: payload.is_active,
                      last_login_at: null,
                    },
                    error: null,
                  };
                },
              };
            },
          };
        },
        update(patch: Record<string, unknown>) {
          return {
            eq(_col: string, id: string) {
              if (typeof patch.last_login_at === "string") {
                lastLoginUpdates.push({ id, last_login_at: patch.last_login_at });
                return Promise.resolve({ data: null, error: null });
              }
              updateCallCount += 1;
              const isRevert = updateCallCount > 1;
              return {
                select() {
                  return {
                    async single() {
                      if (config.updateProfileError) {
                        return { data: null, error: config.updateProfileError };
                      }
                      return {
                        data: { ...config.profileRow, ...patch },
                        error: null,
                      };
                    },
                    async maybeSingle() {
                      if (isRevert && config.revertProfileError) {
                        return { data: null, error: config.revertProfileError };
                      }
                      if (!isRevert && config.updateProfileError) {
                        return { data: null, error: config.updateProfileError };
                      }
                      if (config.profileRow && isRevert) {
                        config.profileRow = { ...config.profileRow, ...patch };
                      }
                      return {
                        data: config.profileRow
                          ? { ...config.profileRow, ...patch }
                          : null,
                        error: null,
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  return {
    supabase: client as unknown as SupabaseClient,
    getSignOutCalls: () => signOutCalls,
    getGetUserCalls: () => getUserCalls,
    getLastLoginUpdates: () => lastLoginUpdates,
    getDeletedAuthUsers: () => deletedAuthUsers,
    getUpdatedAuthUsers: () => updatedAuthUsers,
    getAalCheckedJwts: () => aalCheckedJwts,
  };
}

function makeProfile(
  role: AppRole,
  overrides?: Partial<NonNullable<MockUserConfig["profileRow"]>>,
) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    email: `${role}@mersin.test`,
    full_name: `Test ${role}`,
    role,
    preferred_language: "tr",
    is_active: true,
    last_login_at: null,
    ...overrides,
  };
}

test("1. Unauthenticated requests are rejected", async () => {
  const unauth = createMockSupabaseClient({
    authUser: null,
    profileRow: null,
  });

  await assert.rejects(
    () => requireAuth({ supabase: unauth.supabase }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 401 &&
      err.code === "UNAUTHENTICATED",
  );
});

test("2. Signed activity cookie rejects missing, tampered, wrong-user, expired, and missing-secret states", async () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const otherUserId = "22222222-2222-4222-8222-222222222222";
  const validCookie = createSignedActivityCookie(userId);

  // Missing activity cookie with active Supabase session MUST be rejected
  const missingMock = createMockSupabaseClient({
    authUser: { id: userId, email: "ops@mersin.test" },
    profileRow: makeProfile("operations_employee"),
  });
  await assert.rejects(
    () => requireAuth({ supabase: missingMock.supabase }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 401 &&
      err.code === "SESSION_EXPIRED",
  );
  assert.equal(missingMock.getSignOutCalls(), 1);

  // Tampered timestamp or signature MUST be rejected
  const parts = validCookie.split(".");
  const tamperedTimestamp = `${parts[0]}.${Number(parts[1]) + 1000}.${parts[2]}`;
  assert.equal(
    verifySignedActivityCookie(tamperedTimestamp, userId).valid,
    false,
  );
  await assert.rejects(
    () =>
      resolveAuthContext(missingMock.supabase, {
        lastActivityCookie: `${parts[0]}.${parts[1]}.invalid_sig_value`,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 401 &&
      err.code === "SESSION_EXPIRED",
  );

  // Bound to different user ID MUST be rejected
  const otherUserResult = verifySignedActivityCookie(validCookie, otherUserId);
  assert.deepEqual(otherUserResult, { valid: false, reason: "user_mismatch" });

  // Expired timestamp MUST be rejected
  const staleCookie = createSignedActivityCookie(
    userId,
    Date.now() - 4000 * 1000,
  );
  const expiredResult = verifySignedActivityCookie(staleCookie, userId);
  assert.deepEqual(expiredResult, { valid: false, reason: "expired" });

  // Missing / short AUTH_COOKIE_SECRET MUST fail closed
  const prevSecret = process.env.AUTH_COOKIE_SECRET;
  try {
    process.env.AUTH_COOKIE_SECRET = "too-short";
    assert.throws(() => createSignedActivityCookie(userId), AuthzError);
    await assert.rejects(
      () =>
        resolveAuthContext(missingMock.supabase, {
          lastActivityCookie: validCookie,
        }),
      (err: unknown) =>
        err instanceof AuthzError &&
        err.status === 500 &&
        err.code === "INTERNAL_ERROR",
    );
  } finally {
    process.env.AUTH_COOKIE_SECRET = prevSecret;
  }
});

test("3. Valid active users across non-MFA roles authenticate and use signed activity cookies", async () => {
  const nonMfaRoles: AppRole[] = [
    "operations_manager",
    "operations_employee",
    "read_only_employee",
  ];

  for (const role of nonMfaRoles) {
    const profile = makeProfile(role);
    const mock = createMockSupabaseClient({
      authUser: { id: profile.id, email: profile.email, factors: [] },
      profileRow: profile,
      aal: "aal1",
    });

    const ctx = await authenticateWithPassword(mock.supabase, mock.supabase, {
      email: profile.email,
      password: "ValidPassword123!",
    });

    assert.equal(ctx.role, role);
    assert.equal(ctx.mfaRequired, false);
    assert.equal(ctx.mfaSatisfied, true);
    assert.equal(mock.getLastLoginUpdates().length, 1);
    // Reused authUser.factors without redundant getUser() call
    assert.equal(mock.getGetUserCalls(), 1);

    const updated = await updateOwnPreferredLanguage(ctx, "ar");
    assert.equal(updated.preferred_language, "ar");
  }
});

test("4. Inactive and missing-profile users are rejected", async () => {
  const inactiveProfile = makeProfile("operations_employee", { is_active: false });
  const inactiveMock = createMockSupabaseClient({
    authUser: { id: inactiveProfile.id, email: inactiveProfile.email },
    profileRow: inactiveProfile,
  });
  const inactiveCookie = createSignedActivityCookie(inactiveProfile.id);

  await assert.rejects(
    () =>
      authenticateWithPassword(inactiveMock.supabase, null, {
        email: inactiveProfile.email,
        password: "ValidPassword123!",
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 403 &&
      err.code === "ACCOUNT_INACTIVE",
  );
  assert.equal(inactiveMock.getSignOutCalls(), 1);

  await assert.rejects(
    () =>
      requireAuth({
        supabase: inactiveMock.supabase,
        lastActivityCookie: inactiveCookie,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 403 &&
      err.code === "ACCOUNT_INACTIVE",
  );

  const missingMock = createMockSupabaseClient({
    authUser: {
      id: "11111111-1111-4111-8111-111111111111",
      email: "ghost@mersin.test",
    },
    profileRow: null,
  });

  await assert.rejects(
    () =>
      authenticateWithPassword(missingMock.supabase, null, {
        email: "ghost@mersin.test",
        password: "ValidPassword123!",
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 403 &&
      err.code === "PROFILE_MISSING",
  );
  assert.equal(missingMock.getSignOutCalls(), 1);
});

test("5. Non-admin users cannot perform admin operations", async () => {
  const nonAdmins: Array<{ role: AppRole; aal: "aal1" | "aal2" }> = [
    { role: "accountant", aal: "aal2" },
    { role: "operations_manager", aal: "aal1" },
    { role: "operations_employee", aal: "aal1" },
    { role: "read_only_employee", aal: "aal1" },
  ];

  for (const entry of nonAdmins) {
    const profile = makeProfile(entry.role);
    const cookie = createSignedActivityCookie(profile.id);
    const mock = createMockSupabaseClient({
      authUser: { id: profile.id, email: profile.email },
      profileRow: profile,
      aal: entry.aal,
      factors:
        entry.aal === "aal2"
          ? [
              {
                id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                factor_type: "totp",
                status: "verified",
              },
            ]
          : [],
    });

    await assert.rejects(
      () =>
        requireAdmin({
          supabase: mock.supabase,
          lastActivityCookie: cookie,
        }),
      (err: unknown) =>
        err instanceof AuthzError &&
        err.status === 403 &&
        err.code === "FORBIDDEN",
    );

    const ctx = await requireAuth({
      supabase: mock.supabase,
      lastActivityCookie: cookie,
    });
    await assert.rejects(
      () => listUsersAsAdmin(ctx),
      (err: unknown) =>
        err instanceof AuthzError &&
        err.status === 403 &&
        err.code === "FORBIDDEN",
    );
  }
});

test("6. AAL1 sessions cannot perform privileged operations and cannot enroll a second bypass factor", async () => {
  const adminId = "11111111-1111-4111-8111-111111111111";
  const adminCookie = createSignedActivityCookie(adminId);
  const adminUnenrolled = createMockSupabaseClient({
    authUser: { id: adminId, email: "admin@mersin.test" },
    profileRow: makeProfile("system_admin"),
    aal: "aal1",
    factors: [],
  });

  await assert.rejects(
    () =>
      requireAdmin({
        supabase: adminUnenrolled.supabase,
        lastActivityCookie: adminCookie,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 403 &&
      err.code === "MFA_ENROLLMENT_REQUIRED",
  );

  const acctId = "22222222-2222-4222-8222-222222222222";
  const acctCookie = createSignedActivityCookie(acctId);
  const acctAal1 = createMockSupabaseClient({
    authUser: { id: acctId, email: "acct@mersin.test" },
    profileRow: makeProfile("accountant", { id: acctId }),
    aal: "aal1",
    factors: [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        factor_type: "totp",
        status: "verified",
      },
    ],
  });

  await assert.rejects(
    () =>
      requireFinanceOrManagement({
        supabase: acctAal1.supabase,
        lastActivityCookie: acctCookie,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 403 &&
      err.code === "MFA_VERIFICATION_REQUIRED",
  );

  const acctCtx = await requireAuth({
    supabase: acctAal1.supabase,
    lastActivityCookie: acctCookie,
    allowUnverifiedMfa: true,
  });
  await assert.rejects(
    () => enrollTotpFactor(acctCtx, "Bypass Device"),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 403 &&
      err.code === "MFA_VERIFICATION_REQUIRED",
  );
});

test("7. Unverified TOTP factor discovery via factorsResult.data.all enables first-time enrollment & AAL2 verification via newly issued JWT", async () => {
  const adminId = "11111111-1111-4111-8111-111111111111";
  const adminCookie = createSignedActivityCookie(adminId);
  // Note: authUser.factors is omitted so resolveAuthContext exercises `listFactors().data.all`
  // where real GoTrueClient puts `unverified` factors ONLY in `all` (not `totp`).
  const adminMock = createMockSupabaseClient({
    authUser: { id: adminId, email: "admin@mersin.test" },
    profileRow: makeProfile("system_admin"),
    aal: "aal1",
    factors: [],
  });

  const aal1Ctx = await requireAuth({
    supabase: adminMock.supabase,
    lastActivityCookie: adminCookie,
    allowUnverifiedMfa: true,
  });
  const enrolled = await enrollTotpFactor(aal1Ctx, "Admin Phone");

  // Re-resolve context: must discover the unverified factor from `factorsResult.data.all`
  const afterEnrollCtx = await requireAuth({
    supabase: adminMock.supabase,
    lastActivityCookie: adminCookie,
    allowUnverifiedMfa: true,
  });
  assert.equal(afterEnrollCtx.totpFactors.length, 1);
  assert.equal(afterEnrollCtx.totpFactors[0].status, "unverified");
  assert.equal(afterEnrollCtx.hasVerifiedTotpFactor, false);

  // Challenge & verify the unverified factor
  const challenge = await createTotpChallenge(afterEnrollCtx, enrolled.factorId);
  const verified = await verifyTotpChallenge(afterEnrollCtx, {
    factorId: enrolled.factorId,
    challengeId: challenge.challengeId,
    code: "123456",
  });
  assert.equal(verified.aal, "aal2");
  assert.equal(
    adminMock.getAalCheckedJwts().includes("aal2-verified-jwt"),
    true,
  );

  // Now AAL2 admin passes requireAdmin & can provision
  const aal2Ctx = await requireAdmin({
    supabase: adminMock.supabase,
    lastActivityCookie: adminCookie,
  });
  const created = await provisionUserAsAdmin(aal2Ctx, adminMock.supabase, {
    email: "new.ops@mersin.test",
    password: "StrongPassword123!",
    fullName: "New Ops User",
    role: "operations_employee",
    preferredLanguage: "tr",
    isActive: true,
  });
  assert.equal(created.role, "operations_employee");
});

test("8. Provisioning rollback & Auth ban sync failures are surfaced cleanly and revert inconsistent state", async () => {
  const adminId = "11111111-1111-4111-8111-111111111111";
  const adminCookie = createSignedActivityCookie(adminId);

  // Rollback fails when Auth deleteUser fails -> must NOT be hidden
  const rollbackFailMock = createMockSupabaseClient({
    authUser: { id: adminId, email: "admin@mersin.test" },
    profileRow: makeProfile("system_admin"),
    aal: "aal2",
    factors: [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        factor_type: "totp",
        status: "verified",
      },
    ],
    insertProfileError: { code: "23505", message: "duplicate key" },
    deleteAuthUserError: true,
  });
  const ctx1 = await requireAdmin({
    supabase: rollbackFailMock.supabase,
    lastActivityCookie: adminCookie,
  });
  await assert.rejects(
    () =>
      provisionUserAsAdmin(ctx1, rollbackFailMock.supabase, {
        email: "dup@mersin.test",
        password: "StrongPassword123!",
        fullName: "Dup User",
        role: "accountant",
        preferredLanguage: "ar",
        isActive: true,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 500 &&
      err.code === "INTERNAL_ERROR" &&
      /cleanup is required/i.test(err.message),
  );

  // Auth ban sync fails on isActive change -> profile is_active is reverted to stay consistent
  const syncFailMock = createMockSupabaseClient({
    authUser: { id: adminId, email: "admin@mersin.test" },
    profileRow: makeProfile("system_admin"),
    aal: "aal2",
    factors: [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        factor_type: "totp",
        status: "verified",
      },
    ],
    updateAuthUserError: true,
  });
  const ctx2 = await requireAdmin({
    supabase: syncFailMock.supabase,
    lastActivityCookie: adminCookie,
  });
  await assert.rejects(
    () =>
      updateUserAsAdmin(ctx2, syncFailMock.supabase, adminId, {
        isActive: false,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 500 &&
      err.code === "INTERNAL_ERROR" &&
      /reverted/i.test(err.message),
  );
});

test("9. Logout cookie deletion, Origin CSRF rejection, unexpected payload keys, and rate limiting", async () => {
  // A) Logout clears sb-* and msl_last_activity even when signOut fails
  const failingSignOutMock = createMockSupabaseClient({
    authUser: {
      id: "11111111-1111-4111-8111-111111111111",
      email: "ops@mersin.test",
    },
    profileRow: makeProfile("operations_employee"),
    signOutError: true,
  });
  await assert.rejects(
    () => signOutSession(failingSignOutMock.supabase, "global"),
    AuthzError,
  );
  const req = new NextRequest("http://localhost:3000/api/auth/logout", {
    method: "POST",
    headers: {
      origin: "http://localhost:3000",
      cookie:
        "sb-test-auth-token=abc; sb-test-auth-token.0=def; msl_last_activity=xyz",
    },
  });
  const res = NextResponse.json({ ok: true });
  clearAllAuthCookies(req, res);
  const setCookies = res.headers.getSetCookie();
  assert.equal(
    setCookies.some((c) => c.startsWith("sb-test-auth-token=;") && c.includes("Max-Age=0")),
    true,
  );
  assert.equal(
    setCookies.some((c) => c.startsWith("sb-test-auth-token.0=;") && c.includes("Max-Age=0")),
    true,
  );
  assert.equal(
    setCookies.some((c) => c.startsWith(`${ACTIVITY_COOKIE_NAME}=;`) && c.includes("Max-Age=0")),
    true,
  );

  // B) Strict Origin validation
  assert.doesNotThrow(() =>
    assertSameOrigin(
      new NextRequest("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
        },
      }),
    ),
  );
  for (const badReq of [
    new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { host: "localhost:3000" }, // missing Origin
    }),
    new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: { host: "localhost:3000", origin: "https://evil.example" },
    }),
    new NextRequest("http://localhost:3000/api/auth/login", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "sec-fetch-site": "cross-site",
      },
    }),
  ]) {
    assert.throws(
      () => assertSameOrigin(badReq),
      (err: unknown) =>
        err instanceof AuthzError && err.status === 403 && err.code === "FORBIDDEN",
    );
  }

  // C) Unexpected payload keys & role manipulation rejected
  assert.throws(
    () =>
      parseLoginPayload({
        email: "user@mersin.test",
        password: "Password123!",
        role: "system_admin",
      }),
    (err: unknown) => err instanceof AuthzError && err.status === 400,
  );
  assert.throws(
    () =>
      parseSelfProfileUpdatePayload({
        preferredLanguage: "ar",
        role: "system_admin",
      }),
    (err: unknown) => err instanceof AuthzError && err.status === 403,
  );
  assert.throws(
    () =>
      parseCreateUserPayload({
        email: "new@mersin.test",
        password: "StrongPassword123!",
        fullName: "New User",
        role: "operations_employee",
        unexpectedKey: true,
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 400 &&
      /Unexpected field/i.test(err.message),
  );
  assert.throws(
    () =>
      parseUpdateUserPayload({
        fullName: "Updated Name",
        email: "cannot-change@mersin.test",
      }),
    (err: unknown) =>
      err instanceof AuthzError &&
      err.status === 400 &&
      /Unexpected field/i.test(err.message),
  );
  assert.throws(() =>
    parseVerifyMfaPayload({
      factorId: "11111111-1111-4111-8111-111111111111",
      code: "123456",
      extra: "x",
    }),
  );

  // D) Rate limiting: fallback when unconfigured, 429 when shared Redis backend exceeds limit
  const fallback = await enforceRateLimit({ scope: "login", identifier: "1.2.3.4" });
  assert.equal(fallback.mode, "supabase_auth_fallback");

  // E) Spoofed user_metadata / app_metadata roles are ignored; public.users.role wins
  const opsId = "44444444-4444-4444-8444-444444444444";
  const opsCookie = createSignedActivityCookie(opsId);
  const spoofedMock = createMockSupabaseClient({
    authUser: {
      id: opsId,
      email: "ops@mersin.test",
      user_metadata: { role: "system_admin" },
      app_metadata: { role: "system_admin" },
    },
    profileRow: makeProfile("operations_employee", { id: opsId }),
    aal: "aal2",
  });
  await assert.rejects(
    () =>
      requireRole(["system_admin"], {
        supabase: spoofedMock.supabase,
        lastActivityCookie: opsCookie,
      }),
    (err: unknown) =>
      err instanceof AuthzError && err.status === 403 && err.code === "FORBIDDEN",
  );

  process.env.RATE_LIMIT_REDIS_REST_URL = "https://redis.example.test";
  process.env.RATE_LIMIT_REDIS_REST_TOKEN = "token";
  try {
    await assert.rejects(
      () =>
        enforceRateLimit({
          scope: "mfa_verify",
          identifier: "user:1.2.3.4",
          fetchFn: async () =>
            new Response(
              JSON.stringify([{ result: 6 }, { result: 1 }, { result: 120 }]),
              { status: 200 },
            ),
        }),
      (err: unknown) =>
        err instanceof AuthzError &&
        err.status === 429 &&
        err.code === "RATE_LIMITED" &&
        err.retryAfterSeconds === 120,
    );
  } finally {
    delete process.env.RATE_LIMIT_REDIS_REST_URL;
    delete process.env.RATE_LIMIT_REDIS_REST_TOKEN;
  }
});

test("10. Service-role and AUTH_COOKIE_SECRET credentials are never exposed to client code or responses", async () => {
  const repoRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const srcRoot = path.join(repoRoot, "src");

  const walk = (dir: string): string[] => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.flatMap((entry) => {
      const fullPath = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(fullPath) : [fullPath];
    });
  };

  const srcFiles = walk(srcRoot).filter(
    (f) => f.endsWith(".ts") || f.endsWith(".tsx"),
  );

  for (const file of srcFiles) {
    const content = fs.readFileSync(file, "utf8");
    assert.equal(
      /NEXT_PUBLIC_.*(SERVICE_ROLE|SECRET)/i.test(content),
      false,
      `Forbidden NEXT_PUBLIC_ secret reference found in ${file}`,
    );

    if (
      content.includes('"use client"') ||
      content.includes("'use client'") ||
      file.endsWith(`${path.sep}client.ts`)
    ) {
      assert.equal(
        content.includes("supabase/admin") ||
          content.includes("SERVICE_ROLE") ||
          content.includes("SUPABASE_SECRET_KEY") ||
          content.includes("AUTH_COOKIE_SECRET"),
        false,
        `Client file ${file} must never import or reference server secrets`,
      );
    }
  }

  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = {};
  try {
    assert.throws(() => createAdminClient(), /browser runtime/i);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  }

  const res = toAuthErrorResponse(
    new Error("FATAL: AUTH_COOKIE_SECRET=leak SUPABASE_SERVICE_ROLE_KEY=leak"),
  );
  const body = (await res.json()) as {
    ok: boolean;
    error: { code: string; message: string };
  };
  assert.equal(res.status, 500);
  assert.equal(body.error.code, "INTERNAL_ERROR");
  assert.equal(body.error.message.includes("leak"), false);
  assert.match(res.headers.get("cache-control") ?? "", /no-store/);
});
