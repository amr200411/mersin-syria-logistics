export const APP_ROLES = [
  "system_admin",
  "operations_manager",
  "accountant",
  "operations_employee",
  "read_only_employee",
] as const;

export type AppRole = (typeof APP_ROLES)[number];

export const PREFERRED_LANGUAGES = ["tr", "ar"] as const;

export type PreferredLanguage = (typeof PREFERRED_LANGUAGES)[number];

/**
 * Roles that require AAL2 MFA satisfaction in both Next.js and PostgreSQL RLS (`public.is_mfa_satisfied()`).
 */
export const MFA_REQUIRED_ROLES: ReadonlySet<AppRole> = new Set<AppRole>([
  "system_admin",
  "accountant",
]);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidAppRole(value: unknown): value is AppRole {
  return typeof value === "string" && (APP_ROLES as readonly string[]).includes(value);
}

export function isMfaRequiredForRole(role: AppRole): boolean {
  return MFA_REQUIRED_ROLES.has(role);
}

export function isValidPreferredLanguage(value: unknown): value is PreferredLanguage {
  return (
    typeof value === "string" &&
    (PREFERRED_LANGUAGES as readonly string[]).includes(value)
  );
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function isValidEmail(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const normalized = value.trim();
  return normalized.length >= 3 && normalized.length <= 254 && EMAIL_REGEX.test(normalized);
}
