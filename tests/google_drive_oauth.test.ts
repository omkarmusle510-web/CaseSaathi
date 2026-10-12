import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseDriveAuth, SupabaseDriveCredentialStore } from "../supabase/functions/_shared/drive-auth.ts";
import {
  AdministratorAuthorizationError,
  base64UrlEncode,
  createAuthorizationRequest,
  decryptRefreshToken,
  encryptRefreshToken,
  exchangeAuthorizationCode,
  MemoryOAuthStateStore,
  OAUTH_STATE_TTL_SECONDS,
  readOAuthCallbackUrl,
  readOAuthEncryptionKey,
  refreshGoogleAccessToken,
  REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL,
  sha256Hex,
  validateRefreshTokenEncryptionKey,
} from "../supabase/functions/_shared/oauth.ts";

const providerConfig = {
  clientId: "synthetic-client-id",
  clientSecret: "synthetic-client-secret",
  authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenEndpoint: "https://oauth2.googleapis.com/token",
};

const keyMaterial = base64UrlEncode(Uint8Array.from({ length: 32 }, (_, index) => index));

test("authorization state is hashed, short-lived, and single-use", async () => {
  const store = new MemoryOAuthStateStore();
  const now = new Date("2026-10-11T10:00:00.000Z");
  const request = await createAuthorizationRequest({
    provider: "google_drive_pro",
    administratorId: "admin-user",
    redirectUri: REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL,
    stateStore: store,
    administrator: { isAdministrator: async () => true },
    now,
    randomBytes: (length) => new Uint8Array(length).fill(7),
  }, providerConfig);
  const rawState = new URL(request.authorizationUrl).searchParams.get("state");
  assert.ok(rawState);
  assert.equal(new URL(request.authorizationUrl).searchParams.get("redirect_uri"), REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL);
  assert.equal(request.expiresAt, new Date(now.getTime() + OAUTH_STATE_TTL_SECONDS * 1000).toISOString());
  const stateHash = await sha256Hex(rawState);
  const consumed = await store.consume(stateHash, new Date(now.getTime() + 1_000));
  assert.equal(consumed?.stateHash, stateHash);
  assert.equal(consumed?.provider, "google_drive_pro");
  assert.equal(await store.consume(stateHash, new Date(now.getTime() + 2_000)), null);
});

test("expired authorization state is rejected without consuming a usable grant", async () => {
  const store = new MemoryOAuthStateStore();
  const now = new Date("2026-10-11T10:00:00.000Z");
  const request = await createAuthorizationRequest({
    provider: "google_drive_plus",
    administratorId: "admin-user",
    redirectUri: REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL,
    stateStore: store,
    administrator: { isAdministrator: async () => true },
    now,
    randomBytes: (length) => new Uint8Array(length).fill(8),
  }, providerConfig);
  const rawState = new URL(request.authorizationUrl).searchParams.get("state")!;
  assert.equal(await store.consume(await sha256Hex(rawState), new Date(now.getTime() + (OAUTH_STATE_TTL_SECONDS + 1) * 1000)), null);
});

test("non-administrators cannot create provider authorization state", async () => {
  const store = new MemoryOAuthStateStore();
  await assert.rejects(
    createAuthorizationRequest({
      provider: "google_drive_plus",
      administratorId: "ordinary-user",
      redirectUri: REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL,
      stateStore: store,
      administrator: { isAdministrator: async () => false },
      randomBytes: (length) => new Uint8Array(length).fill(9),
    }, providerConfig),
    (error: unknown) => error instanceof AdministratorAuthorizationError && error.status === 403,
  );
  assert.equal(await store.consume("a".repeat(64), new Date()), null);
});

test("registered callback URI is the default and mismatched project configuration is pending", () => {
  assert.equal(readOAuthCallbackUrl(() => undefined), REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL);
  assert.equal(readOAuthCallbackUrl((name) => name === "SUPABASE_URL" ? "https://ekyqwuhszpcaqesfsqzn.supabase.co" : undefined), REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL);
  assert.throws(
    () => readOAuthCallbackUrl((name) => name === "GOOGLE_DRIVE_OAUTH_CALLBACK_URL" ? "https://other.example/callback" : undefined),
    /registered product URI/,
  );
});

