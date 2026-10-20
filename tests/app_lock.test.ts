import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calculatePinAttempt,
  createPinSecret,
  derivePinHash,
  isSixDigitPin,
  normalizePhone,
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

test("phone normalization requires an international number", () => {
  assert.equal(normalizePhone("+91 98765-43210"), "+919876543210");
  assert.equal(normalizePhone("00919876543210"), "+919876543210");
  assert.throws(() => normalizePhone("9876543210"), /international/);
});
