import { NextResponse } from "next/server";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";

export class DomainError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DomainError";
    this.status = status;
    this.code = code;
  }
}

export const CURRENCIES = ["USD", "TRY", "EUR", "SYP"] as const;
export type CurrencyCode = (typeof CURRENCIES)[number];

export const COLLECTION_POLICIES = [
  "standard",
  "relationship",
  "no_chase",
] as const;
export type CollectionPolicy = (typeof COLLECTION_POLICIES)[number];

export const SHIPMENT_STAGES = [
  "at_origin",
  "at_sea",
  "at_mersin",
  "customs_clearance",
  "crossing",
  "delivered",
] as const;
export type ShipmentStage = (typeof SHIPMENT_STAGES)[number];

export const ALLOWED_UPLOAD_MIMES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function asRecord(
  value: unknown,
  message = "Expected a JSON object.",
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError(400, "INVALID_PAYLOAD", message);
  }
  return value as Record<string, unknown>;
}

export function rejectUnexpectedKeys(
  record: Record<string, unknown>,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new DomainError(
        400,
        "UNEXPECTED_FIELD",
        `Unexpected field: ${key}`,
      );
    }
  }
}

export function requireUuid(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !UUID_REGEX.test(value.trim())) {
    throw new DomainError(
      400,
      "INVALID_UUID",
      `${fieldName} must be a valid UUID.`,
    );
  }
  return value.trim().toLowerCase();
}

export function requirePositiveId(value: unknown, fieldName: string): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new DomainError(
      400,
      "INVALID_ID",
      `${fieldName} must be a positive integer ID.`,
    );
  }
  return num;
}

export function optionalPositiveId(
  value: unknown,
  fieldName: string,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return requirePositiveId(value, fieldName);
}

export function optionalUuid(
  value: unknown,
  fieldName: string,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return requireUuid(value, fieldName);
}

export function requireNonEmptyString(
  value: unknown,
  fieldName: string,
  maxLength = 300,
): string {
  if (typeof value !== "string") {
    throw new DomainError(
      400,
      "INVALID_FIELD",
      `${fieldName} is required.`,
    );
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new DomainError(
      400,
      "INVALID_FIELD",
      `${fieldName} must be between 1 and ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export function optionalString(
  value: unknown,
  fieldName: string,
  maxLength = 2000,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new DomainError(
      400,
      "INVALID_FIELD",
      `${fieldName} must be a string.`,
    );
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new DomainError(
      400,
      "INVALID_FIELD",
      `${fieldName} exceeds ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export function requireDateString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || !DATE_REGEX.test(value.trim())) {
    throw new DomainError(
      400,
      "INVALID_DATE",
      `${fieldName} must be in YYYY-MM-DD format.`,
    );
  }
  const trimmed = value.trim();
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new DomainError(
      400,
      "INVALID_DATE",
      `${fieldName} is not a valid calendar date.`,
    );
  }
  return trimmed;
}

export function optionalDateString(
  value: unknown,
  fieldName: string,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return requireDateString(value, fieldName);
}

export function requirePositiveNumber(
  value: unknown,
  fieldName: string,
): number {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(num) || num <= 0) {
    throw new DomainError(
      400,
      "INVALID_NUMBER",
      `${fieldName} must be greater than 0.`,
    );
  }
  return num;
}

export function optionalNonNegativeNumber(
  value: unknown,
  fieldName: string,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new DomainError(
      400,
      "INVALID_NUMBER",
      `${fieldName} must be 0 or greater.`,
    );
  }
  return num;
}

export function optionalPositiveInt(
  value: unknown,
  fieldName: string,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new DomainError(
      400,
      "INVALID_INTEGER",
      `${fieldName} must be a positive integer.`,
    );
  }
  return num;
}

export function requireCurrency(value: unknown, fieldName = "currency"): CurrencyCode {
  if (
    typeof value !== "string" ||
    !CURRENCIES.includes(value as CurrencyCode)
  ) {
    throw new DomainError(
      400,
      "INVALID_CURRENCY",
      `${fieldName} must be one of ${CURRENCIES.join(", ")}.`,
    );
  }
  return value as CurrencyCode;
}

export function requireStage(value: unknown, fieldName = "stage"): ShipmentStage {
  if (
    typeof value !== "string" ||
    !SHIPMENT_STAGES.includes(value as ShipmentStage)
  ) {
    throw new DomainError(
      400,
      "INVALID_STAGE",
      `${fieldName} must be one of ${SHIPMENT_STAGES.join(", ")}.`,
    );
  }
  return value as ShipmentStage;
}

export function sanitizeStorageFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() ?? "file";
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "document").slice(0, 120);
}

interface PgLikeError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

export function handleRouteError(error: unknown): NextResponse {
  if (error instanceof DomainError) {
    return jsonNoStore(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      { status: error.status },
    );
  }

  if (error && typeof error === "object" && "code" in error) {
    const pg = error as PgLikeError;
    if (pg.code === "23505") {
      return jsonNoStore(
        {
          ok: false,
          error: {
            code: "CONFLICT",
            message: "A record with that unique value already exists.",
          },
        },
        { status: 409 },
      );
    }
    if (pg.code === "42501") {
      return jsonNoStore(
        {
          ok: false,
          error: {
            code: "FORBIDDEN",
            message: "You are not authorized to perform this database operation.",
          },
        },
        { status: 403 },
      );
    }
    if (pg.code === "PGRST116") {
      return jsonNoStore(
        {
          ok: false,
          error: {
            code: "NOT_FOUND",
            message: "Record not found or not accessible.",
          },
        },
        { status: 404 },
      );
    }
    if (pg.code === "23502" || pg.code === "23503" || pg.code === "23514" || pg.code === "P0001") {
      return jsonNoStore(
        {
          ok: false,
          error: {
            code: "BUSINESS_RULE_VIOLATION",
            message: pg.message ?? "Database validation failed.",
          },
        },
        { status: 400 },
      );
    }
  }

  return toAuthErrorResponse(error);
}
