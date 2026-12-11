# S3 options: receptionist knowledge, prices, tools, releases, Spanish (D2) (Architect seat)

Pinned: main @4d04470 (`@C`), briefs `@wt`. Brief = `factory/briefs/2026-12-09-build-all/S3-receptionist.md` (`B:`), owner rulings `OWNER-DECISIONS.md` (`OD:`).
Facts checked at the sha:
- `agents` has no secret or language column (0200:15-28). `calls` has no urgency or language column, and its disposition check has no `booking_pending` (0200:48).
- No `jobs` table: the brief's "job" is `leads` (0400:45). No `phone_numbers`. `bookVisit` absent (book.ts exports holdVisit :138, confirmVisit :501, moveVisit :673).
- `nextFreeSlots` is pure (slots.ts:240). pgTAP `006_measurement.test.sql` exists, so the brief's `006_receptionist` name is taken. The RLS-on test is generic (000_rls_all_tables).
- SDK @wt: `default_language`/`additional_languages`/`multilingual_mode` (CreateAgentRequest.d.ts:63-70, "request" recommended); welcome message "should be in" default_language (:63); voice set per agent, picked at random per conversation, not per language (Agent.d.ts:17-18); the Conversation object has `heard_languages` (Conversation.d.ts:73-74), not parsed by webhook-schema.ts.
- The tool call body carries only params plus `call_info {conversation_id, from, to}` (contracts :177). So the call's current language reaches our tools only as a tool parameter.
- Reserved param names (:173) do not include `lang`.

Shared by every option (not in question): per-agent bearer secret hashed in `tool_credentials` (B:15-17); HTTP 200 `{status, say, data}` (B:18-20); idempotent `tool_calls` (B:21); writes keyed by conversation id, attached at ingest (B:22-23); no LLM on our server (B:9-10); push to Phonic only by a platform admin with a key (B:11-14; BLK-02 so LATER in all options); S4 consent seam fixed (pack s12).

---

## O0. Do nothing new: the brief as written, English only, Spanish left to the model's live translation

- **Logic:** brief P1-P4 verbatim. Agent `default_language: en`, `additional_languages: [es]`. Tools return English facts and the model translates them live. The safety line is English only, in the base script.
- **Files:** brief P1 (migration, 2 modules, tool-auth, tool-handler, 6 routes), P2 (runtime/skills, compile, phonic admin, releases), P3 (page with 8 sections, data-table), P4 (e2e, evals, ADR).
- **Diff:** SQL about +1,100, src about +3,200, tests about +2,400. The brief estimates 4 packages; realistic about 30 builder hours.
- **Migration:** `20261209000600_receptionist.sql` as named, which clashes with 0600_measurement on main. It also needs `bookVisit`, which does not exist.
- **Replaces later:** all Spanish work is redone: the content schema, the tools' `say`, compile, the evals.
- **Spanish:** the model generates the Spanish wording of facts, prices and the gas/CO line on the call.
- **Split:** none. P1 alone (about 12 h) exceeds one 6 h brief and still waits for P26 for `book`.
- **Main weakness:** it breaks D2 (OD:18 "never generated", OD:19-20 "reviewed by a person before release"). It also does not fit 3 days.

## Common NOW cut and split for O1-O3 (axis B)

**Commit 0 (lead, 30 min, before fan-out):** the lead writes `src/modules/receptionist/types.ts` and `src/modules/receptionist/fixed-lines.ts` verbatim from the decision record:
- `types.ts`: the knowledge Zod schema, `Lang = 'en'|'es'`, the tool envelope, the reason enums and the RPC signatures.
- `fixed-lines.ts`: the gas/CO line, the `say` templates, the price/unit and hours templates, en+es, plus a `SPANISH_REVIEW {by, date, sha256}` record.

Builders only read these two files. One migration owner (A). The three briefs share no files.

| Brief | Files (disjoint) | Est |
|---|---|---|
| **A: database** | `supabase/migrations/20261211000800_receptionist.sql`; `supabase/tests/database/007_receptionist.test.sql`; `src/modules/calls/process.ts` (+4 lines: `link_conversation_artifacts_service` after `link_call_contact`, process.ts:96); `tests/integration/receptionist-link.test.ts` (CI) | 6 h |
| **B: tool runtime** | `src/server/tool-auth.ts`; `src/server/tool-handler.ts`; `src/modules/receptionist/{lookup,i18n,say}.ts`; `src/modules/pricing/evaluate.ts`; `src/app/api/tools/{knowledge,pricing,lead,callback,emergency}/route.ts`; `tests/unit/receptionist-*.test.ts`, `tests/unit/pricing-*.test.ts`, `tests/unit/tool-auth.test.ts`; `tests/integration/tools.test.ts` (CI, en+es cases) | 6 h |
| **C: compile and releases** | `runtime/skills/{discovery,price-shopping,construction-intake,booking,handoff,post-call}.md`; `runtime/compile.ts`; `src/modules/receptionist/releases.ts` (create and approve only); `tests/unit/compile.test.ts` + snapshots; `tests/unit/fixed-lines.test.ts` (Spanish review hash guard) | 5 h |

