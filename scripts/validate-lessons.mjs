#!/usr/bin/env node
// GENERIC COPY shipped by the `lessons-learned` skill (reference/validate-lessons.mjs) — copy
// this file into your project's `scripts/` and wire it into your verify/CI chain; see this
// skill's SKILL.md § "Optional per-project enforcement".
//
// Lessons-register integrity validator — the check a merge does NOT do.
//
// WHY THIS EXISTS
// `.claude/lessons/_meta.json` carries `activeCount`, `archivedCount` and
// `nextId`. All three are counts OF the files sitting beside them, which makes
// them the one kind of number git cannot merge correctly: when two branches each
// append an entry, `LESSONS.md` merges cleanly — the entries land in different
// `##` sections, so there is no textual conflict — while BOTH sides'
// `activeCount` are individually correct and the merged total is neither.
//
// That is not hypothetical. On 2026-09-01 master held 28 entries; #588 added 2
// and wrote `activeCount: 30`; #590 added 2 and wrote `activeCount: 30`; the
// merged file had 32. Nothing conflicted in `LESSONS.md` at all — the only
// reason a human looked is that `_meta.json` happened to conflict on adjacent
// lines. Had those two writes landed a few lines apart, git would have
// auto-merged a register that miscounts itself, with no marker and no signal,
// and every later session would have derived its next id from a wrong number.
// Five id collisions or miscounts happened that day across parallel branches,
// and each was caught by someone noticing. This script replaces the noticing.
//
// WHAT IT CHECKS
// Everything is derivable from the two markdown files plus `_meta.json` — no
// network, no install, no git. Six classes fail the build:
//
//   COUNT MISMATCH  — heading count != the matching `_meta` count. The register
//                     no longer describes itself. This is the union-merge class
//                     above, and the reason this script exists.
//   DUPLICATE ID    — the same L-### twice, in either file or across both. An
//                     id in LESSONS.md *and* ARCHIVE.md means a compaction
//                     copied an entry where it should have moved it.
//   NEXTID          — `_meta.nextId` is not strictly greater than the highest
//                     id in EITHER file. Archived ids are retired, never
//                     reissued: the citation pointing at one still resolves.
//   DANGLING REF    — a `[[L-0xx]]` cross-reference naming an id that exists in
//                     neither file. This is what makes ids safely immutable —
//                     renumbering silently breaks citations, and nothing else
//                     notices.
//   CONFLICT MARKER — a merge was committed half-resolved.
//   OVER CAP        — LESSONS.md exceeds a cap. Deliberately fatal rather than
//                     advisory, because an advisory cap is precisely what
//                     failed here: status lines quoted the ENTRY count ("31 of
//                     40 — real headroom") while SIZE was the binding
//                     constraint and nobody was reading it. Every session loads
//                     this file in full, so an over-cap register is a cost paid
//                     on every future turn.
//
// Gaps in the id sequence are NOT a finding. A gap is normally an id reserved
// by an open branch that has not merged yet, and treating it as free is exactly
// the mistake this register keeps paying for. They are listed under --verbose
// so they can be seen without being actioned.
//
// ⚠️ THE CAPS ARE DATA, NOT CODE. They are read from `_meta.json`
// (`maxEntries` / `maxBytes`), so re-setting one is a field edit rather than a
// change here. That matters because a project's actual caps can still
// disagree even when the fallback defaults below do not: at the observed
// ~0.9 KB per entry, 40 entries implies ~37 KB, which fits under this
// script's DEFAULT_MAX_BYTES (40,960 — matching closeout.mjs's own
// stepLessons fallback and RouteFlow's `_meta.json`), but a project that
// still carries an old 25 KB `maxBytes` on file effectively caps itself at
// ~27 entries and can never reach 40. Which constraint is load-bearing —
// read-cost (size, paid on every task) or curation pressure (count) — is an
// owner decision, not one this script should bake in. It reports the
// contradiction on every run rather than silently enforcing the stricter of
// the two.
//
// USAGE
//   npm run validate-lessons
//   npm run validate-lessons -- --verbose   # also list every id and the gaps
//   npm run validate-lessons -- --root <dir>   # validate a project this
//                                               # script isn't copied into
//
// It is step 2 of `npm run verify`, so the pre-push hook gates the register on
// every push and CI re-checks it on Linux.

