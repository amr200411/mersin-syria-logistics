import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { AuthzError, jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import {
  assertSameOrigin,
  clearAllAuthCookies,
  readJsonBody,
} from "@/lib/auth/http";
import { signOutSession } from "@/lib/auth/session";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);

    const body = await readJsonBody(request, { optional: true });
    let scope: "local" | "global" = "local";

    if (body !== undefined) {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new AuthzError(
          400,
          "VALIDATION_ERROR",
          "Request body must be a JSON object.",
        );
      }
      const obj = body as Record<string, unknown>;
      const unexpectedKeys = Object.keys(obj).filter((k) => k !== "scope");
      if (unexpectedKeys.length > 0) {
        throw new AuthzError(
          400,
          "VALIDATION_ERROR",
          `Unexpected field(s): ${unexpectedKeys.join(", ")}.`,
        );
      }
      const rawScope = obj.scope;
      if (rawScope !== undefined) {
        if (rawScope !== "local" && rawScope !== "global") {
          throw new AuthzError(
            400,
            "VALIDATION_ERROR",
            "Logout scope must be 'local' or 'global'.",
          );
        }
        scope = rawScope;
      }
    }

    const supabase = await createClient();
    let remoteSignOutSucceeded = true;

    try {
      await signOutSession(supabase, scope);
    } catch {
      remoteSignOutSucceeded = false;
    }

    const response = jsonNoStore({
      ok: true,
      signedOut: true,
      remoteSignOutSucceeded,
    });
    clearAllAuthCookies(request, response);
    return response;
  } catch (error) {
    const errResponse = toAuthErrorResponse(error);
    if (!(error instanceof AuthzError && error.status === 403)) {
      clearAllAuthCookies(request, errResponse);
    }
    return errResponse;
  }
}
