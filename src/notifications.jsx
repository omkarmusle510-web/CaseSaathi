import React, { useCallback, useEffect, useRef, useState } from "react";
import { googleMapsUrl } from "./lib/emergencyLocation.js";
import { MapsLink } from "./emergencyLocationViews.jsx";

function apiCall(name, args) {
  return import("./lib/api.js").then((api) => api[name](...(args === undefined ? [] : [args])));
}

const listNotifications = (args) => apiCall("listNotifications", args);
const updateNotification = (args) => apiCall("updateNotification", args);
const getNotificationPreferences = () => apiCall("getNotificationPreferences");
const updateNotificationPreferences = (args) => apiCall("updateNotificationPreferences", args);
const revokeNotificationDevice = (deviceId) => apiCall("revokeNotificationDevice", deviceId);
const listNotificationDeliveries = (notificationId) => apiCall("listNotificationDeliveries", notificationId);

export const DEFAULT_NOTIFICATION_PREFERENCES = Object.freeze({
  inAppEnabled: true,
});

const NOTIFICATION_FIELDS = [
  {
    key: "inAppEnabled",
    label: "In-app Trusted Circle notifications",
    description: "Emergency notifications are stored in CaseSaathi and shown only to authenticated, linked recipients.",
    capability: "inApp",
  },
];

const DELIVERY_LABELS = {
  queued: "Queued",
  provider_accepted: "Accepted by provider",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
  unconfirmed: "Unconfirmed",
};

function hasOwn(value, key) {
  return value != null && Object.prototype.hasOwnProperty.call(value, key);
}

