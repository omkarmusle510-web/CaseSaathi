import { appUnlockHeaders, clearAppUnlockToken, setAppUnlockToken, supabase, supabaseConfigured, supabaseUrl } from "./supabase.js";

export async function invokeEdgeFunction(name, body, options = {}) {
  if (!supabaseConfigured || !supabase) {
    throw new Error("Supabase Edge Functions are unavailable until the project is configured.");
  }
  const { headers: optionHeaders, ...otherOptions } = options;
  const { data, error } = await supabase.functions.invoke(name, {
    body,
    ...otherOptions,
    headers: { ...appUnlockHeaders(), ...(optionHeaders || {}) },
  });
  if (error) throw createFunctionError(await safeFunctionError(error, name));
  return data;
}

function createFunctionError(message) {
  const error = new Error(message);
  if (/app lock verification is required/i.test(message)) error.code = "APP_UNLOCK_REQUIRED";
  return error;
}

export function isAppUnlockRequiredError(error) {
  return error?.code === "APP_UNLOCK_REQUIRED" || /app lock verification is required/i.test(error?.message || "");
}

async function safeFunctionError(error, name) {
  try {
    const context = error?.context;
    if (context && typeof context.clone === "function") {
      const payload = await context.clone().json();
      if (typeof payload?.error === "string" && payload.error) return payload.error;
    }
  } catch {
    // Keep the generic client error when the response body is unavailable.
  }
  return error?.message || `The ${name} operation failed.`;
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
    headers: appUnlockHeaders(),
  });
  if (error) throw createFunctionError(await safeFunctionError(error, "evidence"));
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
      ...appUnlockHeaders(),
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
    throw createFunctionError(message);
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

export async function getSecurityStatus() {
  return invokeEdgeFunction("security", { action: "status" });
}

export async function getProfile({ reveal = false } = {}) {
  return invokeEdgeFunction("security", { action: "profile", reveal });
}

export async function updateProfilePhone(phone) {
  return invokeEdgeFunction("security", { action: "update_profile_phone", phone });
}

export async function setupAppPin({ pin, confirmation, phone = "", locationConsent = false, discoverableByEmail = true }) {
  const result = await invokeEdgeFunction("security", {
    action: "setup_pin",
    pin,
    confirmation,
    phone,
    locationConsent,
    discoverableByEmail,
  });
  if (result?.appUnlockToken) setAppUnlockToken(result.appUnlockToken);
  return result;
}

export async function setLocationConsent(enabled) {
  return invokeEdgeFunction("security", { action: "set_location_consent", enabled });
}

export async function setTrustedDiscoveryPreferences({ discoverableByEmail, discoverableByPhone, discoveryPhone }) {
  return invokeEdgeFunction("security", {
    action: "set_discovery_preferences",
    ...(discoverableByEmail === undefined ? {} : { discoverableByEmail }),
    ...(discoverableByPhone === undefined ? {} : { discoverableByPhone }),
    ...(discoveryPhone === undefined ? {} : { discoveryPhone }),
  });
}

export async function verifyAppPin(pin) {
  const result = await invokeEdgeFunction("security", { action: "verify_pin", pin });
  if (result?.appUnlockToken) setAppUnlockToken(result.appUnlockToken);
  return result;
}

export async function lockApp() {
  try {
    return await invokeEdgeFunction("security", { action: "lock" });
  } finally {
    clearAppUnlockToken();
  }
}

export async function triggerEmergency(idempotencyKey) {
  return invokeEdgeFunction("security", { action: "trigger_emergency", idempotencyKey });
}

export async function requestEmergencyRecovery() {
  return invokeEdgeFunction("security", { action: "request_recovery" });
}

export async function redeemEmergencyRecoveryCode(code) {
  const result = await invokeEdgeFunction("security", { action: "redeem_recovery", code });
  if (result?.appUnlockToken) setAppUnlockToken(result.appUnlockToken);
  return result;
}

export async function inviteTrustedContact({ name, email = "", phone = "", relationship = "" }) {
  return invokeEdgeFunction("security", {
    action: "invite_contact",
    name,
    email,
    phone,
    relationship,
  });
}

export async function revokeTrustedContact(contactId) {
  return invokeEdgeFunction("security", { action: "revoke_contact", contactId });
}

export async function acceptTrustedRequest(contactId) {
  return invokeEdgeFunction("security", { action: "accept_request", contactId });
}

export async function declineTrustedRequest(contactId) {
  return invokeEdgeFunction("security", { action: "decline_request", contactId });
}

export async function askTrustedCircleSupport({ message, contactIds = [], confirmed = false }) {
  return invokeEdgeFunction("security", {
    action: "ask_support",
    message,
    contactIds,
    confirmed,
  });
}

export async function listNotifications({ limit = 20, cursor = null } = {}) {
  return invokeEdgeFunction("notifications", {
    action: "inbox_list",
    limit,
    ...(cursor ? { cursor } : {}),
  });
}

export async function updateNotification({ notificationId, read, acknowledged }) {
  return invokeEdgeFunction("notifications", {
    action: "inbox_update",
    notificationId,
    ...(read === undefined ? {} : { read }),
    ...(acknowledged === undefined ? {} : { acknowledged }),
  });
}

export async function getNotificationPreferences() {
  return invokeEdgeFunction("notifications", { action: "preferences_get" });
}

export async function updateNotificationPreferences(preferences) {
  return invokeEdgeFunction("notifications", { action: "preferences_update", ...preferences });
}

export async function revokeNotificationDevice(deviceId) {
  return invokeEdgeFunction("notifications", { action: "device_revoke", deviceId });
}

export async function listNotificationDeliveries(notificationId) {
  return invokeEdgeFunction("notifications", { action: "delivery_list", notificationId });
}

export async function updateEmergencyLocation({ eventId, status, latitude, longitude, accuracyMeters, capturedAt, stale = false }) {
  return invokeEdgeFunction("security", {
    action: "update_emergency_location",
    eventId,
    status,
    latitude,
    longitude,
    accuracyMeters,
    capturedAt,
    stale,
  });
}

export async function acceptTrustedInvitation({ token }) {
  return invokeEdgeFunction("security", { action: "accept_invitation", token });
}
