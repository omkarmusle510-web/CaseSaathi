import { sha256Hex } from "./hash.ts";

export const APP_PIN_LENGTH = 6;
export const APP_PIN_ITERATIONS = 210_000;
export const APP_PIN_SALT_BYTES = 16;
export const APP_PIN_LOCKOUT_MINUTES = 5;
export const APP_UNLOCK_TTL_MINUTES = 15;
export const INVITATION_TTL_HOURS = 48;
export const INVITATION_CODE_LENGTH = 6;
export const EMERGENCY_RECOVERY_TTL_MINUTES = 10;
export const EMERGENCY_RECOVERY_CODE_LENGTH = 8;

export type PinAttemptResult = {
  status: "success" | "failed" | "lockout";
  consecutiveFailures: number;
  triggeredEmergency: boolean;
};

export type InvitationEmailDeliveryResult = {
  status: "sent" | "failed" | "unconfigured";
  providerMessageId: string | null;
  errorCode: string | null;
  message: string;
};

export type RecoveryEmailDeliveryResult = {
  status: "provider_accepted" | "failed" | "unconfigured";
  providerMessageId: string | null;
  errorCode: string | null;
  message: string;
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

export function normalizeOptionalPhone(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("Phone number must be text.");
  if (!value.trim()) return null;
  return normalizePhone(value);
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  if (phone.length < 5) return "••••";
  return `${phone.slice(0, Math.min(4, phone.length - 4))}${"•".repeat(Math.max(2, phone.length - 8))}${phone.slice(-4)}`;
}

export function normalizeEmail(value: unknown): string {
  if (typeof value !== "string") throw new Error("An email address is required.");
  const normalized = value.trim().toLowerCase();
  if (!normalized) throw new Error("An email address is required.");
  if (normalized.length < 3 || normalized.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) {
    throw new Error("Enter a valid email address.");
  }
  return normalized;
}

export function normalizeOptionalEmail(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error("Email address must be text.");
  if (!value.trim()) return null;
  return normalizeEmail(value);
}

export function maskEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0 || atIndex === normalized.length - 1) return "•••";
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const visibleLocal = local.length <= 2
    ? `${local[0] || "•"}•`
    : `${local[0]}${"•".repeat(Math.min(4, Math.max(2, local.length - 2)))}${local[local.length - 1]}`;
  return `${visibleLocal}@${domain}`;
}

