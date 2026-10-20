import assert from "node:assert/strict";
import { test } from "node:test";
import { sendSms } from "../supabase/functions/_shared/notifications.ts";

test("SMS adapter reports missing configuration instead of claiming delivery", async () => {
  const result = await sendSms("+919876543210", "synthetic", { getEnv: () => undefined, fetchImpl: async () => { throw new Error("must not call network"); } });
  assert.equal(result.status, "not_configured");
});

test("Twilio adapter returns provider delivery state without exposing response bodies", async () => {
  let observedBody = "";
  const getEnv = (name: string) => ({
    ZENOM_SMS_PROVIDER: "twilio",
    TWILIO_ACCOUNT_SID: "ACsynthetic",
    TWILIO_AUTH_TOKEN: "synthetic-token",
    TWILIO_FROM_NUMBER: "+15551234567",
  }[name]);
  const sent = await sendSms("+919876543210", "synthetic message", {
    getEnv,
    fetchImpl: async (_input, init) => {
      observedBody = String(init?.body || "");
      return new Response(JSON.stringify({ sid: "SMsynthetic" }), { status: 201, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(sent.status, "sent");
  assert.equal(sent.providerMessageId, "SMsynthetic");
  assert.match(observedBody, /To=%2B919876543210/);

  const failed = await sendSms("+919876543210", "synthetic message", {
    getEnv,
    fetchImpl: async () => new Response(JSON.stringify({ code: 21608, message: "private provider details" }), { status: 400 }),
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.errorCode, "21608");
  assert.doesNotMatch(JSON.stringify(failed), /private provider details/);
});