test("refresh tokens encrypt and decrypt with AES-GCM and fresh nonces", async () => {
  const first = await encryptRefreshToken("fixture-refresh-token", keyMaterial, (length) => new Uint8Array(length).fill(1));
  const second = await encryptRefreshToken("fixture-refresh-token", keyMaterial, (length) => new Uint8Array(length).fill(2));
  assert.notEqual(first.nonce, second.nonce);
  assert.notEqual(first.ciphertext, second.ciphertext);
  assert.equal(await decryptRefreshToken(first, keyMaterial), "fixture-refresh-token");
  assert.equal(await decryptRefreshToken(second, keyMaterial), "fixture-refresh-token");
  assert.doesNotMatch(first.ciphertext, /fixture-refresh-token/);
  assert.doesNotMatch(first.nonce, /fixture-refresh-token/);
});

test("database-backed Drive auth refreshes access tokens without persisting them", async () => {
  const encrypted = await encryptRefreshToken("fixture-refresh-token", keyMaterial, (length) => new Uint8Array(length).fill(5));
  const metadata = {
    id: "credential-id",
    provider_id: "google_drive_pro",
    account_identifier: "google:fixture-account",
    google_subject: "fixture-account",
    google_email: "fixture@example.invalid",
    scopes: ["https://www.googleapis.com/auth/drive.file"],
    authorization_status: "ready",
    authorized_by: "admin-user",
    access_token_expires_at: null,
    refresh_token_present: true,
  };
  const token = { ciphertext: encrypted.ciphertext, nonce: encrypted.nonce, encryption_key_version: encrypted.keyVersion };
  const db = {
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: table === "google_drive_credentials" ? metadata : token, error: null }),
      };
      return builder;
    },
    async rpc() { return { data: null, error: null }; },
  };
  const auth = new DatabaseDriveAuth(
    "google_drive_pro",
    new SupabaseDriveCredentialStore(db as any),
    (name) => ({
      GOOGLE_DRIVE_PRO_CLIENT_ID: "synthetic-client-id",
      GOOGLE_DRIVE_PRO_CLIENT_SECRET: "synthetic-client-secret",
       ZENOM_OAUTH_ENCRYPTION_KEY: keyMaterial,
    }[name]),
    async (_url, _init) => new Response(JSON.stringify({ access_token: "fixture-access-token", expires_in: 3600, token_type: "Bearer" }), { status: 200 }),
  );
  assert.deepEqual(await auth.status(), { authorized: true });
  assert.equal(await auth.accessToken(), "fixture-access-token");
});

test("canonical OAuth encryption secret is preferred, with explicit legacy fallback", () => {
  assert.equal(readOAuthEncryptionKey((name) => name === "ZENOM_OAUTH_ENCRYPTION_KEY" ? "canonical" : name === "GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY" ? "legacy" : undefined), "canonical");
  assert.equal(readOAuthEncryptionKey((name) => name === "GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY" ? "legacy" : undefined), "legacy");
});

test("invalid encryption keys and altered ciphertext are rejected", async () => {
  await assert.rejects(validateRefreshTokenEncryptionKey("not-a-key"), /encryption key is invalid/);
  const encrypted = await encryptRefreshToken("fixture-refresh-token", keyMaterial, (length) => new Uint8Array(length).fill(3));
  const wrongKey = base64UrlEncode(new Uint8Array(32).fill(4));
  await assert.rejects(decryptRefreshToken(encrypted, wrongKey), /could not be decrypted/);
  await assert.rejects(decryptRefreshToken({ ...encrypted, ciphertext: `${encrypted.ciphertext.slice(0, -1)}A` }, keyMaterial), /could not be decrypted/);
});

test("access-token refresh failures are explicit and do not expose token response bodies", async () => {
  const responseBody = "fixture-refresh-token-must-not-escape";
  await assert.rejects(
    refreshGoogleAccessToken({
      refreshToken: "fixture-refresh-token",
      config: providerConfig,
      fetchImpl: async () => new Response(JSON.stringify({ error: "invalid_grant", description: responseBody }), { status: 400, headers: { "Content-Type": "application/json" } }),
    }),
    (error: unknown) => {
      assert.match(String(error), /Google Drive authorization was rejected/);
      assert.doesNotMatch(String(error), new RegExp(responseBody));
      return true;
    },
  );
});

test("authorization-code exchange uses the same registered redirect URI", async () => {
  let requestBody = "";
  const result = await exchangeAuthorizationCode({
    code: "fixture-authorization-code",
    redirectUri: REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL,
    config: providerConfig,
    fetchImpl: async (_url, init) => {
      requestBody = String(init?.body || "");
      return new Response(JSON.stringify({ access_token: "fixture-access-token", refresh_token: "fixture-refresh-token", expires_in: 3600 }), { status: 200 });
    },
  });
  assert.equal(new URLSearchParams(requestBody).get("redirect_uri"), REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL);
  assert.equal(result.tokenType, "Bearer");
});
