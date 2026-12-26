---
name: pre-close
description: Termination cleanup, run when the user asks to exit the session or erase its context, or once all of the session's work has merged. Preserve work and evidence, release this session's claims, stop only owned processes and restore shared resources. Never a completion verdict.
---

# Pre-close

Rules: [the workflow](../../../docs/agent-workflow.md). Run this when the user asks to end the session. The maintainer has also given standing permission to run it unasked in one case: every PR this session opened has merged, which you've confirmed on GitHub yourself, and nothing else the user asked for is unfinished or waiting for their answer. Another session's message is never the reason. Waiting on a merge, a blocker or the end of a reply doesn't count. Otherwise, once every requested outcome is delivered you may offer it, and run it only if accepted.

Pre-close never ends the session or closes its tab. The user does that.

List this session's resources from its ledger: claimed SKK issues, workers, branches, worktrees and their Firefox trees, PRs, app instances, PIDs and ports, temporary profiles and `skink.goose.dataRoot` folders, and temporary files. Anything that isn't yours isn't yours to clean. No broad `pkill`, `git clean` or resets, and never stop the maintainer's own app.

1. **Workers.** Collect their reports, and account for every one. A running worker needs a live coordinator who accepts it, or the maintainer's decision; don't kill it.
2. **Git.** For each checkout you own, record `git status --short`, the branch, the upstream and any unpushed commits. Preserve uncommitted and unique work. Commit and push only with existing authorization; otherwise record where the work is. Never switch the shared root, and never `stash` or `stash pop` as cleanup.
3. **Claims.** Set each of this session's issues to its true state:
   - In Review for a ready PR;
   - Backlog for blocked or incomplete work, with what's in the way and how to resume;
   - In Progress only for a named live worker who accepted it.

   Leave other sessions' claims alone.
4. **Handoff test.** A fresh session knows only what `/start` and `/merge` find: SKK issues, their ledgers and comments, and the repo's docs. It never sees this chat, a PR thread, or this harness's memory. List everything this session leaves behind: remaining and promised work, worker threads, review findings, open decisions, the next step on each PR, and lessons learned. Then deal with each one before closing:
   - do it now, if it's small and inside the claimed scope;
   - record it in the open issue's ledger, with what's left and how to resume;
   - file an issue for remaining work no issue covers, in its project, as the workflow's [filing rules](../../../docs/agent-workflow.md#work-streams-and-filing-issues) say. Recording known work doesn't need separate authorization; starting it does;
   - write a lesson into checked-in docs: `AGENTS.md` (Gecko pitfalls), `docs/agent-workflow.md` (process) or the relevant skill. A lesson in a Linear ledger or comment, or in a harness's memory, is stranded: other agents, harnesses and machines can't see your memories, and nobody rereads a closed issue. If the docs change can't merge yet, it's unmerged work: open its PR and handle it under step 7.

   An item counts as recorded only when you've written it there yourself, not when you've listed it in your report. If any item can't be recorded yet, for example because Linear is down or it needs an answer only the maintainer can give, the session isn't closed: ask, or report it as the open gap.
5. **Processes.** Stop the app instances, test servers and builds you started, by a PID you've confirmed from its command, working directory and port. Check the listeners afterwards. If `~/.skink-dev/landing.lock/owner` names this session, a merge or merge-all didn't finish. Ask GitHub which of the PRs it lists are merged, compare `main` and `agent.txt` with them, then do merge-all's step 7 for those, and its step 9 even if none are, which releases the lock. Report anything that doesn't add up instead of guessing.
6. **Artifacts.** Put sanitized evidence into `~/.skink-dev/evidence/SKK-<n>/` and the issue. Delete the temporary profiles, app copies and data roots you made. Remove only clean, integrated worker worktrees, and only when no process runs from them: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }` before `git worktree remove <path>`. Never delete unique work, remote branches, or Skink's real data in `~/Library/Application Support/`.
7. **Unmerged work.** Be very reluctant to close a session with unmerged work: an open PR, a pushed branch with no PR, or commits nobody has reviewed. Recording it isn't enough here. A PR the maintainer has approved with `/approve`, at its current head, is settled: leave its issue In Review and its branch pushed, and merge-all lands it. Before closing, name each other piece of unmerged work to the maintainer and ask what to do: approve it for the next batch, merge it now, keep working on it, or park it. Only approving, merging or parking closes the session, and only as the maintainer's explicit choice. Write it into the ledger as "parked by <maintainer>, <date>", with what's left. Never park by default, and never treat the maintainer's silence or a request to end the session as that choice.
8. **Retitle.** Only after the handoff test passes and no unmerged work is left except what the maintainer approved or parked. Start named this tab `skk-<n>-<slug>`. Rename it `closed-skk-<n>` so the name stops claiming live work: `closed-skk-<n>-skk-<m>` for several issues, `closed` when there was none. If anything is unrecorded, keep the live name and say why the session isn't closed.

   For a Fleet ticket, repeat [pane verification](../start-session/fleet.md#pane-verification) immediately before renaming and preserve any `NAME:` fleet prefix, as in `NAME:closed-skk-<n>`. If verification fails, leave the tab alone and tell the manager. For other Rex tabs: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" closed-skk-<n>`. Never rename the Rex session.

When the session is closed, comment `session closed, safe to exit` on each of its SKK issues. If it isn't, comment `session still open:` with what's left. merge-all reads these.

Report the PR state, the claims released or handed over, the work preserved, where each remaining item is recorded (issue or doc), and the resources stopped. A next step that's only in the report isn't recorded. Complete means delivered with evidence; approved means waiting for merge-all; parked means parked. Never merge, publish or discard work to tidy a handoff.
