import { authenticatedContext, serviceClient, type AuthenticatedContext } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { processNotificationJobs } from "../_shared/notification-engine.ts";
import {
  assertSixDigitPin,
  checkInvitationEmailConfiguration,
  createPinSecret,
  derivePinHash,
  EMERGENCY_RECOVERY_TTL_MINUTES,
  hashOpaqueValue,
  maskEmail,
  maskPhone,
  normalizeOptionalEmail,
  normalizeOptionalPhone,
  randomBase64Url,
  randomNumericCode,
  resolveInvitationRedirectUrl,
  sendTrustedCircleRecoveryEmail,
  sendTrustedCircleInvitationEmail,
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
  phone_e164?: string | null;
  phone_verified_at?: string | null;
  discoverable_by_email?: boolean;
  discoverable_by_phone?: boolean;
  discovery_phone_e164?: string | null;
  discovery_phone_verified_at?: string | null;
};

type ContactRow = {
  id: string;
  owner_id: string;
  name: string;
  relationship: string;
  email?: string | null;
  phone_e164: string | null;
  status: "pending" | "invited" | "accepted" | "revoked";
  invitation_channel?: "in_app_request" | "email_invitation" | "manual_link" | null;
  phone_verification_status?: "not_provided" | "unverified" | "pending_verification" | "verified" | null;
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

// PostgREST errors may expose schema or privilege diagnostics, but never credentials.
function dbFailure(message: string, error: { code?: string; message?: string }): Error {
  console.error("security database error", error.code ?? "unknown", error.message ?? "");
  return new Error(error.code ? `${message} (database code ${error.code})` : message);
}

function contactState(contact: ContactRow): "linked" | "pending_request" | "invited" | "revoked" {
  if (contact.status === "revoked") return "revoked";
  if (contact.status === "accepted" && Boolean(contact.recipient_user_id && contact.linked_at)) return "linked";
  if (contact.recipient_user_id && contact.invitation_channel === "in_app_request") return "pending_request";
  if (contact.status === "invited") return "invited";
  return contact.recipient_user_id ? "pending_request" : "invited";
}

function contactProjection(contact: ContactRow, invitation?: Record<string, unknown> | null) {
  const recipientLinked = Boolean(contact.recipient_user_id && contact.linked_at);
  const phoneVerified = Boolean(contact.phone_verified_at);
  const phoneVerificationStatus = contact.phone_e164
    ? (phoneVerified ? "verified" : (contact.phone_verification_status || "unverified"))
    : "not_provided";
  return {
    id: contact.id,
    name: contact.name,
    relationship: contact.relationship,
    email: contact.email ? maskEmail(contact.email) : null,
    phone: contact.phone_e164 ? maskPhone(contact.phone_e164) : "",
    status: contact.status,
    state: contactState(contact),
    invitationChannel: contact.invitation_channel || (contact.recipient_user_id ? "in_app_request" : "email_invitation"),
    phoneVerified,
    phoneVerificationStatus,
    recipientLinked,
    recipientMatched: Boolean(contact.recipient_user_id),
    acceptedAt: contact.accepted_at,
    createdAt: contact.created_at,
    invitation: invitation
      ? {
          expiresAt: invitation.expires_at || null,
          deliveryStatus: invitation.delivery_status || "queued",
          invitationUrl: invitation.invitation_url || null,
          lastSentAt: invitation.last_sent_at || null,
          lastErrorCode: invitation.last_error_code || null,
        }
      : null,
  };
}

async function loadProfile(db: Database, ownerId: string): Promise<SecurityProfile | null> {
  const result = await db
    .from("zenom_security_profiles")
    .select("owner_id,pin_salt,pin_hash,pin_iterations,consecutive_failures,lockout_until,location_consent,phone_e164,phone_verified_at,discoverable_by_email,discoverable_by_phone,discovery_phone_e164,discovery_phone_verified_at")
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (result.error) throw dbFailure("Security configuration could not be checked.", result.error);
  return result.data as SecurityProfile | null;
}

async function loadContacts(db: Database, ownerId: string): Promise<ContactRow[]> {
  const result = await db
    .from("trusted_contacts")
    .select("id,owner_id,name,relationship,email,phone_e164,status,invitation_channel,phone_verification_status,phone_verified_at,accepted_at,revoked_at,recipient_user_id,linked_at,created_at")
    .eq("owner_id", ownerId)
    .order("created_at", { ascending: false });
  if (result.error) throw dbFailure("Trusted Circle contacts could not be loaded.", result.error);
  return (Array.isArray(result.data) ? result.data : []) as ContactRow[];
}

async function loadIncomingRequests(
  db: Database,
  userId: string,
  userEmail: string | null,
  emailVerified: boolean,
): Promise<Array<Record<string, unknown>>> {
  const byUserResult = await db
    .from("trusted_contacts")
    .select("id,owner_id,name,relationship,email,status,invitation_channel,recipient_user_id,linked_at,accepted_at,created_at")
    .eq("recipient_user_id", userId)
    .neq("status", "revoked")
    .order("created_at", { ascending: false });
  if (byUserResult.error) throw dbFailure("Trusted Circle requests could not be checked.", byUserResult.error);

  let byEmailRows: Array<Record<string, unknown>> = [];
  if (emailVerified && userEmail) {
    const byEmailResult = await db
      .from("trusted_contacts")
      .select("id,owner_id,name,relationship,email,status,invitation_channel,recipient_user_id,linked_at,accepted_at,created_at")
      .is("recipient_user_id", null)
      .eq("email", userEmail.toLowerCase())
      .in("status", ["pending", "invited"])
      .order("created_at", { ascending: false });
    if (byEmailResult.error) throw dbFailure("Trusted Circle invitations could not be checked.", byEmailResult.error);
    byEmailRows = (Array.isArray(byEmailResult.data) ? byEmailResult.data : []) as Array<Record<string, unknown>>;
  }

  const seen = new Set<string>();
  const combined: Array<Record<string, unknown>> = [];
  for (const row of [...(Array.isArray(byUserResult.data) ? byUserResult.data : []), ...byEmailRows] as Array<Record<string, unknown>>) {
    const id = String(row.id || "");
    if (!id || seen.has(id) || String(row.owner_id || "") === userId) continue;
    seen.add(id);
    const recipientLinked = Boolean(row.recipient_user_id && row.linked_at && row.status === "accepted");
    combined.push({
      id,
      name: String(row.name || "Trusted contact"),
      relationship: String(row.relationship || ""),
      status: recipientLinked ? "accepted" : "pending",
      recipientLinked,
      createdAt: row.created_at || null,
      acceptedAt: row.accepted_at || null,
    });
  }
  return combined;
}

async function latestInvitations(db: Database, contacts: ContactRow[]): Promise<Map<string, Record<string, unknown>>> {
  const ids = contacts.map((contact) => contact.id);
  if (!ids.length) return new Map();
  const result = await db
    .from("trusted_contact_invitations")
    .select("contact_id,expires_at,delivery_status,last_sent_at,last_error_code,created_at,revoked_at")
    .in("contact_id", ids)
    .order("created_at", { ascending: false });
  if (result.error) throw dbFailure("Trusted Circle invitation state could not be loaded.", result.error);
  const map = new Map<string, Record<string, unknown>>();
  for (const row of (Array.isArray(result.data) ? result.data : []) as Array<Record<string, unknown>>) {
    const id = typeof row.contact_id === "string" ? row.contact_id : "";
    if (id && !map.has(id)) map.set(id, row);
  }
  return map;
}

async function enforceRateLimit(db: Database, actorId: string, action: string, window = "15 minutes", maxAttempts = 10) {
  const result = await db.rpc("zenom_check_trusted_circle_rate_limit", {
    p_actor_id: actorId,
    p_action: action,
    p_window: window,
    p_max_attempts: maxAttempts,
  });
  if (result.error) throw new Error("Rate limit state could not be verified.");
  if (result.data !== true) {
    throw new Error("Too many Trusted Circle requests in a short window. Please wait a few minutes and try again.");
  }
}

async function issueAppUnlockToken(db: Database, ownerId: string): Promise<string> {
  const appUnlockToken = randomBase64Url(32);
  const issued = await db.from("zenom_app_unlock_sessions").insert({
    owner_id: ownerId,
    token_hash: await hashOpaqueValue(appUnlockToken),
    expires_at: new Date(Date.now() + APP_UNLOCK_TTL_MINUTES * 60 * 1000).toISOString(),
  });
  if (issued.error) throw new Error("App unlock could not be issued.");
  return appUnlockToken;
}

async function securityStatus(db: Database, ownerId: string, userEmail: string | null = null, emailVerified = false) {
  const [profile, contacts, incomingRequests] = await Promise.all([
    loadProfile(db, ownerId),
    loadContacts(db, ownerId),
    loadIncomingRequests(db, ownerId, userEmail, emailVerified),
  ]);
  const invitations = await latestInvitations(db, contacts);
  const emailConfig = checkInvitationEmailConfiguration();
  const hasAcceptedIncoming = incomingRequests.some((req) => req.recipientLinked === true);
  if (!profile && hasAcceptedIncoming) {
    return {
      pinConfigured: false,
      trustedContactCount: 0,
      trustedCircleConfigured: false,
      setupComplete: true,
      recipientOnly: true,
      locationConsent: false,
      locked: false,
      emailDelivery: emailConfig,
      discoveryPreferences: {
        discoverableByEmail: false,
        discoverableByPhone: false,
        discoveryPhone: null,
        discoveryPhoneVerified: false,
      },
      profilePhone: null,
      profilePhoneVerified: false,
      contacts: [],
      incomingRequests,
    };
  }
  const acceptedLinked = contacts.filter((contact) => contact.status === "accepted" && Boolean(contact.recipient_user_id && contact.linked_at));
  const locked = Boolean(profile?.lockout_until && new Date(profile.lockout_until).getTime() > Date.now());
  return {
    pinConfigured: Boolean(profile),
    trustedContactCount: acceptedLinked.length,
    trustedCircleConfigured: acceptedLinked.length > 0,
    // Trusted Circle is optional: workspace setup is complete once the owner's
    // six-digit app PIN is configured.
    setupComplete: Boolean(profile),
    recipientOnly: false,
    locationConsent: profile?.location_consent === true,
    locked,
    emailDelivery: emailConfig,
    discoveryPreferences: {
      discoverableByEmail: profile ? profile.discoverable_by_email !== false : true,
      discoverableByPhone: profile?.discoverable_by_phone === true,
      discoveryPhone: profile?.discovery_phone_e164 ? maskPhone(profile.discovery_phone_e164) : null,
      discoveryPhoneVerified: false,
    },
    profilePhone: profile?.phone_e164 ? maskPhone(profile.phone_e164) : null,
    profilePhoneVerified: Boolean(profile?.phone_verified_at),
    contacts: contacts.map((contact) => contactProjection(contact, invitations.get(contact.id) || null)),
    incomingRequests,
  };
}

async function setupPin(
  db: Database,
  context: AuthenticatedContext,
  body: Body,
) {
  const ownerId = context.userId;
  const pin = body.pin;
  const confirmation = body.confirmation;
  assertSixDigitPin(pin, "PIN");
  assertSixDigitPin(confirmation, "PIN confirmation");
  if (pin !== confirmation) throw new Error("PIN confirmation does not match.");
  const current = await loadProfile(db, ownerId);
  if (current) {
    if (!context.appUnlockToken) throw new Error("Unlock the app before changing your six-digit PIN.");
    const tokenHash = await hashOpaqueValue(context.appUnlockToken);
    const valid = await context.client.rpc("zenom_validate_app_unlock", { p_token_hash: tokenHash });
    if (valid.error || valid.data !== true) throw new Error("Unlock the app before changing your six-digit PIN.");
  }
  const secret = await createPinSecret(pin);
  const locationConsent = body.locationConsent === undefined ? current?.location_consent === true : body.locationConsent === true;
  const profilePhone = body.phone === undefined
    ? (current?.phone_e164 || null)
    : normalizeOptionalPhone(body.phone);
  const profilePhoneVerifiedAt = profilePhone && profilePhone === current?.phone_e164
    ? (current?.phone_verified_at || null)
    : null;
  const discoverableByEmail = body.discoverableByEmail === undefined
    ? (current ? current.discoverable_by_email !== false : true)
    : body.discoverableByEmail === true;
  const nowIso = new Date().toISOString();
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
    phone_e164: profilePhone,
    // Supplying a phone number does not verify ownership.
    phone_verified_at: profilePhoneVerifiedAt,
    discoverable_by_email: discoverableByEmail,
    last_verified_at: nowIso,
    updated_at: nowIso,
  }, { onConflict: "owner_id" });
  if (result.error) throw new Error("The app PIN could not be saved.");
  const appUnlockToken = await issueAppUnlockToken(db, ownerId);
  return {
    status: "configured",
    appUnlockToken,
    ...(await securityStatus(db, ownerId, context.userEmail, context.emailVerified)),
  };
}

