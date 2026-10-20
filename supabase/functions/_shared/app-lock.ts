import { sha256Hex } from "./hash.ts";

export const APP_PIN_LENGTH = 6;
export const APP_PIN_ITERATIONS = 210_000;
export const APP_PIN_SALT_BYTES = 16;
export const APP_PIN_LOCKOUT_MINUTES = 5;
export const APP_UNLOCK_TTL_MINUTES = 15;
export const INVITATION_TTL_HOURS = 48;
export const INVITATION_CODE_LENGTH = 6;

export type PinAttemptResult = {
  status: "success" | "failed" | "lockout";
  consecutiveFailures: number;
  triggeredEmergency: boolean;
};

export function isSixDigitPin(value: unknown): value is string {
  return typeof value === "string" && /^\d{6}$/.test(value);
}

export function assertSixDigitPin(value: unknown, field = "PIN"): asserts value is string {
  if (!isSixDigitPin(value)) throw new Error(`${field} must contain exactly six numeric digits.`);
}

export function normalizePhone(value: unknown): string {
  if (typeof value !== "string") throw new Error("A phone number is required.");
  const compact = value.trim().replace(/[\s().-]/g, "");
  const normalized = compact.startsWith("00") ? `+${compact.slice(2)}` : compact;
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw new Error("Use an international phone number such as +919876543210.");
  }
  return normalized;
}

export function maskPhone(phone: string): string {
  if (phone.length < 5) return "••••";
  return `${phone.slice(0, Math.min(4, phone.length - 4))}${"•".repeat(Math.max(2, phone.length - 8))}${phone.slice(-4)}`;
}

export function calculatePinAttempt(
  previousFailures: number,
  pinMatches: boolean,
  lockEpisodeActive: boolean,
): PinAttemptResult {
  if (pinMatches) {
    return { status: "success", consecutiveFailures: 0, triggeredEmergency: false };
  }
  const consecutiveFailures = Math.min(Math.max(0, previousFailures) + 1, 3);
  const triggeredEmergency = consecutiveFailures >= 3 && !lockEpisodeActive;
  return {
    status: consecutiveFailures >= 3 ? "lockout" : "failed",
    consecutiveFailures,
    triggeredEmergency,
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function randomVerificationCode(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(bytes[0] % 1_000_000).padStart(INVITATION_CODE_LENGTH, "0");
}

export async function hashOpaqueValue(value: string): Promise<string> {
  return sha256Hex(new TextEncoder().encode(value));
}

export async function derivePinHash(pin: string, salt: string, iterations = APP_PIN_ITERATIONS): Promise<string> {
  assertSixDigitPin(pin);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations, hash: "SHA-256" },
    key,
    256,
  );
  return bytesToBase64Url(new Uint8Array(bits));
}

export async function createPinSecret(pin: string): Promise<{ salt: string; hash: string; iterations: number }> {
  const salt = randomBase64Url(APP_PIN_SALT_BYTES);
  return { salt, hash: await derivePinHash(pin, salt), iterations: APP_PIN_ITERATIONS };
}
