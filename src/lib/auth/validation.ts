import { AuthzError } from "./errors";
import {
  type AppRole,
  type PreferredLanguage,
  isValidAppRole,
  isValidEmail,
  isValidPreferredLanguage,
  isValidUuid,
} from "./roles";

const MIN_PASSWORD_LENGTH = 10;
const MAX_PASSWORD_LENGTH = 128;
const TOTP_CODE_REGEX = /^\d{6}$/;

function assertPlainObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "Request body must be a JSON object.",
    );
  }
  return body as Record<string, unknown>;
}

function rejectForbiddenKeys(
  obj: Record<string, unknown>,
  forbiddenKeys: readonly string[],
  status: number,
  code: "VALIDATION_ERROR" | "FORBIDDEN",
  message: string,
): void {
  for (const key of forbiddenKeys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      throw new AuthzError(status, code, message);
    }
  }
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);
  const unexpected = Object.keys(obj).filter((key) => !allowed.has(key));
  if (unexpected.length > 0) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      `Unexpected field(s) in request body: ${unexpected.join(", ")}.`,
    );
  }
}

export interface LoginInput {
  email: string;
  password: string;
}

export function parseLoginPayload(body: unknown): LoginInput {
  const obj = assertPlainObject(body);

  rejectForbiddenKeys(
    obj,
    [
      "role",
      "is_active",
      "isActive",
      "user_metadata",
      "userMetadata",
      "app_metadata",
      "appMetadata",
    ],
    400,
    "VALIDATION_ERROR",
    "Client-supplied role or metadata fields are not permitted during authentication.",
  );
  assertAllowedKeys(obj, ["email", "password"]);

  const email =
    typeof obj.email === "string" ? obj.email.trim().toLowerCase() : "";
  const password = typeof obj.password === "string" ? obj.password : "";

  if (!isValidEmail(email)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "A valid email address is required.",
    );
  }

  if (password.length < 1 || password.length > MAX_PASSWORD_LENGTH) {
    throw new AuthzError(400, "VALIDATION_ERROR", "Password is required.");
  }

  return { email, password };
}

export interface EnrollMfaInput {
  friendlyName?: string;
}

export function parseEnrollMfaPayload(body: unknown): EnrollMfaInput {
  if (body === null || body === undefined) {
    return {};
  }

  const obj = assertPlainObject(body);
  assertAllowedKeys(obj, ["friendlyName"]);

  if (obj.friendlyName === undefined) {
    return {};
  }

  if (typeof obj.friendlyName !== "string") {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "friendlyName must be a string.",
    );
  }

  const trimmed = obj.friendlyName.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "friendlyName must be between 1 and 64 characters.",
    );
  }

  return { friendlyName: trimmed };
}

export interface ChallengeMfaInput {
  factorId?: string;
}

export function parseChallengeMfaPayload(body: unknown): ChallengeMfaInput {
  if (body === null || body === undefined) {
    return {};
  }

  const obj = assertPlainObject(body);
  assertAllowedKeys(obj, ["factorId"]);

  if (obj.factorId === undefined) {
    return {};
  }

  if (!isValidUuid(obj.factorId)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "factorId must be a valid UUID.",
    );
  }

  return { factorId: obj.factorId.trim() };
}

export interface VerifyMfaInput {
  factorId: string;
  code: string;
  challengeId?: string;
}

export function parseVerifyMfaPayload(body: unknown): VerifyMfaInput {
  const obj = assertPlainObject(body);
  assertAllowedKeys(obj, ["factorId", "code", "challengeId"]);

  if (!isValidUuid(obj.factorId)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "A valid factorId UUID is required.",
    );
  }

  const code = typeof obj.code === "string" ? obj.code.trim() : "";
  if (!TOTP_CODE_REGEX.test(code)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "A valid 6-digit TOTP code is required.",
    );
  }

  let challengeId: string | undefined;
  if (obj.challengeId !== undefined) {
    if (!isValidUuid(obj.challengeId)) {
      throw new AuthzError(
        400,
        "VALIDATION_ERROR",
        "challengeId must be a valid UUID.",
      );
    }
    challengeId = obj.challengeId.trim();
  }

  return {
    factorId: obj.factorId.trim(),
    code,
    challengeId,
  };
}

export interface SelfProfileUpdateInput {
  preferredLanguage: PreferredLanguage;
}

