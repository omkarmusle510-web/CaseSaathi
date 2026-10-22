import { authenticatedContext, serviceClient } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { processNotificationJobs } from "../_shared/notification-engine.ts";
import {
  assertSixDigitPin,
  createPinSecret,
  derivePinHash,
  hashOpaqueValue,
  maskPhone,
  normalizePhone,
  randomBase64Url,
  INVITATION_TTL_HOURS,
  APP_UNLOCK_TTL_MINUTES,
} from "../_shared/app-lock.ts";

type Body = Record<string, unknown>;
type Database = ReturnType<typeof serviceClient>;

type SecurityProfile = {
  owner_id: string;
  pin_salt: string;
  pin_hash: string;
  pin_iterations: number;
  consecutive_failures: number;
  lockout_until: string | null;
  location_consent: boolean;
};

type ContactRow = {
  id: string;
  owner_id: string;
  name: string;
  relationship: string;
  phone_e164: string;
  status: "pending" | "accepted" | "revoked";
  phone_verified_at: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  recipient_user_id: string | null;
  linked_at: string | null;
  created_at: string;
};

function stringValue(body: Body, field: string, maxLength = 2000): string {
  const value = body[field];
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} is required.`);
  if (trimmed.length > maxLength) throw new Error(`${field} is too long.`);
  return trimmed;
}

function optionalString(body: Body, field: string, maxLength = 2000): string {
  const value = body[field];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new Error(`${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) throw new Error(`${field} is too long.`);
  return trimmed;
}

function booleanValue(body: Body, field: string, fallback = false): boolean {
  const value = body[field];
  return value === undefined ? fallback : value === true;
}

// PostgREST error codes/messages describe schema or permission problems, never
// credentials. Log them and expose only the short code to the caller.
function dbFailure(message: string, error: { code?: string; message?: string }): Error {
  console.error("security database error", error.code ?? "unknown", error.message ?? "");
  return new Error(error.code ? `${message} (database code ${error.code})` : message);
}

function contactProjection(contact: ContactRow, invitation?: Record<string, unknown> | null) {
  return {
    id: contact.id,
    name: contact.name,
    relationship: contact.relationship,
    phone: maskPhone(contact.phone_e164),
    status: contact.status,
    phoneVerified: Boolean(contact.phone_verified_at),
    recipientLinked: Boolean(contact.recipient_user_id && contact.linked_at),
    acceptedAt: contact.accepted_at,
    createdAt: contact.created_at,
    invitation: invitation
      ? {
          expiresAt: invitation.expires_at || null,
          deliveryStatus: invitation.delivery_status || "queued",
          invitationUrl: invitation.invitation_url || null,
          lastSentAt: invitation.last_sent_at || null,
        }
      : null,
  };
}

async function loadProfile(db: Database, ownerId: string): Promise<SecurityProfile | null> {
  const result = await db
    .from("zenom_security_profiles")
    .select("owner_id,pin_salt,pin_hash,pin_iterations,consecutive_failures,lockout_until,location_consent")
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (result.error) throw dbFailure("Security configuration could not be checked.", result.error);
  return result.data as SecurityProfile | null;
}

async function loadContacts(db: Database, ownerId: string): Promise<ContactRow[]> {
  const result = await db
    .from("trusted_contacts")
    .select("id,owner_id,name,relationship,phone_e164,status,phone_verified_at,accepted_at,revoked_at,recipient_user_id,linked_at,created_at")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });
  if (result.error) throw dbFailure("Trusted Circle contacts could not be loaded.", result.error);
  return (Array.isArray(result.data) ? result.data : []) as ContactRow[];
}

async function latestInvitations(db: Database, contacts: ContactRow[]): Promise<Map<string, Record<string, unknown>>> {
  const ids = contacts.map((contact) => contact.id);
  if (!ids.length) return new Map();
  const result = await db
    .from("trusted_contact_invitations")
    .select("contact_id,expires_at,delivery_status,last_sent_at,created_at")
    .in("contact_id", ids)
    .order("created_at", { ascending: false });
  if (result.error) throw new Error("Trusted Circle invitation state could not be loaded.");
  const map = new Map<string, Record<string, unknown>>();
  for (const row of (Array.isArray(result.data) ? result.data : []) as Array<Record<string, unknown>>) {
    const id = typeof row.contact_id === "string" ? row.contact_id : "";
    if (id && !map.has(id)) map.set(id, row);
  }
  return map;
}

