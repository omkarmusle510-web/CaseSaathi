import { supabase, supabaseConfigured, supabaseUrl } from "./supabase.js";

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

export async function uploadEvidence({ caseId, incidentId = "", file, externalProcessingConsent = false }) {
  if (!supabaseConfigured || !supabase) {
    throw new Error("Supabase Edge Functions are unavailable until the project is configured.");
  }
  const form = new FormData();
  form.set("case_id", caseId);
  if (incidentId) form.set("incident_id", incidentId);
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

export async function listCases() {
  return invokeEdgeFunction("case-record", { action: "list_cases" });
}

export async function loadWorkspace(caseId = null) {
  return invokeEdgeFunction("case-record", { action: "get_workspace", caseId });
}

export async function getStorageStatus() {
  return invokeEdgeFunction("storage-status", { action: "status" });
}

export async function askLegalNavigator({ query, jurisdiction = "", topic = "", topK = 6 }) {
  return invokeEdgeFunction("legal-navigator", { query, jurisdiction, topic, topK });
}

export async function deleteEvidence(evidenceId) {
  return invokeEdgeFunction("evidence-action", { action: "delete", evidenceId });
}

export async function reconcileEvidence(evidenceId) {
  return invokeEdgeFunction("evidence-action", { action: "reconcile", evidenceId });
}

export async function downloadEvidence(evidenceId) {
  if (!supabaseConfigured || !supabase || !supabaseUrl) {
    throw new Error("Evidence retrieval is unavailable until the project is configured.");
  }
  const { data, error } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (error || !token) throw new Error("Sign in again before retrieving evidence.");
  const response = await fetch(`${supabaseUrl}/functions/v1/evidence-access?evidence_id=${encodeURIComponent(evidenceId)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
    },
  });
  if (!response.ok) {
    let message = "Evidence retrieval failed.";
    try {
      const payload = await response.json();
      if (payload?.error) message = payload.error;
    } catch {
      // Preserve the safe generic message when the function response is not JSON.
    }
    throw new Error(message);
  }
  return {
    blob: await response.blob(),
    filename: response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] || "evidence",
  };
}

export async function startDriveAuthorization(provider) {
  return invokeEdgeFunction("google-drive-oauth-start", { provider });
}

export async function disconnectDrive(provider) {
  return invokeEdgeFunction("google-drive-admin", { action: "disconnect", provider });
}

export async function deleteAccount() {
  return invokeEdgeFunction("account-delete", {});
}
