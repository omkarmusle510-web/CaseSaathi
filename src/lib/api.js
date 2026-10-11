import { supabase, supabaseConfigured } from "./supabase.js";

export async function invokeEdgeFunction(name, body, options = {}) {
  if (!supabaseConfigured || !supabase) {
    throw new Error("Supabase Edge Functions are unavailable until the project is configured.");
  }
  const { data, error } = await supabase.functions.invoke(name, {
    body,
    ...options,
  });
  if (error) throw new Error(error.message || `The ${name} operation failed.`);
  return data;
}

export async function createCaseRecord({ title, description = "" }) {
  return invokeEdgeFunction("case-record", {
    action: "create_case",
    title,
    description,
  });
}

export async function addIncident({ caseId, title, occurredAt, description = "" }) {
  return invokeEdgeFunction("case-record", {
    action: "create_incident",
    caseId,
    title,
    occurredAt: occurredAt || null,
    description,
  });
}

export async function addTimelineEvent({ caseId, incidentId = null, label, happenedAt, certainty }) {
  return invokeEdgeFunction("case-record", {
    action: "create_timeline_event",
    caseId,
    incidentId,
    label,
    happenedAt: happenedAt || null,
    certainty,
  });
}

export async function uploadEvidence({ caseId, incidentId = "", providerId, file, externalProcessingConsent = false }) {
  if (!supabaseConfigured || !supabase) {
    throw new Error("Supabase Edge Functions are unavailable until the project is configured.");
  }
  const form = new FormData();
  form.set("case_id", caseId);
  if (incidentId) form.set("incident_id", incidentId);
  form.set("provider_id", providerId);
  form.set("external_processing_consent", String(externalProcessingConsent));
  form.set("file", file, file.name);
  const { data, error } = await supabase.functions.invoke("evidence", {
    body: form,
  });
  if (error) throw new Error(error.message || "Evidence upload failed.");
  return data;
}

export async function listCaseRecord(caseId) {
  return invokeEdgeFunction("case-record", { action: "get_case", caseId });
}

export async function getStorageStatus() {
  return invokeEdgeFunction("storage-status", { action: "status" });
}

export async function deleteEvidence(evidenceId) {
  return invokeEdgeFunction("evidence-action", { action: "delete", evidenceId });
}

export async function reconcileEvidence(evidenceId) {
  return invokeEdgeFunction("evidence-action", { action: "reconcile", evidenceId });
}
