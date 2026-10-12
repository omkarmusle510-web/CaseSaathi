/** Server-side Google Drive credential boundary.
 *
 * Access tokens are held only for the current Edge Function invocation.  A
 * refresh token is read only from the protected token table and decrypted in
 * memory immediately before a refresh request.  Credential metadata and the
 * encrypted token payload have separate tables and separate RLS boundaries.
 */

import {
  decryptRefreshToken,
  encryptRefreshToken,
  OAuthError,
  type EncryptedRefreshToken,
  type GoogleDriveProvider,
  readOAuthEncryptionKey,
  readDriveOAuthProviderConfig,
  refreshGoogleAccessToken,
  validateRefreshTokenEncryptionKey,
} from "./oauth.ts";
import type { DriveAuth } from "./storage.ts";

type QueryBuilder = {
  select(columns: string): QueryBuilder;
  eq(column: string, value: string): QueryBuilder;
  maybeSingle(): Promise<{ data: unknown; error: { message: string } | null }>;
};

export type DriveCredentialDb = {
  from(table: string): QueryBuilder;
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
};

export type DriveCredentialMetadata = {
  id: string;
  providerId: GoogleDriveProvider;
  accountIdentifier: string;
  googleSubject: string;
  googleEmail?: string | null;
  scopes: string[];
  authorizationStatus: "ready" | "authorization_required" | "disabled" | "error";
  authorizedBy: string;
  accessTokenExpiresAt?: string | null;
  refreshTokenPresent: boolean;
};

function asMetadata(row: unknown): DriveCredentialMetadata | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  if (typeof value.id !== "string" || typeof value.provider_id !== "string" || typeof value.account_identifier !== "string" || typeof value.google_subject !== "string" || typeof value.authorized_by !== "string") return null;
  if (value.provider_id !== "google_drive_pro" && value.provider_id !== "google_drive_plus") return null;
  return {
    id: value.id,
    providerId: value.provider_id,
    accountIdentifier: value.account_identifier,
    googleSubject: value.google_subject,
    googleEmail: typeof value.google_email === "string" ? value.google_email : null,
    scopes: Array.isArray(value.scopes) ? value.scopes.filter((scope): scope is string => typeof scope === "string") : [],
    authorizationStatus: value.authorization_status === "ready" || value.authorization_status === "disabled" || value.authorization_status === "error" ? value.authorization_status : "authorization_required",
    authorizedBy: value.authorized_by,
    accessTokenExpiresAt: typeof value.access_token_expires_at === "string" ? value.access_token_expires_at : null,
    refreshTokenPresent: value.refresh_token_present === true,
  };
}

function asEncryptedToken(row: unknown): EncryptedRefreshToken | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  if (typeof value.ciphertext !== "string" || typeof value.nonce !== "string" || typeof value.encryption_key_version !== "string") return null;
  return { ciphertext: value.ciphertext, nonce: value.nonce, keyVersion: value.encryption_key_version };
}

export class SupabaseDriveCredentialStore {
  constructor(private readonly db: DriveCredentialDb) {}

  async metadata(provider: GoogleDriveProvider): Promise<DriveCredentialMetadata | null> {
    const { data, error } = await this.db.from("google_drive_credentials").select("*").eq("provider_id", provider).maybeSingle();
    if (error) throw new OAuthError("Google Drive credential metadata could not be read.", "CREDENTIAL_METADATA_UNAVAILABLE", 503);
    return asMetadata(data);
  }

  async encryptedRefreshToken(credentialId: string): Promise<EncryptedRefreshToken | null> {
    const { data, error } = await this.db.from("google_drive_oauth_tokens").select("ciphertext,nonce,encryption_key_version").eq("credential_id", credentialId).maybeSingle();
    if (error) throw new OAuthError("Google Drive authorization could not be read.", "CREDENTIAL_TOKEN_UNAVAILABLE", 503);
    return asEncryptedToken(data);
  }