async function securityStatus(db: Database, ownerId: string) {
  const [profile, contacts] = await Promise.all([loadProfile(db, ownerId), loadContacts(db, ownerId)]);
  const invitations = await latestInvitations(db, contacts);
  const linkedRecipient = await db.from("trusted_contacts")
    .select("id,owner_id")
    .eq("recipient_user_id", ownerId)
    .eq("status", "accepted")
    .limit(1);
  if (linkedRecipient.error) throw new Error("Trusted Circle identity could not be checked.");
  if (!profile && Array.isArray(linkedRecipient.data) && linkedRecipient.data[0]?.id) {
    return {
      pinConfigured: false,
      trustedContactCount: 0,
      setupComplete: true,
      recipientOnly: true,
      locationConsent: false,
      locked: false,
      contacts: [],
    };
  }
  const acceptedVerified = contacts.filter((contact) => contact.status === "accepted" && Boolean(contact.recipient_user_id && contact.linked_at));
  const locked = Boolean(profile?.lockout_until && new Date(profile.lockout_until).getTime() > Date.now());
  return {
    pinConfigured: Boolean(profile),
    trustedContactCount: acceptedVerified.length,
    setupComplete: Boolean(profile && acceptedVerified.length > 0),
    recipientOnly: false,
    locationConsent: profile?.location_consent === true,
    locked,
    contacts: contacts.map((contact) => contactProjection(contact, invitations.get(contact.id) || null)),
  };
}

async function setupPin(db: Database, ownerId: string, body: Body) {
  const pin = body.pin;
  const confirmation = body.confirmation;
  assertSixDigitPin(pin, "PIN");
  assertSixDigitPin(confirmation, "PIN confirmation");
  if (pin !== confirmation) throw new Error("PIN confirmation does not match.");
  const current = await loadProfile(db, ownerId);
  const secret = await createPinSecret(pin);
  const locationConsent = body.locationConsent === undefined ? current?.location_consent === true : body.locationConsent === true;
  const result = await db.from("zenom_security_profiles").upsert({
    owner_id: ownerId,
    pin_salt: secret.salt,
    pin_hash: secret.hash,
    pin_iterations: secret.iterations,
    consecutive_failures: 0,
    last_attempt_at: null,
    lockout_until: null,
    lock_episode_id: null,
    location_consent: locationConsent,
    updated_at: new Date().toISOString(),
  }, { onConflict: "owner_id" });
  if (result.error) throw new Error("The app PIN could not be saved.");
  return { status: "configured", ...(await securityStatus(db, ownerId)) };
}

async function setLocationConsent(db: Database, ownerId: string, body: Body) {
  const profile = await loadProfile(db, ownerId);
  if (!profile) throw new Error("Set up the six-digit app PIN before choosing location consent.");
  const result = await db.from("zenom_security_profiles").update({
    location_consent: body.enabled === true,
    updated_at: new Date().toISOString(),
  }).eq("owner_id", ownerId);
  if (result.error) throw new Error("Location consent could not be saved.");
  return securityStatus(db, ownerId);
}

async function inviteContact(db: Database, ownerId: string, body: Body) {
  const profile = await loadProfile(db, ownerId);
  if (!profile) throw new Error("Set up the six-digit app PIN before inviting a trusted contact.");
  const name = stringValue(body, "name", 120);
  const relationship = optionalString(body, "relationship", 120);
  const phone = normalizePhone(body.phone);
  const existingResult = await db.from("trusted_contacts").select("id,status").eq("owner_id", ownerId).eq("phone_e164", phone).maybeSingle();
  if (existingResult.error) throw new Error("The trusted contact could not be checked.");
  let contactId: string;
  if (existingResult.data?.id) {
    if (existingResult.data.status === "accepted") throw new Error("A trusted contact with this phone number already exists.");
    const restored = await db.from("trusted_contacts").update({ name, relationship, status: "pending", revoked_at: null, phone_verified_at: null, accepted_at: null, recipient_user_id: null, linked_at: null, updated_at: new Date().toISOString() }).eq("id", existingResult.data.id).eq("owner_id", ownerId).select("id").single();
    if (restored.error || !restored.data?.id) throw new Error("The trusted contact could not be restored.");
    contactId = String(restored.data.id);
  } else {
    const created = await db.from("trusted_contacts").insert({ owner_id: ownerId, name, relationship, phone_e164: phone, status: "pending" }).select("id").single();
    if (created.error || !created.data?.id) throw new Error("The trusted contact could not be created.");
    contactId = String(created.data.id);
  }

  await db.from("trusted_contact_invitations").update({ expires_at: new Date().toISOString() }).eq("contact_id", contactId).is("accepted_at", null).gt("expires_at", new Date().toISOString());
  const token = randomBase64Url(32);
  const internalVerifier = randomBase64Url(24);
  const invitation = await db.from("trusted_contact_invitations").insert({
    contact_id: contactId,
    owner_id: ownerId,
    token_hash: await hashOpaqueValue(token),
    verification_code_hash: await hashOpaqueValue(internalVerifier),
    expires_at: new Date(Date.now() + INVITATION_TTL_HOURS * 60 * 60 * 1000).toISOString(),
    delivery_status: "queued",
  }).select("id,expires_at").single();
  if (invitation.error || !invitation.data?.id) throw new Error("The trusted contact invitation could not be created.");

  const inviteBase = Deno.env.get("ZENOM_TRUSTED_CIRCLE_INVITE_URL")?.trim() || Deno.env.get("ZENOM_WEB_ORIGIN")?.trim() || "";
  const invitationUrl = inviteBase
    ? `${inviteBase.replace(/[#?].*$/, "").replace(/\/$/, "")}/#invite?token=${encodeURIComponent(token)}`
    : null;
  await db.from("trusted_contact_invitations").update({
    delivery_status: "queued",
    provider_message_id: null,
    last_error_code: "manual_share_required",
    last_sent_at: null,
  }).eq("id", invitation.data.id);
  const contacts = await loadContacts(db, ownerId);
  const contact = contacts.find((item) => item.id === contactId);
  return {
    contact: contact ? contactProjection(contact, { expires_at: invitation.data.expires_at, delivery_status: "queued", invitation_url: invitationUrl, last_sent_at: null }) : null,
    invitationUrl,
    delivery: { status: "queued", errorCode: "manual_share_required" },
  };
}

