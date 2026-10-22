import { authenticatedContext, serviceClient, type AuthenticatedContext } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";
import { sha256Hex } from "../_shared/hash.ts";

type Body = Record<string, unknown>;
type Database = ReturnType<typeof serviceClient>;
type NotificationAccess = {
  userId: string;
  ownerScope: boolean;
  recipientOwnerIds: string[];
};

const NOTIFICATION_FIELDS = "id,owner_id,recipient_id,event_id,notification_type,title,body,created_at,read_at,acknowledged_at,reference_code,trigger_type,location_status,latitude,longitude,accuracy_meters,location_captured_at,location_stale";

async function authorizeNotificationAccess(context: AuthenticatedContext, db: Database): Promise<NotificationAccess> {
  const [profileResult, linksResult] = await Promise.all([
    db.from("zenom_security_profiles").select("owner_id").eq("owner_id", context.userId).maybeSingle(),
    db.from("trusted_contacts").select("owner_id").eq("recipient_user_id", context.userId).eq("status", "accepted").not("linked_at", "is", null),
  ]);
  if (profileResult.error || linksResult.error) throw new Error("Notification authorization could not be verified.");

  const ownerScope = Boolean(profileResult.data?.owner_id);
  if (ownerScope) {
    if (!context.appUnlockToken) throw new Error("App lock verification is required.");
    const tokenHash = await sha256Hex(new TextEncoder().encode(context.appUnlockToken));
    const validation = await context.client.rpc("zenom_validate_app_unlock", { p_token_hash: tokenHash });
    if (validation.error || validation.data !== true) throw new Error("App lock verification is required.");
  }

  const recipientOwnerIds = (Array.isArray(linksResult.data) ? linksResult.data : [])
    .map((row) => (row as Record<string, unknown>).owner_id)
    .filter((ownerId): ownerId is string => typeof ownerId === "string" && ownerId.length > 0);
  if (!ownerScope && !recipientOwnerIds.length) throw new Error("A linked Trusted Circle account is required.");
  return { userId: context.userId, ownerScope, recipientOwnerIds };
}

function isAuthorizedNotificationRow(access: NotificationAccess, row: Record<string, unknown>): boolean {
  const ownerId = typeof row.owner_id === "string" ? row.owner_id : "";
  const recipientId = typeof row.recipient_id === "string" ? row.recipient_id : "";
  return (access.ownerScope && ownerId === access.userId)
    || (recipientId === access.userId && access.recipientOwnerIds.includes(ownerId));
}

function scopedNotificationQuery(query: any, access: NotificationAccess, row: Record<string, unknown>) {
  const ownerId = String(row.owner_id || "");
  if (access.ownerScope && ownerId === access.userId) return query.eq("owner_id", access.userId);
  return query.eq("owner_id", ownerId).eq("recipient_id", access.userId);
}

