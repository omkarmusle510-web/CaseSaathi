import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { processNotificationJobs } from "../supabase/functions/_shared/notification-engine.ts";

class FakeDatabase {
  constructor(private readonly rows: Array<Record<string, unknown>>, private readonly failure = false) {}

  from(table: string) {
    assert.equal(table, "notification_jobs");
    const filters = new Map<string, unknown>();
    const builder: any = {
      select: () => builder,
      eq: (field: string, value: unknown) => { filters.set(field, value); return builder; },
      limit: () => builder,
      then: (resolve: (value: unknown) => unknown) => resolve({
        data: this.failure ? null : this.rows.filter((row) => [...filters.entries()].every(([field, value]) => row[field] === value)),
        error: this.failure ? new Error("synthetic database failure") : null,
      }),
    };
    return builder;
  }
}

test("in-app reconciliation counts only atomic in-app notification jobs", async () => {
  const summary = await processNotificationJobs(new FakeDatabase([
    { id: "job-1", channel: "in_app", status: "created", owner_id: "owner-1", event_id: "event-1" },
    { id: "job-2", channel: "in_app", status: "created", owner_id: "owner-1", event_id: "event-1" },
  ]), { ownerId: "owner-1", eventId: "event-1" });
  assert.deepEqual(summary, {
    claimed: 2,
    attempted: 0,
    created: 2,
    failed: 0,
    unconfirmed: 0,
    retryScheduled: 0,
    skipped: 0,
    errors: 0,
  });
});

test("notification reconciliation fails closed on database errors", async () => {
  const summary = await processNotificationJobs(new FakeDatabase([], true));
  assert.equal(summary.claimed, 0);
  assert.equal(summary.created, 0);
  assert.equal(summary.errors, 1);
});

test("notification migration is recipient-scoped and contains no external delivery path", () => {
  const migration = readFileSync("supabase/migrations/202610210012_notification_channels.sql", "utf8");
  assert.match(migration, /create trigger emergency_events_enqueue_in_app_notifications/);
  assert.match(migration, /recipient_user_id/);
  assert.match(migration, /zenom_trigger_manual_emergency/);
  assert.match(migration, /zenom_link_trusted_invitation/);
  assert.doesNotMatch(migration, /TWILIO|sendSms|whatsapp_enabled|notification_callback_events/i);
});

test("notification migrations qualify pgcrypto and preserve account-only links", () => {
  const migration = readFileSync("supabase/migrations/202610210012_notification_channels.sql", "utf8");
  const forward = readFileSync("supabase/migrations/202610220013_trusted_circle_forward_fixes.sql", "utf8");
  assert.match(migration, /extensions\.gen_random_bytes\(/);
  assert.match(migration, /extensions\.digest\(/);
  assert.doesNotMatch(migration, /(?:^|[^.])gen_random_bytes\s*\(/m);
  assert.doesNotMatch(migration, /(?:^|[^.])digest\s*\(/m);
  assert.match(forward, /create or replace function public\.zenom_record_app_pin_attempt/);
  assert.match(forward, /extensions\.gen_random_bytes\(/);
  assert.match(forward, /recipient_user_id is not null and linked_at is not null/);
  assert.match(forward, /phone_verified_at is not null/);
});

test("forward migration 0014 makes Trusted Circle optional, supports email invitations, and keeps phone unverified", () => {
  const forward014 = readFileSync("supabase/migrations/202610230014_optional_trusted_circle_email_invitations.sql", "utf8");
  const securitySource = readFileSync("supabase/functions/security/index.ts", "utf8");
  assert.match(forward014, /alter column phone_e164 drop not null/);
  assert.match(forward014, /create or replace function public\.zenom_validate_app_unlock/);
  assert.match(forward014, /create or replace function public\.zenom_resolve_discoverable_account/);
  assert.match(forward014, /create or replace function public\.zenom_accept_trusted_request/);
  assert.match(forward014, /no_eligible_contacts/);
  assert.match(forward014, /email_mismatch/);
  assert.match(securitySource, /setupComplete:\s*Boolean\(profile\)/);
  assert.match(securitySource, /phone_recorded/);
  assert.match(securitySource, /sms_delivery_not_configured/);
  assert.match(securitySource, /in_app_request_created/);
});

test("notification service authorization checks unlock state and current recipient links", () => {
  const source = readFileSync("supabase/functions/notifications/index.ts", "utf8");
  assert.match(source, /authorizeNotificationAccess/);
  assert.match(source, /zenom_validate_app_unlock/);
  assert.match(source, /recipientOwnerIds/);
  assert.match(source, /status", "accepted"/);
  assert.match(source, /linked_at/);
});
