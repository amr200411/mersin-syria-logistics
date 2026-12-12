import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  COLLECTION_POLICIES,
  DomainError,
  type CollectionPolicy,
  asRecord,
  handleRouteError,
  optionalDateString,
  optionalNonNegativeNumber,
  optionalString,
  rejectUnexpectedKeys,
  requireCurrency,
  requireNonEmptyString,
  requirePositiveId,
} from "@/lib/data/validation";

function canManageFinancialProfile(role: string): boolean {
  return role === "system_admin" || role === "accountant";
}

function parseCollectionPolicy(value: unknown): CollectionPolicy {
  if (
    typeof value !== "string" ||
    !COLLECTION_POLICIES.includes(value as CollectionPolicy)
  ) {
    throw new DomainError(
      400,
      "INVALID_COLLECTION_POLICY",
      `collectionPolicy must be one of ${COLLECTION_POLICIES.join(", ")}.`,
    );
  }
  return value as CollectionPolicy;
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole([
      "system_admin",
      "accountant",
      "operations_employee",
    ]);

    const { id } = await context.params;
    const contactId = requirePositiveId(id, "id");

    const raw = asRecord(await readJsonBody(request));
    rejectUnexpectedKeys(raw, [
      "name",
      "phone",
      "country",
      "city",
      "address",
      "operationalNotes",
      "isClient",
      "isVendor",
      "isActive",
      "financialProfile",
    ]);

    if (raw.financialProfile !== undefined && !canManageFinancialProfile(ctx.role)) {
      throw new DomainError(
        403,
        "FORBIDDEN",
        "Only system administrators and accountants can edit contact financial profiles.",
      );
    }

    const updateFields: Record<string, unknown> = {};
    if (raw.name !== undefined) {
      updateFields.name = requireNonEmptyString(raw.name, "name", 200);
    }
    if (raw.phone !== undefined) {
      updateFields.phone = optionalString(raw.phone, "phone", 60);
    }
    if (raw.country !== undefined) {
      updateFields.country = optionalString(raw.country, "country", 100);
    }
    if (raw.city !== undefined) {
      updateFields.city = optionalString(raw.city, "city", 100);
    }
    if (raw.address !== undefined) {
      updateFields.address = optionalString(raw.address, "address", 500);
    }
    if (raw.operationalNotes !== undefined) {
      updateFields.operational_notes = optionalString(
        raw.operationalNotes,
        "operationalNotes",
        2000,
      );
    }
    if (raw.isClient !== undefined) {
      updateFields.is_client = Boolean(raw.isClient);
    }
    if (raw.isVendor !== undefined) {
      updateFields.is_vendor = Boolean(raw.isVendor);
    }
    if (raw.isActive !== undefined) {
      updateFields.is_active = Boolean(raw.isActive);
    }

    if (Object.keys(updateFields).length > 0) {
      const { data: updated, error: updateError } = await ctx.supabase
        .from("contacts")
        .update(updateFields)
        .eq("id", contactId)
        .select(
          "id, name, phone, country, city, address, operational_notes, is_client, is_vendor, is_active, created_at, updated_at",
        )
        .single();

      if (updateError) {
        throw updateError;
      }

      if (!updated) {
        throw new DomainError(404, "NOT_FOUND", "Contact not found.");
      }
    }

    let updatedFinancialProfile = undefined;
    if (raw.financialProfile !== undefined && raw.financialProfile !== null) {
      const fp = asRecord(raw.financialProfile, "financialProfile must be an object.");
      rejectUnexpectedKeys(fp, [
        "isFinancier",
        "defaultCurrency",
        "collectionPolicy",
        "creditLimitUsd",
        "relationshipSince",
        "financialNotes",
      ]);

      const upsertPayload: Record<string, unknown> = {
        contact_id: contactId,
        updated_by: ctx.userId,
      };
      if (fp.isFinancier !== undefined) {
        upsertPayload.is_financier = Boolean(fp.isFinancier);
      }
      if (fp.defaultCurrency !== undefined) {
        upsertPayload.default_currency = requireCurrency(
          fp.defaultCurrency,
          "defaultCurrency",
        );
      }
      if (fp.collectionPolicy !== undefined) {
        upsertPayload.collection_policy = parseCollectionPolicy(
          fp.collectionPolicy,
        );
      }
      if (fp.creditLimitUsd !== undefined) {
        upsertPayload.credit_limit_usd =
          optionalNonNegativeNumber(fp.creditLimitUsd, "creditLimitUsd") ?? 0;
      }
      if (fp.relationshipSince !== undefined) {
        upsertPayload.relationship_since =
          optionalDateString(fp.relationshipSince, "relationshipSince") ?? null;
      }
      if (fp.financialNotes !== undefined) {
        upsertPayload.financial_notes =
          optionalString(fp.financialNotes, "financialNotes", 2000) ?? null;
      }

      const { data: fpRow, error: fpError } = await ctx.supabase
        .from("contact_financial_profiles")
        .upsert(upsertPayload, { onConflict: "contact_id" })
        .select(
          "contact_id, is_financier, default_currency, collection_policy, credit_limit_usd, relationship_since, financial_notes",
        )
        .single();

      if (fpError) {
        throw fpError;
      }
      updatedFinancialProfile = fpRow;
    }

    const { data: contact, error: fetchError } = await ctx.supabase
      .from("contacts")
      .select(
        "id, name, phone, country, city, address, operational_notes, is_client, is_vendor, is_active, created_at, updated_at",
      )
      .eq("id", contactId)
      .single();

    if (fetchError || !contact) {
      throw fetchError ?? new DomainError(404, "NOT_FOUND", "Contact not found.");
    }

    return jsonNoStore({
      ok: true,
      contact: {
        ...contact,
        ...(updatedFinancialProfile !== undefined
          ? { financialProfile: updatedFinancialProfile }
          : {}),
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