import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// REPO_ROOT resolution: `path.resolve(__dirname, "..")` only works when this
// file sits at `<repo>/scripts/validate-lessons.mjs` exactly, which is the
// normal copy-in location (see this skill's SKILL.md § Bootstrap) but not
// the only place it can be invoked from. `--root <dir>` overrides explicitly;
// otherwise fall back to `process.cwd()` when `.claude/lessons` isn't found
// beside the script-relative guess, so running it from an arbitrary cwd (or
// a differently-laid-out copy) doesn't silently validate the wrong project.
function resolveRepoRoot() {
  const argv = process.argv.slice(2);
  const rootIdx = argv.indexOf("--root");
  if (rootIdx !== -1 && typeof argv[rootIdx + 1] === "string") {
    return path.resolve(argv[rootIdx + 1]);
  }
  const fromScriptDir = path.resolve(__dirname, "..");
  if (existsSync(path.join(fromScriptDir, ".claude", "lessons"))) return fromScriptDir;
  return process.cwd();
}

const REPO_ROOT = resolveRepoRoot();
const DIR = path.join(REPO_ROOT, ".claude", "lessons");

const LESSONS = path.join(DIR, "LESSONS.md");
const ARCHIVE = path.join(DIR, "ARCHIVE.md");
const META = path.join(DIR, "_meta.json");

const verbose = process.argv.includes("--verbose");
const digestFlag = process.argv.includes("--digest");

// Fallbacks only — `_meta.json` is the source of truth when the fields exist.
// These match the caps written in the register's own header, and match
// closeout.mjs's stepLessons fallback (40,960 bytes) so the two never quote
// different default caps for the same register.
const DEFAULT_MAX_BYTES = 40 * 1024; // 40,960
const DEFAULT_MAX_ENTRIES = 40;

const failures = [];
const fail = (msg) => failures.push(msg);
const rel = (p) => path.relative(REPO_ROOT, p).replace(/\\/g, "/");

// ─── Load ────────────────────────────────────────────────────────────────────
for (const f of [LESSONS, META]) {
  if (!existsSync(f)) {
    console.error(`✖ validate-lessons: required file not found: ${rel(f)}`);
    process.exit(1);
  }
}

const lessonsText = readFileSync(LESSONS, "utf8");
// An absent ARCHIVE.md just means the register has never been compacted. It is
// treated as empty — never as a reason to skip the nextId check, since the
// whole point of that check is that archived ids stay retired.
const archiveText = existsSync(ARCHIVE) ? readFileSync(ARCHIVE, "utf8") : "";

let meta;
try {
  meta = JSON.parse(readFileSync(META, "utf8"));
} catch (e) {
  console.error(`✖ validate-lessons: ${rel(META)} is not valid JSON — ${e.message}`);
  process.exit(1);
}

for (const field of ["activeCount", "nextId"]) {
  if (!Number.isInteger(meta[field])) {
    fail(`${rel(META)}: "${field}" must be an integer, got ${JSON.stringify(meta[field])}`);
  }
}

const maxBytes = Number.isInteger(meta.maxBytes) ? meta.maxBytes : DEFAULT_MAX_BYTES;
const maxEntries = Number.isInteger(meta.maxEntries) ? meta.maxEntries : DEFAULT_MAX_ENTRIES;

// ─── Parse ids ───────────────────────────────────────────────────────────────
// Matches an entry heading only — `### L-029 · 2026-09-01 · tooling`. A bare
// L-029 in prose (a [[L-029]] cross-reference, say) is deliberately not an
// entry and must never be counted as one.
// This project writes entries as "## L-NNN"; the skill template uses "### L-NNN". Accept both.
const HEADING_RE = /^#{2,3} (L-(\d+))\b/gm;

function idsIn(text) {
  const out = [];
  for (const m of text.matchAll(HEADING_RE)) out.push({ id: m[1], num: Number(m[2]) });
  return out;
}

const active = idsIn(lessonsText);
const archived = idsIn(archiveText);

