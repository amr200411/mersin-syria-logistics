import { AuthzError } from "./errors";

export type RateLimitScope = "login" | "mfa_challenge" | "mfa_verify";

export interface RateLimitResult {
  enforced: boolean;
  mode: "shared_redis_rest" | "supabase_auth_fallback";
  remaining?: number;
}

interface ScopeConfig {
  maxAttempts: number;
  windowSeconds: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function getScopeConfig(scope: RateLimitScope): ScopeConfig {
  if (scope === "login") {
    return {
      maxAttempts: parsePositiveInt(process.env.AUTH_LOGIN_RATE_LIMIT_MAX, 10),
      windowSeconds: parsePositiveInt(
        process.env.AUTH_LOGIN_RATE_LIMIT_WINDOW_SECONDS,
        300,
      ),
    };
  }

  return {
    maxAttempts: parsePositiveInt(process.env.AUTH_MFA_RATE_LIMIT_MAX, 5),
    windowSeconds: parsePositiveInt(
      process.env.AUTH_MFA_RATE_LIMIT_WINDOW_SECONDS,
      300,
    ),
  };
}

/**
 * Enforces configurable multi-instance rate limiting when a shared Redis REST backend
 * (`RATE_LIMIT_REDIS_REST_URL` + `RATE_LIMIT_REDIS_REST_TOKEN`) is configured.
 *
 * When no shared backend is configured, intentionally does NOT create a misleading
 * per-process in-memory Map; instead falls back to Supabase Auth's built-in rate limits.
 */
export async function enforceRateLimit(options: {
  scope: RateLimitScope;
  identifier: string;
  fetchFn?: typeof fetch;
}): Promise<RateLimitResult> {
  if (process.env.AUTH_RATE_LIMIT_ENABLED === "false") {
    return { enforced: false, mode: "supabase_auth_fallback" };
  }

  const redisUrl = process.env.RATE_LIMIT_REDIS_REST_URL?.trim();
  const redisToken = process.env.RATE_LIMIT_REDIS_REST_TOKEN?.trim();

  if (!redisUrl || !redisToken) {
    return { enforced: false, mode: "supabase_auth_fallback" };
  }

  const { maxAttempts, windowSeconds } = getScopeConfig(options.scope);
  const key = `msl:ratelimit:${options.scope}:${options.identifier}`;
  const endpoint = `${redisUrl.replace(/\/+$/, "")}/pipeline`;
  const fetchImpl = options.fetchFn ?? fetch;

  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        ["INCR", key],
        ["EXPIRE", key, String(windowSeconds), "NX"],
        ["TTL", key],
      ]),
      cache: "no-store",
    });
  } catch {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Rate limiting service is temporarily unavailable.",
    );
  }

  if (!response.ok) {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Rate limiting service returned an unexpected error.",
    );
  }

  const results = (await response.json()) as Array<{
    result?: number;
    error?: string;
  }>;
  const count = Number(results?.[0]?.result);
  const ttlRaw = Number(results?.[2]?.result);
  const retryAfterSeconds =
    Number.isFinite(ttlRaw) && ttlRaw > 0 ? ttlRaw : windowSeconds;

  if (!Number.isFinite(count)) {
    throw new AuthzError(
      500,
      "INTERNAL_ERROR",
      "Rate limiting service returned an invalid counter response.",
    );
  }

  if (count > maxAttempts) {
    throw new AuthzError(
      429,
      "RATE_LIMITED",
      "Too many authentication attempts. Please try again later.",
      { retryAfterSeconds },
    );
  }

  return {
    enforced: true,
    mode: "shared_redis_rest",
    remaining: Math.max(0, maxAttempts - count),
  };
}
