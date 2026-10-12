import { SupabaseMetadataRepository } from "../_shared/metadata.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { safeFilename } from "../_shared/hash.ts";
import { authenticatedContext, storageContext } from "../_shared/supabase.ts";
import { StorageOrchestrator } from "../_shared/storage.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "GET") return json({ error: "GET required." }, 405);
    const { client } = await authenticatedContext(request);
    const evidenceId = new URL(request.url).searchParams.get("evidence_id") || "";
    if (!evidenceId) return json({ error: "evidence_id is required." }, 400);
    const storage = await storageContext(client);
    const operation = new StorageOrchestrator(storage.router, new SupabaseMetadataRepository(client));
    const file = await operation.download(evidenceId);
    return new Response(file.body, {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": file.mimeType,
        "Content-Length": String(file.sizeBytes),
        "Content-Disposition": `attachment; filename="${safeFilename(file.filename)}"`,
        "X-Zenom-Evidence-Verified": "true",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
});