// ─── 1. Conflict markers ─────────────────────────────────────────────────────
// `<<<<<<<` and `>>>>>>>` are unambiguous. A bare `=======` is reported only
// alongside one of those: a row of equals signs is legal markdown, and flagging
// it on its own would make this gate cry wolf on ordinary prose.
function conflictMarkers(text, label) {
  const open = [];
  const close = [];
  const mid = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^<{7}(\s|$)/.test(line)) open.push(i + 1);
    else if (/^>{7}(\s|$)/.test(line)) close.push(i + 1);
    else if (/^={7}$/.test(line)) mid.push(i + 1);
  });
  const hard = [...open, ...close];
  if (hard.length) {
    const where = [...hard, ...mid].sort((a, b) => a - b).join(", ");
    fail(`${label}: unresolved merge conflict marker(s) at line ${where}`);
  }
}
conflictMarkers(lessonsText, rel(LESSONS));
if (archiveText) conflictMarkers(archiveText, rel(ARCHIVE));

// ─── 2. Counts match _meta ───────────────────────────────────────────────────
const countChecks = [
  ["activeCount", active.length, LESSONS, meta.activeCount],
  ["archivedCount", archived.length, ARCHIVE, meta.archivedCount],
];
for (const [field, counted, file, declared] of countChecks) {
  // archivedCount is optional on older registers; only check it once present.
  if (declared === undefined) continue;
  if (!Number.isInteger(declared)) {
    fail(`${rel(META)}: "${field}" must be an integer, got ${JSON.stringify(declared)}`);
    continue;
  }
  if (counted !== declared) {
    fail(
      `COUNT MISMATCH: ${rel(file)} has ${counted} entr${counted === 1 ? "y" : "ies"} but ` +
        `${rel(META)} says ${field} ${declared}. Re-derive by counting headings in the MERGED ` +
        `file — after a union merge both sides' numbers can be individually correct and the ` +
        `total neither.`,
    );
  }
}

