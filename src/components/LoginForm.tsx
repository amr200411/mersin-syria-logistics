"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { PreferredLanguage } from "@/lib/auth/roles";
import { getDictionary, getDirection } from "@/lib/i18n";

export function LoginForm() {
  const router = useRouter();
  const [lang, setLang] = useState<PreferredLanguage>("tr");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const dict = getDictionary(lang);
  const dir = getDirection(lang);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        mfa?: { satisfied?: boolean };
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMessage(data?.error?.message ?? "Authentication failed.");
        return;
      }

      if (data.mfa?.satisfied) {
        router.push("/dashboard");
      } else {
        router.push("/mfa");
      }
      router.refresh();
    } catch {
      setErrorMessage("Network error while signing in.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      dir={dir}
      lang={lang}
      className="min-h-screen flex items-center justify-center bg-slate-100 px-4 py-12"
    >
      <div className="w-full max-w-md rounded-xl bg-white shadow-sm border border-slate-200 p-8 space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">{dict.appName}</h1>
            <p className="text-sm text-slate-500 mt-1">{dict.appSubtitle}</p>
          </div>
          <div className="inline-flex rounded-md border border-slate-300 overflow-hidden text-xs shrink-0">
            <button
              type="button"
              onClick={() => setLang("tr")}
              className={`px-2.5 py-1 font-medium cursor-pointer ${
                lang === "tr" ? "bg-slate-900 text-white" : "bg-white text-slate-700"
              }`}
            >
              TR
            </button>
            <button
              type="button"
              onClick={() => setLang("ar")}
              className={`px-2.5 py-1 font-medium cursor-pointer ${
                lang === "ar" ? "bg-slate-900 text-white" : "bg-white text-slate-700"
              }`}
            >
              AR
            </button>
          </div>
        </div>

        {errorMessage && (
          <div className="rounded-md bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-800">
            {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="email"
              className="block text-sm font-medium text-slate-700 mb-1"
            >
              {dict.email}
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            />
          </div>

          <div>
            <label
              htmlFor="password"
              className="block text-sm font-medium text-slate-700 mb-1"
            >
              {dict.password}
            </label>
            <input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? dict.signingIn : dict.signIn}
          </button>
        </form>
      </div>
    </div>
  );
}
