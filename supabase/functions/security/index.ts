import { authenticatedContext, serviceClient } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import {
  assertSixDigitPin,
  createPinSecret,
  derivePinHash,
  hashOpaqueValue,
  maskPhone,
  normalizePhone,
  randomBase64Url,
  randomVerificationCode,
  INVITATION_TTL_HOURS,
  APP_UNLOCK_TTL_MINUTES,
} from "../_shared/app-lock.ts";
import { sendSms, type SmsDeliveryResult } from "../_shared/notifications.ts";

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

function contactProjection(contact: ContactRow, invitation?: Record<string, unknown> | null) {
  return {
    id: contact.id,
    name: contact.name,
    relationship: contact.relationship,
    phone: maskPhone(contact.phone_e164),
    status: contact.status,
    phoneVerified: Boolean(contact.phone_verified_at),
    acceptedAt: contact.accepted_at,
    createdAt: contact.created_at,
    invitation: invitation
      ? {
          expiresAt: invitation.expires_at || null,
      deliveryStatus: invitation.delivery_status || "queued",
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
  if (result.error) throw new Error("Security configuration could not be checked.");
  return result.data as SecurityProfile | null;
}

async function loadContacts(db: Database, ownerId: string): Promise<ContactRow[]> {
  const result = await db
    .from("trusted_contacts")
    .select("id,owner_id,name,relationship,phone_e164,status,phone_verified_at,accepted_at,revoked_at,created_at")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });
  if (result.error) throw new Error("Trusted Circle contacts could not be loaded.");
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
  const acceptedVerified = contacts.filter((contact) => contact.status === "accepted" && Boolean(contact.phone_verified_at));
  const locked = Boolean(profile?.lockout_until && new Date(profile.lockout_until).getTime() > Date.now());
  return {
    pinConfigured: Boolean(profile),
    trustedContactCount: acceptedVerified.length,
    setupComplete: Boolean(profile && acceptedVerified.length > 0),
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
    const restored = await db.from("trusted_contacts").update({ name, relationship, status: "pending", revoked_at: null, phone_verified_at: null, accepted_at: null, updated_at: new Date().toISOString() }).eq("id", existingResult.data.id).eq("owner_id", ownerId).select("id").single();
    if (restored.error || !restored.data?.id) throw new Error("The trusted contact could not be restored.");
    contactId = String(restored.data.id);
  } else {
    const created = await db.from("trusted_contacts").insert({ owner_id: ownerId, name, relationship, phone_e164: phone, status: "pending" }).select("id").single();
    if (created.error || !created.data?.id) throw new Error("The trusted contact could not be created.");
    contactId = String(created.data.id);
  }

  await db.from("trusted_contact_invitations").update({ expires_at: new Date().toISOString() }).eq("contact_id", contactId).is("accepted_at", null).gt("expires_at", new Date().toISOString());
  const token = randomBase64Url(32);
  const verificationCode = randomVerificationCode();
  const invitation = await db.from("trusted_contact_invitations").insert({
    contact_id: contactId,
    owner_id: ownerId,
    token_hash: await hashOpaqueValue(token),
    verification_code_hash: await hashOpaqueValue(verificationCode),
    expires_at: new Date(Date.now() + INVITATION_TTL_HOURS * 60 * 60 * 1000).toISOString(),
    delivery_status: "queued",
  }).select("id,expires_at").single();
  if (invitation.error || !invitation.data?.id) throw new Error("The trusted contact invitation could not be created.");

  const inviteBase = Deno.env.get("ZENOM_TRUSTED_CIRCLE_INVITE_URL")?.trim();
  let delivery: SmsDeliveryResult = { status: "not_configured", provider: Deno.env.get("ZENOM_SMS_PROVIDER") || "twilio" };
  if (inviteBase) {
    const inviteUrl = `${inviteBase}${inviteBase.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`;
    delivery = await sendSms(phone, `Zenom Trusted Circle invitation. Open ${inviteUrl} and enter verification code ${verificationCode}. This does not grant access to any account or evidence. The invitation expires in ${INVITATION_TTL_HOURS} hours.`);
  }
  await db.from("trusted_contact_invitations").update({
    delivery_status: delivery.status === "sent" ? "sent" : delivery.status === "not_configured" ? "failed" : "failed",
    provider_message_id: delivery.providerMessageId || null,
    last_error_code: delivery.errorCode || null,
    last_sent_at: delivery.status === "sent" ? new Date().toISOString() : null,
  }).eq("id", invitation.data.id);
  const contacts = await loadContacts(db, ownerId);
  const contact = contacts.find((item) => item.id === contactId);
  return {
    contact: contact ? contactProjection(contact, { expires_at: invitation.data.expires_at, delivery_status: delivery.status === "sent" ? "sent" : "failed", last_sent_at: delivery.status === "sent" ? new Date().toISOString() : null }) : null,
    delivery: { status: delivery.status === "sent" ? "sent" : "failed", provider: delivery.provider, errorCode: delivery.errorCode || (delivery.status === "not_configured" ? "not_configured" : null) },
  };
}

