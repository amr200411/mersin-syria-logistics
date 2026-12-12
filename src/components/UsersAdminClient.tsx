"use client";

import { useState, type FormEvent } from "react";
import {
  APP_ROLES,
  PREFERRED_LANGUAGES,
  type AppRole,
  type PreferredLanguage,
} from "@/lib/auth/roles";
import type { UserProfile } from "@/lib/auth/session";
import { getDictionary } from "@/lib/i18n";

export function UsersAdminClient({
  initialUsers,
  currentLang,
  currentAdminId,
}: {
  initialUsers: UserProfile[];
  currentLang: PreferredLanguage;
  currentAdminId: string;
}) {
  const dict = getDictionary(currentLang);
  const [users, setUsers] = useState<UserProfile[]>(initialUsers);
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<AppRole>("operations_employee");
  const [preferredLanguage, setPreferredLanguage] =
    useState<PreferredLanguage>("tr");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  async function reloadUsers() {
    const res = await fetch("/api/admin/users");
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      users?: UserProfile[];
    } | null;
    if (res.ok && data?.ok && data.users) {
      setUsers(data.users);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          fullName: fullName.trim(),
          password,
          role,
          preferredLanguage,
          isActive: true,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        user?: UserProfile;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok || !data.user) {
        setErrorMsg(data?.error?.message ?? "Failed to create user.");
        return;
      }

      setEmail("");
      setFullName("");
      setPassword("");
      setSuccessMsg(`Created user ${data.user.email}`);
      await reloadUsers();
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateUser(
    targetId: string,
    patch: { role?: AppRole; isActive?: boolean },
  ) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/users/${targetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error?.message ?? "Failed to update user.");
        return;
      }
      await reloadUsers();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{dict.users.title}</h1>
        <p className="text-sm text-slate-500 mt-1">{dict.users.subtitle}</p>
      </div>

      {errorMsg && (
        <div className="rounded-md bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-800">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-md bg-emerald-50 border border-emerald-200 px-3 py-2 text-sm text-emerald-800">
          {successMsg}
        </div>
      )}

      <form
        onSubmit={handleCreateUser}
        className="rounded-lg bg-white border border-slate-200 p-5 space-y-4"
      >
        <h2 className="text-sm font-semibold text-slate-900">
          {dict.users.createUser}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {dict.users.fullName}
            </label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {dict.email}
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {dict.password} ({dict.users.minPasswordHint})
            </label>
            <input
              type="password"
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {dict.roleLabel}
            </label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as AppRole)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              {APP_ROLES.map((r) => (
                <option key={r} value={r}>
                  {dict.roles[r]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              {dict.users.preferredLanguage}
            </label>
            <select
              value={preferredLanguage}
              onChange={(e) =>
                setPreferredLanguage(e.target.value as PreferredLanguage)
              }
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              {PREFERRED_LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {l.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {dict.common.create}
            </button>
          </div>
        </div>
      </form>

      <div className="rounded-lg bg-white border border-slate-200 overflow-x-auto">
        <table className="w-full text-sm text-start">
          <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
            <tr>
              <th className="px-4 py-2.5 text-start font-medium">
                {dict.users.fullName}
              </th>
              <th className="px-4 py-2.5 text-start font-medium">
                {dict.email}
              </th>
              <th className="px-4 py-2.5 text-start font-medium">
                {dict.roleLabel}
              </th>
              <th className="px-4 py-2.5 text-start font-medium">
                {dict.common.status}
              </th>
              <th className="px-4 py-2.5 text-start font-medium">
                {dict.users.lastLogin}
              </th>
              <th className="px-4 py-2.5 text-start font-medium">
                {dict.common.actions}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-2.5 font-medium text-slate-900">
                  {u.full_name}
                </td>
                <td className="px-4 py-2.5 text-slate-600">{u.email}</td>
                <td className="px-4 py-2.5">
                  <select
                    disabled={busy}
                    value={u.role}
                    onChange={(e) =>
                      handleUpdateUser(u.id, { role: e.target.value as AppRole })
                    }
                    className="rounded border border-slate-300 px-2 py-1 text-xs bg-white"
                  >
                    {APP_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {dict.roles[r]}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-2.5">
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                      u.is_active
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-rose-100 text-rose-800"
                    }`}
                  >
                    {u.is_active ? dict.common.active : dict.common.inactive}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-500">
                  {u.last_login_at
                    ? new Date(u.last_login_at).toLocaleString()
                    : "—"}
                </td>
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    disabled={busy || (u.id === currentAdminId && u.is_active)}
                    onClick={() =>
                      handleUpdateUser(u.id, { isActive: !u.is_active })
                    }
                    className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                  >
                    {u.is_active ? dict.users.deactivate : dict.users.activate}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