async function revokeContact(db: Database, ownerId: string, body: Body) {
  const id = stringValue(body, "contactId", 80);
  const result = await db.from("trusted_contacts").update({ status: "revoked", revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id).eq("owner_id", ownerId).select("id").maybeSingle();
  if (result.error || !result.data?.id) throw new Error("The trusted contact could not be revoked.");
  return securityStatus(db, ownerId);
}

async function acceptInvitation(db: Database, body: Body, recipientUserId: string) {
  const token = stringValue(body, "token", 500);
  const result = await db.rpc("zenom_link_trusted_invitation", {
    p_token_hash: await hashOpaqueValue(token),
    p_recipient_user_id: recipientUserId,
  });
  if (result.error) throw new Error("The invitation could not be linked to this Zenom account.");
  const status = result.data && typeof result.data === "object" ? (result.data as { status?: unknown }).status : null;
  if (status === "accepted") return { status: "accepted", message: "Your Zenom account is now linked to this Trusted Circle invitation." };
  throw new Error("This invitation is expired, revoked, already linked, or unavailable.");
}

async function verifyPin(db: Database, ownerId: string, body: Body) {
  const pin = body.pin;
  assertSixDigitPin(pin, "PIN");
  const profile = await loadProfile(db, ownerId);
  if (!profile) return { status: "setup_required", setupComplete: false };
  const contacts = await loadContacts(db, ownerId);
  if (!contacts.some((contact) => contact.status === "accepted" && Boolean(contact.recipient_user_id && contact.linked_at))) {
    return { status: "setup_required", setupComplete: false };
  }
  const candidateHash = await derivePinHash(pin, profile.pin_salt, profile.pin_iterations);
  const result = await db.rpc("zenom_record_app_pin_attempt", { p_owner_id: ownerId, p_candidate_hash: candidateHash });
  if (result.error || !result.data || typeof result.data !== "object") throw new Error("PIN verification is unavailable.");
  const data = result.data as { status?: string; triggeredEmergency?: boolean; eventId?: string; referenceCode?: string };
  if (data.eventId) await processNotificationJobs(db, { ownerId, eventId: data.eventId });
  let appUnlockToken: string | null = null;
  if (data.status === "success") {
    appUnlockToken = randomBase64Url(32);
    const issued = await db.from("zenom_app_unlock_sessions").insert({
      owner_id: ownerId,
      token_hash: await hashOpaqueValue(appUnlockToken),
      expires_at: new Date(Date.now() + APP_UNLOCK_TTL_MINUTES * 60 * 1000).toISOString(),
    });
    if (issued.error) throw new Error("App unlock could not be issued.");
  }
  return {
    status: data.status || "failed",
    locked: data.status === "lockout" || data.status === "locked",
    eventId: data.eventId || null,
    setupComplete: true,
    appUnlockToken,
  };
}

async function lockApp(db: Database, ownerId: string, appUnlockToken: string) {
  if (!appUnlockToken) return { status: "locked" };
  const result = await db.rpc("zenom_revoke_app_unlock_session", { p_token_hash: await hashOpaqueValue(appUnlockToken) });
  if (result.error) throw new Error("The app lock could not be applied.");
  return { status: "locked" };
}

async function updateEmergencyLocation(db: Database, ownerId: string, body: Body) {
  const eventId = stringValue(body, "eventId", 80);
  const locationStatus = stringValue(body, "status", 30);
  if (!["available", "unavailable", "permission_denied"].includes(locationStatus)) throw new Error("Location status is not supported.");
  const event = await db.from("emergency_events").select("id,expires_at").eq("id", eventId).eq("owner_id", ownerId).maybeSingle();
  if (event.error || !event.data?.id) throw new Error("The emergency event could not be updated.");
  if (new Date(String(event.data.expires_at)).getTime() <= Date.now()) return { status: "expired" };
  const profile = await loadProfile(db, ownerId);
  if (locationStatus === "available" && profile?.location_consent !== true) {
    await db.from("emergency_events").update({ location_status: "permission_denied" }).eq("id", eventId).eq("owner_id", ownerId);
    await db.from("notification_inbox").update({ location_status: "permission_denied", location_stale: false }).eq("event_id", eventId).eq("owner_id", ownerId);
    return { status: "permission_denied" };
  }
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const accuracy = body.accuracyMeters === undefined ? null : Number(body.accuracyMeters);
  const requestedCapturedAt = typeof body.capturedAt === "string" ? Date.parse(body.capturedAt) : Date.now();
  const stale = body.stale === true;
  if (locationStatus === "available" && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
    throw new Error("A valid emergency location was not supplied.");
  }
  if (locationStatus === "available" && (!Number.isFinite(requestedCapturedAt) || requestedCapturedAt > Date.now() + 60_000 || Date.now() - requestedCapturedAt > 15 * 60_000)) {
    throw new Error("The emergency location is outside the permitted freshness window.");
  }
  await db.from("emergency_events").update({
    location_status: locationStatus,
    latitude: locationStatus === "available" ? latitude : null,
    longitude: locationStatus === "available" ? longitude : null,
    accuracy_meters: locationStatus === "available" && Number.isFinite(accuracy) ? accuracy : null,
    location_captured_at: locationStatus === "available" ? new Date(requestedCapturedAt).toISOString() : new Date().toISOString(),
    location_stale: locationStatus === "available" ? stale : false,
  }).eq("id", eventId).eq("owner_id", ownerId);
  await db.from("notification_inbox").update({
    location_status: locationStatus,
    latitude: locationStatus === "available" ? latitude : null,
    longitude: locationStatus === "available" ? longitude : null,
    accuracy_meters: locationStatus === "available" && Number.isFinite(accuracy) ? accuracy : null,
    location_captured_at: locationStatus === "available" ? new Date(requestedCapturedAt).toISOString() : new Date().toISOString(),
    location_stale: locationStatus === "available" ? stale : false,
  }).eq("event_id", eventId).eq("owner_id", ownerId);
  if (locationStatus !== "available") return { status: locationStatus };
  return { status: "available", capturedAt: new Date(requestedCapturedAt).toISOString(), stale };
}

async function askSupport(db: Database, ownerId: string, body: Body) {
  throw new Error("External support delivery is not available in the in-app-only notification mode.");
}

async function triggerManualEmergency(db: Database, ownerId: string, body: Body) {
  const idempotencyKey = stringValue(body, "idempotencyKey", 120);
  const result = await db.rpc("zenom_trigger_manual_emergency", {
    p_owner_id: ownerId,
    p_idempotency_key: idempotencyKey,
  });
  if (result.error || !result.data || typeof result.data !== "object") throw new Error("The emergency event could not be created.");
  if ((result.data as { eventId?: unknown }).eventId) await processNotificationJobs(db, { ownerId, eventId: String((result.data as { eventId: string }).eventId) });
  return result.data;
}

async function handleOwnerAction(ownerId: string, body: Body, appUnlockToken: string) {
  const db = serviceClient();
  switch (body.action) {
    case "status":
      return securityStatus(db, ownerId);
    case "setup_pin":
      return setupPin(db, ownerId, body);
    case "set_location_consent":
      return setLocationConsent(db, ownerId, body);
    case "invite_contact":
      return inviteContact(db, ownerId, body);
    case "revoke_contact":
      return revokeContact(db, ownerId, body);
    case "verify_pin":
      return verifyPin(db, ownerId, body);
    case "update_emergency_location":
      return updateEmergencyLocation(db, ownerId, body);
    case "trigger_emergency":
      return triggerManualEmergency(db, ownerId, body);
    case "ask_support":
      return askSupport(db, ownerId, body);
    case "lock":
      return lockApp(db, ownerId, appUnlockToken);
    default:
      throw new Error("Security action is not supported.");
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const body = await request.json() as Body;
    const requiresUnlock = !["accept_invitation", "update_emergency_location"].includes(String(body.action))
      && body.action !== "setup_pin"
      && body.action !== "invite_contact"
      && body.action !== "status"
      && body.action !== "verify_pin";
    const { userId, appUnlockToken } = await authenticatedContext(request, { requireAppUnlock: requiresUnlock });
    if (body.action === "accept_invitation") return json(await acceptInvitation(serviceClient(), body, userId));
    return json(await handleOwnerAction(userId, body, appUnlockToken));
  } catch (error) {
    return errorResponse(error);
  }
});
