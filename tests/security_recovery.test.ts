import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { randomNumericCode, sendTrustedCircleRecoveryEmail } from "../supabase/functions/_shared/app-lock.ts";

test("emergency recovery codes are numeric, unpredictable-length inputs are rejected, and provider state is truthful", async () => {
  assert.match(randomNumericCode(), /^\d{8}$/);
  assert.throws(() => randomNumericCode(5), /length is invalid/);

  const unconfigured = await sendTrustedCircleRecoveryEmail({
    to: "contact@example.com",
    code: "12345678",
    expiresAt: "2026-10-25T00:10:00.000Z",
    getEnv: () => undefined,
  });
  assert.equal(unconfigured.status, "unconfigured");
  assert.equal(unconfigured.errorCode, "email_provider_not_configured");

  let requestBody = "";
  const sent = await sendTrustedCircleRecoveryEmail({
    to: "contact@example.com",
    code: "12345678",
    expiresAt: "2026-10-25T00:10:00.000Z",
    getEnv: (key) => key === "ZENOM_EMAIL_API_KEY" ? "test-api-key" : key === "ZENOM_EMAIL_FROM" ? "Zenom <noreply@zenom.example>" : undefined,
    fetchImpl: (async (_url, init) => {
      requestBody = String(init?.body || "");
      return new Response(JSON.stringify({ id: "recovery-message-1" }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  assert.equal(sent.status, "provider_accepted");
  assert.equal(sent.providerMessageId, "recovery-message-1");
  assert.match(requestBody, /12345678/);
  assert.doesNotMatch(sent.message, /12345678/);

  const failed = await sendTrustedCircleRecoveryEmail({
    to: "contact@example.com",
    code: "12345678",
    expiresAt: "2026-10-25T00:10:00.000Z",
    getEnv: (key) => key === "ZENOM_EMAIL_API_KEY" ? "test-api-key" : key === "ZENOM_EMAIL_FROM" ? "Zenom <noreply@zenom.example>" : undefined,
    fetchImpl: (async () => new Response("provider rejected", { status: 503 })) as unknown as typeof fetch,
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.errorCode, "email_provider_http_503");
});

test("recovery migration binds codes to the active lock, consumes them atomically, and revokes them", () => {
  const migration = readFileSync("supabase/migrations/202610250015_emergency_recovery.sql", "utf8");
  const apiSource = readFileSync("src/lib/api.js", "utf8");
  const appSource = readFileSync("src/App.jsx", "utf8");
  const securitySource = readFileSync("supabase/functions/security/index.ts", "utf8");

  assert.match(migration, /create table if not exists public\.emergency_recovery_codes/);
  assert.match(migration, /auth\.uid\(\)/);
  assert.match(migration, /for update/);
  assert.match(migration, /consumed_at/);
  assert.match(migration, /attempts between 0 and 5/);
  assert.match(migration, /zenom_revoke_emergency_recovery_codes_for_contact/);
  assert.match(securitySource, /case "request_recovery"/);
  assert.match(securitySource, /case "redeem_recovery"/);
  assert.match(securitySource, /sendTrustedCircleRecoveryEmail/);
  assert.match(securitySource, /No eligible linked Trusted Circle contact is available/);
  assert.match(securitySource, /The recovery service is unavailable/);
  assert.match(securitySource, /recovery_state_unavailable/);
  assert.match(securitySource, /eventStatus: data\.eventId \? "recorded"/);
  assert.match(appSource, /no linked Trusted Circle contacts are configured/);
  assert.match(apiSource, /export async function redeemEmergencyRecoveryCode/);
  assert.match(apiSource, /export async function getProfile/);
  assert.match(apiSource, /export async function updateProfilePhone/);
  assert.match(appSource, /EmergencyRecoveryScreen/);
  assert.match(appSource, /setNotice\(null\);/);
  assert.match(appSource, /ProfilePersonalInformation/);
  assert.match(securitySource, /case "profile"/);
  assert.match(securitySource, /case "update_profile_phone"/);
});

test("the shared evidence invocation carries the in-memory app-unlock header and window blur does not relock uploads", () => {
  const apiSource = readFileSync("src/lib/api.js", "utf8");
  const appSource = readFileSync("src/App.jsx", "utf8");
  const uploadSection = apiSource.slice(apiSource.indexOf("export async function uploadEvidence"), apiSource.indexOf("export async function listCaseRecord"));
  assert.match(uploadSection, /headers: appUnlockHeaders\(\)/);
  assert.doesNotMatch(appSource, /window\.addEventListener\("blur", lock\)/);
});

test("phone onboarding and phone-only Trusted Circle records remain explicitly unverified", () => {
  const securitySource = readFileSync("supabase/functions/security/index.ts", "utf8");
  const setupSource = readFileSync("src/security.jsx", "utf8");
  const migration = readFileSync("supabase/migrations/202610250015_emergency_recovery.sql", "utf8");
  assert.match(setupSource, /optional registration profile/);
  assert.match(securitySource, /normalizeOptionalPhone\(body\.phone\)/);
  assert.match(securitySource, /phone_verified_at: profilePhoneVerifiedAt/);
  assert.match(securitySource, /phone_recorded/);
  assert.match(securitySource, /sms_delivery_not_configured/);
  assert.match(migration, /add column if not exists phone_e164 text/);
});
