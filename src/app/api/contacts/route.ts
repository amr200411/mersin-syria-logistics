import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/guards";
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
} from "@/lib/data/validation";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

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

export async function GET() {
  try {
    const ctx = await requireAuth();

    const { data: contacts, error: contactsError } = await ctx.supabase
      .from("contacts")
      .select(
        "id, name, phone, country, city, address, operational_notes, is_client, is_vendor, is_active, created_at, updated_at",
      )
      .order("name", { ascending: true });

    if (contactsError) {
      throw contactsError;
    }

    const rows = contacts ?? [];

    if (!FINANCE_ROLES.has(ctx.role)) {
      return jsonNoStore({
        ok: true,
        canViewFinancials: false,
        canEditFinancials: false,
        contacts: rows,
      });
    }

    const [{ data: profiles, error: profilesError }, { data: balances, error: balancesError }] =
      await Promise.all([
        ctx.supabase
          .from("contact_financial_profiles")
          .select(
            "contact_id, is_financier, default_currency, collection_policy, credit_limit_usd, relationship_since, financial_notes",
          ),
        ctx.supabase
          .from("v_contact_balances")
          .select(
            "contact_id, total_invoiced_usd, total_received_net_usd, customer_credit_available_usd, customer_balance_usd, over_credit_limit_usd, vendor_payable_usd, loans_outstanding_principal_usd",
          ),
      ]);

    if (profilesError) throw profilesError;
    if (balancesError) throw balancesError;

    const profileMap = new Map(
      (profiles ?? []).map((p) => [p.contact_id, p]),
    );
    const balanceMap = new Map(
      (balances ?? []).map((b) => [b.contact_id, b]),
    );

    const enriched = rows.map((contact) => ({
      ...contact,
      financialProfile: profileMap.get(contact.id) ?? null,
      balance: balanceMap.get(contact.id) ?? null,
    }));

    return jsonNoStore({
      ok: true,
      canViewFinancials: true,
      canEditFinancials: canManageFinancialProfile(ctx.role),
      contacts: enriched,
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

    const name = requireNonEmptyString(raw.name, "name", 200);
    const phone = optionalString(raw.phone, "phone", 60);
    const country = optionalString(raw.country, "country", 100);
    const city = optionalString(raw.city, "city", 100);
    const address = optionalString(raw.address, "address", 500);
    const operationalNotes = optionalString(
      raw.operationalNotes,
      "operationalNotes",
      2000,
    );

    const isClient = raw.isClient === undefined ? true : Boolean(raw.isClient);
    const isVendor = raw.isVendor === undefined ? false : Boolean(raw.isVendor);
    const isActive = raw.isActive === undefined ? true : Boolean(raw.isActive);

    if (ctx.role === "operations_employee" && !isClient && !isVendor) {
      throw new DomainError(
        403,
        "FORBIDDEN",
        "Operations employees can only create client or vendor contacts.",
      );
    }

    if (raw.financialProfile !== undefined && !canManageFinancialProfile(ctx.role)) {
      throw new DomainError(
        403,
        "FORBIDDEN",
        "Only system administrators and accountants can set contact financial profiles.",
      );
    }

    let financialInput: {
      is_financier: boolean;
      default_currency: string;
      collection_policy: CollectionPolicy;
      credit_limit_usd: number;
      relationship_since: string | null;
      financial_notes: string | null;
      updated_by: string;
    } | null = null;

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

      const isFinancier = Boolean(fp.isFinancier ?? false);
      const defaultCurrency =
        fp.defaultCurrency === undefined
          ? "USD"
          : requireCurrency(fp.defaultCurrency, "defaultCurrency");
      const collectionPolicy =
        fp.collectionPolicy === undefined
          ? "standard"
          : parseCollectionPolicy(fp.collectionPolicy);
      const creditLimitUsd =
        optionalNonNegativeNumber(fp.creditLimitUsd, "creditLimitUsd") ?? 0;
      const relationshipSince =
        optionalDateString(fp.relationshipSince, "relationshipSince") ?? null;
      const financialNotes =
        optionalString(fp.financialNotes, "financialNotes", 2000) ?? null;

      if (!isClient && !isVendor && !isFinancier) {
        throw new DomainError(
          400,
          "INVALID_CONTACT_ROLE",
          "A contact must be at least one of client, vendor, or financier.",
        );
      }

      financialInput = {
        is_financier: isFinancier,
        default_currency: defaultCurrency,
        collection_policy: collectionPolicy,
        credit_limit_usd: creditLimitUsd,
        relationship_since: relationshipSince,
        financial_notes: financialNotes,
        updated_by: ctx.userId,
      };
    } else if (!isClient && !isVendor) {
      throw new DomainError(
        400,
        "INVALID_CONTACT_ROLE",
        "A contact must be a client or vendor.",
      );
    }

    const { data: contact, error: insertError } = await ctx.supabase
      .from("contacts")
      .insert({
        name,
        phone: phone ?? null,
        country: country ?? null,
        city: city ?? null,
        address: address ?? null,
        operational_notes: operationalNotes ?? null,
        is_client: isClient,
        is_vendor: isVendor,
        is_active: isActive,
        created_by: ctx.userId,
      })
      .select(
        "id, name, phone, country, city, address, operational_notes, is_client, is_vendor, is_active, created_at, updated_at",
      )
      .single();

    if (insertError) {
      throw insertError;
    }

    let createdProfile = null;
    if (financialInput) {
      const { data: fpRow, error: fpError } = await ctx.supabase
        .from("contact_financial_profiles")
        .upsert(
          {
            contact_id: contact.id,
            ...financialInput,
          },
          { onConflict: "contact_id" },
        )
        .select(
          "contact_id, is_financier, default_currency, collection_policy, credit_limit_usd, relationship_since, financial_notes",
        )
        .single();

      if (fpError) {
        throw fpError;
      }
      createdProfile = fpRow;
    }

    return jsonNoStore(
      {
        ok: true,
        contact: {
          ...contact,
          ...(canManageFinancialProfile(ctx.role)
            ? { financialProfile: createdProfile }
            : {}),
        },
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