What the 0800 migration contains:
- Tables: `knowledge_versions`, `pricing_rules`, `transfer_destinations`, `phone_numbers`, `tool_credentials`, `tool_calls` (with `lang`, `duration_ms`, `reason`, `topic`), `conversation_intents` (kinds `callback|urgent`), `agent_releases`.
- Columns: `calls.urgency` and `calls.language`; `leads.source_conversation_id`.
- Functions: brief B:55-65 minus slots and booking.
- It touches NO table that P26's 0700 alters (no appointments column), so merge order with fix/s2 is free.

**LATER rows:**
- **L1** booking tools: `availability`, `book`, `find_caller_visits`, `slot_offers`, `appointments.source_conversation_id`, the `booking_pending` disposition. Starts after P26 merges and uses P26's API, not `bookVisit`. 6 h.
- **L2** `text_consent` route plus the `caller_text_promise_allowed` gate, after S4's migration. 1 h.
- **L3** the `/receptionist` screens: Spanish column and "Mark reviewed", `diff@9.0.0`, data-table. 2 briefs, about 10 h.
- **L4** Phonic admin adapter plus `publishRelease`/`rollbackRelease`. BLK-02. 4 h.
- **L5** tool-level eval scenarios en+es, README, ADR-006. 4 h. Voice replay en+es at hosting (BLK-02).
- **L6** B4 "What the receptionist did", B6 spam/block, "Questions it could not answer". 6 h.

### Axis C: the brief's stale facts, resolved the same way in O1-O3

| Brief says | Fact @C | Resolution |
|---|---|---|
| Migration `20261209000600` | 0600 = measurement; P26 claims 20261211000700 | `20261211000800_receptionist.sql`; the chair gives S4 0900; numbers must stay above 0700 |
| `bookVisit` | absent; book.ts being rewritten by P26 | booking moves to L1 against the post-merge API |
| tenant `phone_numbers` | no table | S3 creates it in 0800; S8 forwarding reuses it, never a second table |
| "job" | no `jobs` table | `leads` row (0400:45); "Call back" goes to `leads.next_step` |
| agent secret | no column | `tool_credentials` table, hash service-role only (B:42) |
| language | no column | `calls.language` set at ingest from OUR `tool_calls.lang` rows (L-019), not from the model summary |
| `booking_pending` disposition | not in the check (0200:48) | added in L1 with booking |
| pgTAP `006_receptionist` | 006 taken | `007_receptionist.test.sql` |

---

## O1. Smallest change: one bilingual agent, a whole-version Spanish overlay with one review stamp

- **Shape:**
  - One Phonic agent per tenant, `default_language en`, `additional_languages [es]`, `multilingual_mode request`.
  - `knowledge_versions` gets `content_es jsonb` (same schema, every field optional) plus `es_reviewed_by` and `es_reviewed_at`. Any draft save that changes `content` or `content_es` clears the stamp.
  - Publish with no stamp is allowed, but the published version is then English-only.
  - `pricing_rules` gets `label_es` and `assumptions_es`. `pricing_rule_approve` approves both languages.
- **Logic:** Spanish selection lives in `lookup.ts` (`content_es` field if reviewed, else nothing). `say` and price/hours wording come from the fixed templates.
- **Language to tools:** a required tool param `lang` (enum en|es) on every custom tool. The server defaults to `en` and stores the value in `tool_calls.lang`.
- **Missing Spanish:**
  - The tool answers `unavailable`, reason `no_translation`, with the fixed Spanish line "No tengo esa información confirmada; puedo pedir que le llamen."
  - It never returns the English text to a Spanish call, because the model would translate it live.
  - Hours and prices still answer: they come from numbers and code templates.
- **Safety line:**
  - Code constants in `fixed-lines.ts`. The `emergency` tool `{kind: gas|carbon_monoxide|other, lang}` returns the constant in `say` and records an `urgent` intent; ingest sets `calls.urgency`.
  - The line is also in the compiled system prompt, both languages, "say exactly".
  - The welcome message stays English (default_language).
  - Compile emits `additional_languages: []` until `SPANISH_REVIEW` matches the hash of the Spanish constants.
- **Diff:** SQL +780, src +1,200, tests +1,300.
- **Replaces later:** the whole-version stamp is replaced by per-field review when the screens (L3) show that an English typo darkens all Spanish. That redoes the content shape and a migration.
- **Weakness:** coarse review. Any English edit turns every Spanish fact off until a person re-reviews the whole version, so Spanish callers mostly hear "no tengo" in practice. Two parallel documents can also drift in structure (ids in `content_es` without English twins).

