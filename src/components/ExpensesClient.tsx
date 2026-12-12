"use client";

import { useState, type FormEvent } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import {
  CURRENCIES,
  SHIPMENT_STAGES,
  type CurrencyCode,
  type ShipmentStage,
} from "@/lib/data/validation";
import { getDictionary } from "@/lib/i18n";

export interface ExpenseCategoryOption {
  id: number;
  code: string;
  name_tr: string;
  name_ar: string;
  default_stage: ShipmentStage | null;
}

export interface ShipmentOption {
  id: number;
  ref_code: string;
  current_stage: ShipmentStage;
}

export interface PayeeOption {
  id: number;
  name: string;
}

export interface ExpenseRow {
  id: number;
  expense_ref: string;
  payee_id: number;
  shipment_id: number;
  stage: ShipmentStage;
  category_id: number;
  category: string;
  expense_date: string;
  currency: CurrencyCode;
  amount_original: number;
  fx_rate?: number;
  fx_rate_date?: string | null;
  amount_usd?: number;
  approval_status: "pending" | "escalated" | "approved" | "rejected";
  submitted_at: string;
  decision_note: string | null;
  receipt_storage_path: string | null;
}

export function ExpensesClient({
  initialExpenses,
  categories,
  shipments,
  payees,
  currentLang,
  currentRole,
}: {
  initialExpenses: ExpenseRow[];
  categories: ExpenseCategoryOption[];
  shipments: ShipmentOption[];
  payees: PayeeOption[];
  currentLang: PreferredLanguage;
  currentRole: AppRole;
}) {
  const dict = getDictionary(currentLang);
  const isAr = currentLang === "ar";
  const canSubmit =
    currentRole === "system_admin" ||
    currentRole === "accountant" ||
    currentRole === "operations_employee";
  const canViewFinancials =
    currentRole === "system_admin" ||
    currentRole === "accountant" ||
    currentRole === "operations_manager";
  const canReview =
    currentRole === "system_admin" || currentRole === "accountant";

  const [expenses, setExpenses] = useState<ExpenseRow[]>(initialExpenses);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Submission form
  const [expenseRef, setExpenseRef] = useState("");
  const [shipmentId, setShipmentId] = useState<string>(
    shipments[0] ? String(shipments[0].id) : "",
  );
  const [payeeId, setPayeeId] = useState<string>(
    payees[0] ? String(payees[0].id) : "",
  );
  const [categoryId, setCategoryId] = useState<string>(
    categories[0] ? String(categories[0].id) : "",
  );
  const [stage, setStage] = useState<ShipmentStage>(
    categories[0]?.default_stage ?? shipments[0]?.current_stage ?? "at_mersin",
  );
  const [expenseDate, setExpenseDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [currency, setCurrency] = useState<CurrencyCode>("TRY");
  const [amountOriginal, setAmountOriginal] = useState("");
  const [receiptFile, setReceiptFile] = useState<File | null>(null);

  // Inline review inputs per row
  const [fxInputs, setFxInputs] = useState<Record<number, string>>({});
  const [noteInputs, setNoteInputs] = useState<Record<number, string>>({});

  const shipmentLabelMap = new Map(shipments.map((s) => [s.id, s.ref_code]));
  const payeeLabelMap = new Map(payees.map((p) => [p.id, p.name]));

  async function reloadExpenses() {
    const res = await fetch("/api/expenses");
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      expenses?: ExpenseRow[];
    } | null;
    if (res.ok && data?.ok && data.expenses) {
      setExpenses(data.expenses);
    }
  }

  function handleCategoryChange(nextCatId: string) {
    setCategoryId(nextCatId);
    const cat = categories.find((c) => String(c.id) === nextCatId);
    if (cat?.default_stage) {
      setStage(cat.default_stage);
    }
  }

  async function handleSubmitExpense(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      let receiptStoragePath: string | null = null;

      if (receiptFile) {
        const fd = new FormData();
        fd.append("file", receiptFile);
        const upRes = await fetch("/api/expenses/receipt", {
          method: "POST",
          body: fd,
        });
        const upData = (await upRes.json().catch(() => null)) as {
          ok?: boolean;
          storagePath?: string;
          error?: { message?: string };
        } | null;
        if (!upRes.ok || !upData?.ok || !upData.storagePath) {
          setErrorMsg(upData?.error?.message ?? "Receipt upload failed.");
          return;
        }
        receiptStoragePath = upData.storagePath;
      }

      const res = await fetch("/api/expenses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expenseRef: expenseRef.trim(),
          payeeId: Number(payeeId),
          shipmentId: Number(shipmentId),
          stage,
          categoryId: Number(categoryId),
          expenseDate,
          currency,
          amountOriginal: Number(amountOriginal),
          receiptStoragePath,
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(
          data?.error?.message ??
            (isAr ? "فشل إرسال المصروف." : "Masraf gönderilemedi."),
        );
        return;
      }

      setExpenseRef("");
      setAmountOriginal("");
      setReceiptFile(null);
      await reloadExpenses();
      setSuccessMsg(
        isAr
          ? "تم إرسال المصروف للاعتماد بنجاح."
          : "Masraf onay için kaydedildi.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleReview(
    expenseId: number,
    decision: "approved" | "rejected" | "escalated",
  ) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const fxVal = fxInputs[expenseId]?.trim();
      const noteVal = noteInputs[expenseId]?.trim();

      const res = await fetch(`/api/expenses/${expenseId}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          decisionNote: noteVal || null,
          ...(fxVal ? { adjustedFxRate: Number(fxVal) } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error?.message ?? "Review action failed.");
        return;
      }

      await reloadExpenses();
      setSuccessMsg(
        isAr ? "تم تحديث حالة المصروف." : "Masraf durumu güncellendi.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenReceipt(path: string) {
    setErrorMsg(null);
    const res = await fetch(
      `/api/expenses/receipt?path=${encodeURIComponent(path)}`,
    );
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      signedUrl?: string;
      error?: { message?: string };
    } | null;
    if (!res.ok || !data?.ok || !data.signedUrl) {
      setErrorMsg(data?.error?.message ?? "Unable to access receipt.");
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          {dict.nav.expenses}
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          {canViewFinancials
            ? isAr
              ? "مراجعة واعتماد مصاريف الشحنات وأسعار الصرف المحسوبة على الخادم."
              : "Sevkiyat masraflarını inceleyin, döviz kuru düzeltmesi yapın ve onaylayın."
            : isAr
              ? "تقديم مصاريف الشحنات مع الإيصالات دون عرض بيانات الصرف أو القيم بالدولار."
              : "Fişlerle birlikte sevkiyat masrafları gönderin (döviz/USD bilgileri gizlidir)."}
        </p>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {successMsg}
        </div>
      )}

      {canSubmit && (
        <form
          onSubmit={handleSubmitExpense}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm"
        >
          <h2 className="text-sm font-semibold text-slate-800">
            {isAr ? "تقديم مصروف شحنة" : "Yeni Sevkiyat Masrafı Gönder"}
          </h2>

          {shipments.length === 0 || payees.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {isAr
                ? "يجب وجود شحنة نشطة ومورد نشط واحد على الأقل لتسجيل مصروف."
                : "Masraf girmek için en az bir aktif sevkiyat ve bir aktif tedarikçi/kişi gerekir."}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "مرجع المصروف *" : "Masraf Referansı *"}
                  </label>
                  <input
                    type="text"
                    required
                    value={expenseRef}
                    onChange={(e) => setExpenseRef(e.target.value)}
                    placeholder="EXP-2026-001"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "الشحنة *" : "Sevkiyat *"}
                  </label>
                  <select
                    value={shipmentId}
                    onChange={(e) => setShipmentId(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {shipments.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.ref_code}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "المستفيد / المورد *" : "Ödeme Yapılan Kişi / Firma *"}
                  </label>
                  <select
                    value={payeeId}
                    onChange={(e) => setPayeeId(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {payees.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "الفئة *" : "Kategori *"}
                  </label>
                  <select
                    value={categoryId}
                    onChange={(e) => handleCategoryChange(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {isAr ? c.name_ar : c.name_tr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "المرحلة *" : "Aşama *"}
                  </label>
                  <select
                    value={stage}
                    onChange={(e) => setStage(e.target.value as ShipmentStage)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {SHIPMENT_STAGES.map((st) => (
                      <option key={st} value={st}>
                        {dict.stages[st]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {dict.common.date} *
                  </label>
                  <input
                    type="date"
                    required
                    value={expenseDate}
                    onChange={(e) => setExpenseDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {dict.common.currency} *
                  </label>
                  <select
                    value={currency}
                    onChange={(e) =>
                      setCurrency(e.target.value as CurrencyCode)
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {dict.common.amount} *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={amountOriginal}
                    onChange={(e) => setAmountOriginal(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "إيصال (PDF/JPG/PNG)" : "Fiş (PDF/JPG/PNG)"}
                  </label>
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png"
                    onChange={(e) => setReceiptFile(e.target.files?.[0] ?? null)}
                    className="w-full text-xs"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {isAr ? "إرسال المصروف" : "Masrafı Gönder"}
              </button>
            </>
          )}
        </form>
      )}

      {/* Expenses Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto shadow-sm">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-start">
                Ref / {dict.common.date}
              </th>
              <th className="px-3 py-2.5 text-start">
                {dict.nav.shipments} / {isAr ? "المستفيد" : "Ödenen"}
              </th>
              <th className="px-3 py-2.5 text-start">
                {isAr ? "الفئة" : "Kategori"}
              </th>
              <th className="px-3 py-2.5 text-start">{dict.common.amount}</th>
              {canViewFinancials && (
                <th className="px-3 py-2.5 text-start">FX / USD</th>
              )}
              <th className="px-3 py-2.5 text-start">{dict.common.status}</th>
              <th className="px-3 py-2.5 text-start">
                {isAr ? "الإيصال" : "Fiş"}
              </th>
              {canReview && (
                <th className="px-3 py-2.5 text-start">
                  {dict.common.actions}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {expenses.length === 0 ? (
              <tr>
                <td
                  colSpan={canViewFinancials ? (canReview ? 8 : 7) : 6}
                  className="px-3 py-6 text-center text-slate-500"
                >
                  {dict.common.noData}
                </td>
              </tr>
            ) : (
              expenses.map((ex) => {
                const canDecide =
                  canReview &&
                  (ex.approval_status === "pending" ||
                    (ex.approval_status === "escalated" &&
                      currentRole === "system_admin"));
                return (
                  <tr key={ex.id} className="hover:bg-slate-50 align-top">
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="font-medium text-slate-900">
                        {ex.expense_ref}
                      </div>
                      <div className="text-slate-500">{ex.expense_date}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-medium text-slate-800 whitespace-nowrap">
                        {shipmentLabelMap.get(ex.shipment_id) ??
                          `#${ex.shipment_id}`}
                      </div>
                      <div className="text-slate-500">
                        {payeeLabelMap.get(ex.payee_id) ?? `#${ex.payee_id}`}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-slate-600">
                      {ex.category}
                    </td>
                    <td className="px-3 py-2.5 font-medium whitespace-nowrap">
                      {Number(ex.amount_original).toFixed(2)} {ex.currency}
                    </td>
                    {canViewFinancials && (
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          ${Number(ex.amount_usd ?? 0).toFixed(2)}
                        </div>
                        <div className="text-slate-500">
                          FX: {ex.fx_rate ?? "—"}
                        </div>
                      </td>
                    )}
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${
                          ex.approval_status === "approved"
                            ? "bg-emerald-50 text-emerald-700"
                            : ex.approval_status === "rejected"
                              ? "bg-red-50 text-red-700"
                              : ex.approval_status === "escalated"
                                ? "bg-amber-50 text-amber-800"
                                : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {ex.approval_status}
                      </span>
                      {ex.decision_note && (
                        <div className="text-xs text-slate-500 mt-1 max-w-[160px]">
                          {ex.decision_note}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {ex.receipt_storage_path ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenReceipt(ex.receipt_storage_path!)
                          }
                          className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          {isAr ? "عرض الإيصال" : "Fişi Gör"}
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                    {canReview && (
                      <td className="px-3 py-2.5 space-y-1.5 min-w-[175px]">
                        {canDecide ? (
                          <>
                            <div className="flex gap-1">
                              {ex.currency !== "USD" && (
                                <input
                                  type="number"
                                  step="0.000001"
                                  min="0.000001"
                                  placeholder="FX"
                                  value={fxInputs[ex.id] ?? ""}
                                  onChange={(e) =>
                                    setFxInputs((prev) => ({
                                      ...prev,
                                      [ex.id]: e.target.value,
                                    }))
                                  }
                                  className="w-20 rounded border border-slate-300 px-1.5 py-1 text-xs"
                                />
                              )}
                              <input
                                type="text"
                                placeholder={isAr ? "ملاحظة" : "Not"}
                                value={noteInputs[ex.id] ?? ""}
                                onChange={(e) =>
                                  setNoteInputs((prev) => ({
                                    ...prev,
                                    [ex.id]: e.target.value,
                                  }))
                                }
                                className="flex-1 rounded border border-slate-300 px-1.5 py-1 text-xs"
                              />
                            </div>
                            <div className="flex flex-wrap gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleReview(ex.id, "approved")}
                                className="rounded bg-emerald-700 px-2 py-1 text-xs text-white"
                              >
                                {isAr ? "اعتماد" : "Onayla"}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleReview(ex.id, "rejected")}
                                className="rounded bg-red-700 px-2 py-1 text-xs text-white"
                              >
                                {isAr ? "رفض" : "Reddet"}
                              </button>
                              {ex.approval_status === "pending" && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    handleReview(ex.id, "escalated")
                                  }
                                  className="rounded bg-amber-600 px-2 py-1 text-xs text-white"
                                >
                                  {isAr ? "تصعيد" : "Yükselt"}
                                </button>
                              )}
                            </div>
                          </>
                        ) : (
                          <span className="text-xs text-slate-400">
                            {ex.approval_status === "escalated"
                              ? isAr
                                ? "يتطلب مدير النظام"
                                : "Yönetici Gerekli"
                              : "—"}
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
