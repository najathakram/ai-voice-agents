/**
 * Notification kinds (S4). Pure: safe for unit tests and for B3's screens to import.
 * The kinds mirror `private.notification_kinds()` in `20261212020100_notifications.sql`.
 * Retry waits live in SQL (`private.delivery_retry_delay`: 1, 5, 30 minutes, plus 2 hours for email, then failed).
 */
export const NOTIFICATION_KINDS = [
  "call_needs_you",
  "new_job",
  "visit_booked",
  "visit_changed",
  "visit_cancelled",
  "booking_not_confirmed",
  "calendar_disconnected",
  "ingest_delayed",
  "urgent_call",
  "customer_replied",
  "caller_text_not_sent",
  "texts_not_reaching_you",
  "usage_80",
  "usage_100",
  "payment_failed",
  "billing_lapsed",
  "refund_proposed",
  "setup_fee_refunded",
  "setup_fee_refund_closed",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export function isNotificationKind(v: string): v is NotificationKind {
  return (NOTIFICATION_KINDS as readonly string[]).includes(v);
}
