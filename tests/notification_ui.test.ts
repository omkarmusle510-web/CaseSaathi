import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import {
  InboxView,
  createNotificationEpochGate,
  getInvitationTokenFromLocation,
  isNotificationResponseCurrent,
  isEligibleTrustedContact,
  mergeNotificationPages,
  normalizeNotificationPreferences,
  scrubInvitationUrl,
  updateNotificationState,
} from "../src/notifications.jsx";

test("notification page merge deduplicates overlapping cursor results", () => {
  const merged = mergeNotificationPages(
    [{ id: "n-1", title: "First", createdAt: "2026-10-21T10:00:00Z" }],
    [
      { id: "n-1", title: "First updated", body: "safe", createdAt: "2026-10-21T10:00:00Z" },
      { id: "n-2", title: "Second", createdAt: "2026-10-21T09:00:00Z" },
    ],
  );
  assert.deepEqual(merged.map((item) => item.id), ["n-1", "n-2"]);
  assert.equal(merged[0].title, "First updated");
});

test("read and acknowledgement mutations preserve monotonic state and unread count", () => {
  const current = {
    notifications: [{ id: "n-1", title: "Alert", readAt: null, acknowledgedAt: null }],
    unreadCount: 1,
  };
  const read = updateNotificationState(current, current.notifications[0], { read: true });
  assert.equal(read.notifications[0].readAt !== null, true);
  assert.equal(read.unreadCount, 0);

  const acknowledged = updateNotificationState(read, read.notifications[0], { acknowledged: true });
  assert.equal(acknowledged.notifications[0].acknowledgedAt !== null, true);
  assert.equal(acknowledged.unreadCount, 0);
});

test("stale notification responses are rejected after the epoch changes", () => {
  const gate = createNotificationEpochGate();
  const first = gate.begin();
  gate.invalidate();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(isNotificationResponseCurrent(2, first), false);
  const current = gate.begin();
  assert.equal(gate.isCurrent(current), true);
});

test("invitation tokens accept fragments while retaining legacy query support", () => {
  assert.equal(getInvitationTokenFromLocation({ search: "?token=legacy-token", hash: "#dashboard" }), "legacy-token");
  assert.equal(getInvitationTokenFromLocation({ search: "", hash: "#invite/fragment-token" }), "fragment-token");
  assert.equal(getInvitationTokenFromLocation({ search: "", hash: "#token=fragment-query-token" }), "fragment-query-token");
});

test("invitation URL scrubbing removes the token from the address while caller-held token stays usable", () => {
  const calls: string[] = [];
  const location = { href: "https://zenom.example/trusted#token=memory-token", pathname: "/trusted", search: "", hash: "#token=memory-token" };
  assert.equal(scrubInvitationUrl(location, { replaceState: (_state: unknown, _title: string, url: string) => calls.push(url) }), true);
  assert.deepEqual(calls, ["/trusted"]);
  assert.equal(getInvitationTokenFromLocation(location), "memory-token");
});

test("trusted contact eligibility requires an accepted authenticated account link", () => {
  const contact = { status: "accepted", recipientLinked: true };
  assert.equal(isEligibleTrustedContact(contact), true);
  assert.equal(isEligibleTrustedContact({ ...contact, recipientLinked: false }), false);
});

test("notification preferences expose only the in-app channel", () => {
  assert.deepEqual(normalizeNotificationPreferences({}), {
    inAppEnabled: true,
  });
});

test("locked inbox markup does not expose notification title or body", () => {
  const markup = renderToStaticMarkup(React.createElement(InboxView, {
    canOperate: false,
    accountKey: "",
  }));
  assert.match(markup, /Notification content stays unavailable while the app is locked/);
  assert.doesNotMatch(markup, /private incident details|Sensitive notification title/i);
});