  async save(input: {
    provider: GoogleDriveProvider;
    accountIdentifier: string;
    googleSubject: string;
    googleEmail?: string;
    scopes: string[];
    accessTokenExpiresAt: string;
    authorizedBy: string;
    encryptedRefreshToken?: EncryptedRefreshToken | null;
  }): Promise<void> {
    const encrypted = input.encryptedRefreshToken;
    const { error } = await this.db.rpc("zenom_store_google_drive_credential", {
      p_provider_id: input.provider,
      p_account_identifier: input.accountIdentifier,
      p_google_subject: input.googleSubject,
      p_google_email: input.googleEmail || null,
      p_scopes: input.scopes,
      p_access_token_expires_at: input.accessTokenExpiresAt,
      p_authorized_by: input.authorizedBy,
      p_refresh_token_ciphertext: encrypted?.ciphertext || null,
      p_refresh_token_nonce: encrypted?.nonce || null,
      p_encryption_key_version: encrypted?.keyVersion || null,
    });
    if (error) throw new OAuthError("Google Drive credential metadata could not be saved.", "CREDENTIAL_SAVE_FAILED", 503);
  }

  async markAuthorizationError(provider: GoogleDriveProvider): Promise<void> {
    const { error } = await this.db.rpc("zenom_mark_google_drive_authorization_error", { p_provider_id: provider });
    if (error) throw new OAuthError("Google Drive authorization status could not be updated.", "CREDENTIAL_STATUS_UPDATE_FAILED", 503);
  }
}

export type DriveAuthEnvironment = (name: string) => string | undefined;

export class DatabaseDriveAuth implements DriveAuth {
  private cachedAccessToken: { value: string; expiresAt: number } | null = null;

  constructor(
    private readonly provider: GoogleDriveProvider,
    private readonly credentials: SupabaseDriveCredentialStore,
    private readonly getEnv: DriveAuthEnvironment,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async accountIdentifier(): Promise<string> {
    const metadata = await this.credentials.metadata(this.provider);
    return metadata?.accountIdentifier || `pending:${this.provider}`;
  }

  async status(): Promise<{ authorized: boolean; reason?: string }> {
    let metadata: DriveCredentialMetadata | null;
    try {
      metadata = await this.credentials.metadata(this.provider);
    } catch {
      return { authorized: false, reason: "Google Drive OAuth backend is pending database configuration." };
    }
    if (!metadata || !metadata.refreshTokenPresent || metadata.authorizationStatus !== "ready") {
      const reason = metadata?.authorizationStatus === "error"
        ? "Google Drive reauthorization is required."
        : "Administrator Google Drive OAuth authorization is pending.";
      return { authorized: false, reason };
    }
    try {
      readDriveOAuthProviderConfig(this.provider, this.getEnv);
      const key = readOAuthEncryptionKey(this.getEnv);
      await validateRefreshTokenEncryptionKey(key);
    } catch {
      return { authorized: false, reason: "Google Drive OAuth server configuration is pending." };
    }
    return { authorized: true };
  }

  async accessToken(): Promise<string> {
    const now = Date.now();
    if (this.cachedAccessToken && this.cachedAccessToken.expiresAt > now + 30_000) return this.cachedAccessToken.value;
    const metadata = await this.credentials.metadata(this.provider);
    if (!metadata || !metadata.refreshTokenPresent || metadata.authorizationStatus !== "ready") throw new OAuthError("Google Drive authorization is pending.", "AUTHORIZATION_REQUIRED", 409);
    const config = readDriveOAuthProviderConfig(this.provider, this.getEnv);
    let keyMaterial: string;
    try {
      keyMaterial = readOAuthEncryptionKey(this.getEnv);
    } catch {
      throw new OAuthError("Google Drive OAuth server configuration is pending.", "OAUTH_CONFIGURATION_PENDING", 503);
    }
    const encrypted = await this.credentials.encryptedRefreshToken(metadata.id);
    if (!encrypted) throw new OAuthError("Google Drive authorization is pending.", "AUTHORIZATION_REQUIRED", 409);
    try {
      const refreshToken = await decryptRefreshToken(encrypted, keyMaterial);
      const refreshed = await refreshGoogleAccessToken({ refreshToken, config, fetchImpl: this.fetchImpl });
      this.cachedAccessToken = { value: refreshed.accessToken, expiresAt: new Date(refreshed.expiresAt).getTime() };
      return refreshed.accessToken;
    } catch (error) {
      if (error instanceof OAuthError && ["AUTHORIZATION_REQUIRED", "TOKEN_DECRYPTION_FAILED"].includes(error.code)) {
        try { await this.credentials.markAuthorizationError(this.provider); } catch { /* preserve the provider failure */ }
      }
      throw error;
    }
  }
}

export async function encryptIncomingRefreshToken(refreshToken: string, keyMaterial: string): Promise<EncryptedRefreshToken> {
  return encryptRefreshToken(refreshToken, keyMaterial);
}
