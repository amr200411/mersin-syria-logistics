import { redirect } from "next/navigation";
import { Suspense } from "react";
import { UsersAdminClient } from "@/components/UsersAdminClient";
import { requireAdmin } from "@/lib/auth/guards";
import { listUsersAsAdmin } from "@/lib/auth/provisioning";

async function AdminUsersContent() {
  let ctx;
  try {
    ctx = await requireAdmin();
  } catch {
    redirect("/dashboard");
  }

  const users = await listUsersAsAdmin(ctx);

  return (
    <UsersAdminClient
      initialUsers={users}
      currentLang={ctx.profile.preferred_language}
      currentAdminId={ctx.userId}
    />
  );
}

export default function AdminUsersPage() {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <AdminUsersContent />
    </Suspense>
  );
}
