/**
 * Provider-independent Google OAuth primitives.
 *
 * This module deliberately has no Supabase or Deno imports.  It is used by
 * Edge Functions and by deterministic tests.  Raw OAuth state and refresh
 * tokens are accepted only at the boundary and are never included in errors,
 * records returned to callers, or loggable result objects.
 */

export const GOOGLE_DRIVE_PROVIDERS = ["google_drive_pro", "google_drive_plus"] as const;
export type GoogleDriveProvider = (typeof GOOGLE_DRIVE_PROVIDERS)[number];

export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const GOOGLE_IDENTITY_SCOPES = ["openid", "email", "profile"] as const;
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;
export const AES_GCM_KEY_VERSION = "v1";
export const AES_GCM_NONCE_BYTES = 12;
export const AES_GCM_KEY_BYTES = 32;
export const OAUTH_ENCRYPTION_KEY_ENV = "ZENOM_OAUTH_ENCRYPTION_KEY";
export const LEGACY_OAUTH_ENCRYPTION_KEY_ENV = "GOOGLE_DRIVE_TOKEN_ENCRYPTION_KEY";
export const REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL = "https://ekyqwuhszpcaqesfsqzn.supabase.co/functions/v1/google-drive-oauth-callback";
export const STORAGE_ADMIN_CAPABILITY_ID = "storage_admin";

export class OAuthError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code: string, status = 400) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
    this.status = status;
  }
}

export class AdministratorAuthorizationError extends OAuthError {
  constructor() {
    super("Administrator authorization is required.", "ADMIN_AUTHORIZATION_REQUIRED", 403);
  }
}

export class OAuthConfigurationError extends OAuthError {
  constructor(message = "Google Drive OAuth is pending server-side configuration.") {
    super(message, "OAUTH_CONFIGURATION_PENDING", 503);
  }
}

export type AdminCapability = {
  id: typeof STORAGE_ADMIN_CAPABILITY_ID;
  allowed: boolean;
  reason: string | null;
};

export function storageAdminCapability(allowed: boolean): AdminCapability {
  return {
    id: STORAGE_ADMIN_CAPABILITY_ID,
    allowed,
    reason: allowed ? null : "An active administrator authorization is required.",
  };
}

export type RandomBytes = (length: number) => Uint8Array;

