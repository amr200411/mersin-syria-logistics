import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  ContactsClient,
  type ContactBalanceRow,
  type ContactFinancialProfileRow,
  type ContactRecord,
  type FxRateRow,
} from "@/components/ContactsClient";
import { requireAuth } from "@/lib/auth/guards";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

async function ContactsContent() {
  let ctx;
  try {
    ctx = await requireAuth();
  } catch {
    redirect("/login");
  }

  const { data: contactsData } = await ctx.supabase
    .from("contacts")
    .select(
      "id, name, phone, country, city, address, operational_notes, is_client, is_vendor, is_active, created_at, updated_at",
    )
    .order("name", { ascending: true });

  let initialContacts: ContactRecord[] = (contactsData ?? []) as ContactRecord[];
  let initialFxRates: FxRateRow[] = [];

  if (FINANCE_ROLES.has(ctx.role)) {
    const [{ data: profiles }, { data: balances }, { data: fxRates }] =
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
        ctx.supabase
          .from("fx_rates")
          .select("id, rate_date, currency, units_per_usd, entered_by, created_at")
          .order("rate_date", { ascending: false })
          .order("created_at", { ascending: false })
          .limit(50),
      ]);

    const profileMap = new Map<number, ContactFinancialProfileRow>(
      ((profiles ?? []) as ContactFinancialProfileRow[]).map((p) => [
        p.contact_id,
        p,
      ]),
    );
    const balanceMap = new Map<number, ContactBalanceRow>(
      ((balances ?? []) as ContactBalanceRow[]).map((b) => [
        b.contact_id,
        b,
      ]),
    );

    initialContacts = initialContacts.map((c) => ({
      ...c,
      financialProfile: profileMap.get(c.id) ?? null,
      balance: balanceMap.get(c.id) ?? null,
    }));
    initialFxRates = (fxRates ?? []) as FxRateRow[];
  }

  return (
    <ContactsClient
      initialContacts={initialContacts}
      initialFxRates={initialFxRates}
      currentLang={ctx.profile.preferred_language}
      currentRole={ctx.role}
    />
  );
}

export default function ContactsPage() {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <ContactsContent />
    </Suspense>
  );
}