export function resolveInvitationRedirectUrl(
  token: string,
  getEnv: (key: string) => string | undefined = (key) => (typeof Deno !== "undefined" ? Deno.env.get(key) : undefined),
): { url: string | null; errorCode: string | null; message: string | null } {
  const configuredBase = getEnv("ZENOM_TRUSTED_CIRCLE_INVITE_URL")?.trim() || getEnv("ZENOM_WEB_ORIGIN")?.trim() || "";
  if (!configuredBase) {
    return {
      url: null,
      errorCode: "invite_redirect_url_not_configured",
      message: "Trusted Circle invitation redirect URL (ZENOM_TRUSTED_CIRCLE_INVITE_URL or ZENOM_WEB_ORIGIN) is not configured on the server.",
    };
  }
  try {
    const parsed = new URL(configuredBase);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return {
        url: null,
        errorCode: "invite_redirect_url_invalid",
        message: "Trusted Circle invitation redirect URL must use http or https.",
      };
    }
    const cleanBase = configuredBase.replace(/[#?].*$/, "").replace(/\/$/, "");
    return {
      url: `${cleanBase}/#invite?token=${encodeURIComponent(token)}`,
      errorCode: null,
      message: null,
    };
  } catch {
    return {
      url: null,
      errorCode: "invite_redirect_url_invalid",
      message: "Trusted Circle invitation redirect URL is not a valid URL.",
    };
  }
}

export function checkInvitationEmailConfiguration(
  getEnv: (key: string) => string | undefined = (key) => (typeof Deno !== "undefined" ? Deno.env.get(key) : undefined),
): { available: boolean; reason: string | null } {
  const redirectCheck = resolveInvitationRedirectUrl("configuration-probe", getEnv);
  if (!redirectCheck.url) {
    return { available: false, reason: redirectCheck.errorCode || "invite_redirect_url_not_configured" };
  }
  const emailApiKey = getEnv("ZENOM_EMAIL_API_KEY")?.trim() || getEnv("RESEND_API_KEY")?.trim() || "";
  const emailFrom = getEnv("ZENOM_EMAIL_FROM")?.trim() || "";
  const supabaseAuthInvite = getEnv("ZENOM_ENABLE_SUPABASE_AUTH_INVITE")?.trim() === "true";
  if ((emailApiKey && emailFrom) || supabaseAuthInvite) {
    return { available: true, reason: null };
  }
  return { available: false, reason: "email_provider_not_configured" };
}

export async function sendTrustedCircleInvitationEmail(options: {
  to: string;
  recipientName: string;
  invitationUrl: string | null;
  expiresAt: string;
  getEnv?: (key: string) => string | undefined;
  fetchImpl?: typeof fetch;
  supabaseAuthInvite?: (email: string, redirectTo: string) => Promise<{ messageId?: string | null; error?: string | null }>;
}): Promise<InvitationEmailDeliveryResult> {
  const getEnv = options.getEnv || ((key: string) => (typeof Deno !== "undefined" ? Deno.env.get(key) : undefined));
  const fetchFn = options.fetchImpl || fetch;

  if (!options.invitationUrl) {
    return {
      status: "unconfigured",
      providerMessageId: null,
      errorCode: "invite_redirect_url_not_configured",
      message: "The allowed invitation redirect URL (ZENOM_TRUSTED_CIRCLE_INVITE_URL or ZENOM_WEB_ORIGIN) is not configured on the server. No invitation email was sent.",
    };
  }

  const emailApiKey = getEnv("ZENOM_EMAIL_API_KEY")?.trim() || getEnv("RESEND_API_KEY")?.trim() || "";
  const emailFrom = getEnv("ZENOM_EMAIL_FROM")?.trim() || "";
  const emailApiUrl = getEnv("ZENOM_EMAIL_API_URL")?.trim() || "https://api.resend.com/emails";

  if (emailApiKey && emailFrom) {
    try {
      const response = await fetchFn(emailApiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${emailApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: emailFrom,
          to: [options.to],
          subject: "Zenom Trusted Circle invitation",
          text: [
            `Hello ${options.recipientName},`,
            "",
            "You have been invited to join a Trusted Circle in Zenom for event-specific in-app emergency notifications.",
            "This link does not grant access to private case records or the Evidence Vault.",
            "",
            `Sign in or create your Zenom account with ${options.to} and accept the invitation before ${new Date(options.expiresAt).toUTCString()}:`,
            options.invitationUrl,
            "",
            "If you did not expect this invitation, you can safely ignore this email.",
          ].join("\n"),
        }),
      });
      if (!response.ok) {
        return {
          status: "failed",
          providerMessageId: null,
          errorCode: `email_provider_http_${response.status}`,
          message: "The configured email service rejected the invitation request. No email delivery was confirmed.",
        };
      }
      let payload: Record<string, unknown> = {};
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      const messageId = typeof payload.id === "string" && payload.id.trim()
        ? payload.id.trim()
        : typeof payload.messageId === "string" && payload.messageId.trim()
        ? payload.messageId.trim()
        : null;
      if (!messageId) {
        return {
          status: "failed",
          providerMessageId: null,
          errorCode: "email_provider_unconfirmed",
          message: "The email provider did not confirm a delivery ID, so Zenom did not mark the email as sent.",
        };
      }
      return {
        status: "sent",
        providerMessageId: messageId,
        errorCode: null,
        message: `Invitation email sent to ${options.to}. The contact becomes active only after they sign in and accept.`,
      };
    } catch {
      return {
        status: "failed",
        providerMessageId: null,
        errorCode: "email_provider_network_error",
        message: "The invitation email service could not be reached. No email was sent.",
      };
    }
  }

  if (getEnv("ZENOM_ENABLE_SUPABASE_AUTH_INVITE")?.trim() === "true" && options.supabaseAuthInvite) {
    try {
      const authResult = await options.supabaseAuthInvite(options.to, options.invitationUrl);
      if (authResult.error || !authResult.messageId) {
        return {
          status: "failed",
          providerMessageId: null,
          errorCode: authResult.error || "supabase_auth_invite_failed",
          message: "Supabase Auth email delivery could not confirm the invitation email. No email delivery is claimed.",
        };
      }
      return {
        status: "sent",
        providerMessageId: authResult.messageId,
        errorCode: null,
        message: `Invitation email sent to ${options.to}. The contact becomes active only after they sign in and accept.`,
      };
    } catch {
      return {
        status: "failed",
        providerMessageId: null,
        errorCode: "supabase_auth_invite_error",
        message: "Supabase Auth email delivery failed. No email was sent.",
      };
    }
  }

  return {
    status: "unconfigured",
    providerMessageId: null,
    errorCode: "email_provider_not_configured",
    message: "Email delivery is not configured on the server (ZENOM_EMAIL_FROM and ZENOM_EMAIL_API_KEY are not set). No email was sent; you can share the expiring invitation link directly.",
  };
}