export function secureRandomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) throw new Error("Random byte length is invalid.");
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function base64Encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64Decode(value: string): Uint8Array {
  if (!value || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    throw new Error("Base64 value is invalid.");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error("Base64 value is invalid.");
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return base64Encode(bytes);
}

export function base64UrlDecode(value: string): Uint8Array {
  return base64Decode(value);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type OAuthStateRecord = {
  stateHash: string;
  provider: GoogleDriveProvider;
  administratorId: string;
  redirectUri: string;
  expiresAt: string;
  consumedAt?: string | null;
};

export interface OAuthStateStore {
  create(record: OAuthStateRecord): Promise<void>;
  consume(stateHash: string, now: Date): Promise<OAuthStateRecord | null>;
}

export class MemoryOAuthStateStore implements OAuthStateStore {
  private readonly records = new Map<string, OAuthStateRecord>();

  async create(record: OAuthStateRecord): Promise<void> {
    if (this.records.has(record.stateHash)) throw new OAuthError("OAuth state could not be created.", "OAUTH_STATE_CREATE_FAILED", 503);
    this.records.set(record.stateHash, { ...record, consumedAt: null });
  }

  async consume(stateHash: string, now: Date): Promise<OAuthStateRecord | null> {
    const record = this.records.get(stateHash);
    if (!record || record.consumedAt || new Date(record.expiresAt).getTime() <= now.getTime()) return null;
    const consumedAt = now.toISOString();
    const consumed = { ...record, consumedAt };
    this.records.set(stateHash, consumed);
    return consumed;
  }
}

export type StateDatabase = {
  from(table: string): {
    insert(values: Record<string, unknown>): Promise<{ error: { message: string } | null }>;
  };
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
};

/** Supabase implementation backed by the single-use SQL consume RPC. */
export class SupabaseOAuthStateStore implements OAuthStateStore {
  constructor(private readonly db: StateDatabase) {}

  async create(record: OAuthStateRecord): Promise<void> {
    const { error } = await this.db.from("google_drive_oauth_states").insert({
      state_hash: record.stateHash,
      provider_id: record.provider,
      administrator_id: record.administratorId,
      redirect_uri: record.redirectUri,
      expires_at: record.expiresAt,
    });
    if (error) throw new OAuthError("OAuth state could not be created.", "OAUTH_STATE_CREATE_FAILED", 503);
  }

  async consume(stateHash: string, now: Date): Promise<OAuthStateRecord | null> {
    const { data, error } = await this.db.rpc("zenom_consume_google_drive_oauth_state", {
      p_state_hash: stateHash,
      p_now: now.toISOString(),
    });
    if (error) throw new OAuthError("OAuth state could not be verified.", "OAUTH_STATE_VERIFY_FAILED", 503);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== "object") return null;
    const value = row as Record<string, unknown>;
    if (typeof value.provider_id !== "string" || typeof value.administrator_id !== "string" || typeof value.redirect_uri !== "string" || typeof value.expires_at !== "string") {
      throw new OAuthError("OAuth state could not be verified.", "OAUTH_STATE_VERIFY_FAILED", 503);
    }
    if (!isGoogleDriveProvider(value.provider_id)) throw new OAuthError("OAuth state could not be verified.", "OAUTH_STATE_VERIFY_FAILED", 503);
    return {
      stateHash,
      provider: value.provider_id,
      administratorId: value.administrator_id,
      redirectUri: value.redirect_uri,
      expiresAt: value.expires_at,
      consumedAt: now.toISOString(),
    };
  }
}

export function isGoogleDriveProvider(value: string): value is GoogleDriveProvider {
  return (GOOGLE_DRIVE_PROVIDERS as readonly string[]).includes(value);
}

export type AdministratorAuthorizer = {
  isAdministrator(userId: string): Promise<boolean>;
};

export async function requireAdministrator(authorizer: AdministratorAuthorizer, userId: string): Promise<void> {
  if (!userId || !(await authorizer.isAdministrator(userId))) throw new AdministratorAuthorizationError();
}

export type AuthorizationRequestInput = {
  provider: GoogleDriveProvider;
  administratorId: string;
  redirectUri: string;
  stateStore: OAuthStateStore;
  administrator: AdministratorAuthorizer;
  now?: Date;
  randomBytes?: RandomBytes;
};

export type AuthorizationRequest = {
  authorizationUrl: string;
  expiresAt: string;
};

export async function createAuthorizationRequest(input: AuthorizationRequestInput, config: DriveOAuthProviderConfig): Promise<AuthorizationRequest> {
  await requireAdministrator(input.administrator, input.administratorId);
  assertRedirectUri(input.redirectUri);
  if (!config.clientId) throw new OAuthConfigurationError();
  const now = input.now || new Date();
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_SECONDS * 1000).toISOString();
  const rawState = base64UrlEncode((input.randomBytes || secureRandomBytes)(32));
  const stateHash = await sha256Hex(rawState);
  await input.stateStore.create({ stateHash, provider: input.provider, administratorId: input.administratorId, redirectUri: input.redirectUri, expiresAt });
  const query = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    access_type: "offline",
    prompt: "consent",
    scope: [GOOGLE_DRIVE_SCOPE, ...GOOGLE_IDENTITY_SCOPES].join(" "),
    state: rawState,
  });
  return { authorizationUrl: `${config.authorizationEndpoint}?${query.toString()}`, expiresAt };
}

function assertRedirectUri(value: string): void {
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (!(["https:"].includes(url.protocol) || (local && url.protocol === "http:"))) throw new Error();
  } catch {
    throw new OAuthConfigurationError("Google Drive OAuth callback URL is pending valid server-side configuration.");
  }
}

export type DriveOAuthProviderConfig = {
  clientId: string;
  clientSecret: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
};

export function providerEnvironmentNames(provider: GoogleDriveProvider): { clientId: string; clientSecret: string } {
  return provider === "google_drive_pro"
    ? { clientId: "GOOGLE_DRIVE_PRO_CLIENT_ID", clientSecret: "GOOGLE_DRIVE_PRO_CLIENT_SECRET" }
    : { clientId: "GOOGLE_DRIVE_PLUS_CLIENT_ID", clientSecret: "GOOGLE_DRIVE_PLUS_CLIENT_SECRET" };
}