## O2. One bilingual agent, per-field translations bound to the English source by hash (recommended)

- **Shape:**
  - One agent as in O1.
  - Every caller-facing string in knowledge content is `LocalizedText = { en: string, es: { text, reviewedBy, reviewedAt, hash } | null }`, where `hash = sha256(en + "\n" + es.text)`.
  - A Spanish text is SERVED only when `es.reviewedBy` is set and `hash` equals the current hash. Editing the English makes that one field's Spanish stale; the rest stay live.
  - One document per version, so snapshot, draft copy and restore come free.
- **Writes (L-010, one SECURITY DEFINER path each):**
  - `knowledge_draft_save` strips every incoming `reviewed*`/`hash` and re-applies existing stamps only where the hash still matches. A client cannot forge a review.
  - `knowledge_translation_review(p_tenant_id, p_path, p_hash)` (owner or manager) stamps `auth.uid()` after checking the hash against the draft at `p_path`.
  - `knowledge_publish` publishes whatever is reviewed; it never blocks English on Spanish.
  - Pricing: `assumptions_es` and `label_es` on the rule. `pricing_rule_approve` is the person review for both languages; an approved rule is immutable and any edit is a new draft rule (B:37-39).
- **Logic (one home per concern):**
  - `i18n.ts` `pickText(field, lang) -> string | null` (hash re-checked in Node).
  - `lookup.ts` matches on the ENGLISH text, which the owner wrote and controls; Spanish questions reach it through the agent's `topic` enum plus keywords. It returns the `pickText` of the matched facts.
  - `say.ts` builds every `say` from `fixed-lines.ts` templates. Numbers are formatted by code, e.g. `es`: "El precio aprobado es de 200 a 400 dólares por visita."
- **Language to tools, missing Spanish, safety line, welcome:** as in O1. `no_translation` is a `tool_calls.reason`, so docs/26 UC02 "unanswered topics" shows the Spanish gaps by topic for the owner to fill.
- **Diff:** SQL +850 (review function and jsonb stamp logic), src +1,300, tests +1,400. pgTAP proves: no forged stamp via save, stale after an English edit, member cannot read the hash, cross tenant.
- **Replaces later:** nothing in the shape. L3 adds the Spanish column UI on the same paths. A third language would be one more key in `LocalizedText` (SDK `auto` allows 2 additional).
- **Weakness:**
  - jsonb path stamping in plpgsql is the hardest SQL in the slice; it needs a fixed path grammar (`faqs[<id>].answer`), so items need stable ids.
  - Matching Spanish questions on English text depends on the agent mapping to `topic`/keywords. A Spanish-only keyword set is LATER.

## O3. Two agents per tenant (English and Spanish), a separate Spanish knowledge version

- **Shape:**
  - `agents` gets `language` (en|es). Both agents are monolingual (no `additional_languages`). The English agent has a `built_in_transfer_to_agent` tool to the Spanish agent (contracts :170, :231).
  - `knowledge_versions` gets `lang`, with one draft and one published per (tenant, lang). The Spanish version is a full copy, published only after `es_reviewed_by` is set.
  - Each agent has its own release, tool secret and compiled prompt fully in Spanish, and its welcome is in its own default_language.
- **Logic:** compile and release run twice. Tools resolve the language from the agent row (no `lang` param). The safety line is per agent.
- **Diff:** SQL +950, src +1,500, tests +1,600. Compile and releases double, plus the transfer wiring.
- **Replaces later:** cannot be undone cheaply; two agents per tenant fixes the Phonic count, concurrency (BLK-05: 10 concurrent on Starter) and the release UI at 2x.
- **Weakness:**
  - The transfer-to-agent leg is UNVERIFIED (contracts :231, :262). Does the conversation id change on transfer? If so, mid-call writes split across two conversations and two call rows.
  - A Spanish caller first hears the English greeting.
  - Two published versions drift: a fact or price changed in English stays old in Spanish until a second publish.
  - Price rules stay shared, so the facts and prices split across versions.

---

## Estimates at a glance

| | NOW SQL | NOW src | NOW tests | Briefs | Fits 6 h each |
|---|---|---|---|---|---|
| O0 | +1,100 | +3,200 | +2,400 | 1 (unsplit) | no |
| O1 | +780 | +1,200 | +1,300 | A 6 h, B 6 h, C 5 h | yes |
| O2 | +850 | +1,300 | +1,400 | A 6 h, B 6 h, C 5 h | yes, A is tight |
| O3 | +950 | +1,500 | +1,600 | A 6 h, B 6 h, C 7 h | C no (needs a 4th brief) |
