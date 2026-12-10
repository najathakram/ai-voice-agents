# Measurement (src/modules/measurement/, call feedback, migration 0600)
- src/modules/measurement/signals.ts: `SIGNALS` (undo_used|undo_refused|save_failed), `SIGNAL_AREAS`, `SIGNAL_ACTIONS`, types `Signal` `SignalArea` `SignalAction`
- measurement/actions.ts ("use server"): `recordSignalAction(input: unknown)` -> RPC record_signal
- measurement/maintenance.ts: `purgeUsageSignals(service, days=180)`, `USAGE_SIGNAL_RETENTION_DAYS`; run by `/api/jobs/maintenance` (bearer, POST/GET)
- src/lib/signals.ts: `recordSignal(signal, area, action)` client fire-and-forget
- Call feedback (src/modules/calls/): `feedback.ts` (`FEEDBACK_REASONS`, `FEEDBACK_LABEL`, `isFeedbackReason`, `feedbackNeedLine`), `feedback-actions.ts` (`setCallFeedback`, `withdrawCallFeedback`), `feedback-queries.ts` (`feedbackForCalls`, `CallFeedbackView`)
- UI: components/calls/call-feedback.tsx (`CallFeedback`), notice-host.tsx (`CallNoticeHost`, `useNotify`)
- DB supabase/migrations/20261209000600_measurement.sql: tables call_feedback, usage_signals; RPCs call_feedback_set/withdraw/mine, record_signal, purge_usage_signals(p_older_than_days)
- Tests: supabase/tests/database/006_measurement.test.sql, tests/integration/measurement.test.ts, tests/unit/{measurement,maintenance-route}.test.ts, tests/e2e/measurement.spec.ts