export function readDriveOAuthProviderConfig(provider: GoogleDriveProvider, getEnv: (name: string) => string | undefined): DriveOAuthProviderConfig {
  const names = providerEnvironmentNames(provider);
  const clientId = getEnv(names.clientId);
  const clientSecret = getEnv(names.clientSecret);
  if (!clientId || !clientSecret) throw new OAuthConfigurationError();
  return {
    clientId,
    clientSecret,
    authorizationEndpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenEndpoint: "https://oauth2.googleapis.com/token",
  };
}

/**
 * Read the server-only OAuth encryption key.  ZENOM_OAUTH_ENCRYPTION_KEY is
 * the canonical name; the old name is accepted only to support an explicit
 * deployment migration and is never returned to a caller.
 */
export function readOAuthEncryptionKey(getEnv: (name: string) => string | undefined): string {
  const key = getEnv(OAUTH_ENCRYPTION_KEY_ENV);
  if (key) return key;
  const legacyKey = getEnv(LEGACY_OAUTH_ENCRYPTION_KEY_ENV);
  if (legacyKey) return legacyKey;
  throw new OAuthConfigurationError("Google Drive OAuth encryption configuration is pending.");
}

export function readOAuthCallbackUrl(getEnv: (name: string) => string | undefined): string {
  // The registered product URI is the safe default so existing Google OAuth
  // clients remain usable when the optional override is not present.
  const value = getEnv("GOOGLE_DRIVE_OAUTH_CALLBACK_URL") || REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL;
  assertRedirectUri(value);
  if (value !== REGISTERED_GOOGLE_DRIVE_OAUTH_CALLBACK_URL) {
    throw new OAuthConfigurationError("Google Drive OAuth callback URL does not match the registered product URI.");
  }
  const supabaseUrl = getEnv("SUPABASE_URL");
  if (supabaseUrl) {
    try {
      const project = new URL(supabaseUrl);
      const expected = `${project.origin}/functions/v1/google-drive-oauth-callback`;
      if (expected !== value) throw new Error();
    } catch {
      throw new OAuthConfigurationError("Google Drive OAuth callback URL does not match the configured Supabase project.");
    }
  }
  return value;
}

export type GoogleTokenResponse = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
  tokenType: string;
};

