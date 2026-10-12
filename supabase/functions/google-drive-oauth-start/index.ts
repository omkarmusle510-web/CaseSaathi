import {
  createAuthorizationRequest,
  isGoogleDriveProvider,
  readDriveOAuthProviderConfig,
  readOAuthCallbackUrl,
  readOAuthEncryptionKey,
  requireAdministrator,
  SupabaseOAuthStateStore,
  validateRefreshTokenEncryptionKey,
} from "../_shared/oauth.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { authenticatedContext, googleDriveAdministrator, serviceClient } from "../_shared/supabase.ts";

type StartBody = { provider?: string };

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    const body = await request.json() as StartBody;
    if (!body.provider || !isGoogleDriveProvider(body.provider)) throw new Error("A supported Google Drive provider is required.");
    const administrator = googleDriveAdministrator(client);
    await requireAdministrator(administrator, userId);

    // Validate every server-side prerequisite before issuing a state value or
    // sending an administrator to Google.  The key itself is never returned.
    const encryptionKey = readOAuthEncryptionKey((name) => Deno.env.get(name));
    await validateRefreshTokenEncryptionKey(encryptionKey);
    const config = readDriveOAuthProviderConfig(body.provider, (name) => Deno.env.get(name));
    const redirectUri = readOAuthCallbackUrl((name) => Deno.env.get(name));
    const stateStore = new SupabaseOAuthStateStore(serviceClient() as any);
    const result = await createAuthorizationRequest({
      provider: body.provider,
      administratorId: userId,
      redirectUri,
      stateStore,
      administrator,
    }, config);
    return json({ provider: body.provider, authorizationUrl: result.authorizationUrl, expiresAt: result.expiresAt });
  } catch (error) {
    return errorResponse(error);
  }
});
