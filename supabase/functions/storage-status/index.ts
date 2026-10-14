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
    const defaultCapability = capabilities.find((capability) => capability.providerId === context.policy.defaultProviderId);
    const externalCapability = context.policy.externalProviderId
      ? capabilities.find((capability) => capability.providerId === context.policy.externalProviderId)
      : null;
    return json({
      adminCapability: storageAdminCapability(adminAllowed),
      defaultStorage: defaultCapability ? {
        id: defaultCapability.providerId,
        status: defaultCapability.status,
        privateAccess: defaultCapability.privateAccess,
        quotaModel: defaultCapability.quotaModel,
        reason: defaultCapability.reason || null,
      } : null,
      externalRouting: {
        enabledByPolicy: context.policy.externalEnabled,
        consentRequired: context.policy.externalConsentRequired,
        providerId: context.policy.externalProviderId,
        status: externalCapability?.status || "not_configured",
        reason: externalCapability?.reason || (context.policy.externalProviderId ? null : "No external provider has been enabled by server policy."),
        privacyPolicyId: context.policy.privacyPolicyId,
      },
      ...(adminAllowed ? {
        providers: capabilities.map((capability) => ({ id: capability.providerId, accountId: capability.accountId, status: capability.status, privateAccess: capability.privateAccess, quotaModel: capability.quotaModel, reason: capability.reason || null })),
      } : {}),
    });
  } catch (error) { return errorResponse(error); }
});
