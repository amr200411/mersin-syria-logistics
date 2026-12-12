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
  optionalString,
  requirePositiveId,
  sanitizeStorageFileName,
} from "@/lib/data/validation";

const SIGNED_URL_TTL_SECONDS = 300;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireAuth();
    const { id } = await context.params;
    const shipmentId = requirePositiveId(id, "id");
    const docIdParam = request.nextUrl.searchParams.get("docId");
    const docId = requirePositiveId(docIdParam, "docId");

    const { data: doc, error: docError } = await ctx.supabase
      .from("shipment_documents")
      .select("id, shipment_id, file_name, storage_path, mime_type")
      .eq("id", docId)
      .eq("shipment_id", shipmentId)
      .single();

    if (docError || !doc) {
      throw docError ?? new DomainError(404, "NOT_FOUND", "Document not found.");
    }

    const { data: signed, error: signError } = await ctx.supabase.storage
      .from("shipment-documents")
      .createSignedUrl(doc.storage_path, SIGNED_URL_TTL_SECONDS);

    if (signError || !signed?.signedUrl) {
      throw new DomainError(
        500,
        "SIGNED_URL_ERROR",
        "Unable to generate temporary download link.",
      );
    }

    return jsonNoStore({
      ok: true,
      signedUrl: signed.signedUrl,
      expiresInSeconds: SIGNED_URL_TTL_SECONDS,
      fileName: doc.file_name,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole(["system_admin", "operations_employee"]);
    const { id } = await context.params;
    const shipmentId = requirePositiveId(id, "id");

    const formData = await request.formData();
    const file = formData.get("file");
    const documentType =
      optionalString(formData.get("documentType"), "documentType", 100) ?? null;

    if (!(file instanceof File)) {
      throw new DomainError(400, "MISSING_FILE", "A document file is required.");
    }

    if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
      throw new DomainError(
        400,
        "INVALID_FILE_SIZE",
        "File size must be between 1 byte and 10 MB.",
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
        "Only PDF, JPEG, and PNG documents are allowed.",
      );
    }

    // Confirm active shipment before upload
    const { data: shipment, error: shipErr } = await ctx.supabase
      .from("shipments")
      .select("id, record_status")
      .eq("id", shipmentId)
      .single();

    if (shipErr || !shipment) {
      throw shipErr ?? new DomainError(404, "NOT_FOUND", "Shipment not found.");
    }
    if (shipment.record_status !== "active") {
      throw new DomainError(
        400,
        "SHIPMENT_CANCELLED",
        "Documents can only be uploaded to active shipments.",
      );
    }

    const safeName = sanitizeStorageFileName(file.name);
    const storagePath = `shipments/${shipmentId}/${crypto.randomUUID()}_${safeName}`;
    const bytes = new Uint8Array(await file.arrayBuffer());

    const { error: uploadError } = await ctx.supabase.storage
      .from("shipment-documents")
      .upload(storagePath, bytes, {
        contentType: file.type,
        upsert: false,
      });

    if (uploadError) {
      throw new DomainError(
        400,
        "UPLOAD_FAILED",
        uploadError.message ?? "Storage upload failed.",
      );
    }

    const { data: document, error: dbError } = await ctx.supabase
      .from("shipment_documents")
      .insert({
        shipment_id: shipmentId,
        file_name: safeName,
        document_type: documentType,
        mime_type: file.type,
        file_size_bytes: file.size,
        storage_path: storagePath,
        uploaded_by: ctx.userId,
      })
      .select(
        "id, shipment_id, file_name, document_type, mime_type, file_size_bytes, uploaded_by, created_at",
      )
      .single();

    if (dbError) {
      throw dbError;
    }

    return jsonNoStore(
      {
        ok: true,
        document,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
