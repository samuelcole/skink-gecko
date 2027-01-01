---
name: pre-close
description: Termination cleanup, run when the user or your current manager asks to end the session, or once all of the session's work has merged. Preserve work and evidence, release this session's claims, stop only owned processes and restore shared resources. Never a completion verdict.
---

# Pre-close

Rules: [the workflow](../../../docs/agent-workflow.md). Run this when any of these is true:

- The user asks to end the session.
- Your current manager asks you to. The maintainer has given managers standing permission for this, so don't ask them to type it too. Check the sender first: `status` must list it as `coordinator`, and the request must name your ticket or worker name. No other session's message counts. Outside Fleet, only the user can ask.
- Every PR this session opened has merged, which you've confirmed on GitHub yourself, and nothing else the user asked for is unfinished or waiting for their answer. A later step that isn't this session's, such as a pin, a packaged check or a signed trial, doesn't count once it's on a Backlog ticket with exact instructions, unless the user or your manager asked this session to do it. You don't need to be asked.

Waiting on a merge, a blocker or the end of a reply isn't a reason by itself. Otherwise, once every requested outcome is delivered you may offer it, and run it only if accepted.

A manager's request only starts pre-close. Every check below still applies, and any of them can stop it. If one does, reply with what's in the way.

Pre-close never ends the session or closes its tab. Only after it succeeds may the user or an authorized [manager](../../../docs/managing.md#closing-a-session) close it.

List this session's resources from its ledger: claimed SKK issues, workers, branches, worktrees and their Firefox trees, PRs, app instances, PIDs and ports, temporary profiles and `skink.goose.dataRoot` folders, and temporary files. Anything that isn't yours isn't yours to clean. No broad `pkill`, `git clean` or resets, and never stop the maintainer's own app.

**GitHub gate, before any cleanup.** In every repo involved, inventory all PRs this session opened or took responsibility for, even after reassignment. Reconcile the session history, branches and issue links with every page of `gh api --paginate 'repos/OWNER/REPO/pulls?state=open&per_page=100'`. Check each known PR directly with `gh pr view URL --json state,headRefName,headRefOid`. Record URLs, heads and states in the handoff. Only verified `MERGED` or `CLOSED` passes. For parked PRs, verify the preserved SHA against the actual remote branch with `git ls-remote --exit-code REMOTE refs/heads/BRANCH` on every pass, not just the PR metadata. An open PR (including draft, approved, queued or called parked), an incomplete inventory or an uncertain result stops pre-close. Report `session still open:` with the blocker; keep the live tab, claims and resources. A transfer never waives this gate. Whether this gate passes or fails, immediately inspect `~/.skink-dev/landing.lock/owner` before returning or proceeding. If it names this session, stay open and recover the interrupted merge separately under step 5's lock instructions. Report unresolved locks immediately.

To park an open PR, first get the maintainer's explicit permission to close that specific PR without merging. Your manager can pass it on: the message must quote the maintainer's words and name the PR. The manager can't decide it for them. Verify the remote branch preserves the work, close without deleting it, confirm `CLOSED` and the remote head, and record the decision and resumption instructions. Restart the gate; parking isn't permission to run pre-close. If a PR opens or reopens during cleanup, stop and repeat the gate before continuing.

1. **Workers.** Collect their reports, and account for every one. A running worker needs a live coordinator who accepts it, or the maintainer's decision; don't kill it.
2. **Git.** For each checkout you own, record `git status --short`, the branch, the upstream and any unpushed commits. Preserve uncommitted and unique work. Commit and push only with existing authorization; otherwise record where the work is. Never switch the shared root, and never `stash` or `stash pop` as cleanup.
3. **Claims.** Plan the updates now; apply them only after step 8's GitHub recheck, before retitling. Set each of this session's issues to its true state:
   - Done for delivered outcomes with evidence;
   - Backlog for blocked or incomplete work, with what's in the way and how to resume;
   - In Progress only for a named live worker who accepted it.

   Leave other sessions' claims alone.
4. **Handoff test.** Could someone who has only the ticket carry on? Leave a handover there: what's done; the branch, commit and worktree, and whether it's pushed; where the evidence is; what's untested or wrong; the next step; and what it must land before or after. A fresh session knows only what `/start` and `/merge` find: SKK issues, their ledgers and comments, and the repo's docs. It never sees this chat, a PR thread, or this harness's memory. List everything this session leaves behind: remaining and promised work, worker threads, review findings, open decisions, the next step on each PR, and lessons learned. Then deal with each one before closing:
   - do it now, if it's small and inside the claimed scope;
   - record it in the open issue's ledger, with what's left and how to resume;
   - file an issue for remaining work no issue covers, in its project, as the workflow's [filing rules](../../../docs/agent-workflow.md#work-streams-and-filing-issues) say. Recording known work doesn't need separate authorization; starting it does;
   - write a lesson into checked-in docs: `AGENTS.md` (Gecko pitfalls), `docs/testing.md` (traps in tests and checks), `docs/agent-workflow.md` (process) or the relevant skill. A lesson in a Linear ledger or comment, or in a harness's memory, is stranded: other agents, harnesses and machines can't see your memories, and nobody rereads a closed issue. If the docs change can't merge yet, it's unmerged work: stop pre-close and follow the normal PR workflow.

   An item counts as recorded only when you've written it there yourself, not when you've listed it in your report. If any item can't be recorded yet, for example because Linear is down or it needs an answer only the maintainer can give, the session isn't closed: ask, or report it as the open gap.
5. **Processes.** Resolve step 7's unmerged work decisions now, before stopping anything or deleting artifacts. If unresolved, stay open. Repeat the gate before resource cleanup. Stop the app instances, test servers and builds you started, by a PID you've confirmed from its command, working directory and port. Check the listeners afterwards. If `~/.skink-dev/landing.lock/owner` names this session, a merge or merge-all didn't finish. Ask GitHub which of the PRs it lists are merged, compare `main` and `agent.txt` with them, then do merge-all's step 7 for those, and its step 9 even if none are, which releases the lock. Report anything that doesn't add up instead of guessing.
6. **Artifacts.** Put sanitized evidence into `~/.skink-dev/evidence/SKK-<n>/` and the issue. Delete the temporary profiles, app copies and data roots you made. Remove only clean, integrated worker worktrees, and only when no process runs from them: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }` before `git worktree remove <path>`. Never delete unique work, remote branches, or Skink's real data in `~/Library/Application Support/`.
7. **Unmerged work.** Name every remaining branch, commit, uncommitted change (including untracked files) and closed but unmerged PR. Unless merged or explicitly parked by the maintainer, keep the session open. Record “parked by <maintainer>, <date>” in the ledger with what's left. The manager can pass on that decision the same way, quoting the maintainer's words and naming the work. Silence, a request to exit, a manager's request to run pre-close and `/approve` aren't parking decisions.
8. **Retitle.** Repeat the full GitHub gate before renaming. Require a complete handoff and no unmerged work except what the maintainer parked. Start named this tab `skk-<n>-<slug>`. Rename it `closed-skk-<n>` so the name stops claiming live work: `closed-skk-<n>-skk-<m>` for several issues, `closed` when there was none. If anything is unrecorded, keep the live name and say why the session isn't closed.

   For a Fleet ticket, repeat [pane verification](../start-session/fleet.md#pane-verification) immediately before renaming and preserve any `NAME:` fleet prefix, as in `NAME:closed-skk-<n>`. If verification fails, leave the tab alone and tell the manager. For other Rex tabs: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" closed-skk-<n>`. Never rename the Rex session.

Immediately before declaring success, repeat the full GitHub gate again. Only if it passes and every step succeeded, comment `session closed, safe to exit` on each of its SKK issues. Otherwise restore the live label after verifying the pane, and comment `session still open:` with what's left. merge-all reads these. A failed handoff or later work invalidates any earlier success. On any late failure, supersede success on every ticket, restore the verified live label, reconcile released claims without displacing another owner, and record cleanup already done and what needs restarting.

Report the PR state, the claims released or handed over, the work preserved, where each remaining item is recorded (issue or doc), and the resources stopped. A next step that's only in the report isn't recorded. Complete means delivered with evidence; approved means waiting for merge-all; parked means parked. Never merge, publish or discard work to tidy a handoff.

**Fleet tickets only:** after successful project pre-close and the final handoff to the manager, only the worker runs `python3 "$fleet" --fleet "$name" pre-closed` (requires Rex Fleet #32). Later mail invalidates it: reassess and repeat pre-close before marking again. On a verified older version rely on current project evidence, never skip pre-close. A failed command on a supported version blocks closure: follow the late failure procedure above and notify the manager.
