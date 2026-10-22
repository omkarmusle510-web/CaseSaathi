import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { GoogleDriveAdapter, SupabaseStorageAdapter, StorageRouter, UnavailableDriveAuth, type StorageRoute, type StorageProvider, type SupabaseStorageBucket, type StorageRoutingPolicy } from "./storage.ts";
import { DatabaseDriveAuth, SupabaseDriveCredentialStore } from "./drive-auth.ts";
import { OAuthError, type AdministratorAuthorizer, type GoogleDriveProvider } from "./oauth.ts";
import { sha256Hex } from "./hash.ts";

export type AuthenticatedContext = {
  userId: string;
  userEmail: string | null;
  emailVerified: boolean;
  client: SupabaseClient;
  appUnlockToken: string;
};

export async function authenticatedContext(request: Request, options: { requireAppUnlock?: boolean } = {}): Promise<AuthenticatedContext> {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) throw new Error("Authentication is required.");
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) throw new Error("Supabase function configuration is incomplete.");
  const client = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) throw new Error("Authentication could not be verified.");
  const appUnlockToken = request.headers.get("x-zenom-app-lock")?.trim() || "";
  if (options.requireAppUnlock !== false) {
    if (!appUnlockToken) throw new Error("App lock verification is required.");
    const tokenHash = await sha256Hex(new TextEncoder().encode(appUnlockToken));
    const validation = await client.rpc("zenom_validate_app_unlock", { p_token_hash: tokenHash });
    if (validation.error || validation.data !== true) throw new Error("App lock verification is required.");
  }
  const userEmail = typeof data.user.email === "string" && data.user.email.trim()
    ? data.user.email.trim().toLowerCase()
    : null;
  const emailVerified = Boolean(
    data.user.email_confirmed_at || (data.user as unknown as Record<string, unknown>).confirmed_at,
  );
  return { userId: data.user.id, userEmail, emailVerified, client, appUnlockToken };
}

function resolveServiceRoleKey(): string | undefined {
  const legacyKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();
  if (legacyKey) return legacyKey;

  const rawSecretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!rawSecretKeys) return undefined;
  try {
    const keys = JSON.parse(rawSecretKeys) as Record<string, unknown>;
    const defaultKey = keys?.default;
    return typeof defaultKey === "string" && defaultKey.trim() ? defaultKey.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = resolveServiceRoleKey();
  if (!url || !serviceRoleKey) {
    throw new OAuthError("Server-side Supabase configuration is incomplete.", "SERVICE_KEY_NOT_CONFIGURED", 503);
  }
  const options: Parameters<typeof createClient>[2] = { auth: { persistSession: false, autoRefreshToken: false } };
  // Opaque sb_secret_ keys are API keys, not JWTs. Keep them in apikey and
  // remove the Bearer copy that supabase-js would otherwise attach.
  if (serviceRoleKey.startsWith("sb_secret_")) {
    options.global = {
      headers: { apikey: serviceRoleKey },
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        if (headers.get("Authorization") === `Bearer ${serviceRoleKey}`) headers.delete("Authorization");
        headers.set("apikey", serviceRoleKey);
        return fetch(input, { ...init, headers });
      },
    };
  }
  return createClient(url, serviceRoleKey, options);
}

export function googleDriveAdministrator(client: SupabaseClient): AdministratorAuthorizer {
  return {
    async isAdministrator(userId: string): Promise<boolean> {
      const { data, error } = await client.rpc("zenom_google_drive_is_admin", { p_user_id: userId });
      if (error) throw new OAuthError("Administrator authorization could not be verified.", "ADMIN_AUTHORIZATION_UNAVAILABLE", 503);
      return data === true;
    },
  };
}

type DriveSetup = {
  auth: DatabaseDriveAuth | UnavailableDriveAuth;
  accountId: string;
  folderId?: string;
};

async function driveSetup(provider: GoogleDriveProvider, folderEnvName: string): Promise<DriveSetup> {
  const pendingAccountId = `pending:${provider}`;
  try {
    const credentials = new SupabaseDriveCredentialStore(serviceClient() as any);
    const auth = new DatabaseDriveAuth(provider, credentials, (name) => Deno.env.get(name));
    return { auth, accountId: await auth.accountIdentifier(), folderId: Deno.env.get(folderEnvName) || undefined };
  } catch {
    return {
      auth: new UnavailableDriveAuth("Google Drive OAuth backend is pending server-side configuration."),
      accountId: pendingAccountId,
      folderId: Deno.env.get(folderEnvName) || undefined,
    };
  }
}

function externalProviderFromEnvironment(): StorageRoutingPolicy["externalProviderId"] {
  const configured = Deno.env.get("ZENOM_EXTERNAL_STORAGE_PROVIDER");
  return configured === "google_drive_pro" || configured === "google_drive_plus" ? configured : null;
}

export async function storageContext(client: SupabaseClient): Promise<{ router: StorageRouter; providers: StorageProvider[]; routes: StorageRoute[]; policy: StorageRoutingPolicy }> {
  const bucket = client.storage.from("zenom-evidence") as unknown as SupabaseStorageBucket;
  const supabaseAccount = Deno.env.get("SUPABASE_PROJECT_REF") || "pending:supabase_storage";
  const supabaseProvider = new SupabaseStorageAdapter(bucket, "zenom-evidence", supabaseAccount);
  const [proSetup, plusSetup] = await Promise.all([
    driveSetup("google_drive_pro", "GOOGLE_DRIVE_PRO_FOLDER_ID"),
    driveSetup("google_drive_plus", "GOOGLE_DRIVE_PLUS_FOLDER_ID"),
  ]);
  const pro = new GoogleDriveAdapter({ providerId: "google_drive_pro", accountId: proSetup.accountId, folderId: proSetup.folderId, auth: proSetup.auth });
  const plus = new GoogleDriveAdapter({ providerId: "google_drive_plus", accountId: plusSetup.accountId, folderId: plusSetup.folderId, auth: plusSetup.auth });
  const providers = [supabaseProvider, pro, plus];
  const externalProviderId = externalProviderFromEnvironment();
  const externalEnabled = Deno.env.get("ZENOM_ENABLE_EXTERNAL_STORAGE") === "true" && externalProviderId !== null;
  const proStatus = await pro.capabilities();
  const plusStatus = await plus.capabilities();
  const routes: StorageRoute[] = [
    { providerId: "supabase_storage", accountId: supabaseAccount, enabled: true, authorized: true, requiresExternalConsent: false, privacyPolicyId: "private-supabase-evidence" },
    { providerId: "google_drive_pro", accountId: proSetup.accountId, enabled: externalEnabled && externalProviderId === "google_drive_pro", authorized: proStatus.status === "ready", requiresExternalConsent: true, privacyPolicyId: "explicit-external-evidence-consent" },
    { providerId: "google_drive_plus", accountId: plusSetup.accountId, enabled: externalEnabled && externalProviderId === "google_drive_plus", authorized: plusStatus.status === "ready", requiresExternalConsent: true, privacyPolicyId: "explicit-external-evidence-consent" },
  ];
  const policy: StorageRoutingPolicy = {
    defaultProviderId: "supabase_storage",
    externalProviderId,
    externalEnabled,
    externalConsentRequired: true,
    privacyPolicyId: "explicit-external-evidence-consent",
  };
  return { router: new StorageRouter(providers, routes), providers, routes, policy };
}
