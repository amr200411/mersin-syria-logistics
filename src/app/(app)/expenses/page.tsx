import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  ExpensesClient,
  type ExpenseCategoryOption,
  type ExpenseRow,
  type PayeeOption,
  type ShipmentOption,
} from "@/components/ExpensesClient";
import { requireAuth } from "@/lib/auth/guards";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

async function ExpensesContent() {
  let ctx;
  try {
    ctx = await requireAuth();
  } catch {
    redirect("/login");
  }

  if (ctx.role === "read_only_employee") {
    redirect("/dashboard");
  }

  const isFinance = FINANCE_ROLES.has(ctx.role);
  const expenseSelect = isFinance
    ? "id, expense_ref, payee_id, shipment_id, stage, category_id, category, expense_date, currency, amount_original, fx_rate, fx_rate_date, amount_usd, approval_status, submitted_at, decision_note, receipt_storage_path"
    : "id, expense_ref, payee_id, shipment_id, stage, category_id, category, expense_date, currency, amount_original, approval_status, submitted_at, decision_note, receipt_storage_path";

  const viewName = isFinance
    ? "v_shipment_expenses_financial"
    : "v_my_shipment_expenses";

  const [
    { data: expensesData },
    { data: categoriesData },
    { data: shipmentsData },
    { data: payeesData },
  ] = await Promise.all([
    ctx.supabase
      .from(viewName)
      .select(expenseSelect)
      .order("expense_date", { ascending: false })
      .order("id", { ascending: false }),
    ctx.supabase
      .from("expense_categories")
      .select("id, code, name_tr, name_ar, default_stage")
      .eq("is_active", true)
      .order("id", { ascending: true }),
    ctx.supabase
      .from("shipments")
      .select("id, ref_code, current_stage")
      .eq("record_status", "active")
      .order("created_at", { ascending: false }),
    ctx.supabase
      .from("contacts")
      .select("id, name")
      .eq("is_active", true)
      .order("name", { ascending: true }),
  ]);

  return (
    <ExpensesClient
      initialExpenses={(expensesData ?? []) as unknown as ExpenseRow[]}
      categories={(categoriesData ?? []) as ExpenseCategoryOption[]}
      shipments={(shipmentsData ?? []) as ShipmentOption[]}
      payees={(payeesData ?? []) as PayeeOption[]}
      currentLang={ctx.profile.preferred_language}
      currentRole={ctx.role}
    />
  );
}

export default function ExpensesPage() {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <ExpensesContent />
    </Suspense>
  );
}
