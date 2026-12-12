"use client";

import { useMemo, useState, type FormEvent } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import {
  COLLECTION_POLICIES,
  CURRENCIES,
  type CollectionPolicy,
  type CurrencyCode,
} from "@/lib/data/validation";

export interface ContactFinancialProfileRow {
  contact_id: number;
  is_financier: boolean;
  default_currency: CurrencyCode;
  collection_policy: CollectionPolicy;
  credit_limit_usd: number | null;
  relationship_since: string | null;
  financial_notes: string | null;
}

export interface ContactBalanceRow {
  contact_id: number;
  total_invoiced_usd: number;
  total_received_net_usd: number;
  customer_credit_available_usd: number;
  customer_balance_usd: number;
  over_credit_limit_usd: number;
  vendor_payable_usd: number;
  loans_outstanding_principal_usd: number;
}

export interface ContactRecord {
  id: number;
  name: string;
  phone: string | null;
  country: string | null;
  city: string | null;
  address: string | null;
  operational_notes: string | null;
  is_client: boolean;
  is_vendor: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  financialProfile?: ContactFinancialProfileRow | null;
  balance?: ContactBalanceRow | null;
}

export interface FxRateRow {
  id: number;
  rate_date: string;
  currency: CurrencyCode;
  units_per_usd: number;
  entered_by: string;
  created_at: string;
}