async function setLocationConsent(db: Database, context: AuthenticatedContext, body: Body) {
  const ownerId = context.userId;
  const profile = await loadProfile(db, ownerId);
  if (!profile) throw new Error("Set up the six-digit app PIN before choosing location consent.");
  const result = await db.from("zenom_security_profiles").update({
    location_consent: body.enabled === true,
    updated_at: new Date().toISOString(),
  }).eq("owner_id", ownerId);
  if (result.error) throw new Error("Location consent could not be saved.");
  return securityStatus(db, ownerId, context.userEmail, context.emailVerified);
}

async function setDiscoveryPreferences(db: Database, context: AuthenticatedContext, body: Body) {
  const ownerId = context.userId;
  const profile = await loadProfile(db, ownerId);
  if (!profile) throw new Error("Set up the six-digit app PIN before changing discovery preferences.");
  const discoverableByEmail = body.discoverableByEmail === undefined
    ? profile.discoverable_by_email !== false
    : body.discoverableByEmail === true;
  const discoveryPhone = body.discoveryPhone === undefined
    ? (profile.discovery_phone_e164 || null)
    : normalizeOptionalPhone(body.discoveryPhone);
  const discoverableByPhone = Boolean(
    discoveryPhone && (body.discoverableByPhone === undefined ? profile.discoverable_by_phone === true : body.discoverableByPhone === true),
  );
  const result = await db.from("zenom_security_profiles").update({
    discoverable_by_email: discoverableByEmail,
    discoverable_by_phone: discoverableByPhone,
    discovery_phone_e164: discoveryPhone,
    // Entering or matching a phone number never verifies phone ownership.
    discovery_phone_verified_at: null,
    updated_at: new Date().toISOString(),
  }).eq("owner_id", ownerId);
  if (result.error) throw new Error("Trusted Circle discovery preferences could not be saved.");
  return securityStatus(db, ownerId, context.userEmail, context.emailVerified);
}

