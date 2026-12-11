# Bug seat: cross answer

**Changed rule.** I accept the objection: refusing a call with no `lang` would cost English callers their facts, prices and safety line.
- **No `lang`:** treat the call as `en`. Store `tool_calls.lang = 'en'` and reason `lang_missing`, so every defaulted call shows in the tool log.
- **Unknown `lang` value** (anything but `en` or `es`): refuse with `needs_info`.
- **Emergency tool with no `lang`:** return both fixed lines.
- **What stays:** an explicit `es` never gets English text.
- **Release gate:** the Spanish evaluation cases must show 0 `lang_missing` before compile emits `additional_languages: ['es']`. This is the only point where D2 risk enters.

**S4 seam** (s4/decision.md:35-41):
- During the call, the consent answer goes to `text_consent_record_service` using the conversation id.
- Urgent reasons are stored as `conversation_intents` (`urgent`, reason).
- At ingest, `process.ts` calls `notify_urgent_call_service(call_id, reason)` once, after `link_conversation_artifacts_service`. Calling it from Node rather than SQL keeps S3's migration free of S4 objects. S4's migration is 20261212000200, so S3's lands first.
- S3's emergency tool kinds map to S4's reasons: `gas` to `gas_smell`, `carbon_monoxide` to `carbon_monoxide`, `other` to `caller_emergency`.

**Red-first tests:**
- tests/integration/tools.test.ts
  - "knowledge without lang answers en and records lang_missing" (needs_info -> ok)
  - "lang 'fr' is refused" (ok -> needs_info)
  - "es knowledge never returns English text" (English -> no_translation)
  - "emergency without lang says both fixed lines" (en only -> en+es)
- tests/unit/compile.test.ts
  - "additional_languages is [] while es evaluations show lang_missing" (['es'] -> [])
- tests/integration/receptionist-link.test.ts
  - "urgent intent sets calls.urgency and alerts S4 once with call_id, also on re-ingest" (0 or 2 -> 1)
  - "consent rows for the conversation get call_id at ingest" (null -> id)
  - "emergency kind other maps to caller_emergency"
