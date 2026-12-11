# S3 receptionist: approved facts, prices, tools, releases, Spanish (D2): panel decision 2026-12-10 @ 4d04470 (tier: Full, weights: Default 25/25/20/15/15)

Item: S3 (C03 umbrella). Risk class: db, tenancy (tool auth, service-role tool routes); prices spoken to callers. Run: run (first). Wall clock: about 40 min, 23:20 to 23:58 local (target 60 set by the lead, cap 120).
Weights row reason: the slice mixes price correctness (Bug), the caller and owner flow (User) and an owner ruling (D2). No single row fits, so Default. On the Money row (20/40/15/10/15) O2 still wins: 3.00 vs O1 1.85.

Verdict line: O2 (one bilingual agent; Spanish served only from a person's review bound to the current English by hash) with the translation side table from the cross round and the red team's three fixes as conditions; build as 3 parallel briefs, booking and screens in a second wave. Owner boxes: 0 non-money (chair decided), 4 money boxes.

Evidence: `pack.md`, `options.md`, `seat-*.json`, `cross-*.md`, `red-team.md` in this folder. `@C` = main 4d04470.

## Options and scores

Red column: the red team scores nothing; the chair scored it from red-team.md (O2 sound if F1 to F3 land = 3; O1 inherits F1 to F3 plus coarse review = 2; O3 adds the unverified transfer leg = 1; O0 vetoed = 0).

| Option | Architect | Bug | User | Business | Red | Weighted (0.25A+0.25B+0.20U+0.15Bz+0.15R) |
|---|---|---|---|---|---|---|
| O0 brief as written, live model translation | 0 | 0 | 0 | 0 | 0 | 0.00, VETO (all four seats) |
| O1 whole-version Spanish copy, one stamp | 2 | 2 | 1 | 2 | 2 | 0.50+0.50+0.20+0.30+0.30 = 1.80 |
| O2 per-field Spanish bound by hash | 3 | 3 | 3 | 3 | 3 | 0.75+0.75+0.60+0.45+0.45 = **3.00** |
| O3 two agents per tenant | 1 | 1 | 1 | 1 | 1 | 1.00 |

Vetoes: O0 by Architect, Bug, User and Business: breaks owner ruling D2, OWNER-DECISIONS.md:18 "has a fixed, reviewed Spanish version; it is never generated" and :19-20 "Spanish wording of that knowledge is reviewed by a person before release". The veto stands.

## Decision

**Chosen: O2, amended.** One Phonic agent per tenant: `default_language: "en"`, `additional_languages` `[]` or `["es"]` by the gate below, `multilingual_mode: "request"` (SDK recommended, CreateAgentRequest.d.ts:69-70 @wt; the hosted evaluation at BLK-02 decides request vs auto). Welcome message English only (SDK: welcome in default_language, :63). The system prompt carries a fixed instruction to switch to Spanish as soon as the caller speaks Spanish.

**Where the logic lives (one home each):**
- Contract: `src/modules/receptionist/types.ts` (Zod knowledge schema with stable item ids, `Lang`, tool envelope, reason enums, RPC names) and `src/modules/receptionist/fixed-lines.ts` (every caller-facing fixed sentence and template, en and es, plus `SPANISH_REVIEW`). Written once by the lead (commit 0, below); builders only import them.
- Language choice: `src/modules/receptionist/i18n.ts` `resolveLang()` and `pickSpanish()`.
- Fact lookup: `src/modules/receptionist/lookup.ts` (pure). Price maths: `src/modules/pricing/evaluate.ts` (pure, integer cents). Spoken wording: `src/modules/receptionist/say.ts` (pure, templates only).
- Tool auth and wrapper: `src/server/tool-auth.ts`, `src/server/tool-handler.ts`. Compile: `runtime/compile.ts`. Releases: `src/modules/receptionist/releases.ts`.
- SQL: one migration, every write one SECURITY DEFINER function (RULES.md:27-30, L-010).

**Storage (cross round, Architect adopted the counter-shape):**
- `knowledge_versions.content` stays English only, jsonb validated by `types.ts`. Every list item has a stable `id` (slug, unique in its list). Path grammar is fixed: `about`, `serviceArea.summary`, `services[<id>].name`, `services[<id>].description`, `faqs[<id>].question`, `faqs[<id>].answer`, `policies[<id>].text`, `emergency.script`. A save with duplicate ids is refused.
- `knowledge_translations` (append-only): `tenant_id, path, en_sha256 (hex of UTF-8 English text alone), es_text (max as the English field), reviewed_by, reviewed_at`. Written only by `knowledge_translation_review(p_tenant_id, p_path, p_en_sha256, p_es_text)` (owner or manager): locks the tenant's draft row first (L-017), recomputes sha256 of the draft's English at `p_path` in SQL (`extensions.digest` or built-in `sha256`), refuses on mismatch with the same answer as an unknown path (L-035), inserts with `reviewed_by = auth.uid()`. The draft save never touches translations, so a review cannot be forged.
- Serving: for a Spanish call, a field's Spanish is the newest row with that `path`, `en_sha256 = sha256(current published English)` and `reviewed_at <= published.published_at`. A Spanish edit is heard after the next publish (B3 wording holds). Restore creates a draft; its publish sets `published_at = now()`, so every translation whose English still matches comes back.
- Prices: `pricing_rules` gets `label_es`, `assumptions_es` (nullable) and `min_quantity`, `max_quantity` (numeric, nullable, `min <= max`). `pricing_rule_approve` approves both languages; an approved rule is immutable (an edit is a new draft rule). A Spanish price is served only when the rule has `label_es` and, if `assumptions` is set, `assumptions_es`.

**Language rules (Bug cross answer plus red team F1):**
- Every custom tool has a parameter `lang` (enum `en`, `es`; not a reserved name, contracts :173).
- Missing `lang`: treated as `en`, stored `tool_calls.lang = 'en'`, reason `lang_missing`. A value other than en or es: `needs_info`, reason `bad_lang`.
- **Sticky Spanish (F1):** once a conversation has one tool call with `lang = 'es'`, every later call in that conversation is served as `es` whatever `lang` says (one indexed read of `tool_calls`). An `es` call never receives English owner text: no reviewed Spanish gives `unavailable`, reason `no_translation`, with the fixed fallback line. Hours, prices and fixed lines still answer (code templates).
- `calls.language` at ingest from OUR `tool_calls` rows (L-019): any `es` then `es`; else any `en` then `en`; none then null. Never from the model summary or `heard_languages` (unparsed, unverified).

**Spanish gate (compile):** `additional_languages` is `["es"]` only when ALL hold, else `[]`:
1. `SPANISH_REVIEW` in fixed-lines.ts names a person and its `sha256` equals the hash of every `es` constant (a builder can recompute a hash, so the PR review checks the reviewer is a real named person; until then `reviewedBy: null`).
2. The tenant's core set has current reviewed Spanish: `about`, `serviceArea.summary`, and `name` of every offered service.
3. A Spanish tool-level evaluation run is recorded for this release with 0 `lang_missing` (input `spanishEvalPassed`, false until L5).
The release record stores the coverage `{ ready, total, missingCore[] }` so the owner sees "Spanish ready: 4 of 19 answers" before screens exist.

**Safety line (red team F3):**
- The gas and carbon monoxide lines are constants in fixed-lines.ts, en and es, covered by `SPANISH_REVIEW`. The owner's `emergency.script` is extra text; it can never remove the fixed line (compile always includes it, "say exactly").
- `agent_releases` stores `fixed_lines_sha256` and a `fixed_lines jsonb` snapshot. The `emergency` tool `{ kind: gas | carbon_monoxide | other, lang? }` returns the line from the agent's current published release snapshot, or the current constants when no release is published. Missing `lang`: both lines, English first. It records one `urgent` intent per conversation and reason.
- Rollback (L4) recompiles with the current reviewed lines; it never re-publishes an older snapshot.
- Urgent alert during the call (F2): the S3 to S4 call happens in the emergency tool, keyed by conversation id, and again at ingest with the call id (S4 dedupes, 1 alert). S4 accepted (2026-12-10): `notify_urgent_call_service(p_tenant_id, p_provider_conversation_id, p_call_id, p_reason, p_callback_e164)`, call id and callback number nullable, idempotent per (tenant, conversation, reason). The emergency tool sends it mid-call with the caller number (or null when withheld); ingest calls it again with the call id only to attach it. Kind map: gas to gas_smell, carbon_monoxide to carbon_monoxide, other to caller_emergency. Consent: `text_consent_record_service(p_tenant_id, p_provider_conversation_id, p_phone_e164, p_granted, p_language, p_script_version)` (S4 accepted). The S4 calls themselves are wave 2 (L2) because S4's migration is not merged.

**Prices (CLAUDE.md:11):**
- `evaluatePrice(rules, serviceKey, quantity, nowUtc, tenantTimezone)`: rule must be `approved`, `valid_from <= local date <= valid_to` (inclusive, tenant timezone, tenants.timezone 0100:45 @C). Quantity is used only for the bounds check (`out_of_bounds` outside `min_quantity..max_quantity`); it is never multiplied (money box M1 recommendation; if the owner picks multiplication, a 1 h follow-up adds it).
- Wording never rounds: whole dollars say "1500 dollars", otherwise "199 dollars and 99 cents"; es "1500 dólares", "199 dólares con 99 centavos"; never a group separator. min equal to max says one figure.
- Discount or price-match requests (`ask: "discount" | "price_match"`): `unavailable`, reason `discount_request`, fixed line that an estimator will follow up.

**Tool envelope and auth (brief decisions kept):** HTTP 200 `{ status, say, data }`; Bearer `<agentId>.<secret>`, SHA-256 digest compared with `timingSafeEqual` on digests (bearer.ts:10 pattern), unknown agent compared against a dummy digest, revoked or rotated key 401; tenant from the credential row only; `call_info.conversation_id` missing means `error`, nothing written; writes idempotent on `(tenant, conversation, tool, request_key)` and the lead upsert also unique on `(tenant_id, source_conversation_id)` so two different request keys never make two leads; a later call never erases a value with null. Public path prefix `/api/tools/` in `src/lib/route-access.ts` (L-002).

**Brief stale facts, corrected:** migration `supabase/migrations/20261212010000_receptionist.sql` (0600 is measurement; P26 0700, S7 0800 to 0820, S4 20261212000100/0200); the lead renumbers at merge if order differs, and it must touch no table P26's 0700 alters. pgTAP `supabase/tests/database/009_receptionist.test.sql` (006 measurement, 007/008 S4). "job" means `leads` (0400:45); "Call back" goes to `leads.next_step`. No `jobs` or `phone_numbers` table exists: S3 creates `phone_numbers` (S8 reuses it). `bookVisit` does not exist: booking is wave 2 on P26's API. `booking_pending` disposition added with booking.

**Migration contents (Brief A):** tables `knowledge_versions`, `knowledge_translations`, `pricing_rules`, `transfer_destinations`, `phone_numbers`, `tool_credentials`, `tool_calls` (`lang`, `duration_ms`, `reason`, `topic`, `result jsonb`, unique key), `conversation_intents` (kinds `callback`, `urgent`, `text_consent`; `reason`, `best_time`, `granted bool`, `lang`, `script_version`, nullable `call_id`), `agent_releases` (`fixed_lines_sha256`, `fixed_lines`, `spanish_coverage jsonb`, `additional_languages text[]`); columns `calls.urgency` (`normal`, `urgent`, default normal), `calls.language` (`en`, `es`, null), `leads.source_conversation_id` (+ partial unique with tenant). Functions: the brief's list (S3-receptionist.md:55-65) minus slots and booking, plus `knowledge_translation_review`, `tool_conversation_lang_service` (sticky read), and `link_conversation_artifacts_service` setting `language`, `urgency`, disposition by the docs/26 precedence (callback_requested, lead_captured, transferred, info_only; never from the model summary). RLS on every table, composite tenant FKs, `tool_credentials.secret_hash` service role only.

**Rejected:** O0 vetoed (D2). O1: an English typo darkens all Spanish; its stamp has no hash of what the reviewer saw (L-025, L-035). O3: transfer-to-agent leg unverified (contracts :231, :262), conversation id may split, two releases drift, double concurrency (BLK-05).

**Bundled:** none (no open bugs in these files; pack section 11).

**Chair rulings on non-money questions (owner ruling 2026-12-10: the panel decides):**
- request vs auto: request now; the hosted evaluation decides (both modes run; ship the one where a Spanish-only caller hears Spanish by the agent's second turn).
- Welcome: English only; no Spanish invitation sentence (unverified voice behaviour, longer greeting for every English caller).
- Who may review Spanish now: owner or manager only. A platform reviewer is money box M2.
- Screens and booking in wave 2, not this round; live forwarding (S8) and release sign-off are blocked until L3 screens pass their browser tests (User seat condition).
- Fixed lines: chair drafts below are UNREVIEWED; no Spanish reaches a caller until a named fluent person reviews them (gate 1).

**Accepted risks:** spoken delivery of the fixed line, request mode behaviour and the Spanish voice are unprovable until BLK-02 (no screen or README may claim them); a model that passes `en` while speaking Spanish before any `es` call gets English (sticky only starts at the first `es` call; the L5 evals assert `tool_calls.lang = es`); Spanish questions match on the owner's English text via the topic enum (Spanish keyword index LATER).

**Wave 2 rows (LATER, design fixed by this record):** L1 booking tools `availability`, `book`, `find_caller_visits`, `slot_offers`, `appointments.source_conversation_id`, `booking_pending` (6 h, after P26 merges, on P26's API; S4's text gate reads `source_conversation_id`). L2 S4 seam: `text_consent` tool, `caller_text_promise_allowed` before any text promise, urgent alert calls (2 h, after S4-B1 merges). L3a/L3b `/receptionist` screens with Spanish column, "Mark reviewed", coverage count, try-it en/es, `diff@9.0.0`, data-table (2 x 5 h). L4 Phonic admin adapter, publish and rollback (4 h, BLK-02). L5 tool-level evaluations en+es, README, ADR-006 (4 h). L6 "What the receptionist did", spam and block, "Questions it could not answer" (6 h).

## Design Gate
- BUILD NOW: knowledge, translations, prices, tool auth, five tools (knowledge, pricing, lead, callback, emergency), compile with the Spanish gate, releases (create, approve), ingest link.
- SEAM NOW: `lang` on every tool; `conversation_intents.text_consent` and `urgent` ready for S4; `agent_releases.fixed_lines` snapshot; `phone_numbers` for S8; `spanishEvalPassed` input for L5.
- LATER: wave 2 rows above; Spanish keyword index; `heard_languages` cross-check at ingest; a third language (one more key in the side table).
- Future-proof R19: nothing built now is replaced by a planned version.

## Money boxes for the owner
AI may never invent prices (CLAUDE.md:11). Builders build the recommended option; a different answer is a small follow-up.

1. **M1. How a per-unit price is spoken** (hour, square foot, linear foot). Recommended: say the approved per-unit range only ("4 to 6 dollars per square foot"), and use the caller's quantity only to decide whether the job is too big or small to quote by phone. Cost: none; honest. Alternative: multiply by the caller's stated quantity ("about 800 to 1200 dollars"). Cost: a misheard or guessed measurement becomes a firm-sounding total the business may have to honour; 1 h to add.
2. **M2. Who reviews Spanish wording, and who pays.** Recommended: the customer or their bilingual staff review in the dashboard; no cost to us; Spanish may start later. Alternative: a paid bilingual reviewer per customer; fastest and safest; fee you set. Alternative: we review unpaid; cheapest now, unpaid labour per customer and per edit. Also needed either way: a named fluent person to review the platform's fixed lines once (safety line, fallbacks, price templates); no Spanish reaches any caller until then.
3. **M3. Is Spanish in the base plan.** Recommended: included in the base plan for now, no price change; we carry any extra provider cost. Alternative: paid add-on at a price you set; needs a plan flag and gate (S5, about 2 h). Alternative: free for the first customer, decide at the second.
4. **M4. Phonic cost of Spanish.** Recommended: confirm with Phonic before the first Spanish release that a second language adds no per-minute charge; cost one email. Alternative: assume none and watch the first invoice; risk of unbudgeted cost. Alternative: keep Spanish off until confirmed; no Spanish at launch.

Owner test on the rest: (1) nothing here is a one-step-irreversible change (migration is new tables and nullable columns); (2) customer-facing words are fixed lines under review, prices are money boxes; (3) no earlier ruling is reversed (D2 kept, B3 wording kept); (4) taste questions decided by the chair above.

## Dissent
- User: holds that a Spanish-only caller may be stuck in English under request mode until the hosted evaluation runs; wanted a Spanish invitation in the welcome (dropped in cross round).
- Bug: first wanted a missing `lang` refused; accepted English default with `lang_missing` logging. Still holds that sticky Spanish starts only at the first `es` call.
- Business: wants the website to say "English, Spanish after your review" until the coverage count passes; no claim of "answers in Spanish" before BLK-02 evidence.
- Architect: gave up the Spanish keyword index and the welcome invitation.
- Red team: none left open; F2 settled by S4 accepting the conversation id.

## Commit 0 (lead, about 30 min, before the three builders start)
The lead writes these two files from this section; builders never edit them (the review rejects edits).
- `src/modules/receptionist/types.ts`: Zod `KnowledgeContent` (`companyName` 120, `greeting` 300, `recordingNotice` 300 nullable, `about` 600, `services[] { id, name 80, description 400, offered }`, `serviceArea { summary 400, zips[] 5-digit }`, `faqs[] { id, question 200, answer 600 }`, `policies[] { id, topic 80, text 600 }`, `emergency { script 600, escalateTo }`, `neverSay[] 120`; ids `^[a-z0-9-]{1,40}$`, unique per list); `Lang = "en" | "es"`; `ToolStatus` (`ok`, `unavailable`, `needs_info`, `pending`, `error`); `ToolReason` (`no_match`, `no_translation`, `lang_missing`, `bad_lang`, `no_rule`, `unapproved`, `out_of_date`, `out_of_bounds`, `discount_request`, `needs_info`); `KnowledgePath` grammar and `pathsOf(content)`; `ToolEnvelope { status, say, data }`; RPC name constants for every function in the migration.
- `src/modules/receptionist/fixed-lines.ts` (drafts, UNREVIEWED, plain words, no dashes; `SPANISH_REVIEW = { reviewedBy: null, reviewedAt: null, sha256: null }`):
  - safety_gas: en "If you smell gas, leave the building now and call 911 from outside." es "Si huele a gas, salga del edificio ahora y llame al 911 desde afuera."
  - safety_co: en "If a carbon monoxide alarm is going off or you feel sick, leave the building now and call 911 from outside." es "Si suena una alarma de monóxido de carbono o se siente mal, salga del edificio ahora y llame al 911 desde afuera."
  - fallback: en "I don't have that confirmed. I can ask someone to call you back." es "No tengo esa información confirmada. Puedo pedir que alguien le llame."
  - price_range: en "The approved price is {min} to {max} {unit}." es "El precio aprobado es de {min} a {max} {unit}." price_single: en "The approved price is {amount} {unit}." es "El precio aprobado es {amount} {unit}." price_assumes: en "That assumes {text}." es "Eso supone {text}."
  - units: job "per job" / "por trabajo"; visit "per visit" / "por visita"; hour "per hour" / "por hora"; sq_ft "per square foot" / "por pie cuadrado"; linear_ft "per linear foot" / "por pie lineal". money: "{d} dollars", "{d} dollars and {c} cents" / "{d} dólares", "{d} dólares con {c} centavos".
  - price_estimator: en "An estimator will follow up with a price." es "Un estimador le llamará con un precio."
  - lead_saved: en "Thanks, I have noted that." es "Gracias, ya lo anoté." callback_saved: en "I have asked someone to call you back." es "Ya pedí que alguien le llame." need_number: en "What number should we call you back on?" es "¿A qué número le podemos llamar?" error: en "Sorry, I can't do that right now. I can ask someone to call you back." es "Lo siento, no puedo hacer eso ahora. Puedo pedir que alguien le llame."
  - hours_open: en "We are open {day} from {open} to {close}." es "Abrimos el {day} de {open} a {close}." hours_closed: en "We are closed on {day}." es "Cerramos el {day}." days en Monday..Sunday, es lunes..domingo; time en "9:30 am", es "9:30 de la mañana" / "de la tarde".
  - prompt_switch (system prompt, not spoken): "If the caller speaks Spanish, answer in Spanish from then on and pass lang es to every tool."

## Failing tests (file, name, today's wrong value -> right value)
Today nothing exists, so each test first fails as missing; the wrong value named is what a naive build returns. Unit tests run locally; integration and pgTAP run in CI.

Brief A (`supabase/tests/database/009_receptionist.test.sql`, `tests/integration/receptionist-link.test.ts`):
- 009 "one draft and one published per tenant" -> second draft refused.
- 009 "knowledge_publish is owner only; manager refused" -> refused.
- 009 "draft save with two faqs sharing an id is refused" naive accepted -> refused.
- 009 "translation review with a superseded English hash is refused" naive stamped -> refused, same answer as unknown path.
- 009 "draft save cannot create or change a translation row" naive row -> 0 rows.
- 009 "member cannot read tool_credentials.secret_hash" naive visible -> permission denied.
- 009 "tenant B member reads 0 of tenant A's knowledge, translations, prices, tool_calls" -> 0.
- 009 "tool_calls unique (tenant, conversation, tool, request_key)" -> second insert refused.
- 009 "leads unique (tenant, source_conversation_id)" naive 2 -> 1.
- 009 "pricing_rules min_quantity <= max_quantity and min_cents <= max_cents" -> violating rows refused.
- 009 "restore then publish sets published_at = now() and keeps matching translations servable" naive stale -> servable.
- receptionist-link "language from tool_calls: es call -> es; no calls -> null" naive en -> es / null.
- receptionist-link "Spanish call whose only answers were no_translation stays unknown, not info_only".
- receptionist-link "urgent intent sets calls.urgency = urgent" naive normal -> urgent.
- receptionist-link "tenant B intent with the same conversation id is not attached to tenant A's call" naive attached -> 0.
- receptionist-link "callback intent sets follow_up needs_action and leads.next_step Call back due today when empty".

Brief B (`tests/unit/*`, `tests/integration/tools.test.ts`):
- unit tool-auth "old secret after rotate" 200 -> 401; "revoked" 401; "no dot, two dots, empty secret" 401; "unknown agent uses dummy digest" (compare called once) .
- unit route-access "/api/tools/knowledge public; /api/tools and /api/toolsx/a not public" naive public -> not public.
- unit pricing-evaluate "valid_to inclusive in tenant timezone" (rule to 2026-12-31, America/Los_Angeles, now 2027-01-01T05:00Z) out_of_date -> ok; at 2027-01-01T09:00Z -> out_of_date.
- unit pricing-evaluate "quantity outside min..max is out_of_bounds"; "draft or retired rule is unapproved"; "quantity is never multiplied" (M1 default).
- unit receptionist-say "es range 150000 to 450000 cents per visit" naive "1.500 a 4.500" -> "1500 a 4500 dólares por visita"; "19999 cents" naive "200 dollars" -> "199 dollars and 99 cents"; "every unit has en and es"; "no en or em dash in any fixed line or template".
- unit receptionist-i18n "sha256 of 'Año ñandú' equals <hex constant>" (same constant asserted in 009); "stale when English changed"; "newest reviewed before published_at wins".
- unit receptionist-lookup "es with English match but no translation -> no_translation, not no_match".
- integration tools "draft facts are not served"; "unapproved price -> unavailable"; "discount ask -> discount_request".
- integration tools "knowledge without lang answers en and records lang_missing" needs_info -> ok; "lang fr -> needs_info".
- integration tools "es knowledge never returns English text" English -> no_translation; "es pricing with assumptions but null assumptions_es" ok -> no_translation.
- integration tools "after an es call, a call with lang en or missing is served es" (F1) English -> Spanish or no_translation.
- integration tools "emergency without lang says both fixed lines"; "emergency say comes from the published release snapshot, not the current constant" (F3); "one urgent intent per conversation and reason".
- integration tools "lead without call_info.conversation_id writes nothing" lead under '' -> error, 0 rows.
- integration tools "two concurrent lead calls, different request keys -> 1 lead"; "same request_key repeated returns the stored answer"; "later call never erases a value with null".
- integration tools "tenant A key never gets tenant B's published fact" -> no_match.

Brief C (`tests/unit/compile.test.ts`, `tests/unit/fixed-lines.test.ts`, `tests/unit/releases.test.ts`):
- compile "owner emergency script empty still compiles both fixed lines verbatim" absent -> present.
- compile "additional_languages [] when SPANISH_REVIEW.sha256 is null or stale" ['es'] -> [].
- compile "additional_languages [] when core set lacks reviewed Spanish"; "[] when spanishEvalPassed false"; "['es'] when all three hold".
- compile "welcome is the fixed English greeting with the recording notice, generate_welcome_message false".
- compile "prompt contains prompt_switch and never contains a price figure"; snapshots for a full and a minimal knowledge set; output deterministic (same input, same bytes).
- compile "tool definitions: custom_webhook POST, endpoint_headers Authorization Bearer {{tool_secret}}, every custom tool has lang, no reserved parameter names".
- fixed-lines "SPANISH_REVIEW.sha256, when set, equals sha256 of the es constants" ; "no en or em dash".
- releases "createRelease stores fixed_lines_sha256, fixed_lines snapshot and spanish_coverage"; "approve needs owner or platform admin"; "rollback recompiles with current reviewed lines" (guard function, L4 wires it).

## Builder briefs
Three briefs, disjoint files, run in parallel after commit 0. Each builder: Sonnet 5.5, effort high (tenancy and prices), runs only `corepack pnpm lint`, `typecheck` and `test` (unit) locally; CI runs integration, pgTAP and browser tests. Synthetic data only (555-01xx numbers), no live Phonic, no keys. Copy: plain words, no en or em dashes. Update the code map rows for files touched. A blocker goes to the lead; do not change the design.

### Brief S3-A: database (about 5 h)
role: builder
Item S3-A, decision `factory/briefs/2026-12-11-s3/decision.md`. Files (only these): `supabase/migrations/20261212010000_receptionist.sql`, `supabase/tests/database/009_receptionist.test.sql`, `src/modules/calls/process.ts` (call `link_conversation_artifacts_service` right after `link_call_contact`, process.ts:96 @C, about 4 lines), `tests/integration/receptionist-link.test.ts`. Build exactly the "Migration contents" and "Storage" sections; RULES.md:27-30 function pattern, L-010, L-017 (lock the tenant's draft row first), L-035. Touch no table P26's 0700 alters. Make the Brief A tests under "Failing tests" pass (pgTAP and integration run in CI; write them so they can fail).

### Brief S3-B: tool runtime (about 6 h)
role: builder
Item S3-B, decision `factory/briefs/2026-12-11-s3/decision.md`. Files (only these): `src/server/tool-auth.ts`, `src/server/tool-handler.ts` (auth, Zod, `lang` and sticky rule, idempotency record, 4.5 s budget, uniform answers, no payload logging), `src/lib/route-access.ts` (add `"/api/tools/"`), `src/modules/receptionist/{i18n,lookup,say}.ts`, `src/modules/pricing/evaluate.ts`, `src/app/api/tools/{knowledge,pricing,lead,callback,emergency}/route.ts`, `tests/unit/{tool-auth,route-access,pricing-evaluate,receptionist-say,receptionist-i18n,receptionist-lookup}.test.ts`, `tests/integration/tools.test.ts`. Read the migration's RPC names from `types.ts`; do not edit SQL. Make the Brief B tests pass.

### Brief S3-C: compile and releases (about 5 h)
role: builder
Item S3-C, decision `factory/briefs/2026-12-11-s3/decision.md`. Files (only these): `src/modules/receptionist/skills.ts` (exports six skill texts: discovery, price-shopping, construction-intake, booking, handoff, post-call; generic, short, each says what the agent must never do; from docs/12-agent.md; booking skill says booking is not available yet and offers a callback), `src/modules/receptionist/compile.ts` (contracts 1.6 and 1.8 fields only, `generate_welcome_message: false`, no `configuration_endpoint`, the Spanish gate, coverage), `src/modules/receptionist/releases.ts` (`createRelease`, `approveRelease`, rollback guard; no Phonic calls), `tests/unit/{compile,fixed-lines,releases}.test.ts` with snapshots. Make the Brief C tests pass.

## Lead notes for the build (2026-12-11)
- Migration renumbered to `supabase/migrations/20261212010000_receptionist.sql` (S3 range 20261212010000 to 20261212019999).
- Compile and skills live under `src/` so the app can import them and typecheck covers them: `src/modules/receptionist/compile.ts`, `src/modules/receptionist/skills.ts` (replaces `runtime/compile.ts` and `runtime/skills/*.md`).
- `tests/unit/route-access.test.ts` already exists: extend it.
- Builders: Sonnet, effort medium; locally only lint, typecheck and the affected unit tests; no database stack, no browser tests.
