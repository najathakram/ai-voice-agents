#!/bin/sh
# Proves the process gate (git hooks, task-ledger check, task triggers, Stop hook, resume scan, run recorder) in a throwaway clone.
# Run after any change to .githooks/, .claude/hooks/ or scripts/{resume,check-tasks,tasks-board,record-run}.mjs: pnpm test:gate
# Local only (needs full history), and from a branch: a detached HEAD fails the metrics-row case. Exit 1 if any case fails.
ROOT=$(git rev-parse --show-toplevel) || exit 1
# A hook runs with GIT_DIR and friends set; tests and scripts that create throwaway repositories must not inherit them (L-037).
for v in $(env | sed -n "s/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p"); do unset "$v"; done
INTEG=$(node -e "console.log(require('$ROOT/factory/process.json').integrationBranch)")
T=$(mktemp -d) && git clone -q "$ROOT" "$T/c" && cd "$T/c" || exit 1
git branch -q -M "$INTEG"; git config core.hooksPath .githooks; git config user.email t@example.invalid; git config user.name tester
unset CLAUDE_PROJECT_DIR; fails=0
ok() { echo "PASS $1"; }; bad() { echo "FAIL $1"; fails=$((fails + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got $2, want $3)"; fi; }
commit() { git commit -q -m "$1" >/dev/null 2>.err; echo $?; }
chk() { node scripts/check-tasks.mjs >/dev/null 2>&1; echo $?; }
stop() { echo '{}' | node .claude/hooks/docs-sync.mjs 2>.err; echo $?; }

echo x >> README.md; git add README.md; expect "ordinary commit passes" "$(commit t1)" 0
mkdir -p x; echo A=1 > x/.env; git add -f x/.env; expect ".env refused" "$(commit t2)" 1; git rm -q --cached x/.env
echo A=1 > .env.local; git add -f .env.local; expect ".env.local refused" "$(commit t2b)" 1; git rm -q --cached .env.local
echo "// x" >> supabase/config.jsonc; git add supabase/config.jsonc; expect "local database config refused" "$(commit t4)" 1
expect "config allowed on purpose (ALLOW_CONFIG=1)" "$(ALLOW_CONFIG=1 git commit -q -m t4b >/dev/null 2>&1; echo $?)" 0

cp factory/TASKS.csv .t.bak
row() { cp .t.bak factory/TASKS.csv; echo "$1" >> factory/TASKS.csv; }
row 'A01,P,dup,,lead,NOT_STARTED,,,d,1h,2026-12-31'; expect "ledger: duplicate id" "$(chk)" 1
row 'Z01,P,t,,lead,HALF_DONE,,,d,1h,2026-12-31'; expect "ledger: unknown status" "$(chk)" 1
row 'Z01,P,t,NOPE,lead,NOT_STARTED,,,d,1h,2026-12-31'; expect "ledger: unknown dependency" "$(chk)" 1
row 'Z01,P,t,,lead,NOT_STARTED,,a, b,d,1h,2026-12-31'; expect "ledger: unquoted comma" "$(chk)" 1
row 'Z01,P,t,,lead,NOT_STARTED,,"a, b ""q""",d,1h,2026-12-31'; expect "ledger: quoted comma accepted" "$(chk)" 0
row 'Z01,P,t,,lead,IN_PROGRESS,,,d,1h,2026-12-31'; expect "ledger: in progress needs evidence" "$(chk)" 1
row 'Z01,P,t,,lead,NOT_STARTED,,,,1h,2026-12-31'; expect "ledger: a task must say what it does" "$(chk)" 1
row 'Z01,P,t,,lead,NOT_STARTED,,,d,1h,soon'; expect "ledger: eta must be a date or owner" "$(chk)" 1
row 'Z01,P,t,,lead,NOT_STARTED,,,d,,2026-12-31'; expect "ledger: an open task needs an estimate" "$(chk)" 1
row 'Z01,P,t,,lead,DEFERRED,,,d,,owner'; expect "ledger: waiting on the owner accepted" "$(chk)" 0
expect "board: older than the list is caught" "$(node scripts/tasks-board.mjs --check >/dev/null 2>&1; echo $?)" 1
node scripts/tasks-board.mjs >/dev/null; expect "board: regenerated board passes" "$(node scripts/tasks-board.mjs --check >/dev/null 2>&1; echo $?)" 0
row 'Z01,P,t,,lead,NOT_STARTED,,,d,1h,2020-01-01'; node scripts/resume.mjs | grep -q "OVERDUE.*Z01" && ok "resume: a passed date is called out" || bad "resume: a passed date is called out"
expect "overdue: fails only when asked" "$(chk)$(node scripts/check-tasks.mjs --overdue >/dev/null 2>&1; echo $?)" 01
trig() { echo "{\"hook_event_name\":\"$1\"}" | node .claude/hooks/tasks-trigger.mjs 2>.err; }
row 'Z02,P,auto,,lead,NOT_STARTED,,,d,1h,2031-01-01'; trig PostToolUse >/dev/null; expect "trigger: a changed list rewrites the board" "$(grep -c '| Z02 |' factory/TASKS.md)" 1
row 'Z02,P,auto,,lead,HALF_DONE,,,d,1h,2031-01-01'; trig PostToolUse >/dev/null; expect "trigger: a broken list is reported at once" "$?" 2
row 'Z02,P,auto,,lead,NOT_STARTED,,,d,1h,2020-01-01'; trig UserPromptSubmit | grep -q "OVERDUE.*Z02.*becomes a row" && ok "trigger: every request sees the list" || bad "trigger: every request sees the list"
old=$(git rev-parse "refs/remotes/origin/$INTEG"); git update-ref "refs/remotes/origin/$INTEG" "$(git commit-tree "HEAD^{tree}" -p HEAD -m ahead)"
trig UserPromptSubmit | grep -q "STALE: this checkout is 1 commits behind origin/$INTEG" && ok "trigger: a checkout behind its remote says so" || bad "trigger: a checkout behind its remote says so"
node scripts/resume.mjs | grep -q "STALE: this checkout is 1 commits behind" && ok "resume: a checkout behind its remote says so" || bad "resume: a checkout behind its remote says so"
git update-ref "refs/remotes/origin/$INTEG" "$old"
git worktree add -q "$T/wt" -b gate-wt HEAD 2>/dev/null; echo 'Z04,P,wt,,lead,NOT_STARTED,,,d,1h,2031-01-01' >> "$T/wt/factory/TASKS.csv"
np() { (cd "$1" && { pwd -W 2>/dev/null || pwd; }); } # node on Windows cannot read a /tmp path from Git Bash
echo "{\"hook_event_name\":\"PostToolUse\",\"cwd\":\"$(np .)\",\"tool_input\":{\"file_path\":\"$(np "$T/wt")/factory/TASKS.csv\"}}" | CLAUDE_PROJECT_DIR="$(np .)" node .claude/hooks/tasks-trigger.mjs 2>.err
expect "trigger: an edit in a worktree rewrites that worktree's board" "$(grep -c '| Z04 |' "$T/wt/factory/TASKS.md")$(grep -c '| Z04 |' factory/TASKS.md)" 10
git worktree remove --force "$T/wt"; git branch -q -D gate-wt
row 'Z03,P,auto,,lead,NOT_STARTED,,,d,1h,2031-01-01'; git add factory/TASKS.csv; commit t5a >/dev/null; expect "commit: the board follows a staged list by itself" "$(git show HEAD:factory/TASKS.md | grep -c '| Z03 |')" 1
row 'Z01,P,t,,lead,IN_PROGRESS,,,d,1h,2026-12-31'
git add factory/TASKS.csv; expect "bad ledger blocks the commit" "$(commit t5)" 1
sed 's/$/\r/' .t.bak > factory/TASKS.csv; expect "ledger: CRLF accepted" "$(chk)" 0
cp .t.bak factory/TASKS.csv; node scripts/tasks-board.mjs >/dev/null; git add factory/TASKS.csv factory/TASKS.md

node --input-type=module -e "import {nextTask} from './scripts/lib/tasks.mjs'; const t=(id,status,dep='',owner='lead')=>({id,status,depends_on:dep,owner}); const r=nextTask([t('A','DONE'),t('G','IN_PROGRESS','','group'),t('B','NOT_STARTED','X'),t('X','NOT_STARTED'),t('C','IN_PROGRESS','A'),t('O','NOT_STARTED','','owner')]); process.exit(r.next.id==='C'&&r.waiting.map(x=>x.id).join()==='G,B,O'?0:1)"; expect "picker: started work first; headings, owner rows and unmet needs wait" "$?" 0
node scripts/autopilot.mjs start >/dev/null 2>&1; expect "unattended: first run takes the lock" "$?" 0
node scripts/autopilot.mjs start >/dev/null 2>&1; expect "unattended: a second run is refused" "$?" 3
node scripts/autopilot.mjs end >/dev/null; node scripts/autopilot.mjs start | grep -q "^NEXT" && ok "unattended: after the end a run starts and names the task" || bad "unattended: after the end a run starts and names the task"
node scripts/autopilot.mjs end >/dev/null
node scripts/resume.mjs --check-remote >/dev/null 2>&1; expect "wrong remote blocks a push" "$?" 1
node scripts/record-run.mjs --task X >/dev/null 2>&1; expect "recorder: a run needs --what" "$?" 1
node scripts/record-run.mjs --retro >/dev/null 2>&1; expect "recorder: a retro needs --note" "$?" 1

echo y >> README.md; git add README.md; git commit -q -m "fix: probe" >/dev/null 2>&1
stop >/dev/null; grep -q "Lessons not recorded" .err && ok "stop hook: fix commit without a lesson" || bad "stop hook: fix commit without a lesson"
side=$(git commit-tree "HEAD^{tree}" -p HEAD~1 -m side); git merge -q --no-ff -m "Merge side" "$side" 2>/dev/null
stop >/dev/null; grep -q "without a measured row" .err && ok "stop hook: merge without a metrics row" || bad "stop hook: merge without a metrics row"
node scripts/record-run.mjs --task A01 --what test --tokens 100 --result merged >/dev/null
tail -1 factory/metrics.jsonl | grep -q '"tokens":100' && ok "recorder: numbers stored as numbers" || bad "recorder: numbers stored as numbers"
git add factory/metrics.jsonl; git commit -q -m metrics >/dev/null 2>&1
stop >/dev/null; grep -q "without a measured row" .err && bad "stop hook: metrics row clears the merge rule" || ok "stop hook: metrics row clears the merge rule"
echo '{"stop_hook_active":true}' | node .claude/hooks/docs-sync.mjs 2>/dev/null; expect "stop hook: never blocks twice in a row" "$?" 0
echo "// probe" >> scripts/record-run.mjs; git add scripts/record-run.mjs; git commit -q -m "chore: probe" >/dev/null 2>&1
stop >/dev/null; grep -q "Task list is behind" .err && ok "stop hook: code committed without a task update" || bad "stop hook: code committed without a task update"

# Records on the open records branch: quiet only when that branch holds this commit AND adds the records.
rec() { git checkout -q -b "$1" $2 && for p in .claude/code-map/x.md .claude/lessons/x.md factory/CURRENT.md factory/TASKS.csv; do mkdir -p "$(dirname $p)"; echo r >> $p; done; git add .claude/code-map/x.md .claude/lessons/x.md factory/CURRENT.md factory/TASKS.csv; git commit -q --no-verify -m "chore(records): probe" >/dev/null 2>&1; git checkout -q "$INTEG"; }
expect "stop hook: no records branch blocks" "$(stop)" 2
git branch -q chore/records-e; expect "stop hook: an empty records branch blocks" "$(stop)" 2; git branch -q -D chore/records-e
rec chore/records-b HEAD~1; expect "stop hook: a records branch behind main blocks" "$(stop)" 2; git branch -q -D chore/records-b
rec chore/records-t HEAD; expect "stop hook: records on the open records branch are quiet" "$(stop)" 0; git branch -q -D chore/records-t
# A rebase keeps the author date: old records moved on top of a new merge must not count for it.
export GIT_AUTHOR_DATE="2020-01-01T00:00:00Z"; rec chore/records-r HEAD; unset GIT_AUTHOR_DATE; expect "stop hook: rebased old records block" "$(stop)" 2; git branch -q -D chore/records-r

echo z > zz-untracked.txt; i=0; while [ $i -lt 10 ]; do node scripts/record-run.mjs --task A01 --what "r$i" >/dev/null; i=$((i + 1)); done
node scripts/resume.mjs > .out 2>&1
grep -q "UNCOMMITTED" .out && ok "resume: uncommitted work listed" || bad "resume: uncommitted work listed"
grep -q "PROCESS REVIEW DUE" .out && ok "resume: review due after 10 runs" || bad "resume: review due after 10 runs"
grep -q "not on GitHub" .out && ok "resume: unpushed commits flagged" || bad "resume: unpushed commits flagged"
node scripts/record-run.mjs --retro --note test >/dev/null
node scripts/resume.mjs | grep -q "PROCESS REVIEW DUE" && bad "resume: a retro resets the counter" || ok "resume: a retro resets the counter"
[ "$(wc -c < .out)" -lt 2500 ] && ok "resume: output under 2.5 KB" || bad "resume: output under 2.5 KB"
(cd src && node ../scripts/resume.mjs | grep -q "^RESUME") && ok "resume: works from a subfolder" || bad "resume: works from a subfolder"
expect "resume: silent outside a project" "$(cd "$T" && node c/scripts/resume.mjs | wc -c | tr -d ' ')" 0

cd "$ROOT" && rm -rf "$T"
[ "$fails" = 0 ] && echo "process gate: all cases pass" || { echo "process gate: $fails case(s) FAILED"; exit 1; }