export async function sendTrustedCircleRecoveryEmail(options: {
  to: string;
  code: string;
  expiresAt: string;
  getEnv?: (key: string) => string | undefined;
  fetchImpl?: typeof fetch;
}): Promise<RecoveryEmailDeliveryResult> {
  const getEnv = options.getEnv || ((key: string) => (typeof Deno !== "undefined" ? Deno.env.get(key) : undefined));
  const fetchFn = options.fetchImpl || fetch;
  const emailApiKey = getEnv("ZENOM_EMAIL_API_KEY")?.trim() || getEnv("RESEND_API_KEY")?.trim() || "";
  const emailFrom = getEnv("ZENOM_EMAIL_FROM")?.trim() || "";

  if (!emailApiKey || !emailFrom) {
    const missing = [
      !emailApiKey ? "ZENOM_EMAIL_API_KEY" : null,
      !emailFrom ? "ZENOM_EMAIL_FROM" : null,
    ].filter(Boolean).join(" and ");
    return {
      status: "unconfigured",
      providerMessageId: null,
      errorCode: !emailApiKey && !emailFrom ? "email_provider_not_configured" : !emailApiKey ? "email_provider_api_key_missing" : "email_sender_not_configured",
      message: `Recovery email delivery is unavailable because ${missing} is not configured on the server. No recovery code was sent.`,
    };
  }

  try {
    const response = await fetchFn(getEnv("ZENOM_EMAIL_API_URL")?.trim() || "https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${emailApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: emailFrom,
        to: [options.to],
        subject: "Zenom recovery code",
        text: [
          "A Zenom emergency lockdown recovery code was requested for a linked Trusted Circle relationship.",
          "",
          `Recovery code: ${options.code}`,
          `This code expires at ${new Date(options.expiresAt).toUTCString()}.`,
          "",
          "The code unlocks only the current emergency lock state. It does not grant access to case records, evidence, or account credentials.",
          "If you did not expect this message, contact the person who invited you directly.",
        ].join("\n"),
      }),
    });
    if (!response.ok) {
      return {
        status: "failed",
        providerMessageId: null,
        errorCode: `email_provider_http_${response.status}`,
        message: "The configured email service rejected the recovery request. The app remains locked.",
      };
    }
    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    const providerMessageId = typeof payload.id === "string" && payload.id.trim()
      ? payload.id.trim()
      : typeof payload.messageId === "string" && payload.messageId.trim()
      ? payload.messageId.trim()
      : null;
    if (!providerMessageId) {
      return {
        status: "failed",
        providerMessageId: null,
        errorCode: "email_provider_unconfirmed",
        message: "The email provider did not confirm the recovery request. The app remains locked.",
      };
    }
    return {
      status: "provider_accepted",
      providerMessageId,
      errorCode: null,
      message: "The email provider accepted the recovery message. Delivery to the contact's mailbox is not confirmed; enter the code if the contact receives it.",
    };
  } catch {
    return {
      status: "failed",
      providerMessageId: null,
      errorCode: "email_provider_network_error",
      message: "The recovery email service could not be reached. The app remains locked.",
    };
  }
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

export function randomNumericCode(length = EMERGENCY_RECOVERY_CODE_LENGTH): string {
  if (!Number.isInteger(length) || length < 6 || length > 12) throw new Error("Recovery code length is invalid.");
  const digits: string[] = [];
  while (digits.length < length) {
    const bytes = new Uint8Array(Math.max(16, length * 2));
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      if (byte >= 250) continue;
      digits.push(String(byte % 10));
      if (digits.length === length) break;
    }
  }
  return digits.join("");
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
