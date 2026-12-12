import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { assertSameOrigin } from "@/lib/auth/http";
import {
  ALLOWED_UPLOAD_MIMES,
  DomainError,
  MAX_UPLOAD_BYTES,
  handleRouteError,
  requireNonEmptyString,
  sanitizeStorageFileName,
} from "@/lib/data/validation";

const SIGNED_URL_TTL_SECONDS = 300;
const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireAuth();
    const path = requireNonEmptyString(
      request.nextUrl.searchParams.get("path"),
      "path",
      500,
    );

    if (ctx.role === "read_only_employee") {
      throw new DomainError(
        403,
        "FORBIDDEN",
        "Read-only employees cannot access expense receipts.",
      );
    }

    if (
      ctx.role === "operations_employee" &&
      !path.startsWith(`${ctx.userId}/`)
    ) {
      throw new DomainError(
        403,
        "FORBIDDEN",
        "You may only view your own uploaded receipts.",
      );
    }

    if (!FINANCE_ROLES.has(ctx.role) && ctx.role !== "operations_employee") {
      throw new DomainError(403, "FORBIDDEN", "Access denied.");
    }

    const { data: signed, error } = await ctx.supabase.storage
      .from("expense-receipts")
      .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

    if (error || !signed?.signedUrl) {
      throw new DomainError(
        404,
        "NOT_FOUND",
        "Receipt not found or inaccessible.",
      );
    }

    return jsonNoStore({
      ok: true,
      signedUrl: signed.signedUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole([
      "system_admin",
      "accountant",
      "operations_employee",
    ]);

    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      throw new DomainError(400, "MISSING_FILE", "A receipt file is required.");
    }

    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      throw new DomainError(
        400,
        "INVALID_FILE_SIZE",
        "Receipt size must be between 1 byte and 10 MB.",
      );
    }

    if (
      !ALLOWED_UPLOAD_MIMES.includes(
        file.type as (typeof ALLOWED_UPLOAD_MIMES)[number],
      )
    ) {
      throw new DomainError(
        400,
        "INVALID_FILE_TYPE",
        "Only PDF, JPEG, and PNG receipts are allowed.",
      );
    }

    const safeName = sanitizeStorageFileName(file.name);
    const storagePath = `${ctx.userId}/${crypto.randomUUID()}_${safeName}`;
    const bytes = new Uint8Array(await file.arrayBuffer());

    const { error: uploadError } = await ctx.supabase.storage
      .from("expense-receipts")
      .upload(storagePath, bytes, {
        contentType: file.type,
        upsert: false,
      });

    if (uploadError) {
      throw new DomainError(
        400,
        "UPLOAD_FAILED",
        uploadError.message ?? "Receipt upload failed.",
      );
    }

    return jsonNoStore(
      {
        ok: true,
        storagePath,
        fileName: safeName,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
