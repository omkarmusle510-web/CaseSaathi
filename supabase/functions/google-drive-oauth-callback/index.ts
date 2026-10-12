import {
  AdministratorAuthorizationError,
  encryptRefreshToken,
  exchangeAuthorizationCode,
  fetchGoogleAccountIdentity,
  OAuthError,
  readDriveOAuthProviderConfig,
  readOAuthCallbackUrl,
  readOAuthEncryptionKey,
  sha256Hex,
  SupabaseOAuthStateStore,
  validateRefreshTokenEncryptionKey,
} from "../_shared/oauth.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { SupabaseDriveCredentialStore } from "../_shared/drive-auth.ts";
import { serviceClient } from "../_shared/supabase.ts";

async function activeAdministrator(db: any, userId: string): Promise<boolean> {
  const { data, error } = await db
    .from("google_drive_admins")
    .select("user_id")
    .eq("user_id", userId)
    .eq("active", true)
    .maybeSingle();
  if (error) throw new OAuthError("Administrator authorization could not be verified.", "ADMIN_AUTHORIZATION_UNAVAILABLE", 503);
  return Boolean(data);
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "GET") return json({ error: "GET required." }, 405);
    const url = new URL(request.url);
    const rawState = url.searchParams.get("state") || "";
    if (!rawState) throw new OAuthError("OAuth state is invalid or expired.", "OAUTH_STATE_INVALID", 400);

    const db = serviceClient();
    const stateStore = new SupabaseOAuthStateStore(db as any);
    // Only the SHA-256 state digest is sent to the database.  The raw state is
    // used once to authenticate this callback and is never persisted or echoed.
    const state = await stateStore.consume(await sha256Hex(rawState), new Date());
    if (!state) throw new OAuthError("OAuth state is invalid or expired.", "OAUTH_STATE_INVALID", 400);
    if (!(await activeAdministrator(db, state.administratorId))) throw new AdministratorAuthorizationError();

    const configuredRedirectUri = readOAuthCallbackUrl((name) => Deno.env.get(name));
    if (configuredRedirectUri !== state.redirectUri) throw new OAuthError("Google Drive OAuth callback configuration changed; authorization is pending.", "OAUTH_CONFIGURATION_PENDING", 503);

    const providerError = url.searchParams.get("error");
    if (providerError) throw new OAuthError("Google Drive authorization was canceled.", "OAUTH_DENIED", 400);
    const code = url.searchParams.get("code") || "";
    if (!code) throw new OAuthError("Google authorization code is missing.", "OAUTH_CODE_MISSING", 400);

    const encryptionKey = readOAuthEncryptionKey((name) => Deno.env.get(name));
    await validateRefreshTokenEncryptionKey(encryptionKey);
    const config = readDriveOAuthProviderConfig(state.provider, (name) => Deno.env.get(name));
    const credentials = new SupabaseDriveCredentialStore(db as any);
    const existing = await credentials.metadata(state.provider);
    const tokens = await exchangeAuthorizationCode({ code, redirectUri: state.redirectUri, config });
    const identity = await fetchGoogleAccountIdentity(tokens.accessToken);
    const encryptedRefreshToken = tokens.refreshToken
      ? await encryptRefreshToken(tokens.refreshToken, encryptionKey)
      : null;
    if (!encryptedRefreshToken && !existing?.refreshTokenPresent) {
      throw new OAuthError("Google authorization did not provide a refresh-token grant; authorization is pending.", "REFRESH_TOKEN_MISSING", 502);
    }

    await credentials.save({
      provider: state.provider,
      accountIdentifier: `google:${identity.subject}`,
      googleSubject: identity.subject,
      googleEmail: identity.email,
      scopes: ["https://www.googleapis.com/auth/drive.file", "openid", "email", "profile"],
      accessTokenExpiresAt: tokens.expiresAt,
      authorizedBy: state.administratorId,
      encryptedRefreshToken,
    });
    return json({ provider: state.provider, status: "authorized", accountIdentifier: `google:${identity.subject}`, authorizationStatus: "ready" });
  } catch (error) {
    return errorResponse(error);
  }
});
