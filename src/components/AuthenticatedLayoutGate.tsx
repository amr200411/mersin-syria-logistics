import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AuthzError } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import { AppShell, type ShellUser } from "./AppShell";

/**
 * Server-side authenticated shell gate. Must be rendered inside `<Suspense>`
 * so Next.js 16 Cache Components never attempts to prerender cookie reads.
 */
export async function AuthenticatedLayoutGate({
  children,
}: {
  children: ReactNode;
}) {
  let shellUser: ShellUser;

  try {
    const ctx = await requireAuth();
    shellUser = {
      id: ctx.userId,
      email: ctx.email,
      fullName: ctx.profile.full_name,
      role: ctx.role,
      preferredLanguage: ctx.profile.preferred_language,
      aal: ctx.aal,
    };
  } catch (err) {
    if (
      err instanceof AuthzError &&
      (err.code === "MFA_ENROLLMENT_REQUIRED" ||
        err.code === "MFA_VERIFICATION_REQUIRED")
    ) {
      redirect("/mfa");
    }
    redirect("/login");
  }

  return <AppShell user={shellUser}>{children}</AppShell>;
}
