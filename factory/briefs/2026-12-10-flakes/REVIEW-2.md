# Review 2: merge 024fb03 (origin/main S7 into fix/flakes), PR #9

Reviewer: independent, read-only. Scope: `git show 024fb03 --first-parent` against 6582a57, the lessons register, the digest script and the code map.

## Verdict: PASS

No blocking findings. Three non-blocking nits are listed at the end.

## 1. scripts/validate-lessons.mjs --digest

- **Reproducible.** `node scripts/validate-lessons.mjs --digest` exits 0 ("40/40 entries, archived 2, nextId 43", digest 8659/12000 B). After the run, `git status` and `git diff` are clean, so the committed LESSONS-DIGEST.md is exactly what the script produces.
- **Every digest line matches its entry.** I checked this with a script, not by eye. For all 40 entries, the digest id, category and sentence equal the heading category and the full `- Lesson:` text in LESSONS.md, and no Lesson bullet has a continuation line.
- **The stop change is needed and does not cut any entry.** Under the old stop rule (`^- \*\*`), all 40 entries would have pulled the following `- Guard:`, `- Root cause:` or (for L-007) `- Docker Desktop ...` bullet into the sentence. The new `^- ` rule (scripts/validate-lessons.mjs:406) ends each sentence at the Lesson line. Indented sub-bullets (`  - `) still count as continuation lines.
- **The skill-format path is unchanged.** For headings that contain `·`, the id comes from `fields[0]` and the category from `fields[2]`, exactly as before (lines 371-374). The `- **Lesson:**` form and the leading-bold extraction (line 410) are unchanged. I ran a scratch fixture with `### L-001 · date · tooling · #1` and a wrapped `- **Lesson:** **Do the thing.** because`. The output was `L-001 · tooling · Do the thing.`, and a wrapped plain sentence was joined correctly.
  - The only behavior difference: an unindented plain `- ` bullet straight after a Lesson line now ends the sentence instead of being folded into it. No skill-template entry has that shape, and the old behavior was wrong for it anyway.
- **The `## L-NNN` heading regex now matches the id parser's own `HEADING_RE`** (`#{2,3}`, line 160), so the digest and the integrity checks slice the same entries.
- **The missing-Lesson check still fires.** On a scratch copy with L-007's Lesson line removed, `--digest` printed "no "- **Lesson:**" bullet found for L-007" and exited 1 (lines 415-431, logic unchanged).

## 2. Lessons

- **Main's L-038, L-039 and L-040 are verbatim.** `git diff 04a1f27 024fb03 -- .claude/lessons/LESSONS.md` shows only three changes: the added L-007 Lesson line, the removal of L-024, and the appended L-041 and L-042.
- **The branch's L-038 and L-039 became L-041 and L-042 with only the heading number changed.** The diff against 6582a57 shows heading-only changes for those two entries.
- **Every reference was updated.** tests/e2e/fixtures.ts:8 now cites L-041; helpers.ts:57 and helpers-title.spec.ts:4 cite L-042. `git grep` finds no stale L-038 or L-039 in tests, src or the code map.
  - REVIEW-1.md:27,51 and BUILD-REPORT.md:54 keep the old numbers, but they are historical records, and BUILD-REPORT.md:67 records the renumbering.
- **L-024 was moved whole and verbatim.** All four lines are identical in .claude/lessons/ARCHIVE.md:11-14, after main's L-002, and main's archive text is otherwise kept.
- **The `_meta.json` counts are correct:** activeCount 40 (40 headings), archivedCount 2 (L-002 and L-024), nextId 43 (max L-042). The validator agrees.
- **L-007's new line matches its body.** It reads "Windows quirks (Docker stale sockets, fileURLToPath, PW_CHANNEL=msedge, no runtime export)" (LESSONS.md:34), and each of those four topics is one of the four body bullets.

## 3. Code map

- **CHANGELOG.md has no lost entries.** The merged file is main's file plus one flakes line at the top: the branch's entry, extended to cover the digest parser. Main's S7 entry and every older entry are intact (19/30 entries).
- **INDEX.md and ops.md equal main.** core.md is main plus the branch's two E2E rows.
- **`_meta.json` keeps main's `mappedSha` (183059f)**, an ancestor of the merge, and the note covers both sides. `node scripts/validate-code-map.mjs` passes on size.

## Nits (non-blocking)

1. **The error text names only one form.** scripts/validate-lessons.mjs:427 still says `no "- **Lesson:**" bullet found` although `- Lesson:` is now accepted too. Naming both forms would help.
2. **The SHA warning is advisory.** `validate-code-map` warns that `mappedSha` (183059f) != HEAD. A merge commit cannot hold its own SHA, so bump `mappedSha` in the next map edit.
3. **L-007's Lesson line is a topic list, not a rule.** It is acceptable for a grab-bag entry, but a rule ("on this Windows host, check the four known quirks before debugging further") would read better in the digest.
