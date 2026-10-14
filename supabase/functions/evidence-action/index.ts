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
    const message = status === "consistent"
      ? "Provider bytes and canonical metadata are consistent."
      : status === "repaired"
        ? "The provider object was verified and canonical metadata was repaired."
        : status === "missing"
          ? "The provider object is missing; canonical metadata remains flagged for review."
          : status === "mismatch"
            ? "The provider object bytes do not match the canonical SHA-256 or size."
            : "The provider could not be verified; canonical metadata remains flagged for review.";
    return json({ evidenceId: body.evidenceId, status, message });
  } catch (error) { return errorResponse(error); }
});