export function ContactsClient({
  initialContacts,
  initialFxRates,
  currentLang,
  currentRole,
}: {
  initialContacts: ContactRecord[];
  initialFxRates: FxRateRow[];
  currentLang: PreferredLanguage;
  currentRole: AppRole;
}) {
  const isAr = currentLang === "ar";
  const canViewFinancials =
    currentRole === "system_admin" ||
    currentRole === "accountant" ||
    currentRole === "operations_manager";
  const canEditFinancials =
    currentRole === "system_admin" || currentRole === "accountant";
  const canWriteContacts =
    currentRole === "system_admin" ||
    currentRole === "accountant" ||
    currentRole === "operations_employee";

  const [contacts, setContacts] = useState<ContactRecord[]>(initialContacts);
  const [fxRates, setFxRates] = useState<FxRateRow[]>(initialFxRates);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Contact form state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [country, setCountry] = useState("Syria");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [operationalNotes, setOperationalNotes] = useState("");
  const [isClient, setIsClient] = useState(true);
  const [isVendor, setIsVendor] = useState(false);
  const [isActive, setIsActive] = useState(true);

  // Financial profile form state (Admin / Accountant only)
  const [isFinancier, setIsFinancier] = useState(false);
  const [defaultCurrency, setDefaultCurrency] = useState<CurrencyCode>("USD");
  const [collectionPolicy, setCollectionPolicy] =
    useState<CollectionPolicy>("standard");
  const [creditLimitUsd, setCreditLimitUsd] = useState("");
  const [financialNotes, setFinancialNotes] = useState("");

  // FX Rate form state (Admin / Accountant only)
  const [rateDate, setRateDate] = useState(
    () => new Date().toISOString().slice(0, 10),
  );
  const [fxCurrency, setFxCurrency] = useState<CurrencyCode>("TRY");
  const [unitsPerUsd, setUnitsPerUsd] = useState("");

  const filteredContacts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter((c) =>
      [c.name, c.phone, c.city, c.country]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [contacts, search]);

  function resetForm() {
    setEditingId(null);
    setName("");
    setPhone("");
    setCountry("Syria");
    setCity("");
    setAddress("");
    setOperationalNotes("");
    setIsClient(true);
    setIsVendor(false);
    setIsActive(true);
    setIsFinancier(false);
    setDefaultCurrency("USD");
    setCollectionPolicy("standard");
    setCreditLimitUsd("");
    setFinancialNotes("");
  }

  function startEdit(contact: ContactRecord) {
    setEditingId(contact.id);
    setName(contact.name);
    setPhone(contact.phone ?? "");
    setCountry(contact.country ?? "");
    setCity(contact.city ?? "");
    setAddress(contact.address ?? "");
    setOperationalNotes(contact.operational_notes ?? "");
    setIsClient(contact.is_client);
    setIsVendor(contact.is_vendor);
    setIsActive(contact.is_active);
    if (canEditFinancials && contact.financialProfile) {
      setIsFinancier(contact.financialProfile.is_financier);
      setDefaultCurrency(contact.financialProfile.default_currency);
      setCollectionPolicy(contact.financialProfile.collection_policy);
      setCreditLimitUsd(
        contact.financialProfile.credit_limit_usd === null
          ? ""
          : String(contact.financialProfile.credit_limit_usd),
      );
      setFinancialNotes(contact.financialProfile.financial_notes ?? "");
    } else {
      setIsFinancier(false);
      setDefaultCurrency("USD");
      setCollectionPolicy("standard");
      setCreditLimitUsd("");
      setFinancialNotes("");
    }
    setErrorMsg(null);
    setSuccessMsg(null);
  }

  async function reloadContacts() {
    const res = await fetch("/api/contacts");
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      contacts?: ContactRecord[];
    } | null;
    if (res.ok && data?.ok && data.contacts) {
      setContacts(data.contacts);
    }
  }

  async function reloadFxRates() {
    if (!canViewFinancials) return;
    const res = await fetch("/api/fx-rates");
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      fxRates?: FxRateRow[];
    } | null;
    if (res.ok && data?.ok && data.fxRates) {
      setFxRates(data.fxRates);
    }
  }

  async function handleSaveContact(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        phone: phone.trim() || null,
        country: country.trim() || null,
        city: city.trim() || null,
        address: address.trim() || null,
        operationalNotes: operationalNotes.trim() || null,
        isClient,
        isVendor,
        isActive,
      };

      if (canEditFinancials) {
        payload.financialProfile = {
          isFinancier,
          defaultCurrency,
          collectionPolicy,
          creditLimitUsd: creditLimitUsd.trim() ? Number(creditLimitUsd) : null,
          financialNotes: financialNotes.trim() || null,
        };
      }

      const url = editingId ? `/api/contacts/${editingId}` : "/api/contacts";
      const method = editingId ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(
          data?.error?.message ??
            (isAr ? "فشل حفظ جهة الاتصال." : "Kişi kaydedilemedi."),
        );
        return;
      }

      await reloadContacts();
      resetForm();
      setSuccessMsg(
        isAr ? "تم حفظ جهة الاتصال بنجاح." : "Kişi başarıyla kaydedildi.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAddFxRate(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch("/api/fx-rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rateDate,
          currency: fxCurrency,
          unitsPerUsd: Number(unitsPerUsd),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(
          data?.error?.message ??
            (isAr ? "فشل حفظ سعر الصرف." : "Döviz kuru kaydedilemedi."),
        );
        return;
      }

      setUnitsPerUsd("");
      await reloadFxRates();
      setSuccessMsg(
        isAr ? "تم تسجيل سعر الصرف بنجاح." : "Döviz kuru kaydedildi.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {isAr ? "العملاء والموردون وجهات الاتصال" : "Müşteriler ve Kişiler"}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {canViewFinancials
              ? isAr
                ? "إدارة العملاء والموردين والممولين والحدود الائتمانية."
                : "Müşteri, tedarikçi, finansör ve kredi limitlerini yönetin."
              : isAr
                ? "دليل العملاء والموردين التشغيلي."
                : "Operasyonel müşteri ve tedarikçi rehberi."}
          </p>
        </div>

        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={isAr ? "بحث بالاسم أو المدينة..." : "Ad, şehir veya telefon ara..."}
          className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
        />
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

      {canWriteContacts && (
        <form
          onSubmit={handleSaveContact}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">
              {editingId
                ? isAr
                  ? "تعديل جهة اتصال"
                  : "Kişiyi Düzenle"
                : isAr
                  ? "إضافة عميل / مورد جديد"
                  : "Yeni Müşteri / Tedarikçi Ekle"}
            </h2>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-slate-500 hover:text-slate-800"
              >
                {isAr ? "إلغاء التعديل" : "Düzenlemeyi İptal Et"}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "الاسم *" : "Ad Soyad / Firma *"}
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "الهاتف" : "Telefon"}
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "الدولة" : "Ülke"}
              </label>
              <input
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "المدينة" : "Şehir"}
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "العنوان" : "Adres"}
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "ملاحظات تشغيلية" : "Operasyonel Notlar"}
              </label>
              <input
                type="text"
                value={operationalNotes}
                onChange={(e) => setOperationalNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-sm text-slate-700">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={isClient}
                onChange={(e) => setIsClient(e.target.checked)}
              />
              {isAr ? "عميل" : "Müşteri"}
            </label>
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={isVendor}
                onChange={(e) => setIsVendor(e.target.checked)}
              />
              {isAr ? "مورد / ناقل" : "Tedarikçi / Nakliyeci"}
            </label>
            {canEditFinancials && (
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={isFinancier}
                  onChange={(e) => setIsFinancier(e.target.checked)}
                />
                {isAr ? "ممول / شريك قروض" : "Finansör"}
              </label>
            )}
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              {isAr ? "نشط" : "Aktif"}
            </label>
          </div>

          {canEditFinancials && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? "العملة الافتراضية" : "Varsayılan Para Birimi"}
                </label>
                <select
                  value={defaultCurrency}
                  onChange={(e) =>
                    setDefaultCurrency(e.target.value as CurrencyCode)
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
                  {isAr ? "سياسة التحصيل" : "Tahsilat Politikası"}
                </label>
                <select
                  value={collectionPolicy}
                  onChange={(e) =>
                    setCollectionPolicy(e.target.value as CollectionPolicy)
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {COLLECTION_POLICIES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? "الحد الائتماني (USD)" : "Kredi Limiti (USD)"}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={creditLimitUsd}
                  onChange={(e) => setCreditLimitUsd(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? "ملاحظات مالية" : "Finansal Notlar"}
                </label>
                <input
                  type="text"
                  value={financialNotes}
                  onChange={(e) => setFinancialNotes(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}

          <div>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {editingId
                ? isAr
                  ? "تحديث جهة الاتصال"
                  : "Kişiyi Güncelle"
                : isAr
                  ? "حفظ جهة الاتصال"
                  : "Kişiyi Kaydet"}
            </button>
          </div>
        </form>
      )}

      {/* Contacts Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
            <tr>
              <th className="px-4 py-3 text-start">{isAr ? "الاسم" : "Ad"}</th>
              <th className="px-4 py-3 text-start">{isAr ? "النوع" : "Tip"}</th>
              <th className="px-4 py-3 text-start">{isAr ? "الموقع" : "Konum"}</th>
              <th className="px-4 py-3 text-start">{isAr ? "الهاتف" : "Telefon"}</th>
              {canViewFinancials && (
                <>
                  <th className="px-4 py-3 text-start">
                    {isAr ? "الحد الائتماني" : "Kredi Limiti"}
                  </th>
                  <th className="px-4 py-3 text-start">
                    {isAr ? "رصيد العميل (USD)" : "Müşteri Bakiyesi (USD)"}
                  </th>
                </>
              )}
              <th className="px-4 py-3 text-start">{isAr ? "الحالة" : "Durum"}</th>
              {canWriteContacts && (
                <th className="px-4 py-3 text-start">{isAr ? "إجراء" : "İşlem"}</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredContacts.length === 0 ? (
              <tr>
                <td
                  colSpan={canViewFinancials ? 8 : 6}
                  className="px-4 py-6 text-center text-slate-500"
                >
                  {isAr ? "لا توجد جهات اتصال مطابقة." : "Kayıtlı kişi bulunamadı."}
                </td>
              </tr>
            ) : (
              filteredContacts.map((c) => {
                const overLimit = Number(c.balance?.over_credit_limit_usd ?? 0) > 0;
                return (
                  <tr key={c.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {c.name}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {c.is_client && (
                          <span className="rounded bg-blue-50 px-2 py-0.5 text-xs text-blue-700">
                            {isAr ? "عميل" : "Müşteri"}
                          </span>
                        )}
                        {c.is_vendor && (
                          <span className="rounded bg-amber-50 px-2 py-0.5 text-xs text-amber-700">
                            {isAr ? "مورد" : "Tedarikçi"}
                          </span>
                        )}
                        {canViewFinancials && c.financialProfile?.is_financier && (
                          <span className="rounded bg-purple-50 px-2 py-0.5 text-xs text-purple-700">
                            {isAr ? "ممول" : "Finansör"}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {[c.city, c.country].filter(Boolean).join(", ") || "—"}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{c.phone ?? "—"}</td>
                    {canViewFinancials && (
                      <>
                        <td className="px-4 py-3 text-slate-700">
                          {c.financialProfile?.credit_limit_usd != null
                            ? `$${Number(c.financialProfile.credit_limit_usd).toFixed(2)}`
                            : "—"}
                        </td>
                        <td
                          className={`px-4 py-3 font-medium ${
                            overLimit ? "text-red-700" : "text-slate-900"
                          }`}
                        >
                          ${Number(c.balance?.customer_balance_usd ?? 0).toFixed(2)}
                          {overLimit && (
                            <span className="ms-1.5 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-700">
                              {isAr ? "تجاوز الحد" : "Limit Aşıldı"}
                            </span>
                          )}
                        </td>
                      </>
                    )}
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          c.is_active
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-slate-100 text-slate-600"
                        }`}
                      >
                        {c.is_active
                          ? isAr
                            ? "نشط"
                            : "Aktif"
                          : isAr
                            ? "غير نشط"
                            : "Pasif"}
                      </span>
                    </td>
                    {canWriteContacts && (
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => startEdit(c)}
                          className="text-xs font-medium text-blue-700 hover:underline"
                        >
                          {isAr ? "تعديل" : "Düzenle"}
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* FX Rates Section — strictly Admin / Accountant / Ops Manager only */}
      {canViewFinancials && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {isAr ? "أسعار الصرف اليومية (FX Rates)" : "Günlük Döviz Kurları (FX)"}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isAr
                ? "عدد وحدات العملة مقابل 1 دولار أمريكي. مطلوبة قبل تسجيل المصاريف أو الفواتير بغير الدولار."
                : "1 USD karşılığı birim kur. USD dışı masraf ve fatura girişleri için gereklidir."}
            </p>
          </div>

          {canEditFinancials && (
            <form
              onSubmit={handleAddFxRate}
              className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
            >
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? "التاريخ" : "Kur Tarihi"}
                </label>
                <input
                  type="date"
                  required
                  value={rateDate}
                  onChange={(e) => setRateDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? "العملة" : "Para Birimi"}
                </label>
                <select
                  value={fxCurrency}
                  onChange={(e) =>
                    setFxCurrency(e.target.value as CurrencyCode)
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  {CURRENCIES.filter((c) => c !== "USD").map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? "سعر الصرف مقابل 1 USD" : "1 USD Karşılığı"}
                </label>
                <input
                  type="number"
                  step="0.000001"
                  min="0.000001"
                  required
                  value={unitsPerUsd}
                  onChange={(e) => setUnitsPerUsd(e.target.value)}
                  placeholder="e.g. 34.50"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {isAr ? "إضافة سعر صرف" : "Kur Ekle"}
              </button>
            </form>
          )}

          <div className="overflow-x-auto border border-slate-100 rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-600">
                <tr>
                  <th className="px-3 py-2 text-start">
                    {isAr ? "التاريخ" : "Tarih"}
                  </th>
                  <th className="px-3 py-2 text-start">
                    {isAr ? "العملة" : "Para Birimi"}
                  </th>
                  <th className="px-3 py-2 text-start">
                    {isAr ? "الوحدات لكل 1 USD" : "1 USD Karşılığı"}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fxRates.length === 0 ? (
                  <tr>
                    <td colSpan={3} className="px-3 py-4 text-center text-slate-500">
                      {isAr ? "لا توجد أسعار صرف مسجلة بعد." : "Henüz kayıtlı kur yok."}
                    </td>
                  </tr>
                ) : (
                  fxRates.slice(0, 15).map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2">{r.rate_date}</td>
                      <td className="px-3 py-2 font-medium">{r.currency}</td>
                      <td className="px-3 py-2">{Number(r.units_per_usd)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
