---
name: merge-all
description: Land every Skink Gecko PR the maintainer has approved, or was just shown by review-all, as one batch. Combine them on current main, build and test once, squash each in order, and drop any that fail. Only the maintainer starts this.
---

# Merge all

Rules: [the workflow](../../../docs/agent-workflow.md#approval-and-merge). The maintainer typing `/merge-all` is consent for exactly the PRs in step 1, at those commits. It authorizes no release.

1. **Fix the batch.** Exclude drafts and superseded READY verdicts even with prior approval. Recheck these exclusions immediately before landing. The batch holds:
   - every PR the last review-all **in this session** showed as Ready or Approved, if its head and its dependencies' heads are still the ones shown. Read the saved list, not your memory, and check that it names this session: another session's list, or one from before the maintainer's last look, is no consent;
   - every other PR with a current approval, as [review-all](../review-all/SKILL.md) step 2 defines it.

   Leave out what the maintainer excludes, any PR that has moved, become unready or finished since, and any PR that depends on one left out. With no review-all in this session, only approved PRs are in.

   A PR in another repo that a batch PR depends on is part of the batch, at the head the maintainer was shown or that the approval's `with` line names. If neither covers it, leave both out.

   List the batch and what's left out, with reasons, and go on without asking again. If the batch is empty, stop. For each PR that was shown but not yet approved, record the approval as [approve](../approve/SKILL.md) step 4 does, with its `with` lines: `/merge-all` is the maintainer's word for it, and a fresh session can then finish the batch if this one dies.
2. **Know the landing lock.** It stops two sessions from changing `main` at once. Build and test **without** it, so that nobody waits for your build: take it at the start of step 6, and release it as soon as step 6 is over, before step 7. However you leave step 6, release it: before going back to step 3, or on the way to step 7 or 9.
   - **Take it:** `mkdir -p ~/.skink-dev && mkdir ~/.skink-dev/landing.lock`, then write this session's ID, the time and the PR numbers to `owner` inside it.
   - **Release it:** `rm ~/.skink-dev/landing.lock/owner && rmdir ~/.skink-dev/landing.lock`, only if `owner` names this session.
   - **If it exists,** read `owner` and wait for it in the background; it's usually held for a minute or two. If it's held for more than 10 minutes, tell the maintainer who holds it, since when, whether `owner` says `testing`, and whether that session still seems to be running, and keep waiting. Never remove another session's lock unless the maintainer tells you to. A lock with no `owner` for more than a minute belongs to a session that died while taking it.
   - **If you keep being overtaken:** count the times `main` has moved past a candidate you had already tested. After the second, take the lock before step 3 instead of at step 6, add the word `testing` to `owner`, and hold it through step 6. That's the only time a build or a test runs under the lock.
3. **Build the candidate.** Fetch, and add a detached worktree at `origin/main`. Order the batch so that dependencies come first, then the PRs that touch the least. For each PR, `git merge --squash <head>` and commit, and record the commit: these are the steps `main` should go through.
   - **Conflicts.** You may resolve one only when both sides' lines are kept as written, such as two entries added to the same list or paragraph in docs, or two new tests. Anything else changes what somebody approved: abort that PR's merge and drop it.
   - **`agent.txt`.** If the batch moves the pin, build one agent candidate the same way in a skink-agent worktree: current `main` plus the batch's agent PRs. Pin the gecko candidate to its commit, and build with `SKINK_AGENT_SOURCE` set to that repo. Run that repo's own tests on it. If you're back here after some agent PRs have landed, they're part of that repo's `main` now: start from it, add only the agent PRs still open, and if none are, pin its landed commit.
4. **Test it once.** Check new interactions on this candidate against the [design check](../../../docs/agent-workflow.md#design-check), including companion repos and changes on `main`. Carry forward any unresolved combination findings. Treat a material regression as a failure in step 5 even if tests pass; report the affected heads and what clears it. Build the candidate, then run the final gates in `AGENTS.md` on its package, plus each PR's own check from its ledger. Read the tests that two PRs both touch.
   - If the batch changes nothing that goes into the package or its build and test scripts (docs and skills only), skip the build and run the docs checks.
   - A check that can't run here, such as another system's package, keeps its result from finalize only if nothing else in the batch touches the files it covers. Otherwise name it as untested.
5. **Drop what fails.** Find the PR behind a failure from its own check, the files involved, or by taking it out. Drop it and anything that depends on it, rebuild the candidate without it, and test again. Rule out a flake by running the failing check on `main`'s build before blaming a PR. If the culprit isn't clear, or the same failure is on `main`, land nothing: go to step 9 and tell the maintainer.
6. **Land them in order.** First have everything ready that takes time: agent PRs' CI green, and the squash messages written. Then take the lock (step 2), and fetch both repos. If `main` in either has moved since the candidate started from it, release the lock and go back to step 3 on the new `main`. You may keep the test results, and only rebuild the candidate's commits, if only skink-gecko's `main` moved, and everything that landed there is docs and skills: nothing that goes into the package or its build and test scripts. When in doubt, test again.

   Before each squash, in either repo, check again:
   - `origin/main`, freshly fetched, is where this batch left it: the commit the candidate started from, or the last PR this batch landed. If anything else has landed, release the lock and go back to step 3 with the PRs that are left.
   - The PR's head is the one tested, and its approval hasn't been withdrawn. If either fails, release the lock and go back to step 3 without it.

   Then:
   - **Agent PRs first**, with their CI green, by that repo's rules and with `--match-head-commit` at the approved head. After each squash, fetch: `git rev-parse origin/main^{tree}` in that repo must equal the tree of the agent candidate at that step. If not, land nothing more, as below. Then each gecko PR that moves the pin gets `agent.txt` set to that landed commit.
   - **Then each gecko PR.** If it doesn't move the pin and GitHub can squash its approved head as it is, do. If it conflicts, or its `agent.txt` doesn't name the landed agent commit, first add one commit to its branch: a merge of current `main` whose tree is the candidate's at that step, with `agent.txt` at the landed commit. Make the commit, comment `carried <approved SHA> to <new SHA>` on the PR, then push it. Never force-push. If you can't push to the branch, as with a fork whose author doesn't allow it, drop the PR. Those are the only commits merge-all may add, and they don't need a new approval, because they hold only what was approved and tested. The comment comes first so that the approval counts at either commit, wherever you're interrupted.
   - Squash with `gh pr merge <n> --repo samuelcole/skink-gecko --squash --match-head-commit <head>`, with the subject and body [merge](../merge/SKILL.md) step 5 describes.
   - After each gecko squash, fetch and compare: `git diff --quiet <candidate step> origin/main -- . ':(exclude)agent.txt'` exits 0, and `agent.txt` names a commit that is on skink-agent's `main` and whose tree is the tested agent's. If not, land nothing more: release the lock, do step 7 for what landed, then step 9.
   - After the last one, release the lock.
7. **Reconcile,** even when the batch stopped partway. For each landed PR, do [merge](../merge/SKILL.md) step 6: comment on its issue, move it to Done if its outcome is delivered, and settle what's next in its project. Then do merge's step 7 (the root checkout) once. Remove a landed PR's worktree only if `git status --porcelain` there is empty, its HEAD is the approved head or an ancestor of it, and no session is working in it: besides the `pgrep` check, `lsof -a -d cwd -Fn | grep -E '^n<path>(/|$)'` must print nothing. Otherwise leave it and say so.
8. **Hand back what was dropped.** Comment on the PR's issue: what failed, with which PRs and at which commits, and where the evidence is. Then comment `dropped <head SHA>` on the PR, with no detail, which wakes its session if that's still watching. If its session is still running, leave the issue In Review for it. If not, move the issue to Backlog, so `/start` can resume the PR. Fixing it makes a new head, which needs finalize and a new approval.
9. **Finish, whatever happened.** Release the lock if you still hold it (step 2), and remove the candidate worktrees you made. Report what landed, what was dropped, left out or not reached and why, what wasn't tested, and `main`'s new commit. PRs that weren't reached keep their approval, so the next `/merge-all` picks them up.

   Then say what the maintainer can do with each session. The ones still open wake when their PR lands and run pre-close, so give them up to five minutes, then read each landed PR's issue for the comment pre-close leaves:
   - **Safe to exit:** a current `session closed, safe to exit` from that session after the merge, with all [closure checks](../../../docs/managing.md#closing-a-session) satisfied. Name the tab or session as the claim does. Treat open PRs, stale evidence or uncertainty as still open.
   - **Needs you:** `session still open:`, with its reason, and every session whose PR was dropped.
   - **No answer:** no comment since the merge. The session may have ended already, still be closing, or not be watching. Say so, and that running pre-close there settles it.

   Don't end sessions or close tabs unless the maintainer asks and pre-close has succeeded.
