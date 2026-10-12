import { authenticatedContext, googleDriveAdministrator, storageContext } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { storageAdminCapability } from "../_shared/oauth.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    const context = await storageContext(client);
    const adminAllowed = await googleDriveAdministrator(client).isAdministrator(userId);
    const capabilities = await Promise.all(context.providers.map((provider) => provider.capabilities()));
    for (const capability of capabilities) {
      const { error } = await client.from("storage_accounts").upsert({ owner_id: userId, provider_id: capability.providerId, account_identifier: capability.accountId, authorization_status: capability.status, privacy_policy_id: context.routes.find((route) => route.providerId === capability.providerId)?.privacyPolicyId || "private-evidence-default", updated_at: new Date().toISOString() }, { onConflict: "owner_id,provider_id,account_identifier" });
      if (error) throw new Error("Storage account status could not be recorded.");
    }
    return json({
      adminCapability: storageAdminCapability(adminAllowed),
      providers: capabilities.map((capability) => ({ id: capability.providerId, accountId: capability.accountId, status: capability.status, privateAccess: capability.privateAccess, quotaModel: capability.quotaModel, reason: capability.reason || null })),
    });
  } catch (error) { return errorResponse(error); }
});
