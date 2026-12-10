/**
 * Mistake-recovery signals (docs/26-measurement.md, M2). Client-safe constants shared by the helper, the server action
 * and the tests. Ids and enums only: the action is a short code like "call.follow_up", never text from a person.
 */
export const SIGNALS = ["undo_used", "undo_refused", "save_failed"] as const;
export type Signal = (typeof SIGNALS)[number];

export const SIGNAL_AREAS = ["today", "calls", "customers", "appointments", "receptionist", "settings", "notifications"] as const;
export type SignalArea = (typeof SIGNAL_AREAS)[number];

/** The closed list of action codes the app sends. Same list as the database check on usage_signals.action. */
export const SIGNAL_ACTIONS = ["call.follow_up", "call.feedback", "call.undo", "customer.change", "customer.undo"] as const;
export type SignalAction = (typeof SIGNAL_ACTIONS)[number];
