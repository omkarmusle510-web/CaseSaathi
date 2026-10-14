import { SupabaseMetadataRepository } from "../_shared/metadata.ts";
import { corsHeaders, errorResponse, json, requireText } from "../_shared/http.ts";
import { safeFilename, safeMimeType, sha256Hex, validateEvidenceType } from "../_shared/hash.ts";
import { authenticatedContext, storageContext } from "../_shared/supabase.ts";
import { StorageError, StorageOrchestrator } from "../_shared/storage.ts";

const MAX_FILE_BYTES = Number(Deno.env.get("ZENOM_MAX_FILE_BYTES") || 25 * 1024 * 1024);

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const { userId, client } = await authenticatedContext(request);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new Error("A file is required.");
    if (file.size <= 0 || file.size > MAX_FILE_BYTES) throw new Error(`File must be between 1 byte and ${MAX_FILE_BYTES} bytes.`);
    const caseId = requireText(form.get("case_id"), "case_id");
    const incidentId = typeof form.get("incident_id") === "string" && String(form.get("incident_id")).trim() ? String(form.get("incident_id")).trim() : null;
    const externalProcessingConsent = form.get("external_processing_consent") === "true";
    const safeName = safeFilename(file.name);
    const mimeType = safeMimeType(file.type);
    validateEvidenceType(safeName, mimeType);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = await sha256Hex(bytes);
    const evidenceId = crypto.randomUUID();
    const storage = await storageContext(client);
    const providerId = externalProcessingConsent
      ? storage.policy.externalEnabled && storage.policy.externalProviderId
        ? storage.policy.externalProviderId
        : null
      : storage.policy.defaultProviderId;
    if (!providerId) {
      throw new StorageError(
        "External evidence routing is not enabled by the current server policy.",
        "EXTERNAL_STORAGE_DISABLED",
      );
    }
    const repository = new SupabaseMetadataRepository(client);
    const orchestrator = new StorageOrchestrator(storage.router, repository);
    const result = await orchestrator.upload({ evidenceId, userId, caseId, incidentId, filename: safeName, mimeType, sizeBytes: file.size, sha256, content: bytes, providerId }, { externalProcessingConsent });
    return json({ ...result, sha256, sizeBytes: file.size, routingPolicy: storage.policy.externalEnabled ? "approved_external_consent" : "private_zenom_storage" }, result.status === "reconciliation_required" ? 202 : 200);
  } catch (error) { return errorResponse(error); }
});
