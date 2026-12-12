"use client";

import { useState, type FormEvent } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import { CURRENCIES, type CurrencyCode } from "@/lib/data/validation";
import { getDictionary } from "@/lib/i18n";

export interface InvoiceClientOption {
  id: number;
  name: string;
}

export interface InvoiceShipmentOption {
  id: number;
  ref_code: string;
}

export interface InvoiceBalanceRow {
  sales_invoice_id: number;
  invoice_ref: string;
  client_id: number;
  client_name: string;
  shipment_id: number;
  shipment_ref_code: string;
  invoice_date: string;
  due_date: string | null;
  payment_terms_days: number;
  currency: CurrencyCode;
  fx_rate: number;
  line_count: number;
  subtotal_original: number;
  subtotal_usd: number;
  net_invoiced_original: number;
  net_invoiced_usd: number;
  amount_paid_usd: number;
  balance_original: number;
  balance_usd: number;
  settlement_status: string;
  ageing_bucket: string;
  credit_limit_warning_triggered: boolean;
}

export interface InvoiceLineDetail {
  id: number;
  line_number: number;
  description: string;
  quantity: number;
  unit: string;
  unit_price_original: number;
  line_total_original: number;
  line_total_usd: number;
}

interface DraftLine {
  description: string;
  quantity: string;
  unit: string;
  unitPriceOriginal: string;
}

