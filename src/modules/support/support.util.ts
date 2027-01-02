import { HttpException, HttpStatus } from "@nestjs/common";
import { resolveCdnUrl } from "../../common/utils/php-compat";

const EMAIL_CACHE_MS = 10 * 60 * 1000;
let cachedEmail = { email: "", readAt: 0 };

// Top-level "email" of billing_seller.json; keeps the last good value if the read fails
export async function readSupportEmail(onError?: (message: string) => void): Promise<string> {
  if (cachedEmail.email && Date.now() - cachedEmail.readAt < EMAIL_CACHE_MS) return cachedEmail.email;
  try {
    const response = await fetch(resolveCdnUrl("Global/billing_seller.json"), { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const email = String(((await response.json()) as { email?: unknown }).email ?? "").trim();
    cachedEmail = { email, readAt: Date.now() };
    return email;
  } catch (err) {
    onError?.((err as Error).message);
    return cachedEmail.email;
  }
}

// One error shape for the web and mobile clients
export function fail(message: string, status: number = HttpStatus.BAD_REQUEST, extra: Record<string, unknown> = {}): never {
  throw new HttpException({ Error: true, Message: message, message, ...extra }, status);
}

const IST_OFFSET_MS = 330 * 60 * 1000;

// Dates are stored in UTC and shown in India time
export function toIst(value: unknown): string | null {
  if (!value) return null;
  const utc = Date.parse(`${String(value).replace(" ", "T")}Z`);
  if (Number.isNaN(utc)) return null;
  return new Date(utc + IST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

// April to March, e.g. "26-27", decided on the India date
export function financialYear(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const start = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
}

const DATE_FIELDS = ["CreatedOn", "FirstResponseDueOn", "ResolutionDueOn", "FirstRespondedOn", "ResolvedOn", "ClosedOn", "LastReplyOn", "StatusChangedOn", "FirstResponseBreachedOn", "ResolutionBreachedOn"];

export function istRow<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = { ...row };
  for (const field of DATE_FIELDS) if (field in out) out[field] = toIst(out[field]);
  return out as T;
}