async function findExistingContactForOwner(
  db: Database,
  ownerId: string,
  email: string | null,
  phone: string | null,
  recipientUserId: string | null,
): Promise<{ id: string; status: string } | null> {
  if (recipientUserId) {
    const byRecipient = await db
      .from("trusted_contacts")
      .select("id,status")
      .eq("owner_id", ownerId)
      .eq("recipient_user_id", recipientUserId)
      .maybeSingle();
    if (byRecipient.error) throw new Error("The trusted contact could not be checked.");
    if (byRecipient.data?.id) return { id: String(byRecipient.data.id), status: String(byRecipient.data.status) };
  }
  if (email) {
    const byEmail = await db
      .from("trusted_contacts")
      .select("id,status")
      .eq("owner_id", ownerId)
      .eq("email", email)
      .maybeSingle();
    if (byEmail.error) throw new Error("The trusted contact could not be checked.");
    if (byEmail.data?.id) return { id: String(byEmail.data.id), status: String(byEmail.data.status) };
  }
  if (phone) {
    const byPhone = await db
      .from("trusted_contacts")
      .select("id,status")
      .eq("owner_id", ownerId)
      .eq("phone_e164", phone)
      .maybeSingle();
    if (byPhone.error) throw new Error("The trusted contact could not be checked.");
    if (byPhone.data?.id) return { id: String(byPhone.data.id), status: String(byPhone.data.status) };
  }
  return null;
}

