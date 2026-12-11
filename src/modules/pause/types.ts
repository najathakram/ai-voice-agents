/** Shapes shared by the pause screens, the routing job and the unit tests (no I/O here). */

export type PauseKind = "manual" | "scheduled";

/** The nearest scheduled pause that has not started. */
export interface NextPause {
  id: string;
  firstDay: string;
  lastDay: string;
  /** First day 00:00 in `timezone`. */
  startsAt: string;
  /** The day after the last day, 00:00 in `timezone`: when the receptionist answers again. */
  endsAt: string;
  timezone: string;
}

/** What `receptionist_pause_state` answers: derived from the pause rows at this moment, never stored. */
export interface PauseState {
  paused: boolean;
  kind: PauseKind | null;
  /** When the reported pause ends; null for a manual pause that stays until resumed. */
  until: string | null;
  pauseId: string | null;
  /** When the reported pause began. */
  since: string | null;
  voicemailNumber: string | null;
  /** The business's time zone now (a scheduled pause keeps the zone it was made in). */
  timezone: string;
  next: NextPause | null;
}

export type AdapterStatus = "not_connected" | "observed" | "unknown";

/** What the routing job last SAW at the provider (table receptionist_routing). */
export interface RoutingRow {
  adapterStatus: AdapterStatus;
  observedPaused: boolean | null;
  observedForwardTo: string | null;
  observedAt: string | null;
  lastApplyAt: string | null;
  lastErrorCode: string | null;
  attempts: number;
  mismatchSince: string | null;
}

export type PauseViewKey = "answering" | "upcoming" | "pausing" | "paused" | "not_active" | "could_not" | "resuming";

/** Everything a screen needs to say about pause. Chosen in one place: `pauseView` in present.ts. */
export interface PauseView {
  key: PauseViewKey;
  title: string;
  detail: string | null;
  tone: "neutral" | "progress" | "paused" | "warning";
  /** Show a "Try again" button (a person may ask for another attempt). */
  tryAgain: boolean;
}

export interface ScheduledPause {
  id: string;
  firstDay: string;
  lastDay: string;
  timezone: string;
}

export interface HistoryEntry {
  id: number;
  at: string;
  action: string;
  actorKind: string;
  actorEmail: string | null;
  firstDay: string | null;
  lastDay: string | null;
}
