import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { GoogleDriveAdapter, SupabaseStorageAdapter, StorageRouter, type DriveAuth, type StorageRoute, type StorageProvider, type SupabaseStorageBucket } from "./storage.ts";

export type AuthenticatedContext = { userId: string; client: SupabaseClient };

export async function authenticatedContext(request: Request): Promise<AuthenticatedContext> {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!token) throw new Error("Authentication is required.");
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) throw new Error("Supabase function configuration is incomplete.");
  const client = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) throw new Error("Authentication could not be verified.");
  return { userId: data.user.id, client };
}

class EnvironmentDriveAuth implements DriveAuth {
  constructor(private readonly tokenEnvName: string, private readonly accountId: string) {}

  async status() {
    const token = Deno.env.get(this.tokenEnvName);
    if (!token) return { authorized: false, reason: `${this.tokenEnvName} is not configured; explicit Google OAuth authorization is pending.` };
    return { authorized: true };
  }

  async accessToken() {
    const token = Deno.env.get(this.tokenEnvName);
    if (!token) throw new Error(`Explicit authorization is required for ${this.accountId}.`);
    return token;
  }
}

export async function storageContext(client: SupabaseClient): Promise<{ router: StorageRouter; providers: StorageProvider[]; routes: StorageRoute[] }> {
  const bucket = client.storage.from("zenom-evidence") as unknown as SupabaseStorageBucket;
  const supabaseAccount = Deno.env.get("SUPABASE_PROJECT_REF") || "supabase-project";
  const supabaseProvider = new SupabaseStorageAdapter(bucket, "zenom-evidence", supabaseAccount);
  const proAccount = Deno.env.get("GOOGLE_DRIVE_PRO_ACCOUNT_ID") || "google-drive-pro-account-not-configured";
  const plusAccount = Deno.env.get("GOOGLE_DRIVE_PLUS_ACCOUNT_ID") || "google-drive-plus-account-not-configured";
  const pro = new GoogleDriveAdapter({ providerId: "google_drive_pro", accountId: proAccount, folderId: Deno.env.get("GOOGLE_DRIVE_PRO_FOLDER_ID"), auth: new EnvironmentDriveAuth("GOOGLE_DRIVE_PRO_ACCESS_TOKEN", proAccount) });
  const plus = new GoogleDriveAdapter({ providerId: "google_drive_plus", accountId: plusAccount, folderId: Deno.env.get("GOOGLE_DRIVE_PLUS_FOLDER_ID"), auth: new EnvironmentDriveAuth("GOOGLE_DRIVE_PLUS_ACCESS_TOKEN", plusAccount) });
  const providers = [supabaseProvider, pro, plus];
  const proStatus = await pro.capabilities();
  const plusStatus = await plus.capabilities();
  const routes: StorageRoute[] = [
    { providerId: "supabase_storage", accountId: supabaseAccount, enabled: true, authorized: true, requiresExternalConsent: false, privacyPolicyId: "private-supabase-evidence" },
    { providerId: "google_drive_pro", accountId: proAccount, enabled: true, authorized: proStatus.status === "ready", requiresExternalConsent: true, privacyPolicyId: "explicit-external-evidence-consent" },
    { providerId: "google_drive_plus", accountId: plusAccount, enabled: true, authorized: plusStatus.status === "ready", requiresExternalConsent: true, privacyPolicyId: "explicit-external-evidence-consent" },
  ];
  return { router: new StorageRouter(providers, routes), providers, routes };
}
