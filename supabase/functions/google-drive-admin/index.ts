import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { authenticatedContext, googleDriveAdministrator } from "../_shared/supabase.ts";
import { isGoogleDriveProvider, requireAdministrator, type GoogleDriveProvider } from "../_shared/oauth.ts";

type Body = { action?: string; provider?: string };

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    const body = await request.json() as Body;
    if (body.action !== "disconnect" || !body.provider || !isGoogleDriveProvider(body.provider)) {
      throw new Error("A supported Google Drive provider and disconnect action are required.");
    }
    await requireAdministrator(googleDriveAdministrator(client), userId);
    const { error } = await client.rpc("zenom_disconnect_google_drive_provider", { p_provider_id: body.provider as GoogleDriveProvider });
    if (error) throw new Error("Google Drive authorization could not be disconnected.");
    return json({ provider: body.provider, status: "disabled", message: "Central Google Drive authorization was disconnected." });
  } catch (error) {
    return errorResponse(error);
  }
});
