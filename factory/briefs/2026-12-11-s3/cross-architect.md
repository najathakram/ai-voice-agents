# S3 cross-examination: Architect seat answer

**I adopt the counter-shape.** O2 stays as the package. Only the storage of translations changes.

- Knowledge content stays English-only jsonb with stable item ids. The path grammar is fixed: `faqs[<id>].answer`.
- Translations go in the append-only `knowledge_translations (tenant_id, path, en_sha256, es_text, reviewed_by, reviewed_at)`, unique on (tenant_id, path, en_sha256, reviewed_at).
- The key hashes the English text alone, so the `en + "\n" + es` ambiguity is gone.
- One review RPC, for owner or manager: it checks `en_sha256` against the draft at `path`, then inserts with `reviewed_by = auth.uid()`.
- The save RPC never touches stamps, so the forgery surface goes away.
- Staleness is computed at read, in Node (`i18n.ts`), from sha256 of the published English.
- One extra rule keeps publish meaningful: the tool serves the newest row with `reviewed_at <= live version.published_at`. A Spanish edit is heard only after the next publish (brief B3 wording holds), and restore reuses any translation whose English still matches.

**Brief A:** drops from a tight 6 h to about 5 h. It loses the jsonb path stamping and gains one small table, one insert RPC and its pgTAP cases (forged stamp impossible, stale after an English edit, cross tenant).

**Brief B:** rises to about 6 h:
- a hash plus one indexed read in `lookup`;
- adds `src/lib/route-access.ts` with the public prefix `"/api/tools/"`, ending in "/" like the existing prefixes (route-access.ts:10-11 @4d04470, L-002);
- a unit test that `/api/toolsx` is not public.

**Numbers (verified):**
- S4 takes `20261212000100` and `20261212000200` (s4/decision.md:31,39).
- S7 claims `20261211000800`, `0810` and `0820` (s7/options.md:34-37).
- S3 therefore takes `supabase/migrations/20261212000300_receptionist.sql`. It sorts after S4, whose `notify_urgent_call_service` our ingest calls.
- S3's pgTAP is `009_receptionist.test.sql`. I did not open S4's pgTAP claim; 009 assumes 007 and 008 are S4's.
- It still touches no table that P26's 0700 alters.