export function InvoicesClient({
  initialInvoices,
  clients,
  shipments,
  currentLang,
  currentRole,
}: {
  initialInvoices: InvoiceBalanceRow[];
  clients: InvoiceClientOption[];
  shipments: InvoiceShipmentOption[];
  currentLang: PreferredLanguage;
  currentRole: AppRole;
}) {
  const dict = getDictionary(currentLang);
  const isAr = currentLang === "ar";
  const canIssue =
    currentRole === "system_admin" || currentRole === "accountant";

  const [invoices, setInvoices] =
    useState<InvoiceBalanceRow[]>(initialInvoices);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Selected invoice for printable detail view
  const [selectedInvoice, setSelectedInvoice] =
    useState<InvoiceBalanceRow | null>(null);
  const [selectedLines, setSelectedLines] = useState<InvoiceLineDetail[]>([]);

  // Issue invoice form
  const [invoiceRef, setInvoiceRef] = useState("");
  const [clientId, setClientId] = useState<string>(
    clients[0] ? String(clients[0].id) : "",
  );
  const [shipmentId, setShipmentId] = useState<string>(
    shipments[0] ? String(shipments[0].id) : "",
  );
  const [invoiceDate, setInvoiceDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [currency, setCurrency] = useState<CurrencyCode>("USD");
  const [paymentTermsDays, setPaymentTermsDays] = useState("15");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([
    {
      description: "Freight & Customs Handling",
      quantity: "1",
      unit: "shipment",
      unitPriceOriginal: "",
    },
  ]);

  const previewTotal = lines.reduce((acc, l) => {
    const q = Number(l.quantity || 0);
    const p = Number(l.unitPriceOriginal || 0);
    return acc + (Number.isFinite(q * p) ? q * p : 0);
  }, 0);

  async function reloadInvoices() {
    const res = await fetch("/api/invoices");
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      invoices?: InvoiceBalanceRow[];
    } | null;
    if (res.ok && data?.ok && data.invoices) {
      setInvoices(data.invoices);
    }
  }

  function addLine() {
    setLines((prev) => [
      ...prev,
      { description: "", quantity: "1", unit: "unit", unitPriceOriginal: "" },
    ]);
  }

  function removeLine(idx: number) {
    if (lines.length <= 1) return;
    setLines((prev) => prev.filter((_, i) => i !== idx));
  }

  function updateLine(idx: number, patch: Partial<DraftLine>) {
    setLines((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  }

  async function handleIssueInvoice(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invoiceRef: invoiceRef.trim(),
          clientId: Number(clientId),
          shipmentId: Number(shipmentId),
          invoiceDate,
          currency,
          paymentTermsDays: Number(paymentTermsDays || 0),
          notes: notes.trim() || null,
          lines: lines.map((l) => ({
            description: l.description.trim(),
            quantity: Number(l.quantity),
            unit: l.unit.trim(),
            unitPriceOriginal: Number(l.unitPriceOriginal),
          })),
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error?.message ?? "Failed to issue sales invoice.");
        return;
      }

      setInvoiceRef("");
      setNotes("");
      setLines([
        {
          description: "Freight & Customs Handling",
          quantity: "1",
          unit: "shipment",
          unitPriceOriginal: "",
        },
      ]);
      await reloadInvoices();
      setSuccessMsg(
        isAr
          ? "تم إصدار الفاتورة بنجاح (بدون ضريبة قيمة مضافة)."
          : "Satış faturası başarıyla kesildi (KDV %0).",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleViewInvoice(inv: InvoiceBalanceRow) {
    setErrorMsg(null);
    const res = await fetch(`/api/invoices/${inv.sales_invoice_id}`);
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      lines?: InvoiceLineDetail[];
      error?: { message?: string };
    } | null;
    if (!res.ok || !data?.ok) {
      setErrorMsg(data?.error?.message ?? "Unable to load invoice details.");
      return;
    }
    setSelectedInvoice(inv);
    setSelectedLines(data.lines ?? []);
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900">
          {dict.nav.invoices}
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          {isAr
            ? "فواتير المبيعات (فاتورة واحدة لكل شحنة، معفاة من الضريبة 0% VAT، تحويل يومي للدولار)."
            : "Satış faturaları (1 fatura = 1 sevkiyat, %0 KDV, kur bazlı USD karşılığı)."}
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

      {canIssue && (
        <form
          onSubmit={handleIssueInvoice}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">
              {isAr ? "إصدار فاتورة مبيعات جديدة" : "Yeni Satış Faturası Kes"}
            </h2>
            <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
              {isAr ? "ضريبة القيمة المضافة: 0%" : "KDV: %0"}
            </span>
          </div>

          {clients.length === 0 || shipments.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              {isAr
                ? "يتطلب إصدار الفاتورة وجود عميل نشط وشحنة نشطة على الأقل."
                : "Fatura kesmek için en az bir aktif müşteri ve bir aktif sevkiyat gerekir."}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "رقم الفاتورة *" : "Fatura No *"}
                  </label>
                  <input
                    type="text"
                    required
                    value={invoiceRef}
                    onChange={(e) => setInvoiceRef(e.target.value)}
                    placeholder="INV-2026-001"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    {isAr ? "العميل *" : "Müşteri *"}
                  </label>
                  <select
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    required
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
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
                    {dict.common.date} *
                  </label>
                  <input
                    type="date"
                    required
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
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
                    {isAr ? "أيام الاستحقاق" : "Vade (Gün)"}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={paymentTermsDays}
                    onChange={(e) => setPaymentTermsDays(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Lines */}
              <div className="space-y-2 border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">
                    {isAr ? "بنود الفاتورة" : "Fatura Kalemleri"}
                  </span>
                  <button
                    type="button"
                    onClick={addLine}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    + {isAr ? "إضافة بند" : "Kalem Ekle"}
                  </button>
                </div>

                {lines.map((line, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center"
                  >
                    <input
                      type="text"
                      required
                      value={line.description}
                      onChange={(e) =>
                        updateLine(idx, { description: e.target.value })
                      }
                      placeholder={isAr ? "الوصف" : "Açıklama"}
                      className="md:col-span-5 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <input
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      required
                      value={line.quantity}
                      onChange={(e) =>
                        updateLine(idx, { quantity: e.target.value })
                      }
                      placeholder={isAr ? "الكمية" : "Miktar"}
                      className="md:col-span-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <input
                      type="text"
                      required
                      value={line.unit}
                      onChange={(e) =>
                        updateLine(idx, { unit: e.target.value })
                      }
                      placeholder={isAr ? "الوحدة" : "Birim"}
                      className="md:col-span-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <input
                      type="number"
                      step="0.0001"
                      min="0.0001"
                      required
                      value={line.unitPriceOriginal}
                      onChange={(e) =>
                        updateLine(idx, { unitPriceOriginal: e.target.value })
                      }
                      placeholder={isAr ? "سعر الوحدة" : "Birim Fiyat"}
                      className="md:col-span-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => removeLine(idx)}
                      disabled={lines.length <= 1}
                      className="md:col-span-1 text-xs text-red-600 disabled:opacity-30"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={isAr ? "ملاحظات الفاتورة" : "Fatura notu"}
                  className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <div className="text-sm font-semibold text-slate-900">
                  {isAr ? "الإجمالي:" : "Toplam:"} {previewTotal.toFixed(2)}{" "}
                  {currency}
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isAr ? "إصدار الفاتورة" : "Faturayı Kes"}
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {/* Printable Invoice Detail Card */}
      {selectedInvoice && (
        <div className="rounded-xl border border-slate-300 bg-white p-6 space-y-4 shadow-sm print:border-0 print:shadow-none">
          <div className="flex items-start justify-between border-b border-slate-200 pb-4">
            <div>
              <div className="text-xs uppercase tracking-wide text-slate-500">
                {dict.appName}
              </div>
              <h2 className="text-lg font-bold text-slate-900">
                {isAr ? "فاتورة مبيعات" : "Satış Faturası"} ·{" "}
                {selectedInvoice.invoice_ref}
              </h2>
              <div className="text-sm text-slate-600 mt-1">
                {isAr ? "العميل:" : "Müşteri:"} {selectedInvoice.client_name} ·{" "}
                {isAr ? "الشحنة:" : "Sevkiyat:"}{" "}
                {selectedInvoice.shipment_ref_code}
              </div>
            </div>
            <div className="flex gap-2 print:hidden">
              <button
                type="button"
                onClick={() => window.print()}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {isAr ? "طباعة / PDF" : "Yazdır / PDF"}
              </button>
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-600"
              >
                ✕
              </button>
            </div>
          </div>

          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-600">
              <tr>
                <th className="px-3 py-2 text-start">#</th>
                <th className="px-3 py-2 text-start">
                  {isAr ? "الوصف" : "Açıklama"}
                </th>
                <th className="px-3 py-2 text-start">
                  {isAr ? "الكمية" : "Miktar"}
                </th>
                <th className="px-3 py-2 text-start">
                  {isAr ? "سعر الوحدة" : "Birim Fiyat"}
                </th>
                <th className="px-3 py-2 text-start">
                  {isAr ? "الإجمالي" : "Tutar"}
                </th>
                <th className="px-3 py-2 text-start">USD</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {selectedLines.map((l) => (
                <tr key={l.id}>
                  <td className="px-3 py-2">{l.line_number}</td>
                  <td className="px-3 py-2">{l.description}</td>
                  <td className="px-3 py-2">
                    {Number(l.quantity)} {l.unit}
                  </td>
                  <td className="px-3 py-2">
                    {Number(l.unit_price_original).toFixed(2)}{" "}
                    {selectedInvoice.currency}
                  </td>
                  <td className="px-3 py-2">
                    {Number(l.line_total_original).toFixed(2)}{" "}
                    {selectedInvoice.currency}
                  </td>
                  <td className="px-3 py-2">
                    ${Number(l.line_total_usd).toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="flex justify-end gap-6 border-t border-slate-200 pt-3 text-sm font-semibold">
            <div>VAT: 0%</div>
            <div>
              {isAr ? "الإجمالي:" : "Toplam:"}{" "}
              {Number(selectedInvoice.net_invoiced_original).toFixed(2)}{" "}
              {selectedInvoice.currency}
            </div>
            <div>USD: ${Number(selectedInvoice.net_invoiced_usd).toFixed(2)}</div>
          </div>
        </div>
      )}

      {/* Invoices Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto shadow-sm print:hidden">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-start">
                Ref / {dict.common.date}
              </th>
              <th className="px-3 py-2.5 text-start">
                {isAr ? "العميل" : "Müşteri"} / {dict.nav.shipments}
              </th>
              <th className="px-3 py-2.5 text-start">{isAr ? "المبلغ" : "Tutar"}</th>
              <th className="px-3 py-2.5 text-start">USD</th>
              <th className="px-3 py-2.5 text-start">
                {isAr ? "المتبقي (USD)" : "Kalan (USD)"}
              </th>
              <th className="px-3 py-2.5 text-start">{dict.common.status}</th>
              <th className="px-3 py-2.5 text-start">{dict.common.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {invoices.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  {dict.common.noData}
                </td>
              </tr>
            ) : (
              invoices.map((inv) => (
                <tr key={inv.sales_invoice_id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <div className="font-medium text-slate-900">
                      {inv.invoice_ref}
                      {inv.credit_limit_warning_triggered && (
                        <span className="ms-1.5 rounded bg-red-100 px-1.5 py-0.5 text-[11px] text-red-700">
                          {isAr ? "تحذير ائتمان" : "Limit Uyarısı"}
                        </span>
                      )}
                    </div>
                    <div className="text-slate-500">{inv.invoice_date}</div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-slate-900">
                      {inv.client_name}
                    </div>
                    <div className="text-slate-500 whitespace-nowrap">
                      {inv.shipment_ref_code}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    {Number(inv.net_invoiced_original).toFixed(2)}{" "}
                    {inv.currency}
                  </td>
                  <td className="px-3 py-2.5 font-medium whitespace-nowrap">
                    ${Number(inv.net_invoiced_usd).toFixed(2)}
                  </td>
                  <td className="px-3 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                    ${Number(inv.balance_usd).toFixed(2)}
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className="inline-block rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                      {inv.settlement_status}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleViewInvoice(inv)}
                      className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                    >
                      {isAr ? "عرض / طباعة" : "Görüntüle / Yazdır"}
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
