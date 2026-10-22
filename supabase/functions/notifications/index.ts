import { authenticatedContext, serviceClient } from "../_shared/supabase.ts";
import { corsHeaders, errorResponse, json } from "../_shared/http.ts";

type Body = Record<string, unknown>;
type Database = ReturnType<typeof serviceClient>;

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

function userScope(query: any, userId: string) {
  return query.or(`owner_id.eq.${userId},recipient_id.eq.${userId}`);
}

async function inboxList(db: Database, userId: string, body: Body) {
  const limit = limitValue(body.limit);
  const cursor = parseCursor(body.cursor);
  let query = userScope(db.from("notification_inbox")
    .select("id,event_id,notification_type,title,body,created_at,read_at,acknowledged_at,reference_code,trigger_type,location_status,latitude,longitude,accuracy_meters,location_captured_at,location_stale")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1), userId);
  // Keep the recipient scope as the only OR predicate. Timestamp keyset
  // pagination is sufficient for this safe history view; the secondary ID
  // ordering only resolves ties within a page.
  if (cursor) query = query.lt("created_at", cursor.createdAt);
  const [rowsResult, unreadResult] = await Promise.all([
    query,
    userScope(db.from("notification_inbox").select("id", { count: "exact", head: true }).is("read_at", null), userId),
  ]);
  if (rowsResult.error || unreadResult.error) throw new Error("Notifications could not be loaded.");
  const rows = (Array.isArray(rowsResult.data) ? rowsResult.data : []) as Array<Record<string, unknown>>;
  const visible = rows.slice(0, limit);
  const last = visible[visible.length - 1];
  return {
    notifications: visible.map(safeNotification),
    unreadCount: unreadResult.count || 0,
    nextCursor: rows.length > limit && last ? { createdAt: String(last.created_at), id: String(last.id) } : null,
  };
}

async function inboxUpdate(db: Database, userId: string, body: Body) {
  const notificationId = stringValue(body, "notificationId", 80);
  const update: Record<string, unknown> = {};
  if (body.read !== undefined) {
    if (typeof body.read !== "boolean") throw new Error("read must be boolean.");
    update.read_at = body.read ? new Date().toISOString() : null;
  }
  if (body.acknowledged !== undefined && typeof body.acknowledged !== "boolean") throw new Error("acknowledged must be boolean.");
  if (body.acknowledged === true) update.acknowledged_at = new Date().toISOString();
  let existingQuery = userScope(db.from("notification_inbox").select("id,event_id,notification_type,title,body,created_at,read_at,acknowledged_at,reference_code,trigger_type,location_status,latitude,longitude,accuracy_meters,location_captured_at,location_stale").eq("id", notificationId), userId);
  const existing = await existingQuery.maybeSingle();
  if (existing.error || !existing.data) throw new Error("Notification was not found.");
  if (Object.keys(update).length) {
    const changed = await userScope(db.from("notification_inbox").update(update).eq("id", notificationId), userId).select("id,event_id,notification_type,title,body,created_at,read_at,acknowledged_at,reference_code,trigger_type,location_status,latitude,longitude,accuracy_meters,location_captured_at,location_stale").single();
    if (changed.error || !changed.data) throw new Error("Notification could not be updated.");
    if (Object.prototype.hasOwnProperty.call(update, "read_at")) {
      await db.from("notification_jobs").update({ status: update.read_at ? "read" : "created", updated_at: new Date().toISOString() }).eq("notification_id", notificationId);
    }
    return { notification: safeNotification(changed.data as Record<string, unknown>) };
  }
  return { notification: safeNotification(existing.data as Record<string, unknown>) };
}

async function deliveryList(db: Database, userId: string, body: Body) {
  const notificationId = stringValue(body, "notificationId", 80);
  const notification = await userScope(db.from("notification_inbox").select("id").eq("id", notificationId), userId).maybeSingle();
  if (notification.error || !notification.data) throw new Error("Notification was not found.");
  const jobs = await userScope(db.from("notification_jobs").select("id,status,created_at,updated_at").eq("notification_id", notificationId), userId);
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
    // Recipient linking is account-authenticated. Inbox content is generic and
    // recipient-scoped by the explicit owner/recipient filters above.
    const { userId } = await authenticatedContext(request, { requireAppUnlock: false });
    const db = serviceClient();
    switch (body.action) {
      case "inbox_list": return json(await inboxList(db, userId, body));
      case "inbox_update": return json(await inboxUpdate(db, userId, body));
      case "delivery_list": return json(await deliveryList(db, userId, body));
      case "preferences_get":
      case "preferences_update": return json(inAppPreferences());
      default: throw new Error("Notification action is not supported in in-app-only mode.");
    }
  } catch (error) {
    return errorResponse(error);
  }
}

Deno.serve(handleNotificationRequest);
