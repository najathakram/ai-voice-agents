#!/usr/bin/env node
// Prints the one task to take next from factory/TASKS.csv (started work first, then the queue; dependencies built;
// never rows owned by "group" or "owner"). Used by the session-start scan and by unattended runs (factory/AUTOPILOT.md). --json for tools.
import { nextTask, readTasks, repoRoot } from "./lib/tasks.mjs";

const { next, waiting } = nextTask(readTasks(repoRoot() ?? process.cwd()).tasks);
if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ next, waiting: waiting.map((t) => ({ id: t.id, owner: t.owner, depends_on: t.depends_on })) }));
} else if (!next) {
  console.log(`NEXT: nothing can be taken. ${waiting.length} open task(s) wait on the owner or on other tasks: ${waiting.map((t) => t.id).join(" ")}`);
} else {
  console.log(`NEXT: ${next.id} (${next.status}) ${next.title}`);
  console.log(`  does: ${next.does}`);
  console.log(`  estimate ${next.estimate || "none"}, eta ${next.eta || "none"}; brief or files: ${next.requirements || "none named"}`);
  console.log(`  where it stands: ${next.evidence || "not started"}`);
}
