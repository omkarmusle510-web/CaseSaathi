import { SupabaseMetadataRepository } from "../_shared/metadata.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { authenticatedContext, storageContext } from "../_shared/supabase.ts";
import { StorageOrchestrator } from "../_shared/storage.ts";

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { client } = await authenticatedContext(request);
    const body = await request.json() as { action?: string; evidenceId?: string };
    if (!body.evidenceId || !["delete", "reconcile"].includes(body.action || "")) throw new Error("evidenceId and a supported action are required.");
    const storage = await storageContext(client);
    const operation = new StorageOrchestrator(storage.router, new SupabaseMetadataRepository(client));
    if (body.action === "delete") {
      await operation.delete(body.evidenceId);
      return json({ evidenceId: body.evidenceId, status: "deleted", message: "Provider object absence and canonical deletion state were verified." });
    }
    const status = await operation.reconcile(body.evidenceId);
    return json({ evidenceId: body.evidenceId, status, message: status === "consistent" ? "Provider and canonical metadata are consistent." : "Reconciliation found a missing or repaired provider object." });
  } catch (error) { return errorResponse(error); }
});