export function parseSelfProfileUpdatePayload(
  body: unknown,
): SelfProfileUpdateInput {
  const obj = assertPlainObject(body);

  rejectForbiddenKeys(
    obj,
    [
      "id",
      "role",
      "is_active",
      "isActive",
      "email",
      "full_name",
      "fullName",
      "last_login_at",
      "lastLoginAt",
    ],
    403,
    "FORBIDDEN",
    "Only preferredLanguage may be updated on your own profile.",
  );
  assertAllowedKeys(obj, ["preferredLanguage", "preferred_language"]);

  const lang = obj.preferredLanguage ?? obj.preferred_language;
  if (!isValidPreferredLanguage(lang)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "preferredLanguage must be 'tr' or 'ar'.",
    );
  }

  return { preferredLanguage: lang };
}

export interface CreateUserInput {
  email: string;
  password: string;
  fullName: string;
  role: AppRole;
  preferredLanguage: PreferredLanguage;
  isActive: boolean;
}

export function parseCreateUserPayload(body: unknown): CreateUserInput {
  const obj = assertPlainObject(body);
  assertAllowedKeys(obj, [
    "email",
    "password",
    "fullName",
    "full_name",
    "role",
    "preferredLanguage",
    "preferred_language",
    "isActive",
    "is_active",
  ]);

  const email =
    typeof obj.email === "string" ? obj.email.trim().toLowerCase() : "";
  if (!isValidEmail(email)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "A valid email address is required.",
    );
  }

  const password = typeof obj.password === "string" ? obj.password : "";
  if (
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }

  const rawName = obj.fullName ?? obj.full_name;
  const fullName = typeof rawName === "string" ? rawName.trim() : "";
  if (fullName.length === 0 || fullName.length > 150) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "fullName is required and must be at most 150 characters.",
    );
  }

  if (!isValidAppRole(obj.role)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "A valid application role is required.",
    );
  }

  const rawLang = obj.preferredLanguage ?? obj.preferred_language ?? "tr";
  if (!isValidPreferredLanguage(rawLang)) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "preferredLanguage must be 'tr' or 'ar'.",
    );
  }

  const rawActive = obj.isActive ?? obj.is_active ?? true;
  if (typeof rawActive !== "boolean") {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "isActive must be a boolean.",
    );
  }

  return {
    email,
    password,
    fullName,
    role: obj.role,
    preferredLanguage: rawLang,
    isActive: rawActive,
  };
}

export interface UpdateUserInput {
  fullName?: string;
  role?: AppRole;
  preferredLanguage?: PreferredLanguage;
  isActive?: boolean;
}

export function parseUpdateUserPayload(body: unknown): UpdateUserInput {
  const obj = assertPlainObject(body);

  rejectForbiddenKeys(
    obj,
    ["id", "created_at", "createdAt"],
    400,
    "VALIDATION_ERROR",
    "Immutable identity fields cannot be modified.",
  );
  assertAllowedKeys(obj, [
    "fullName",
    "full_name",
    "role",
    "preferredLanguage",
    "preferred_language",
    "isActive",
    "is_active",
  ]);

  const result: UpdateUserInput = {};

  const rawName = obj.fullName ?? obj.full_name;
  if (rawName !== undefined) {
    if (
      typeof rawName !== "string" ||
      rawName.trim().length === 0 ||
      rawName.trim().length > 150
    ) {
      throw new AuthzError(
        400,
        "VALIDATION_ERROR",
        "fullName must be a non-empty string up to 150 characters.",
      );
    }
    result.fullName = rawName.trim();
  }

  if (obj.role !== undefined) {
    if (!isValidAppRole(obj.role)) {
      throw new AuthzError(
        400,
        "VALIDATION_ERROR",
        "A valid application role is required.",
      );
    }
    result.role = obj.role;
  }

  const rawLang = obj.preferredLanguage ?? obj.preferred_language;
  if (rawLang !== undefined) {
    if (!isValidPreferredLanguage(rawLang)) {
      throw new AuthzError(
        400,
        "VALIDATION_ERROR",
        "preferredLanguage must be 'tr' or 'ar'.",
      );
    }
    result.preferredLanguage = rawLang;
  }

  const rawActive = obj.isActive ?? obj.is_active;
  if (rawActive !== undefined) {
    if (typeof rawActive !== "boolean") {
      throw new AuthzError(
        400,
        "VALIDATION_ERROR",
        "isActive must be a boolean.",
      );
    }
    result.isActive = rawActive;
  }

  if (Object.keys(result).length === 0) {
    throw new AuthzError(
      400,
      "VALIDATION_ERROR",
      "At least one updatable field (fullName, role, preferredLanguage, isActive) is required.",
    );
  }

  return result;
}