// ─── 3. Duplicate ids ────────────────────────────────────────────────────────
function dupes(list) {
  const seen = new Map();
  for (const { id } of list) seen.set(id, (seen.get(id) || 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([id, n]) => `${id} ×${n}`);
}

const activeDupes = dupes(active);
if (activeDupes.length) fail(`DUPLICATE ID in ${rel(LESSONS)}: ${activeDupes.join(", ")}`);

const archiveDupes = dupes(archived);
if (archiveDupes.length) fail(`DUPLICATE ID in ${rel(ARCHIVE)}: ${archiveDupes.join(", ")}`);

const activeSet = new Set(active.map((e) => e.id));
const inBoth = archived.filter((e) => activeSet.has(e.id)).map((e) => e.id);
if (inBoth.length) {
  fail(
    `DUPLICATE ID across files: ${inBoth.join(", ")} appears in ${rel(LESSONS)} AND ` +
      `${rel(ARCHIVE)} — a compaction must MOVE an entry, not copy it.`,
  );
}

// ─── 4. nextId sits above every id ever issued ───────────────────────────────
const allIds = [...active, ...archived];
const maxNum = allIds.length ? Math.max(...allIds.map((e) => e.num)) : 0;
const maxId = `L-${String(maxNum).padStart(3, "0")}`;

if (Number.isInteger(meta.nextId) && allIds.length && meta.nextId <= maxNum) {
  const where = archived.some((e) => e.num === maxNum) ? rel(ARCHIVE) : rel(LESSONS);
  fail(
    `NEXTID: ${rel(META)} says nextId ${meta.nextId}, but ${maxId} already exists in ` +
      `${where}. nextId must be at least ${maxNum + 1}. An archived id is retired, never ` +
      `reissued — the citation pointing at it still resolves.`,
  );
}

// ─── 5. Cross-references resolve ─────────────────────────────────────────────
// `[[L-012]]` must name a real entry in one of the two files. Archiving keeps a
// reference valid; renumbering does not, which is why ids are identifiers and
// never an index.
const knownIds = new Set(allIds.map((e) => e.id));
const dangling = new Map();
for (const [file, text] of [
  [LESSONS, lessonsText],
  [ARCHIVE, archiveText],
]) {
  for (const m of text.matchAll(/\[\[(L-\d+)\]\]/g)) {
    if (!knownIds.has(m[1])) {
      const key = `${m[1]} (in ${rel(file)})`;
      dangling.set(key, (dangling.get(key) || 0) + 1);
    }
  }
}
if (dangling.size) {
  fail(
    `DANGLING REF: ${[...dangling.keys()].join(", ")} — cross-reference names an id present ` +
      `in neither file. Ids are immutable identifiers, never an index: archive an entry, ` +
      `never renumber it.`,
  );
}

// ─── 6. Caps ─────────────────────────────────────────────────────────────────
const bytes = statSync(LESSONS).size;
const kb = (bytes / 1024).toFixed(1);
const capKb = (maxBytes / 1024).toFixed(1);

// Which cap binds first, expressed as entries remaining at the observed average
// so the answer is actionable rather than a percentage.
const avgBytes = active.length ? bytes / active.length : 0;
const leftBySize = avgBytes ? Math.floor((maxBytes - bytes) / avgBytes) : Infinity;
const leftByCount = maxEntries - active.length;
const binding =
  leftBySize <= leftByCount
    ? `size (~${Math.max(0, leftBySize)} more entries at ${(avgBytes / 1024).toFixed(2)} KB each)`
    : `entry count (${leftByCount} more)`;

// The caps disagree when the entry cap implies a file larger than the size cap.
// Surfaced on every run, pass or fail, because it is a standing design question
// rather than a transient state.
const impliedBytes = avgBytes ? Math.round(avgBytes * maxEntries) : 0;
const capsConflict = impliedBytes > maxBytes;

if (bytes > maxBytes) {
  fail(
    `OVER CAP: ${rel(LESSONS)} is ${kb} KB, over the ${capKb} KB cap by ` +
      `${((bytes - maxBytes) / 1024).toFixed(1)} KB (${active.length}/${maxEntries} entries). ` +
      `Compact to ${rel(ARCHIVE)}. The archive test is not "does the entry have a guard" but ` +
      `"does the guard make the entry unnecessary to read".`,
  );
}
if (active.length > maxEntries) {
  fail(
    `OVER CAP: ${rel(LESSONS)} has ${active.length} entries, over the ${maxEntries} cap ` +
      `(${kb} KB). Compact to ${rel(ARCHIVE)}.`,
  );
}

// ─── Report ──────────────────────────────────────────────────────────────────
if (verbose) {
  console.log(`\nactive (${active.length}): ${active.map((e) => e.id).join(" ")}`);
  if (archived.length) {
    console.log(`archived (${archived.length}): ${archived.map((e) => e.id).join(" ")}`);
  }
  const nums = new Set(allIds.map((e) => e.num));
  const gaps = [];
  for (let i = 1; i < maxNum; i++) if (!nums.has(i)) gaps.push(`L-${String(i).padStart(3, "0")}`);
  console.log(
    `gaps (reserved by open branches — not errors): ${gaps.length ? gaps.join(" ") : "none"}`,
  );
}

const counts =
  `${active.length}/${maxEntries} entries · ${kb}/${capKb} KB · archived ${archived.length} · ` +
  `nextId ${meta.nextId} (max ${maxId}) · binding: ${binding}`;

if (failures.length) {
  console.error(`\n✖ ${failures.length} register problem(s):\n`);
  for (const f of failures) console.error(`   - ${f}`);
  console.error(`\n.claude/lessons: ${counts}\n`);
  process.exit(1);
}

console.log(`✔ .claude/lessons: register is self-consistent. ${counts}`);
if (capsConflict) {
  console.log(
    `  ⚠ caps disagree: ${maxEntries} entries at ${(avgBytes / 1024).toFixed(2)} KB each is ` +
      `~${(impliedBytes / 1024).toFixed(0)} KB, over the ${capKb} KB cap — so size really ` +
      `permits ~${Math.floor(maxBytes / avgBytes)} entries and the entry cap is unreachable. ` +
      `Owner decision: which constraint is load-bearing? Re-set the other in ${rel(META)}.`,
  );
}
if (!verbose) console.log("  (--verbose lists every id and the reserved gaps)");

// ─── --digest: LESSONS-DIGEST.md ─────────────────────────────────────────────
// One line per active lesson — id, category, and the **Lesson** sentence only
// (no Symptom/Root cause/Guard) — so a session can skim ~40 rules in a few
// hundred bytes instead of reading the full ~40 KB register, and opens the
// full entry in LESSONS.md only for the ids it actually carries into a plan.
// Reuses this file's own parser (`active`, `lessonsText`) rather than
// re-reading anything. This is compaction-adjacent but not compaction: it
// summarizes every active entry as-is and never merges or drops one — that
// stays a separate, deliberate Sonnet pass over the register itself.
if (digestFlag) {
  const DIGEST = path.join(DIR, "LESSONS-DIGEST.md");
  // target 6,000 after the register is compacted to ≤ 30 entries
  const DIGEST_CAP = 12000;

  // Slice the register into per-entry {id, category, body} using the same
  // heading line the id/dupe checks already matched against.
  function lessonEntries(text) {
    // Both heading shapes (see line 160): the skill's "### L-097 · date · category"
    // and this project's "## L-038 testing: title".
    const headingLineRe = /^#{2,3} (L-\d+)[^\n]*\n/gm;
    const heads = [...text.matchAll(headingLineRe)];
    return heads.map((m, i) => {
      const headingLine = m[0].replace(/\r?\n$/, "").replace(/^#{2,3} /, "");
      let id, category;
      if (headingLine.includes("·")) {
        const fields = headingLine.split("·").map((s) => s.trim());
        id = fields[0];
        category = fields[2];
      } else {
        const short = headingLine.match(/^(L-\d+)\s+([a-z-]+):/);
        id = m[1];
        category = short ? short[2] : undefined;
      }
      const start = m.index + m[0].length;
      const end = i + 1 < heads.length ? heads[i + 1].index : text.length;
      return {
        id,
        category: category || "uncategorized",
        body: text.slice(start, end),
      };
    });
  }

  // The Lesson bullet is usually one bold-wrapped sentence
  // (`- **Lesson:** **...stuff...** trailing prose`) but a few entries wrap
  // across continuation lines with no bold at all. Handle both: collect the
  // bullet's continuation lines, then prefer the first `**...**` span if one
  // exists, else use the whole collected text.
  function lessonSentence(body) {
    const lines = body.split(/\r?\n/);
    // "- **Lesson:**" (skill template) or "- Lesson:" (this project)
    const lessonRe = /^- (?:\*\*Lesson:\*\*|Lesson:)\s*/;
    const idx = lines.findIndex((l) => lessonRe.test(l));
    if (idx === -1) return null;
    const collected = [lines[idx].replace(lessonRe, "")];
    for (let j = idx + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === "" || /^- /.test(l) || /^#/.test(l)) break;
      collected.push(l.trim());
    }
    const joined = collected.join(" ").replace(/\s+/g, " ").trim();
    const bold = joined.match(/^\*\*(.+?)\*\*/);
    return bold ? bold[1].trim() : joined;
  }

  const entries = lessonEntries(lessonsText);
  const missingLesson = [];
  const digestLines = [];
  for (const e of entries) {
    const sentence = lessonSentence(e.body);
    if (!sentence) {
      missingLesson.push(e.id);
      continue;
    }
    digestLines.push(`- ${e.id} · ${e.category} · ${sentence}`);
  }
  if (missingLesson.length) {
    console.error(
      `\n✖ validate-lessons --digest: no "- **Lesson:**" bullet found for ${missingLesson.join(", ")} — ` +
        `every active entry must carry one.`,
    );
    process.exit(1);
  }

  const header =
    `# Lessons Digest — RouteFlow\n\n` +
    `> Auto-generated by \`node scripts/validate-lessons.mjs --digest\` from ` +
    `[\`LESSONS.md\`](./LESSONS.md) — never hand-edit, regenerate instead. One line per active ` +
    `lesson: id, category, the **Lesson** sentence only. Read this first; open the full entry ` +
    `in LESSONS.md (Symptom / Root cause / Guard) only for ids you carry into a plan.\n\n`;
  const content = header + digestLines.join("\n") + "\n";
  const digestBytes = Buffer.byteLength(content, "utf8");

  if (digestBytes > DIGEST_CAP) {
    const longest = digestLines
      .map((l) => ({ l, n: Buffer.byteLength(l, "utf8") }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 10);
    console.error(
      `\n✖ validate-lessons --digest: ${rel(DIGEST)} would be ${digestBytes} bytes, over the ` +
        `${DIGEST_CAP} byte cap. Longest lines:`,
    );
    for (const { l, n } of longest) console.error(`   - (${n}B) ${l}`);
    process.exit(1);
  }

  writeFileSync(DIGEST, content, "utf8");
  console.log(
    `✔ wrote ${rel(DIGEST)} — ${entries.length} lessons, ${digestBytes}/${DIGEST_CAP} bytes`,
  );
}