async function inviteContact(db: Database, context: AuthenticatedContext, body: Body) {
  const ownerId = context.userId;
  const profile = await loadProfile(db, ownerId);
  if (!profile) throw new Error("Set up the six-digit app PIN before adding a Trusted Circle contact.");
  await enforceRateLimit(db, ownerId, "invite_contact", "15 minutes", 10);

  const name = stringValue(body, "name", 120);
  const relationship = optionalString(body, "relationship", 120);
  const email = normalizeOptionalEmail(body.email);
  const phone = normalizeOptionalPhone(body.phone);
  if (!email && !phone) {
    throw new Error("Provide an email address for invitations and account matching, or an international phone number to check for a discoverable account.");
  }
  if (email && context.userEmail && email === context.userEmail.toLowerCase()) {
    throw new Error("You cannot add your own Zenom account to your Trusted Circle.");
  }

  const lookupResult = await db.rpc("zenom_resolve_discoverable_account", {
    p_owner_id: ownerId,
    p_email: email,
    p_phone_e164: phone,
  });
  if (lookupResult.error) throw new Error("Account eligibility could not be checked.");
  const lookup = (lookupResult.data && typeof lookupResult.data === "object"
    ? lookupResult.data
    : { matched: false, matchType: null, recipientUserId: null }) as {
      matched?: boolean;
      matchType?: "email" | "phone" | null;
      recipientUserId?: string | null;
    };

  const matchedUserId = lookup.matched && typeof lookup.recipientUserId === "string" && lookup.recipientUserId
    ? lookup.recipientUserId
    : null;

  const existing = await findExistingContactForOwner(db, ownerId, email, phone, matchedUserId);
  if (existing?.status === "accepted") {
    throw new Error("This Trusted Circle contact is already linked and active.");
  }

  // Phone numbers are saved as unverified contact metadata only.
  const phoneVerificationStatus = phone ? "unverified" : "not_provided";
  const nextStatus = matchedUserId ? "pending" : "invited";
  const invitationChannel = matchedUserId ? "in_app_request" : (email ? "email_invitation" : "manual_link");

  let contactId: string;
  if (existing?.id) {
    const restored = await db
      .from("trusted_contacts")
      .update({
        name,
        relationship,
        email,
        phone_e164: phone,
        status: nextStatus,
        invitation_channel: invitationChannel,
        phone_verification_status: phoneVerificationStatus,
        phone_verified_at: null,
        revoked_at: null,
        accepted_at: null,
        recipient_user_id: matchedUserId,
        linked_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .eq("owner_id", ownerId)
      .select("id")
      .single();
    if (restored.error || !restored.data?.id) throw new Error("The trusted contact could not be updated.");
    contactId = String(restored.data.id);
  } else {
    const created = await db
      .from("trusted_contacts")
      .insert({
        owner_id: ownerId,
        name,
        relationship,
        email,
        phone_e164: phone,
        status: nextStatus,
        invitation_channel: invitationChannel,
        phone_verification_status: phoneVerificationStatus,
        phone_verified_at: null,
        recipient_user_id: matchedUserId,
        linked_at: null,
      })
      .select("id")
      .single();
    if (created.error || !created.data?.id) throw new Error("The trusted contact could not be created.");
    contactId = String(created.data.id);
  }

  // A phone-only contact can be recorded for later verification without
  // fabricating an SMS delivery or an invitation that an arbitrary account
  // could redeem. The contact remains unverified and inactive.
  if (!matchedUserId && !email) {
    await db
      .from("trusted_contact_invitations")
      .update({ revoked_at: new Date().toISOString(), expires_at: new Date().toISOString() })
      .eq("contact_id", contactId)
      .is("accepted_at", null);
    const contacts = await loadContacts(db, ownerId);
    const contact = contacts.find((item) => item.id === contactId);
    return {
      status: "phone_recorded",
      code: "sms_delivery_not_configured",
      message: "The phone number was saved as unverified Trusted Circle contact information. SMS delivery and phone verification are not configured, so no message was sent.",
      contact: contact ? contactProjection(contact, null) : null,
      invitationUrl: null,
      delivery: {
        status: "not_sent",
        channel: "sms",
        errorCode: "sms_delivery_not_configured",
      },
    };
  }

  // Expire any previous unaccepted invitations for this contact.
  await db
    .from("trusted_contact_invitations")
    .update({ revoked_at: new Date().toISOString(), expires_at: new Date().toISOString() })
    .eq("contact_id", contactId)
    .is("accepted_at", null);

  const token = randomBase64Url(32);
  const internalVerifier = randomBase64Url(24);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_HOURS * 60 * 60 * 1000).toISOString();
  const redirectResolution = resolveInvitationRedirectUrl(token);
  const invitationUrl = redirectResolution.url;

  const invitation = await db
    .from("trusted_contact_invitations")
    .insert({
      contact_id: contactId,
      owner_id: ownerId,
      token_hash: await hashOpaqueValue(token),
      verification_code_hash: await hashOpaqueValue(internalVerifier),
      invited_email: email,
      intended_recipient_id: matchedUserId,
      expires_at: expiresAt,
      delivery_status: matchedUserId ? "in_app_pending" : "queued",
    })
    .select("id,expires_at")
    .single();
  if (invitation.error || !invitation.data?.id) throw new Error("The trusted contact invitation could not be created.");

  if (matchedUserId) {
    const contacts = await loadContacts(db, ownerId);
    const contact = contacts.find((item) => item.id === contactId);
    return {
      status: "in_app_request_created",
      matchType: lookup.matchType || "email",
      message: "Pending in-app Trusted Circle request created. The recipient must sign in to their own Zenom account and explicitly accept the request before notifications become active.",
      contact: contact
        ? contactProjection(contact, {
            expires_at: invitation.data.expires_at,
            delivery_status: "in_app_pending",
            invitation_url: null,
            last_sent_at: null,
          })
        : null,
      invitationUrl: null,
      delivery: {
        status: "in_app_pending",
        channel: "in_app",
        errorCode: null,
      },
    };
  }

  const emailDelivery = await sendTrustedCircleInvitationEmail({
    to: email!,
    recipientName: name,
    invitationUrl,
    expiresAt,
    supabaseAuthInvite: async (targetEmail, redirectTo) => {
      const invited = await db.auth.admin.inviteUserByEmail(targetEmail, { redirectTo });
      if (invited.error) return { error: invited.error.code || "supabase_auth_invite_failed" };
      return { messageId: invited.data?.user?.id || null };
    },
  });

  await db
    .from("trusted_contact_invitations")
    .update({
      delivery_status: emailDelivery.status,
      provider_message_id: emailDelivery.providerMessageId,
      last_error_code: emailDelivery.errorCode,
      last_sent_at: emailDelivery.status === "sent" ? new Date().toISOString() : null,
    })
    .eq("id", invitation.data.id);

  const contacts = await loadContacts(db, ownerId);
  const contact = contacts.find((item) => item.id === contactId);
  return {
    status: emailDelivery.status === "sent" ? "invitation_email_sent" : "invitation_recorded",
    message: emailDelivery.message,
    contact: contact
      ? contactProjection(contact, {
          expires_at: invitation.data.expires_at,
          delivery_status: emailDelivery.status,
          invitation_url: invitationUrl,
          last_sent_at: emailDelivery.status === "sent" ? new Date().toISOString() : null,
          last_error_code: emailDelivery.errorCode,
        })
      : null,
    invitationUrl,
    delivery: {
      status: emailDelivery.status,
      channel: "email",
      errorCode: emailDelivery.errorCode,
      message: emailDelivery.message,
    },
  };
}

async function revokeContact(db: Database, context: AuthenticatedContext, body: Body) {
  const ownerId = context.userId;
  const id = stringValue(body, "contactId", 80);
  const nowIso = new Date().toISOString();
  const result = await db
    .from("trusted_contacts")
    .update({
      status: "revoked",
      recipient_user_id: null,
      linked_at: null,
      revoked_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", id)
    .eq("owner_id", ownerId)
    .select("id")
    .maybeSingle();
  if (result.error || !result.data?.id) throw new Error("The trusted contact could not be revoked.");
  await db
    .from("trusted_contact_invitations")
    .update({ revoked_at: nowIso, expires_at: nowIso })
    .eq("contact_id", id)
    .is("accepted_at", null);
  return securityStatus(db, ownerId, context.userEmail, context.emailVerified);
}

function mapAcceptanceError(status: unknown): never {
  if (status === "email_mismatch") {
    throw new Error("This invitation was issued for a different email address and cannot be linked to your current signed-in account.");
  }
  if (status === "recipient_mismatch") {
    throw new Error("This Trusted Circle request belongs to a different Zenom account.");
  }
  if (status === "unverified_email") {
    throw new Error("Verify your Zenom account email address before accepting a Trusted Circle invitation.");
  }
  throw new Error("This invitation is expired, revoked, already linked, or unavailable.");
}

async function acceptInvitation(db: Database, body: Body, context: AuthenticatedContext) {
  const token = stringValue(body, "token", 500);
  await enforceRateLimit(db, context.userId, "accept_invitation", "15 minutes", 10);
  const result = await db.rpc("zenom_link_trusted_invitation", {
    p_token_hash: await hashOpaqueValue(token),
    p_recipient_user_id: context.userId,
    p_recipient_email: context.userEmail,
    p_email_verified: context.emailVerified,
  });
  if (result.error) throw new Error("The invitation could not be linked to this Zenom account.");
  const status = result.data && typeof result.data === "object" ? (result.data as { status?: unknown }).status : null;
  if (status === "accepted") {
    return {
      status: "accepted",
      message: "Your Zenom account is now linked to this Trusted Circle invitation.",
    };
  }
  mapAcceptanceError(status);
}

async function acceptRequest(db: Database, body: Body, context: AuthenticatedContext) {
  const contactId = stringValue(body, "contactId", 80);
  await enforceRateLimit(db, context.userId, "accept_invitation", "15 minutes", 10);
  const result = await db.rpc("zenom_accept_trusted_request", {
    p_contact_id: contactId,
    p_recipient_user_id: context.userId,
  });
  if (result.error) throw new Error("The Trusted Circle request could not be accepted.");
  const status = result.data && typeof result.data === "object" ? (result.data as { status?: unknown }).status : null;
  if (status === "accepted") {
    return {
      status: "accepted",
      message: "Trusted Circle request accepted. You will receive event-specific in-app emergency notifications for this contact.",
      ...(await securityStatus(db, context.userId, context.userEmail, context.emailVerified)),
    };
  }
  mapAcceptanceError(status);
}

async function declineRequest(db: Database, body: Body, context: AuthenticatedContext) {
  const contactId = stringValue(body, "contactId", 80);
  const result = await db.rpc("zenom_decline_trusted_request", {
    p_contact_id: contactId,
    p_recipient_user_id: context.userId,
  });
  if (result.error) throw new Error("The Trusted Circle request could not be declined.");
  return {
    status: "declined",
    message: "Trusted Circle request declined.",
    ...(await securityStatus(db, context.userId, context.userEmail, context.emailVerified)),
  };
}

async function verifyPin(db: Database, ownerId: string, body: Body) {
  const pin = body.pin;
  assertSixDigitPin(pin, "PIN");
  const profile = await loadProfile(db, ownerId);
  if (!profile) return { status: "setup_required", setupComplete: false };
  const candidateHash = await derivePinHash(pin, profile.pin_salt, profile.pin_iterations);
  const result = await db.rpc("zenom_record_app_pin_attempt", { p_owner_id: ownerId, p_candidate_hash: candidateHash });
  if (result.error || !result.data || typeof result.data !== "object") throw new Error("PIN verification is unavailable.");
  const data = result.data as { status?: string; triggeredEmergency?: boolean; eventId?: string; alertStatus?: string; referenceCode?: string };
  let notifiedRecipientCount = 0;
  let recovery: RecoveryResult | null = null;
  if (data.eventId) {
    const summary = await processNotificationJobs(db, { ownerId, eventId: data.eventId });
    notifiedRecipientCount = summary.created;
    recovery = await requestEmergencyRecovery(db, ownerId);
  }
  let appUnlockToken: string | null = null;
  if (data.status === "success") {
    appUnlockToken = await issueAppUnlockToken(db, ownerId);
  }
  return {
    status: data.status || "failed",
    locked: data.status === "lockout" || data.status === "locked",
    eventId: data.eventId || null,
    alertStatus: data.eventId ? (notifiedRecipientCount > 0 ? "sent" : (data.alertStatus || "no_eligible_contacts")) : null,
    notifiedRecipientCount,
    recovery,
    setupComplete: true,
    appUnlockToken,
  };
}

async function lockApp(db: Database, _ownerId: string, appUnlockToken: string) {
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

type RecoveryResult = {
  status: string;
  message: string;
  expiresAt?: string | null;
  retryable?: boolean;
};

async function recoveryDeliveryAddress(db: Database, recoveryId: string): Promise<string | null> {
  const contact = await db
    .from("emergency_recovery_codes")
    .select("contact_id")
    .eq("id", recoveryId)
    .maybeSingle();
  if (contact.error || !contact.data?.contact_id) return null;

  const contactRow = await db
    .from("trusted_contacts")
    .select("email,recipient_user_id")
    .eq("id", String(contact.data.contact_id))
    .maybeSingle();
  if (contactRow.error || !contactRow.data) return null;
  const recipientId = typeof contactRow.data.recipient_user_id === "string" ? contactRow.data.recipient_user_id : "";
  if (recipientId) {
    const recipient = await db.auth.admin.getUserById(recipientId);
    if (recipient.error) return null;
    if (!recipient.data.user?.email_confirmed_at) return null;
    const email = recipient.data.user?.email;
    return typeof email === "string" && email.trim() ? email.trim().toLowerCase() : null;
  }
  const storedEmail = typeof contactRow.data.email === "string" ? contactRow.data.email.trim().toLowerCase() : "";
  return storedEmail || null;
}

async function updateRecoveryDelivery(db: Database, recoveryId: string, delivery: { status: string; providerMessageId: string | null; errorCode: string | null }) {
  const result = await db
    .from("emergency_recovery_codes")
    .update({
      delivery_status: delivery.status,
      provider: "email",
      provider_message_id: delivery.providerMessageId,
      last_error_code: delivery.errorCode,
      last_sent_at: delivery.status === "sent" ? new Date().toISOString() : null,
    })
    .eq("id", recoveryId)
    .is("consumed_at", null)
    .is("revoked_at", null);
  if (result.error) throw new Error("Recovery delivery state could not be recorded.");
}

async function issueEmergencyRecovery(db: Database, ownerId: string): Promise<RecoveryResult> {
  await enforceRateLimit(db, ownerId, "emergency_recovery_request", "15 minutes", 3);
  const code = randomNumericCode();
  const expiresAt = new Date(Date.now() + EMERGENCY_RECOVERY_TTL_MINUTES * 60 * 1000).toISOString();
  const prepared = await db.rpc("zenom_prepare_emergency_recovery_code", {
    p_owner_id: ownerId,
    p_code_hash: await hashOpaqueValue(code),
    p_expires_at: expiresAt,
  });
  if (prepared.error) throw new Error("Emergency recovery could not be prepared.");
  const data = prepared.data && typeof prepared.data === "object" ? prepared.data as Record<string, unknown> : {};
  const status = String(data.status || "unavailable");
  if (status === "no_eligible_contact") {
    return {
      status: "no_eligible_recovery_contact",
      message: "No eligible linked Trusted Circle contact is available for recovery. The emergency lock remains active; no code was created.",
      retryable: false,
    };
  }
  if (status !== "prepared" || typeof data.recoveryId !== "string") {
    return {
      status: "no_active_lock",
      message: "The emergency lock state is no longer available for recovery. The app remains protected.",
      retryable: false,
    };
  }

  const recoveryId = data.recoveryId;
  const address = await recoveryDeliveryAddress(db, recoveryId);
  if (!address) {
    await updateRecoveryDelivery(db, recoveryId, { status: "unconfigured", providerMessageId: null, errorCode: "recovery_email_address_unavailable" });
    return {
      status: "delivery_unavailable",
      message: "The eligible Trusted Circle contact has no supported email delivery address. The app remains locked; no code was sent.",
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : null,
      retryable: true,
    };
  }

  const delivery = await sendTrustedCircleRecoveryEmail({ to: address, code, expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : expiresAt });
  await updateRecoveryDelivery(db, recoveryId, delivery);
  if (delivery.status !== "sent") {
    return {
      status: delivery.status === "unconfigured" ? "delivery_unavailable" : "delivery_failed",
      message: delivery.message,
      expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : expiresAt,
      retryable: true,
    };
  }
  return {
    status: "code_sent",
    message: delivery.message,
    expiresAt: typeof data.expiresAt === "string" ? data.expiresAt : expiresAt,
    retryable: true,
  };
}

async function requestEmergencyRecovery(db: Database, ownerId: string): Promise<RecoveryResult> {
  try {
    return await issueEmergencyRecovery(db, ownerId);
  } catch {
    return {
      status: "delivery_failed",
      message: "Recovery delivery could not be prepared. The app remains locked; try again or use the normal app PIN after the lockout period.",
      retryable: true,
    };
  }
}

async function redeemEmergencyRecovery(db: Database, context: AuthenticatedContext, body: Body) {
  const code = stringValue(body, "code", 32);
  if (!/^\d{8}$/.test(code)) throw new Error("Enter the eight-digit recovery code.");
  await enforceRateLimit(db, context.userId, "emergency_recovery_redeem", "15 minutes", 20);
  const result = await context.client.rpc("zenom_redeem_emergency_recovery_code", {
    p_code_hash: await hashOpaqueValue(code),
  });
  if (result.error || !result.data || typeof result.data !== "object") throw new Error("Recovery verification is unavailable.");
  const data = result.data as { status?: string; eventId?: string; attemptsRemaining?: number };
  if (data.status === "success") {
    const appUnlockToken = await issueAppUnlockToken(db, context.userId);
    return { status: "success", eventId: data.eventId || null, appUnlockToken };
  }
  return {
    status: data.status || "invalid",
    attemptsRemaining: typeof data.attemptsRemaining === "number" ? data.attemptsRemaining : null,
  };
}

async function askSupport(_db: Database, _ownerId: string, _body: Body) {
  throw new Error("External support delivery is not available in the in-app-only notification mode.");
}

async function triggerManualEmergency(db: Database, ownerId: string, body: Body) {
  const idempotencyKey = stringValue(body, "idempotencyKey", 120);
  const result = await db.rpc("zenom_trigger_manual_emergency", {
    p_owner_id: ownerId,
    p_idempotency_key: idempotencyKey,
  });
  if (result.error || !result.data || typeof result.data !== "object") throw new Error("The emergency event could not be created.");
  const data = result.data as { status?: string; eventId?: string; alertStatus?: string; created?: boolean };
  let notifiedRecipientCount = 0;
  let recovery: RecoveryResult | null = null;
  if (data.eventId && data.created !== false) {
    const summary = await processNotificationJobs(db, { ownerId, eventId: String(data.eventId) });
    notifiedRecipientCount = summary.created;
    recovery = await requestEmergencyRecovery(db, ownerId);
  }
  return {
    ...data,
    alertStatus: data.alertStatus || (notifiedRecipientCount > 0 ? "sent" : "no_eligible_contacts"),
    notifiedRecipientCount,
    recovery,
  };
}

async function handleOwnerAction(context: AuthenticatedContext, body: Body) {
  const db = serviceClient();
  const ownerId = context.userId;
  switch (body.action) {
    case "status":
      return securityStatus(db, ownerId, context.userEmail, context.emailVerified);
    case "setup_pin":
      return setupPin(db, context, body);
    case "set_location_consent":
      return setLocationConsent(db, context, body);
    case "set_discovery_preferences":
      return setDiscoveryPreferences(db, context, body);
    case "invite_contact":
      return inviteContact(db, context, body);
    case "revoke_contact":
      return revokeContact(db, context, body);
    case "verify_pin":
      return verifyPin(db, ownerId, body);
    case "update_emergency_location":
      return updateEmergencyLocation(db, ownerId, body);
    case "trigger_emergency":
      return triggerManualEmergency(db, ownerId, body);
    case "request_recovery":
      return requestEmergencyRecovery(db, ownerId);
    case "redeem_recovery":
      return redeemEmergencyRecovery(db, context, body);
    case "ask_support":
      return askSupport(db, ownerId, body);
    case "lock":
      return lockApp(db, ownerId, context.appUnlockToken);
    default:
      throw new Error("Security action is not supported.");
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const body = await request.json() as Body;
    const action = String(body.action || "");
    const requiresUnlock = ![
      "accept_invitation",
      "accept_request",
      "decline_request",
      "update_emergency_location",
      "setup_pin",
      "status",
      "verify_pin",
      "request_recovery",
      "redeem_recovery",
    ].includes(action);
    const context = await authenticatedContext(request, { requireAppUnlock: requiresUnlock });
    if (action === "accept_invitation") return json(await acceptInvitation(serviceClient(), body, context));
    if (action === "accept_request") return json(await acceptRequest(serviceClient(), body, context));
    if (action === "decline_request") return json(await declineRequest(serviceClient(), body, context));
    return json(await handleOwnerAction(context, body));
  } catch (error) {
    return errorResponse(error);
  }
});
