"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import { getDictionary, getDirection } from "@/lib/i18n";

export interface ShellUser {
  id: string;
  email: string;
  fullName: string;
  role: AppRole;
  preferredLanguage: PreferredLanguage;
  aal: "aal1" | "aal2";
}

interface NavItem {
  href: string;
  labelKey: keyof ReturnType<typeof getDictionary>["nav"];
  roles: readonly AppRole[];
}

const NAV_ITEMS: readonly NavItem[] = [
  {
    href: "/dashboard",
    labelKey: "dashboard",
    roles: [
      "system_admin",
      "operations_manager",
      "accountant",
      "operations_employee",
      "read_only_employee",
    ],
  },
  {
    href: "/shipments",
    labelKey: "shipments",
    roles: [
      "system_admin",
      "operations_manager",
      "accountant",
      "operations_employee",
      "read_only_employee",
    ],
  },
  {
    href: "/contacts",
    labelKey: "contacts",
    roles: [
      "system_admin",
      "operations_manager",
      "accountant",
      "operations_employee",
      "read_only_employee",
    ],
  },
  {
    href: "/expenses",
    labelKey: "expenses",
    roles: [
      "system_admin",
      "operations_manager",
      "accountant",
      "operations_employee",
    ],
  },
  {
    href: "/invoices",
    labelKey: "invoices",
    roles: ["system_admin", "operations_manager", "accountant"],
  },
  {
    href: "/admin/users",
    labelKey: "users",
    roles: ["system_admin"],
  },
];

export function AppShell({
  user,
  children,
}: {
  user: ShellUser;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [isPending, startTransition] = useTransition();

  const lang = user.preferredLanguage;
  const dict = getDictionary(lang);
  const dir = getDirection(lang);
  const visibleNav = NAV_ITEMS.filter((item) => item.roles.includes(user.role));

  async function handleLanguageToggle(nextLang: PreferredLanguage) {
    if (nextLang === lang || busy || isPending) return;
    setBusy(true);
    try {
      const res = await fetch("/api/auth/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferredLanguage: nextLang }),
      });
      if (res.ok) {
        startTransition(() => {
          router.refresh();
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "local" }),
      });
      router.push("/login");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      dir={dir}
      lang={lang}
      className="min-h-screen bg-slate-50 text-slate-900 flex flex-col md:flex-row"
    >
      <aside className="w-full md:w-64 bg-slate-900 text-slate-100 flex flex-col shrink-0">
        <div className="p-5 border-b border-slate-800">
          <div className="text-base font-semibold tracking-tight text-white">
            {dict.appName}
          </div>
          <div className="text-xs text-slate-400 mt-1">{dict.appSubtitle}</div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {visibleNav.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`block rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-sky-600 text-white"
                    : "text-slate-300 hover:bg-slate-800 hover:text-white"
                }`}
              >
                {dict.nav[item.labelKey]}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 text-xs space-y-2">
          <div className="font-medium text-white truncate">{user.fullName}</div>
          <div className="text-slate-400 truncate">{user.email}</div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center rounded bg-slate-800 px-2 py-0.5 text-sky-300">
              {dict.roles[user.role]}
            </span>
            <span className="inline-flex items-center rounded bg-emerald-900/60 px-2 py-0.5 text-emerald-300 uppercase">
              {user.aal}
            </span>
          </div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="bg-white border-b border-slate-200 px-6 py-3 flex items-center justify-between gap-4 flex-wrap">
          <div className="text-sm text-slate-500">
            {dict.roleLabel}:{" "}
            <span className="font-medium text-slate-800">
              {dict.roles[user.role]}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <div className="inline-flex rounded-md border border-slate-300 overflow-hidden text-xs">
              <button
                type="button"
                disabled={busy || isPending}
                onClick={() => handleLanguageToggle("tr")}
                className={`px-2.5 py-1 font-medium cursor-pointer disabled:opacity-60 ${
                  lang === "tr"
                    ? "bg-slate-900 text-white"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                TR
              </button>
              <button
                type="button"
                disabled={busy || isPending}
                onClick={() => handleLanguageToggle("ar")}
                className={`px-2.5 py-1 font-medium cursor-pointer disabled:opacity-60 ${
                  lang === "ar"
                    ? "bg-slate-900 text-white"
                    : "bg-white text-slate-700 hover:bg-slate-100"
                }`}
              >
                AR
              </button>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={handleSignOut}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              {dict.signOut}
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 max-w-7xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
