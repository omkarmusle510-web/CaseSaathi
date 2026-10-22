import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calculatePinAttempt,
  checkInvitationEmailConfiguration,
  createPinSecret,
  derivePinHash,
  isSixDigitPin,
  maskEmail,
  maskPhone,
  normalizeEmail,
  normalizeOptionalEmail,
  normalizeOptionalPhone,
  normalizePhone,
  resolveInvitationRedirectUrl,
  sendTrustedCircleInvitationEmail,
} from "../supabase/functions/_shared/app-lock.ts";

test("app PIN validation accepts exactly six digits and rejects other input", () => {
  assert.equal(isSixDigitPin("123456"), true);
  assert.equal(isSixDigitPin("12345"), false);
  assert.equal(isSixDigitPin("1234567"), false);
  assert.equal(isSixDigitPin("12a456"), false);
});

test("three consecutive failures create one emergency episode and success resets the counter", () => {
  const first = calculatePinAttempt(0, false, false);
  const second = calculatePinAttempt(first.consecutiveFailures, false, false);
  const third = calculatePinAttempt(second.consecutiveFailures, false, false);
  const repeated = calculatePinAttempt(third.consecutiveFailures, false, true);
  const success = calculatePinAttempt(third.consecutiveFailures, true, true);

  assert.deepEqual(first, { status: "failed", consecutiveFailures: 1, triggeredEmergency: false });
  assert.deepEqual(second, { status: "failed", consecutiveFailures: 2, triggeredEmergency: false });
  assert.deepEqual(third, { status: "lockout", consecutiveFailures: 3, triggeredEmergency: true });
  assert.deepEqual(repeated, { status: "lockout", consecutiveFailures: 3, triggeredEmergency: false });
  assert.deepEqual(success, { status: "success", consecutiveFailures: 0, triggeredEmergency: false });
});

test("PIN hashing is salted and never returns the raw PIN", async () => {
  const first = await createPinSecret("123456");
  const second = await createPinSecret("123456");
  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.hash, "123456");
  assert.notEqual(first.hash, second.hash);
  assert.equal(await derivePinHash("123456", first.salt, first.iterations), first.hash);
  assert.notEqual(await derivePinHash("654321", first.salt, first.iterations), first.hash);
});

test("phone normalization requires an international number while optional phone allows empty values", () => {
  assert.equal(normalizePhone("+91 98765-43210"), "+919876543210");
  assert.equal(normalizePhone("00919876543210"), "+919876543210");
  assert.throws(() => normalizePhone("9876543210"), /international/);
  assert.equal(normalizeOptionalPhone(""), null);
  assert.equal(normalizeOptionalPhone("   "), null);
  assert.equal(normalizeOptionalPhone(undefined), null);
  assert.equal(normalizeOptionalPhone("+91 98765-43210"), "+919876543210");
  assert.equal(maskPhone(null), "");
});

test("email normalization lowercases and validates addresses", () => {
  assert.equal(normalizeEmail("  Trusted.Friend@Example.COM "), "trusted.friend@example.com");
  assert.equal(normalizeOptionalEmail(""), null);
  assert.throws(() => normalizeEmail("not-an-email"), /valid email/);
  assert.match(maskEmail("alice@example.com") || "", /^a•+e@example\.com$/);
});

test("invitation email delivery fails honestly when provider or redirect URL is unconfigured", async () => {
  const noRedirect = resolveInvitationRedirectUrl("token-123", () => undefined);
  assert.equal(noRedirect.url, null);
  assert.equal(noRedirect.errorCode, "invite_redirect_url_not_configured");

  const validRedirect = resolveInvitationRedirectUrl(
    "token-123",
    (key) => (key === "ZENOM_WEB_ORIGIN" ? "https://zenom.example" : undefined),
  );
  assert.equal(validRedirect.url, "https://zenom.example/#invite?token=token-123");

  const unconfigured = checkInvitationEmailConfiguration(
    (key) => (key === "ZENOM_WEB_ORIGIN" ? "https://zenom.example" : undefined),
  );
  assert.equal(unconfigured.available, false);
  assert.equal(unconfigured.reason, "email_provider_not_configured");

  const delivery = await sendTrustedCircleInvitationEmail({
    to: "friend@example.com",
    recipientName: "Friend",
    invitationUrl: validRedirect.url,
    expiresAt: "2026-10-25T00:00:00.000Z",
    getEnv: () => undefined,
  });
  assert.equal(delivery.status, "unconfigured");
  assert.equal(delivery.errorCode, "email_provider_not_configured");

  const sentDelivery = await sendTrustedCircleInvitationEmail({
    to: "friend@example.com",
    recipientName: "Friend",
    invitationUrl: validRedirect.url,
    expiresAt: "2026-10-25T00:00:00.000Z",
    getEnv: (key) => {
      if (key === "ZENOM_EMAIL_API_KEY") return "test-api-key";
      if (key === "ZENOM_EMAIL_FROM") return "Zenom <noreply@zenom.example>";
      return undefined;
    },
    fetchImpl: (async () => new Response(JSON.stringify({ id: "msg_123" }), { status: 200 })) as unknown as typeof fetch,
  });
  assert.equal(sentDelivery.status, "sent");
  assert.equal(sentDelivery.providerMessageId, "msg_123");
});