async function revokeContact(db: Database, ownerId: string, body: Body) {
  const id = stringValue(body, "contactId", 80);
  const result = await db.from("trusted_contacts").update({ status: "revoked", revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id).eq("owner_id", ownerId).select("id").maybeSingle();
  if (result.error || !result.data?.id) throw new Error("The trusted contact could not be revoked.");
  return securityStatus(db, ownerId);
}

async function acceptInvitation(db: Database, body: Body) {
  const token = stringValue(body, "token", 500);
  const code = stringValue(body, "code", 20);
  const result = await db.rpc("zenom_accept_trusted_invitation", {
    p_token_hash: await hashOpaqueValue(token),
    p_code_hash: await hashOpaqueValue(code),
  });
  if (result.error) throw new Error("The invitation could not be checked.");
  const status = result.data && typeof result.data === "object" ? (result.data as { status?: unknown }).status : null;
  if (status === "accepted") return { status: "accepted", message: "Your phone number is verified. You may now be contacted for an emergency check-in." };
  if (status === "invalid_code") throw new Error("The verification code is not valid.");
  throw new Error("This invitation is expired, already used, or unavailable.");
}

async function dispatchEmergency(db: Database, ownerId: string, eventId: string, referenceCode: string) {
  const contacts = (await loadContacts(db, ownerId)).filter((contact) => contact.status === "accepted" && Boolean(contact.phone_verified_at));
  if (!contacts.length) {
    await db.from("emergency_events").update({ alert_status: "no_eligible_contacts" }).eq("id", eventId).eq("owner_id", ownerId);
    return;
  }
  let sent = 0;
  for (const contact of contacts) {
    const existing = await db.from("emergency_deliveries").select("id,status").eq("event_id", eventId).eq("contact_id", contact.id).maybeSingle();
    if (!existing.data?.id) {
      await db.from("emergency_deliveries").insert({ event_id: eventId, owner_id: ownerId, contact_id: contact.id, status: "queued", attempts: 0 });
    }
    if (existing.data?.status === "sent") {
      sent += 1;
      continue;
    }
    const delivery = await sendSms(contact.phone_e164, `Zenom emergency alert. A trusted contact's app lockout triggered an emergency check-in. Reference ${referenceCode}. No account or evidence access is provided; contact the user directly if you can.`);
    const status = delivery.status === "sent" ? "sent" : "failed";
    await db.from("emergency_deliveries").update({
      status,
      provider: delivery.provider,
      provider_message_id: delivery.providerMessageId || null,
      attempts: 1,
      last_error_code: delivery.errorCode || (delivery.status === "not_configured" ? "not_configured" : null),
      sent_at: delivery.status === "sent" ? new Date().toISOString() : null,
    }).eq("event_id", eventId).eq("contact_id", contact.id);
    if (delivery.status === "sent") sent += 1;
  }
  await db.from("emergency_events").update({ alert_status: sent === contacts.length ? "sent" : sent ? "partial" : "failed" }).eq("id", eventId).eq("owner_id", ownerId);
}

async function verifyPin(db: Database, ownerId: string, body: Body) {
  const pin = body.pin;
  assertSixDigitPin(pin, "PIN");
  const profile = await loadProfile(db, ownerId);
  if (!profile) return { status: "setup_required", setupComplete: false };
  const contacts = await loadContacts(db, ownerId);
  if (!contacts.some((contact) => contact.status === "accepted" && Boolean(contact.phone_verified_at))) {
    return { status: "setup_required", setupComplete: false };
  }
  const candidateHash = await derivePinHash(pin, profile.pin_salt, profile.pin_iterations);
  const result = await db.rpc("zenom_record_app_pin_attempt", { p_owner_id: ownerId, p_candidate_hash: candidateHash });
  if (result.error || !result.data || typeof result.data !== "object") throw new Error("PIN verification is unavailable.");
  const data = result.data as { status?: string; triggeredEmergency?: boolean; eventId?: string; referenceCode?: string };
  if (data.triggeredEmergency === true && data.eventId && data.referenceCode) {
    try {
      await dispatchEmergency(db, ownerId, data.eventId, data.referenceCode);
    } catch {
      await db.from("emergency_events").update({ alert_status: "failed" }).eq("id", data.eventId).eq("owner_id", ownerId);
    }
  }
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
    return { status: "permission_denied" };
  }
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const accuracy = body.accuracyMeters === undefined ? null : Number(body.accuracyMeters);
  if (locationStatus === "available" && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180)) {
    throw new Error("A valid emergency location was not supplied.");
  }
  await db.from("emergency_events").update({
    location_status: locationStatus,
    latitude: locationStatus === "available" ? latitude : null,
    longitude: locationStatus === "available" ? longitude : null,
    accuracy_meters: locationStatus === "available" && Number.isFinite(accuracy) ? accuracy : null,
    location_captured_at: new Date().toISOString(),
  }).eq("id", eventId).eq("owner_id", ownerId);
  if (locationStatus !== "available") return { status: locationStatus };

  const contacts = (await loadContacts(db, ownerId)).filter((contact) => contact.status === "accepted" && Boolean(contact.phone_verified_at));
  let sent = 0;
  const locationText = `https://maps.google.com/?q=${latitude},${longitude}`;
  for (const contact of contacts) {
    const delivery = await sendSms(contact.phone_e164, `Zenom emergency location update. The user consented to share a one-time location snapshot for the active emergency check-in: ${locationText}${Number.isFinite(accuracy) ? ` (accuracy approximately ${Math.round(accuracy)} m)` : ""}. This does not grant account or evidence access.`);
    await db.from("emergency_deliveries").update({
      location_update_status: delivery.status === "sent" ? "sent" : "failed",
      location_provider_message_id: delivery.providerMessageId || null,
      location_updated_at: delivery.status === "sent" ? new Date().toISOString() : null,
      last_error_code: delivery.errorCode || (delivery.status === "not_configured" ? "not_configured" : null),
    }).eq("event_id", eventId).eq("contact_id", contact.id);
    if (delivery.status === "sent") sent += 1;
  }
  return { status: "available", sent };
}

