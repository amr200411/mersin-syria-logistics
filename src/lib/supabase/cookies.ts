import { createHmac, timingSafeEqual } from "node:crypto";
import type { CookieOptions } from "@supabase/ssr";
import { AuthzError } from "@/lib/auth/errors";
import { applyNoStoreHeaders, NO_STORE_HEADERS } from "./headers";

export { applyNoStoreHeaders, NO_STORE_HEADERS };

export const ACTIVITY_COOKIE_NAME = "msl_last_activity";

const DEFAULT_IDLE_TIMEOUT_SECONDS = 1800; // 30 minutes
const MAX_IDLE_TIMEOUT_SECONDS = 86400; // 24 hours
const MIN_COOKIE_SECRET_LENGTH = 32;
const MAX_CLOCK_SKEW_MS = 60_000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Hardened cookie attributes for server-managed Supabase SSR sessions.
 * Setting `httpOnly: true` prevents client-side JS from reading session tokens.
 */
export function getSupabaseCookieOptions(): CookieOptions {
  return {
    path: "/",
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
  };
}

function assertServerRuntime(): void {
  if (typeof window !== "undefined") {
    throw new Error(
      "Server activity cookie signing cannot execute in a browser runtime.",
    );
  }
}

/**
 * Resolves and validates the server-only HMAC secret `AUTH_COOKIE_SECRET`.
 * Fails closed if missing or shorter than 32 characters.
 */
export function getAuthCookieSecret(): string {
  assertServerRuntime();
  const raw = process.env.AUTH_COOKIE_SECRET?.trim() ?? "";
  if (raw.length < MIN_COOKIE_SECRET_LENGTH) {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Server session security configuration is incomplete.",
    );
  }
  return raw;
}

/**
 * Resolves the sliding inactivity timeout in milliseconds from `AUTH_IDLE_TIMEOUT_SECONDS`.
 */
export function getIdleTimeoutMs(): number {
  const raw = process.env.AUTH_IDLE_TIMEOUT_SECONDS;
  if (!raw) {
    return DEFAULT_IDLE_TIMEOUT_SECONDS * 1000;
  }

  const parsed = Number(raw);
  if (
    !Number.isFinite(parsed) ||
    !Number.isInteger(parsed) ||
    parsed <= 0 ||
    parsed > MAX_IDLE_TIMEOUT_SECONDS
  ) {
    return DEFAULT_IDLE_TIMEOUT_SECONDS * 1000;
  }

  return parsed * 1000;
}

function computeActivitySignature(
  payload: string,
  secret: string,
): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

/**
 * Creates an HMAC-SHA256 signed activity cookie bound to the authenticated `userId`.
 */
export function createSignedActivityCookie(
  userId: string,
  nowMs: number = Date.now(),
): string {
  if (!UUID_PATTERN.test(userId)) {
    throw new AuthzError(400, "VALIDATION_ERROR", "Invalid user identifier.");
  }

  const secret = getAuthCookieSecret();
  const payload = `${userId}.${Math.trunc(nowMs)}`;
  const signature = computeActivitySignature(payload, secret);
  return `${payload}.${signature}`;
}

export type ActivityCookieVerification =
  | { valid: true; timestampMs: number }
  | {
      valid: false;
      reason:
        | "secret_invalid"
        | "missing"
        | "malformed"
        | "invalid_signature"
        | "user_mismatch"
        | "expired";
    };

/**
 * Verifies an HMAC-signed activity cookie against `expectedUserId`, signature,
 * and sliding inactivity timeout. Never refreshes an invalid cookie.
 */
export function verifySignedActivityCookie(
  rawCookie: string | undefined,
  expectedUserId: string,
  nowMs: number = Date.now(),
  idleTimeoutMs: number = getIdleTimeoutMs(),
): ActivityCookieVerification {
  let secret: string;
  try {
    secret = getAuthCookieSecret();
  } catch {
    return { valid: false, reason: "secret_invalid" };
  }

  if (!rawCookie || rawCookie.trim().length === 0) {
    return { valid: false, reason: "missing" };
  }

  const parts = rawCookie.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "malformed" };
  }

  const [cookieUserId, rawTimestamp, providedSig] = parts;
  if (
    !UUID_PATTERN.test(cookieUserId) ||
    !/^\d{10,16}$/.test(rawTimestamp) ||
    !/^[A-Za-z0-9_-]+$/.test(providedSig)
  ) {
    return { valid: false, reason: "malformed" };
  }

  const payload = `${cookieUserId}.${rawTimestamp}`;
  const expectedSig = computeActivitySignature(payload, secret);

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: "invalid_signature" };
  }

  if (cookieUserId !== expectedUserId) {
    return { valid: false, reason: "user_mismatch" };
  }

  const timestampMs = Number(rawTimestamp);
  if (
    !Number.isFinite(timestampMs) ||
    timestampMs <= 0 ||
    timestampMs - nowMs > MAX_CLOCK_SKEW_MS
  ) {
    return { valid: false, reason: "malformed" };
  }

  if (nowMs - timestampMs > idleTimeoutMs) {
    return { valid: false, reason: "expired" };
  }

  return { valid: true, timestampMs };
}

export function expireAuthCookiesOnResponse(
  cookieNames: readonly string[],
  setCookie: (name: string, value: string, options: CookieOptions) => void,
): void {
  const baseOptions = getSupabaseCookieOptions();
  for (const name of cookieNames) {
    if (name.startsWith("sb-") || name === ACTIVITY_COOKIE_NAME) {
      setCookie(name, "", {
        ...baseOptions,
        maxAge: 0,
      });
    }
  }
}
