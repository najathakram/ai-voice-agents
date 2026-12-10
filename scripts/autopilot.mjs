#!/usr/bin/env node
// Start and end of an unattended run (factory/AUTOPILOT.md). One run at a time per checkout.
//   start  refuses (exit 3) while another run holds the lock (younger than 6 hours), else takes the lock and prints
//          the session-start scan and the one task to take.
//   end    releases the lock.
// The lock lives in .scratch/ (git-ignored), so it never travels with the code.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { nextTask, readTasks, repoRoot } from "./lib/tasks.mjs";

const root = repoRoot() ?? process.cwd();
const lock = path.join(root, ".scratch", "autopilot.lock");
const STALE_MS = 6 * 60 * 60 * 1000;
const cmd = process.argv[2];

if (cmd === "end") {
  rmSync(lock, { force: true });
  console.log("autopilot: lock released");
} else if (cmd === "start") {
  if (existsSync(lock)) {
    let held = {};
    try { held = JSON.parse(readFileSync(lock, "utf8")); } catch { held = {}; }
    const age = Date.now() - (held.startedAt ?? 0);
    if (age < STALE_MS) {
      console.log(`autopilot: another run started ${Math.round(age / 60000)} min ago on ${held.task ?? "?"}. Stop now; do nothing.`);
      process.exit(3);
    }
    console.log(`autopilot: a lock from ${held.task ?? "?"} is older than 6 hours, so that run died. Its half-done work shows in the scan below: deal with it first.`);
  }
  const { next } = nextTask(readTasks(root).tasks);
  mkdirSync(path.dirname(lock), { recursive: true });
  writeFileSync(lock, JSON.stringify({ startedAt: Date.now(), task: next?.id ?? null }));
  const run = (f) => { try { return execFileSync("node", [path.join(root, "scripts", f)], { cwd: root, encoding: "utf8" }); } catch (e) { return `${e.stdout ?? ""}${e.stderr ?? ""}`; } };
  process.stdout.write(run("resume.mjs"));
  process.stdout.write(run("next-task.mjs"));
} else {
  console.error("usage: node scripts/autopilot.mjs start|end");
  process.exit(1);
}
