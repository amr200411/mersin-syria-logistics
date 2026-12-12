import { NextResponse } from "next/server";
import { NO_STORE_HEADERS } from "@/lib/supabase/headers";

export type AuthErrorCode =
  | "UNAUTHENTICATED"
  | "INVALID_CREDENTIALS"
  | "SESSION_EXPIRED"
  | "PROFILE_MISSING"
  | "ACCOUNT_INACTIVE"
  | "MFA_ENROLLMENT_REQUIRED"
  | "MFA_VERIFICATION_REQUIRED"
  | "MFA_VERIFICATION_FAILED"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export class AuthzError extends Error {
  readonly status: number;
  readonly code: AuthErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: AuthErrorCode,
    message: string,
    options?: { retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = "AuthzError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export function jsonNoStore(
  body: unknown,
  init?: { status?: number; headers?: HeadersInit },
): NextResponse {
  const headers = new Headers(init?.headers);
  Object.entries(NO_STORE_HEADERS).forEach(([key, value]) => {
    headers.set(key, value);
  });

  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers,
  });
}

export function toAuthErrorResponse(error: unknown): NextResponse {
  if (error instanceof AuthzError) {
    const headers: Record<string, string> = {};
    if (error.retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(error.retryAfterSeconds);
    }

    return jsonNoStore(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.status, headers },
    );
  }

  return jsonNoStore(
    {
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected server authentication error occurred.",
      },
    },
    { status: 500 },
  );
}