async function askSupport(db: Database, ownerId: string, body: Body) {
  if (!booleanValue(body, "confirmed")) throw new Error("Confirm before sending a support request.");
  const message = stringValue(body, "message", 1000);
  const requested = Array.isArray(body.contactIds) ? body.contactIds.filter((value): value is string => typeof value === "string") : [];
  const contacts = (await loadContacts(db, ownerId)).filter((contact) => contact.status === "accepted" && Boolean(contact.phone_verified_at));
  const selected = requested.length ? contacts.filter((contact) => requested.includes(contact.id)) : contacts;
  if (!selected.length || (requested.length && selected.length !== requested.length)) throw new Error("Choose at least one accepted and verified trusted contact.");
  const created = await db.from("support_requests").insert({ owner_id: ownerId, message, location_included: false }).select("id").single();
  if (created.error || !created.data?.id) throw new Error("The support request could not be created.");
  const requestId = String(created.data.id);
  let sent = 0;
  for (const contact of selected) {
    await db.from("support_request_deliveries").insert({ request_id: requestId, owner_id: ownerId, contact_id: contact.id, status: "queued" });
    const delivery = await sendSms(contact.phone_e164, `Zenom check-in request from someone in your Trusted Circle: ${message} Reply to them directly if you can. This does not grant access to their account or evidence.`);
    await db.from("support_request_deliveries").update({ status: delivery.status === "sent" ? "sent" : "failed", provider: delivery.provider, provider_message_id: delivery.providerMessageId || null, attempts: 1, last_error_code: delivery.errorCode || (delivery.status === "not_configured" ? "not_configured" : null), sent_at: delivery.status === "sent" ? new Date().toISOString() : null }).eq("request_id", requestId).eq("contact_id", contact.id);
    if (delivery.status === "sent") sent += 1;
  }
  return { status: sent === selected.length ? "sent" : sent ? "partial" : "failed", sent, total: selected.length };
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
    if (body.action === "accept_invitation") {
      return json(await acceptInvitation(serviceClient(), body));
    }
    const requiresUnlock = body.action === "lock" || body.action === "ask_support" || body.action === "revoke_contact";
    const { userId, appUnlockToken } = await authenticatedContext(request, { requireAppUnlock: requiresUnlock });
    return json(await handleOwnerAction(userId, body, appUnlockToken));
  } catch (error) {
    return errorResponse(error);
  }
});
