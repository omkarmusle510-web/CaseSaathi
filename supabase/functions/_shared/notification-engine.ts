export type ProcessNotificationJobsOptions = {
  ownerId?: string;
  eventId?: string;
  limit?: number;
};

export type NotificationProcessSummary = {
  claimed: number;
  attempted: number;
  created: number;
  failed: number;
  unconfirmed: number;
  retryScheduled: number;
  skipped: number;
  errors: number;
};

type DatabaseLike = {
  from: (table: string) => any;
};

function boundedLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return 50;
  return Math.min(Math.max(Math.floor(value as number), 1), 100);
}

/**
 * In-app notifications are created atomically by the emergency_events AFTER
 * INSERT trigger. This function is intentionally a safe reconciliation read,
 * not an external delivery worker: there are no provider calls or blind
 * retries in the in-app-only implementation.
 */
export async function processNotificationJobs(
  db: DatabaseLike,
  options: ProcessNotificationJobsOptions = {},
): Promise<NotificationProcessSummary> {
  const summary: NotificationProcessSummary = {
    claimed: 0,
    attempted: 0,
    created: 0,
    failed: 0,
    unconfirmed: 0,
    retryScheduled: 0,
    skipped: 0,
    errors: 0,
  };
  try {
    let query = db.from("notification_jobs")
      .select("id,status,event_id,owner_id")
      .eq("channel", "in_app")
      .eq("status", "created")
      .limit(boundedLimit(options.limit));
    if (options.ownerId) query = query.eq("owner_id", options.ownerId);
    if (options.eventId) query = query.eq("event_id", options.eventId);
    const result = await query;
    if (result.error) {
      summary.errors = 1;
      return summary;
    }
    const rows = Array.isArray(result.data) ? result.data : [];
    summary.claimed = rows.length;
    summary.created = rows.length;
    return summary;
  } catch {
    summary.errors = 1;
    return summary;
  }
}