function textValue(value, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function nullableText(value) {
  return typeof value === "string" && value ? value : null;
}

export function normalizeNotificationPreferences(value) {
  const source = value?.preferences && typeof value.preferences === "object" ? value.preferences : value;
  return Object.fromEntries(Object.keys(DEFAULT_NOTIFICATION_PREFERENCES).map((key) => [
    key,
    hasOwn(source, key) ? source[key] === true : DEFAULT_NOTIFICATION_PREFERENCES[key],
  ]));
}

export function normalizeNotification(value) {
  if (!value || typeof value !== "object" || !value.id) return null;
  return {
    id: String(value.id),
    type: textValue(value.type, "notification"),
    title: textValue(value.title, "New notification"),
    body: textValue(value.body),
    createdAt: nullableText(value.createdAt),
    readAt: nullableText(value.readAt),
    acknowledgedAt: nullableText(value.acknowledgedAt),
    referenceCode: nullableText(value.referenceCode),
    eventId: nullableText(value.eventId),
    triggerType: textValue(value.triggerType, "pin_lockout"),
    locationStatus: textValue(value.locationStatus, "not_requested"),
    latitude: typeof value.latitude === "number" ? value.latitude : null,
    longitude: typeof value.longitude === "number" ? value.longitude : null,
    accuracyMeters: typeof value.accuracyMeters === "number" ? value.accuracyMeters : null,
    locationCapturedAt: nullableText(value.locationCapturedAt),
    locationStale: value.locationStale === true,
  };
}

export function normalizeNotificationList(value) {
  const rows = Array.isArray(value?.notifications) ? value.notifications : [];
  return {
    notifications: rows.map(normalizeNotification).filter(Boolean),
    unreadCount: Number.isFinite(Number(value?.unreadCount)) ? Math.max(0, Number(value.unreadCount)) : 0,
    nextCursor: value?.nextCursor && typeof value.nextCursor === "object" ? value.nextCursor : null,
  };
}

/** Merge a server page without rendering duplicate rows when cursors overlap. */
export function mergeNotificationPages(existing, incoming) {
  const byId = new Map();
  for (const row of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const notification = normalizeNotification(row);
    if (notification) byId.set(notification.id, notification);
  }
  return [...byId.values()].sort((left, right) => {
    const leftTime = left.createdAt ? new Date(left.createdAt).getTime() : 0;
    const rightTime = right.createdAt ? new Date(right.createdAt).getTime() : 0;
    return rightTime - leftTime;
  });
}

function decodeToken(value) {
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Read a fragment token while retaining support for the original ?token= URL. */
export function getInvitationTokenFromLocation(locationLike) {
  const location = locationLike || (typeof window !== "undefined" ? window.location : null);
  if (!location) return "";
  const query = new URLSearchParams(location.search || "");
  const legacyToken = query.get("token");
  if (legacyToken) return legacyToken;

  const rawHash = String(location.hash || "").replace(/^#/, "");
  if (!rawHash) return "";
  const hashQuery = rawHash.includes("?") ? rawHash.slice(rawHash.indexOf("?") + 1) : rawHash;
  const hashParams = new URLSearchParams(hashQuery);
  const parameterToken = hashParams.get("token");
  if (parameterToken) return parameterToken;

  const match = rawHash.match(/^(?:token|invite|invitation)(?:\/|:)(.+)$/i);
  if (match?.[1]) return decodeToken(match[1]);
  if (/^(?:invite|invitation)\?/i.test(rawHash)) {
    const value = new URLSearchParams(rawHash.slice(rawHash.indexOf("?") + 1)).get("token");
    if (value) return value;
  }

  // Do not treat ordinary app navigation hashes such as #dashboard as tokens.
  const knownViews = new Set(["dashboard", "inbox", "evidence", "timeline", "safepath", "complaint", "trusted-circle", "privacy", "storage-admin"]);
  if (!rawHash.includes("=") && !knownViews.has(rawHash) && rawHash.length >= 20) return decodeToken(rawHash);
  return "";
}

export function scrubInvitationUrl(locationLike, historyLike) {
  const location = locationLike || (typeof window !== "undefined" ? window.location : null);
  const history = historyLike || (typeof window !== "undefined" ? window.history : null);
  if (!location || !history?.replaceState) return false;
  let pathname = location.pathname || "/";
  let search = location.search || "";
  try {
    const url = new URL(location.href || `${pathname}${search}`,
      typeof window !== "undefined" ? window.location.origin : "http://localhost");
    url.searchParams.delete("token");
    pathname = url.pathname;
    search = url.search;
  } catch {
    search = "";
  }
  history.replaceState(null, "", `${pathname}${search}`);
  return true;
}

export function isEligibleTrustedContact(contact, channel) {
  return Boolean(contact && contact.status === "accepted" && contact.recipientLinked === true);
}

export function notificationCapabilityStatus(capability) {
  if (capability?.available === true) {
    return { label: "Configured", tone: "ready", detail: "Provider configuration is available. Delivery is recorded separately." };
  }
  return {
    label: "Not configured",
    tone: "pending",
    detail: textValue(capability?.reason, "This channel is unavailable until it is configured."),
  };
}

export function deliveryStatusLabel(status) {
  return DELIVERY_LABELS[status] || "Status unavailable";
}

export function createNotificationEpochGate() {
  let currentEpoch = 0;
  return {
    begin() {
      currentEpoch += 1;
      return currentEpoch;
    },
    invalidate() {
      currentEpoch += 1;
      return currentEpoch;
    },
    isCurrent(epoch) {
      return epoch === currentEpoch;
    },
  };
}

export function isNotificationResponseCurrent(currentEpoch, responseEpoch) {
  return currentEpoch === responseEpoch;
}

function capabilityValue(capabilities, key) {
  return capabilities && typeof capabilities[key] === "object" ? capabilities[key] : null;
}

function statusClass(tone) {
  return tone === "ready" ? "green" : tone === "error" ? "red" : "amber";
}

function formatDate(value, fallback = "Date not confirmed") {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function LoadingState({ message = "Loading…" }) {
  return <div className="loading-state" role="status" aria-live="polite">{message}</div>;
}

function EmptyState({ children }) {
  return <div className="empty-state">{children}</div>;
}

function PanelHeader({ eyebrow, title, subtitle, action }) {
  return (
    <div className="panel-header">
      <div>
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h2>{title}</h2>
        {subtitle ? <div className="panel-subtitle">{subtitle}</div> : null}
      </div>
      {action || null}
    </div>
  );
}

export function updateNotificationState(current, notification, patch, serverNotification, serverUnreadCount) {
  const previousUnread = !notification.readAt;
  const nextNotification = normalizeNotification(serverNotification) || {
    ...notification,
    ...(hasOwn(patch, "read") ? { readAt: patch.read ? notification.readAt || new Date().toISOString() : null } : {}),
    ...(hasOwn(patch, "acknowledged") ? { acknowledgedAt: patch.acknowledged ? notification.acknowledgedAt || new Date().toISOString() : null } : {}),
  };
  const nextUnread = !nextNotification.readAt;
  const calculatedUnread = Math.max(0, current.unreadCount + (nextUnread ? 1 : 0) - (previousUnread ? 1 : 0));
  return {
    ...current,
    notifications: current.notifications.map((item) => item.id === notification.id ? nextNotification : item),
    unreadCount: Number.isFinite(Number(serverUnreadCount)) ? Math.max(0, Number(serverUnreadCount)) : calculatedUnread,
  };
}

export function NotificationUnreadSync({ canOperate = false, accountKey = "", onUnreadCountChange, fetchInbox = listNotifications }) {
  const generationRef = useRef(0);
  useEffect(() => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    const active = Boolean(canOperate && accountKey);
    if (!active) {
      onUnreadCountChange?.(0);
      return () => {
        generationRef.current += 1;
      };
    }
    let mounted = true;
    Promise.resolve()
      .then(() => fetchInbox({ limit: 1 }))
      .then((result) => {
        if (!mounted || generationRef.current !== generation) return;
        const normalized = normalizeNotificationList(result);
        onUnreadCountChange?.(normalized.unreadCount);
      })
      .catch(() => {
        // Inbox failures stay inside the notification surface and never replace workspace state.
      });
    return () => {
      mounted = false;
      generationRef.current += 1;
    };
  }, [accountKey, canOperate, fetchInbox, onUnreadCountChange]);
  return null;
}

export function InboxView({
  canOperate = false,
  accountKey = "",
  onUnreadCountChange,
  fetchInbox = listNotifications,
  saveNotification = updateNotification,
  fetchDeliveries = listNotificationDeliveries,
}) {
  const [state, setState] = useState({ status: "idle", error: null, notifications: [], unreadCount: 0, nextCursor: null, loadingMore: false });
  const [deliveryState, setDeliveryState] = useState({});
  const epochRef = useRef(0);

  useEffect(() => {
    onUnreadCountChange?.(state.unreadCount);
  }, [onUnreadCountChange, state.unreadCount]);

  const loadFirstPage = useCallback(() => {
    const epoch = epochRef.current;
    if (!canOperate || !accountKey) return Promise.resolve();
    setState((current) => ({ ...current, status: "loading", error: null, notifications: [], nextCursor: null, loadingMore: false }));
    return Promise.resolve()
      .then(() => fetchInbox({ limit: 20 }))
      .then((result) => {
        if (epochRef.current !== epoch) return;
        const page = normalizeNotificationList(result);
        setState({ status: "ready", error: null, notifications: page.notifications, unreadCount: page.unreadCount, nextCursor: page.nextCursor, loadingMore: false });
      })
      .catch((error) => {
        if (epochRef.current !== epoch) return;
        setState((current) => ({ ...current, status: "error", error: error?.message || "The inbox could not be loaded.", loadingMore: false }));
      });
  }, [accountKey, canOperate, fetchInbox]);

  useEffect(() => {
    const epoch = epochRef.current + 1;
    epochRef.current = epoch;
    setDeliveryState({});
    if (!canOperate || !accountKey) {
      setState({ status: "idle", error: null, notifications: [], unreadCount: 0, nextCursor: null, loadingMore: false });
      return () => {
        epochRef.current += 1;
      };
    }
    void loadFirstPage();
    return () => {
      epochRef.current += 1;
    };
  }, [accountKey, canOperate, loadFirstPage]);

  function loadMore() {
    const cursor = state.nextCursor;
    const epoch = epochRef.current;
    if (!cursor || state.loadingMore || !canOperate || !accountKey) return;
    setState((current) => ({ ...current, loadingMore: true, error: null }));
    Promise.resolve()
      .then(() => fetchInbox({ limit: 20, cursor }))
      .then((result) => {
        if (epochRef.current !== epoch) return;
        const page = normalizeNotificationList(result);
        setState((current) => ({
          ...current,
          status: "ready",
          error: null,
          notifications: mergeNotificationPages(current.notifications, page.notifications),
          unreadCount: page.unreadCount,
          nextCursor: page.nextCursor,
          loadingMore: false,
        }));
      })
      .catch((error) => {
        if (epochRef.current !== epoch) return;
        setState((current) => ({ ...current, error: error?.message || "Older notifications could not be loaded.", loadingMore: false }));
      });
  }

  async function changeNotification(notification, patch) {
    if (!canOperate || !accountKey) return;
    const epoch = epochRef.current;
    try {
      const result = await saveNotification({ notificationId: notification.id, ...patch });
      if (epochRef.current !== epoch) return;
      setState((current) => updateNotificationState(current, notification, patch, result?.notification, result?.unreadCount));
    } catch (error) {
      if (epochRef.current !== epoch) return;
      setState((current) => ({ ...current, error: error?.message || "The notification could not be updated." }));
    }
  }

  async function markAllRead() {
    const unread = state.notifications.filter((notification) => !notification.readAt);
    for (const notification of unread) await changeNotification(notification, { read: true });
  }

  async function toggleDeliveries(notification) {
    const current = deliveryState[notification.id];
    if (current?.status === "ready") {
      setDeliveryState((value) => ({ ...value, [notification.id]: { ...current, open: !current.open } }));
      return;
    }
    const epoch = epochRef.current;
    setDeliveryState((value) => ({ ...value, [notification.id]: { status: "loading", open: true, deliveries: [], error: null } }));
    try {
      const result = await fetchDeliveries(notification.id);
      if (epochRef.current !== epoch) return;
      const deliveries = Array.isArray(result?.deliveries) ? result.deliveries.map((item) => ({
        id: textValue(item?.id, "delivery"),
        channel: textValue(item?.channel, "channel"),
        status: textValue(item?.status),
        attemptCount: Number.isFinite(Number(item?.attemptCount)) ? Number(item.attemptCount) : 0,
        updatedAt: nullableText(item?.updatedAt),
        errorCode: nullableText(item?.errorCode),
        recipientLabel: nullableText(item?.recipientLabel),
      })) : [];
      setDeliveryState((value) => ({ ...value, [notification.id]: { status: "ready", open: true, deliveries, error: null } }));
    } catch (error) {
      if (epochRef.current !== epoch) return;
      setDeliveryState((value) => ({ ...value, [notification.id]: { status: "error", open: true, deliveries: [], error: error?.message || "Delivery status could not be loaded." } }));
    }
  }

  if (!canOperate || !accountKey) {
    return <section className="panel pad notification-panel"><PanelHeader eyebrow="PRIVATE WORKSPACE / INBOX" title="Notifications" subtitle="Sign in and unlock the app to view protected notifications." /><EmptyState>Notification content stays unavailable while the app is locked.</EmptyState></section>;
  }

  return (
    <>
      <section className="page-heading notification-heading">
        <div>
          <p className="eyebrow">PRIVATE WORKSPACE / INBOX</p>
          <h1>Notifications</h1>
          <p className="lede">Review server history and delivery state after the app is unlocked. Notification content is kept in memory only in this browser view.</p>
        </div>
        <div className="notification-summary"><span className="status neutral">{state.unreadCount} unread</span>{state.unreadCount ? <button className="button quiet small" type="button" onClick={() => void markAllRead()}>Mark all read</button> : null}</div>
      </section>
      <section className="panel pad notification-panel">
        <PanelHeader eyebrow="SERVER HISTORY" title="Your inbox" subtitle="Read and acknowledgement changes are saved to your account. Delivery status never changes acknowledgement." action={<button className="button secondary small" type="button" onClick={() => void loadFirstPage()} disabled={state.status === "loading"}>Refresh</button>} />
        {state.error ? <div className="notice error" role="alert">{state.error}<button className="button quiet small" type="button" onClick={() => void loadFirstPage()}>Try again</button></div> : null}
        {state.status === "loading" ? <LoadingState message="Loading your notification history…" /> : null}
        {state.status === "ready" && !state.notifications.length ? <EmptyState><h3>No notifications yet</h3><p>New notifications will appear here after the server records them.</p></EmptyState> : null}
        {state.notifications.length ? <div className="notification-list">{state.notifications.map((notification) => {
          const deliveries = deliveryState[notification.id];
          return (
            <article className={`notification-card ${notification.readAt ? "" : "unread"}`} key={notification.id}>
              <div className="notification-card-main">
                <div className="notification-card-heading"><div><span className="notification-type">{notification.type}</span><h3>{notification.title}</h3></div><time>{formatDate(notification.createdAt)}</time></div>
                {notification.body ? <p className="notification-body">{notification.body}</p> : null}
                 <div className="notification-meta">{notification.referenceCode ? <span>Reference {notification.referenceCode}</span> : null}<span>{notification.triggerType === "manual_emergency" ? "Manual emergency" : "PIN lockout"}</span><span>{notification.readAt ? "Read" : "Unread"}</span>{notification.acknowledgedAt ? <span>Acknowledged</span> : null}</div>
                 <div className="notification-location-detail"><strong>Location: {notification.locationStatus === "available" ? "Available" : notification.locationStatus === "permission_denied" ? "Permission unavailable" : "Unavailable"}</strong>{notification.locationStatus === "available" ? <span>{notification.latitude?.toFixed(5)}, {notification.longitude?.toFixed(5)}{notification.accuracyMeters != null ? ` · accuracy ${Math.round(notification.accuracyMeters)} m` : ""}{notification.locationCapturedAt ? ` · captured ${formatDate(notification.locationCapturedAt)}` : ""}{notification.locationStale ? " · stale snapshot" : ""}</span> : <span>No usable event-specific location was captured.</span>}{notification.locationStatus === "available" ? <MapsLink url={googleMapsUrl(notification.latitude, notification.longitude)} /> : null}</div>
              </div>
              <div className="notification-actions">
                <button className="button quiet small" type="button" onClick={() => void changeNotification(notification, { read: !notification.readAt })}>{notification.readAt ? "Mark unread" : "Mark read"}</button>
                {!notification.acknowledgedAt ? <button className="button quiet small" type="button" onClick={() => void changeNotification(notification, { acknowledged: true })}>Acknowledge</button> : null}
                <button className="button quiet small" type="button" onClick={() => void toggleDeliveries(notification)}>{deliveries?.open ? "Hide delivery" : "Delivery status"}</button>
              </div>
              {deliveries?.open ? <div className="notification-delivery-state">
                {deliveries.status === "loading" ? <LoadingState message="Loading delivery status…" /> : null}
                {deliveries.error ? <div className="notice error" role="alert">{deliveries.error}</div> : null}
                {deliveries.status === "ready" && !deliveries.deliveries.length ? <p className="microcopy">No delivery records are available for this notification.</p> : null}
                {deliveries.deliveries.length ? <div className="delivery-list">{deliveries.deliveries.map((delivery) => <div className="delivery-row" key={delivery.id}><div><strong>{delivery.channel}</strong><small>{delivery.recipientLabel || "Recipient"} · {delivery.attemptCount} attempt{delivery.attemptCount === 1 ? "" : "s"}</small></div><div><span className={`status ${delivery.status === "delivered" || delivery.status === "sent" ? "green" : delivery.status === "failed" ? "red" : "amber"}`}>{deliveryStatusLabel(delivery.status)}</span>{delivery.errorCode ? <small className="delivery-error">Error code: {delivery.errorCode}</small> : null}</div></div>)}</div> : null}
              </div> : null}
            </article>
          );
        })}</div> : null}
        {state.nextCursor ? <div className="notification-pagination"><button className="button secondary" type="button" onClick={loadMore} disabled={state.loadingMore}>{state.loadingMore ? "Loading older…" : "Load older notifications"}</button></div> : null}
      </section>
    </>
  );
}

function osPermissionCopy() {
  return "Not requested on web; phone app only";
}

function normalizePreferenceResponse(value) {
  const source = value && typeof value === "object" ? value : {};
  const capabilities = source.capabilities && typeof source.capabilities === "object" ? source.capabilities : {};
  const devices = Array.isArray(source.devices) ? source.devices.map((device) => ({
    id: textValue(device?.id, "device"),
    platform: textValue(device?.platform, "phone"),
    createdAt: nullableText(device?.createdAt),
    lastSeenAt: nullableText(device?.lastSeenAt),
    revokedAt: nullableText(device?.revokedAt),
  })) : [];
  return { preferences: normalizeNotificationPreferences(source), capabilities, devices };
}

export function NotificationPreferencesPanel({
  canOperate = false,
  accountKey = "",
  loadPreferences = getNotificationPreferences,
  savePreferences = updateNotificationPreferences,
  revokeDevice = revokeNotificationDevice,
}) {
  const [state, setState] = useState({ status: "idle", error: null, preferences: DEFAULT_NOTIFICATION_PREFERENCES, capabilities: {}, devices: [], saving: false });
  const epochRef = useRef(0);

  const load = useCallback(() => {
    const epoch = epochRef.current;
    if (!canOperate || !accountKey) return Promise.resolve();
    setState((current) => ({ ...current, status: "loading", error: null }));
    return Promise.resolve()
      .then(() => loadPreferences())
      .then((result) => {
        if (epochRef.current !== epoch) return;
        const normalized = normalizePreferenceResponse(result);
        setState({ status: "ready", error: null, ...normalized, saving: false });
      })
      .catch((error) => {
        if (epochRef.current !== epoch) return;
        setState((current) => ({ ...current, status: "error", error: error?.message || "Notification preferences could not be loaded.", saving: false }));
      });
  }, [accountKey, canOperate, loadPreferences]);

  useEffect(() => {
    const epoch = epochRef.current + 1;
    epochRef.current = epoch;
    if (!canOperate || !accountKey) {
      setState({ status: "idle", error: null, preferences: DEFAULT_NOTIFICATION_PREFERENCES, capabilities: {}, devices: [], saving: false });
      return () => {
        epochRef.current += 1;
      };
    }
    void load();
    return () => {
      epochRef.current += 1;
    };
  }, [accountKey, canOperate, load]);

  async function toggle(field) {
    if (!canOperate || !accountKey || state.saving) return;
    const epoch = epochRef.current;
    const nextPreferences = { ...state.preferences, [field]: !state.preferences[field] };
    setState((current) => ({ ...current, preferences: nextPreferences, saving: true, error: null }));
    try {
      const result = await savePreferences(nextPreferences);
      if (epochRef.current !== epoch) return;
      const normalized = normalizePreferenceResponse(result || { preferences: nextPreferences, capabilities: state.capabilities, devices: state.devices });
      setState({ status: "ready", error: null, ...normalized, saving: false });
    } catch (error) {
      if (epochRef.current !== epoch) return;
      setState((current) => ({ ...current, preferences: state.preferences, error: error?.message || "Notification preference could not be saved.", saving: false }));
    }
  }

  async function revoke(id) {
    if (!canOperate || !accountKey || state.saving) return;
    const epoch = epochRef.current;
    setState((current) => ({ ...current, saving: true, error: null }));
    try {
      await revokeDevice(id);
      if (epochRef.current !== epoch) return;
      setState((current) => ({ ...current, devices: current.devices.map((device) => device.id === id ? { ...device, revokedAt: new Date().toISOString() } : device), saving: false }));
    } catch (error) {
      if (epochRef.current !== epoch) return;
      setState((current) => ({ ...current, error: error?.message || "The phone device could not be revoked.", saving: false }));
    }
  }

  if (!canOperate || !accountKey) {
   return <section className="panel pad notification-preferences"><PanelHeader eyebrow="NOTIFICATIONS" title="Notification preferences" subtitle="Preferences stay unavailable until you sign in and unlock the app." /><EmptyState>Nothing is loaded while the app is locked.</EmptyState></section>;
  }

  return (
    <section className="panel pad notification-preferences">
      <PanelHeader eyebrow="NOTIFICATIONS" title="Notification preferences" subtitle="Configuration, delivery state, and phone operating-system permission are separate statuses." action={<button className="button secondary small" type="button" onClick={() => void load()} disabled={state.status === "loading" || state.saving}>Refresh</button>} />
      {state.error ? <div className="notice error" role="alert">{state.error}</div> : null}
      {state.status === "loading" ? <LoadingState message="Loading notification preferences…" /> : null}
      {state.status !== "loading" ? <>
         <div className="notification-preference-list">{NOTIFICATION_FIELDS.map((field) => {
          const capability = capabilityValue(state.capabilities, field.capability);
          const capabilityStatus = notificationCapabilityStatus(capability);
           return <div className="notification-preference-row" key={field.key}><div><strong>{field.label}</strong><p>{field.description}</p><div className="notification-status-line"><span className="status green">Enabled</span><small>Created and read inside CaseSaathi; no external delivery is attempted.</small></div></div></div>;
        })}</div>
        <div className="notification-device-section"><div className="panel-header"><div><h3>Phone devices</h3><div className="panel-subtitle">Only authenticated Android or iOS devices registered by the phone app appear here. Device tokens are never shown.</div></div></div>{!state.devices.length ? <p className="microcopy">No phone devices are registered.</p> : <div className="notification-device-list">{state.devices.map((device) => <div className="device-row" key={device.id}><div><strong>{device.platform}</strong><small>Last seen {formatDate(device.lastSeenAt, "not recorded")}</small></div><div className="admin-row-actions"><span className={`status ${device.revokedAt ? "neutral" : "green"}`}>{device.revokedAt ? "Revoked" : "Registered"}</span>{!device.revokedAt ? <button className="button danger small" type="button" onClick={() => void revoke(device.id)} disabled={state.saving}>Revoke</button> : null}</div></div>)}</div>}</div>
      </> : null}
    </section>
  );
}

export function TrustedContactChannelSummary({ contact }) {
  const phoneLabel = contact?.phone
    ? (contact.phoneVerified ? "Phone verified" : "Phone unverified")
    : "No phone stored";
  if (contact?.status === "revoked" || contact?.state === "revoked") {
    return <span className="trusted-channel-summary muted">Revoked · {phoneLabel}</span>;
  }
  if (contact?.recipientLinked) {
    return <span className="trusted-channel-summary">Linked CaseSaathi account · {phoneLabel}</span>;
  }
  if (contact?.state === "pending_request" || contact?.recipientMatched) {
    return <span className="trusted-channel-summary muted">Pending in-app request (awaiting recipient acceptance) · {phoneLabel}</span>;
  }
  const delivery = contact?.invitation?.deliveryStatus;
  const deliveryCopy = delivery === "sent"
    ? "Invitation email sent"
    : delivery === "unconfigured"
    ? "Email service not configured"
    : "Invited (awaiting signup/acceptance)";
  return <span className="trusted-channel-summary muted">{deliveryCopy} · {phoneLabel}</span>;
}