async function parseJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const value = await response.json() as unknown;
    return value && typeof value === "object" ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function exchangeAuthorizationCode(input: {
  code: string;
  redirectUri: string;
  config: DriveOAuthProviderConfig;
  fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
  if (!input.code.trim()) throw new OAuthError("Google authorization code is missing.", "OAUTH_CODE_MISSING");
  assertRedirectUri(input.redirectUri);
  const body = new URLSearchParams({
    code: input.code,
    client_id: input.config.clientId,
    client_secret: input.config.clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  });
  const response = await (input.fetchImpl || fetch)(input.config.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await parseJson(response);
  if (!response.ok || typeof payload.access_token !== "string" || !payload.access_token) {
    throw new OAuthError("Google authorization code exchange was rejected.", "OAUTH_CODE_EXCHANGE_FAILED", 502);
  }
  const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0 ? payload.expires_in : 3600;
  return {
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === "string" && payload.refresh_token ? payload.refresh_token : undefined,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    tokenType: typeof payload.token_type === "string" && payload.token_type ? payload.token_type : "Bearer",
  };
}

export type GoogleAccountIdentity = { subject: string; email?: string };

export async function fetchGoogleAccountIdentity(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<GoogleAccountIdentity> {
  if (!accessToken) throw new OAuthError("Google account identity could not be verified.", "GOOGLE_IDENTITY_FAILED", 502);
  const response = await fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const payload = await parseJson(response);
  if (!response.ok || typeof payload.sub !== "string" || !payload.sub) throw new OAuthError("Google account identity could not be verified.", "GOOGLE_IDENTITY_FAILED", 502);
  return { subject: payload.sub, email: typeof payload.email === "string" && payload.email ? payload.email : undefined };
}

export type EncryptedRefreshToken = {
  ciphertext: string;
  nonce: string;
  keyVersion: string;
};

async function importAesGcmKey(keyMaterial: string): Promise<CryptoKey> {
  let raw: Uint8Array;
  try {
    raw = base64Decode(keyMaterial);
  } catch {
    throw new OAuthConfigurationError("Google Drive OAuth encryption key is invalid.");
  }
  if (raw.byteLength !== AES_GCM_KEY_BYTES) throw new OAuthConfigurationError("Google Drive OAuth encryption key is invalid.");
  try {
    return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  } catch {
    throw new OAuthConfigurationError("Google Drive OAuth encryption key is invalid.");
  }
}

export async function validateRefreshTokenEncryptionKey(keyMaterial: string): Promise<void> {
  await importAesGcmKey(keyMaterial);
}

export async function encryptRefreshToken(refreshToken: string, keyMaterial: string, randomBytes: RandomBytes = secureRandomBytes): Promise<EncryptedRefreshToken> {
  if (!refreshToken) throw new OAuthError("Google Drive refresh-token persistence is unavailable.", "REFRESH_TOKEN_MISSING", 502);
  const key = await importAesGcmKey(keyMaterial);
  const nonce = randomBytes(AES_GCM_NONCE_BYTES);
  if (!(nonce instanceof Uint8Array) || nonce.byteLength !== AES_GCM_NONCE_BYTES) throw new Error("Encryption nonce is invalid.");
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, new TextEncoder().encode(refreshToken));
  return { ciphertext: base64UrlEncode(new Uint8Array(ciphertext)), nonce: base64UrlEncode(nonce), keyVersion: AES_GCM_KEY_VERSION };
}

export async function decryptRefreshToken(encrypted: EncryptedRefreshToken, keyMaterial: string): Promise<string> {
  if (encrypted.keyVersion !== AES_GCM_KEY_VERSION) throw new OAuthConfigurationError("Google Drive OAuth encryption key version is unsupported.");
  let nonce: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    nonce = base64Decode(encrypted.nonce);
    ciphertext = base64Decode(encrypted.ciphertext);
  } catch {
    throw new OAuthError("Stored Google Drive authorization could not be decrypted.", "TOKEN_DECRYPTION_FAILED", 503);
  }
  if (nonce.byteLength !== AES_GCM_NONCE_BYTES || ciphertext.byteLength < 16) throw new OAuthError("Stored Google Drive authorization could not be decrypted.", "TOKEN_DECRYPTION_FAILED", 503);
  let key: CryptoKey;
  try {
    key = await importAesGcmKey(keyMaterial);
  } catch {
    throw new OAuthConfigurationError("Google Drive OAuth encryption key is invalid.");
  }
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, ciphertext);
    return new TextDecoder().decode(plaintext);
  } catch {
    throw new OAuthError("Stored Google Drive authorization could not be decrypted.", "TOKEN_DECRYPTION_FAILED", 503);
  }
}

export async function refreshGoogleAccessToken(input: {
  refreshToken: string;
  config: DriveOAuthProviderConfig;
  fetchImpl?: typeof fetch;
}): Promise<Pick<GoogleTokenResponse, "accessToken" | "expiresAt" | "tokenType">> {
  if (!input.refreshToken) throw new OAuthError("Google Drive authorization is pending.", "AUTHORIZATION_REQUIRED", 409);
  const body = new URLSearchParams({
    client_id: input.config.clientId,
    client_secret: input.config.clientSecret,
    refresh_token: input.refreshToken,
    grant_type: "refresh_token",
  });
  const response = await (input.fetchImpl || fetch)(input.config.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await parseJson(response);
  if (!response.ok || typeof payload.access_token !== "string" || !payload.access_token) throw new OAuthError("Google Drive authorization was rejected.", "AUTHORIZATION_REQUIRED", 409);
  const expiresIn = typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in) && payload.expires_in > 0 ? payload.expires_in : 3600;
  return {
    accessToken: payload.access_token,
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    tokenType: typeof payload.token_type === "string" && payload.token_type ? payload.token_type : "Bearer",
  };
}