function stringValue(body: Body, field: string, maxLength = 2000): string {
  const value = body[field];
  if (typeof value !== "string") throw new Error(`${field} is required.`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${field} is required.`);
  if (trimmed.length > maxLength) throw new Error(`${field} is too long.`);
  return trimmed;
}

function limitValue(value: unknown): number {
  if (value === undefined) return 25;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 100) throw new Error("limit must be between 1 and 100.");
  return value;
}

function parseCursor(value: unknown): { createdAt: string; id: string } | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") throw new Error("cursor must be an object.");
  const cursor = value as Record<string, unknown>;
  if (typeof cursor.createdAt !== "string" || !Number.isFinite(Date.parse(cursor.createdAt)) || typeof cursor.id !== "string" || !/^[0-9a-f-]{20,80}$/i.test(cursor.id)) {
    throw new Error("cursor is invalid.");
  }
  return { createdAt: cursor.createdAt, id: cursor.id };
}

function safeNotification(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    eventId: String(row.event_id || ""),
    type: String(row.notification_type || "emergency"),
    title: String(row.title || "Zenom"),
    body: String(row.body || "A Trusted Circle emergency event was recorded. Open Zenom to review the event-specific details."),
    createdAt: row.created_at || null,
    readAt: row.read_at || null,
    acknowledgedAt: row.acknowledged_at || null,
    referenceCode: String(row.reference_code || ""),
    triggerType: String(row.trigger_type || "pin_lockout"),
    locationStatus: String(row.location_status || "not_requested"),
    latitude: typeof row.latitude === "number" ? row.latitude : null,
    longitude: typeof row.longitude === "number" ? row.longitude : null,
    accuracyMeters: typeof row.accuracy_meters === "number" ? row.accuracy_meters : null,
    locationCapturedAt: row.location_captured_at || null,
    locationStale: row.location_stale === true,
  };
}

function historyQuery(db: Database, access: NotificationAccess, role: "owner" | "recipient", limit: number, cursor: { createdAt: string; id: string } | null) {
  let query = db.from("notification_inbox")
    .select(NOTIFICATION_FIELDS)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (role === "owner") query = query.eq("owner_id", access.userId);
  else query = query.eq("recipient_id", access.userId).in("owner_id", access.recipientOwnerIds);
  if (cursor) query = query.lt("created_at", cursor.createdAt);
  return query;
}

function unreadQuery(db: Database, access: NotificationAccess, role: "owner" | "recipient") {
  let query = db.from("notification_inbox").select("id", { count: "exact", head: true }).is("read_at", null);
  if (role === "owner") query = query.eq("owner_id", access.userId);
  else query = query.eq("recipient_id", access.userId).in("owner_id", access.recipientOwnerIds);
  return query;
}

async function inboxList(db: Database, access: NotificationAccess, body: Body) {
  const limit = limitValue(body.limit);
  const cursor = parseCursor(body.cursor);
  const emptyResult = Promise.resolve({ data: [], count: 0, error: null });
  const [ownerRowsResult, recipientRowsResult, ownerUnreadResult, recipientUnreadResult] = await Promise.all([
    access.ownerScope ? historyQuery(db, access, "owner", limit, cursor) : emptyResult,
    access.recipientOwnerIds.length ? historyQuery(db, access, "recipient", limit, cursor) : emptyResult,
    access.ownerScope ? unreadQuery(db, access, "owner") : emptyResult,
    access.recipientOwnerIds.length ? unreadQuery(db, access, "recipient") : emptyResult,
  ]);
  if (ownerRowsResult.error || recipientRowsResult.error || ownerUnreadResult.error || recipientUnreadResult.error) {
    throw new Error("Notifications could not be loaded.");
  }
  const rows = [
    ...(Array.isArray(ownerRowsResult.data) ? ownerRowsResult.data : []),
    ...(Array.isArray(recipientRowsResult.data) ? recipientRowsResult.data : []),
  ] as Array<Record<string, unknown>>;
  rows.sort((left, right) => {
    const leftTime = Date.parse(String(left.created_at || ""));
    const rightTime = Date.parse(String(right.created_at || ""));
    if (leftTime !== rightTime) return rightTime - leftTime;
    return String(right.id || "").localeCompare(String(left.id || ""));
  });
  const visible = rows.slice(0, limit);
  const last = visible[visible.length - 1];
  return {
    notifications: visible.map(safeNotification),
    unreadCount: (ownerUnreadResult.count || 0) + (recipientUnreadResult.count || 0),
    nextCursor: rows.length > limit && last ? { createdAt: String(last.created_at), id: String(last.id) } : null,
  };
}

async function inboxUpdate(db: Database, access: NotificationAccess, body: Body) {
  const notificationId = stringValue(body, "notificationId", 80);
  const update: Record<string, unknown> = {};
  if (body.read !== undefined) {
    if (typeof body.read !== "boolean") throw new Error("read must be boolean.");
    update.read_at = body.read ? new Date().toISOString() : null;
  }
  if (body.acknowledged !== undefined && typeof body.acknowledged !== "boolean") throw new Error("acknowledged must be boolean.");
  if (body.acknowledged === true) update.acknowledged_at = new Date().toISOString();
  const existing = await db.from("notification_inbox").select(NOTIFICATION_FIELDS).eq("id", notificationId).maybeSingle();
  if (existing.error || !existing.data) throw new Error("Notification was not found.");
  const existingRow = existing.data as Record<string, unknown>;
  if (!isAuthorizedNotificationRow(access, existingRow)) throw new Error("Notification was not found.");
  if (Object.keys(update).length) {
    const changed = await scopedNotificationQuery(db.from("notification_inbox").update(update).eq("id", notificationId), access, existingRow).select(NOTIFICATION_FIELDS).single();
    if (changed.error || !changed.data) throw new Error("Notification could not be updated.");
    if (Object.prototype.hasOwnProperty.call(update, "read_at")) {
      await db.from("notification_jobs")
        .update({ status: update.read_at ? "read" : "created", updated_at: new Date().toISOString() })
        .eq("notification_id", notificationId)
        .eq("owner_id", String(existingRow.owner_id))
        .eq("recipient_id", String(existingRow.recipient_id));
    }
    return { notification: safeNotification(changed.data as Record<string, unknown>) };
  }
  return { notification: safeNotification(existingRow) };
}

async function deliveryList(db: Database, access: NotificationAccess, body: Body) {
  const notificationId = stringValue(body, "notificationId", 80);
  const notification = await db.from("notification_inbox").select("id,owner_id,recipient_id").eq("id", notificationId).maybeSingle();
  if (notification.error || !notification.data || !isAuthorizedNotificationRow(access, notification.data as Record<string, unknown>)) throw new Error("Notification was not found.");
  const notificationRow = notification.data as Record<string, unknown>;
  const jobs = await db.from("notification_jobs")
    .select("id,status,created_at,updated_at")
    .eq("notification_id", notificationId)
    .eq("owner_id", String(notificationRow.owner_id))
    .eq("recipient_id", String(notificationRow.recipient_id));
  if (jobs.error) throw new Error("Notification state could not be loaded.");
  return {
    deliveries: (Array.isArray(jobs.data) ? jobs.data : []).map((row) => ({
      id: String((row as Record<string, unknown>).id),
      channel: "in_app",
      status: String((row as Record<string, unknown>).status || "created"),
      attemptCount: 0,
      updatedAt: (row as Record<string, unknown>).updated_at || (row as Record<string, unknown>).created_at || null,
      errorCode: null,
      recipientLabel: "Trusted Circle inbox",
    })),
  };
}

function inAppPreferences() {
  return {
    preferences: { inAppEnabled: true },
    capabilities: {
      whatsapp: { available: false, reason: "external_delivery_disabled" },
      push: { available: false, reason: "push_delivery_not_enabled" },
      email: { available: false, reason: "email_delivery_not_enabled" },
      sms: { available: false, reason: "external_delivery_disabled" },
    },
    devices: [],
  };
}

export async function handleNotificationRequest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (request.method !== "POST") return json({ error: "POST required." }, 405);
    const body = await request.json() as Body;
    const context = await authenticatedContext(request, { requireAppUnlock: false });
    const db = serviceClient();
    switch (body.action) {
      case "inbox_list": {
        const access = await authorizeNotificationAccess(context, db);
        return json(await inboxList(db, access, body));
      }
      case "inbox_update": {
        const access = await authorizeNotificationAccess(context, db);
        return json(await inboxUpdate(db, access, body));
      }
      case "delivery_list": {
        const access = await authorizeNotificationAccess(context, db);
        return json(await deliveryList(db, access, body));
      }
      case "preferences_get":
      case "preferences_update": return json(inAppPreferences());
      default: throw new Error("Notification action is not supported in in-app-only mode.");
    }
  } catch (error) {
    return errorResponse(error);
  }
}

Deno.serve(handleNotificationRequest);
