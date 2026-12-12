import type { NextRequest, NextResponse } from "next/server";
import {
  ACTIVITY_COOKIE_NAME,
  createSignedActivityCookie,
  expireAuthCookiesOnResponse,
  getSupabaseCookieOptions,
} from "@/lib/supabase/cookies";
import { AuthzError } from "./errors";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export async function readJsonBody(
  request: NextRequest,
  options?: { optional?: boolean },
): Promise<unknown> {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    if (options?.optional) {
      return undefined;
    }
    throw new AuthzError(400, "VALIDATION_ERROR", "Request body is required.");
  }

  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new AuthzError(400, "VALIDATION_ERROR", "Malformed JSON request body.");
  }
}

function resolveAllowedOrigins(
  request: NextRequest,
  extraAllowedOrigins?: string,
): Set<string> {
  const allowed = new Set<string>();

  if (request.nextUrl?.origin && request.nextUrl.origin !== "null") {
    allowed.add(request.nextUrl.origin);
  }

  const host =
    request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
    request.headers.get("host")?.trim();
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, "") ||
    "https";

  if (host) {
    try {
      allowed.add(new URL(`${proto}://${host}`).origin);
    } catch {
      // Ignore malformed host header; request will fail closed if no origin matches.
    }
  }

  const configured = extraAllowedOrigins ?? process.env.AUTH_ALLOWED_ORIGINS;
  if (configured) {
    for (const item of configured.split(",")) {
      const trimmed = item.trim();
      if (!trimmed) {
        continue;
      }
      try {
        allowed.add(new URL(trimmed).origin);
      } catch {
        // Ignore invalid configured origin entry.
      }
    }
  }

  return allowed;
}

/**
 * Enforces strict same-origin verification on mutating API routes.
 */
export function assertSameOrigin(
  request: NextRequest,
  extraAllowedOrigins?: string,
): void {
  if (!MUTATING_METHODS.has(request.method.toUpperCase())) {
    return;
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
    throw new AuthzError(
      403,
      "FORBIDDEN",
      "Cross-site mutating request blocked.",
    );
  }

  const rawOrigin = request.headers.get("origin");
  if (!rawOrigin || rawOrigin.trim().length === 0) {
    throw new AuthzError(
      403,
      "FORBIDDEN",
      "Missing Origin header for mutating request.",
    );
  }

  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(rawOrigin).origin;
  } catch {
    throw new AuthzError(403, "FORBIDDEN", "Invalid Origin header.");
  }

  if (parsedOrigin === "null") {
    throw new AuthzError(403, "FORBIDDEN", "Opaque Origin is not permitted.");
  }

  const allowedOrigins = resolveAllowedOrigins(request, extraAllowedOrigins);
  if (!allowedOrigins.has(parsedOrigin)) {
    throw new AuthzError(
      403,
      "FORBIDDEN",
      "Cross-origin mutating request blocked.",
    );
  }
}

export function extractClientIp(request: NextRequest): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) {
      return firstIp;
    }
  }

  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) {
    return realIp;
  }

  return "unknown";
}

export function setActivityCookie(response: NextResponse, userId: string): void {
  const signedCookie = createSignedActivityCookie(userId);
  response.cookies.set(ACTIVITY_COOKIE_NAME, signedCookie, {
    ...getSupabaseCookieOptions(),
  });
}

export function clearAllAuthCookies(
  request: NextRequest,
  response: NextResponse,
): void {
  const names = new Set<string>([ACTIVITY_COOKIE_NAME]);
  for (const cookie of request.cookies.getAll()) {
    if (cookie.name.startsWith("sb-")) {
      names.add(cookie.name);
    }
  }

  expireAuthCookiesOnResponse(Array.from(names), (name, value, options) => {
    response.cookies.set(name, value, options);
  });
}
