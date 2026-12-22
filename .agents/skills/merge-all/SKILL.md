---
name: merge-all
description: Land every Skink Gecko PR the maintainer has approved, or was just shown by review-all, as one batch. Combine them on current main, build and test once, squash each in order, and drop any that fail. Only the maintainer starts this.
---

# Merge all

Rules: [the workflow](../../../docs/agent-workflow.md#approval-and-merge). The maintainer typing `/merge-all` is consent for exactly the PRs in step 1, at those commits. It authorizes no release.

1. **Fix the batch.** It holds:
   - every PR the last review-all **in this session** showed as Ready or Approved, if its head is still the one shown (read the saved list, not your memory);
   - every other PR with a current approval, as [review-all](../review-all/SKILL.md) step 2 defines it.

   Leave out what the maintainer excludes, any PR that has moved, become unready or finished since, and any PR that depends on one left out. With no review-all in this session, only approved PRs are in. List the batch and what's left out, with reasons, and go on without asking again. If the batch is empty, stop.
2. **Take the landing lock,** so two sessions don't land at once: `mkdir ~/.skink-dev/landing.lock`, then write this session's ID, the time and the PR numbers to `owner` inside it. If it exists, read `owner`, tell the maintainer and stop. Never remove another session's lock yourself. Remove yours at the end, whatever the outcome.
3. **Build the candidate.** Fetch, and add a detached worktree at `origin/main`. Order the batch so that dependencies come first, then the PRs that touch the least. For each PR, `git merge --squash <head>` and commit, and record the commit: these are the steps `main` should go through.
   - **Conflicts.** You may resolve one only when both sides' lines are kept as written, such as two entries added to the same list or paragraph in docs, or two new tests. Anything else changes what somebody approved: abort that PR's merge and drop it.
   - **`agent.txt`.** If the batch moves the pin, build one agent candidate the same way in a skink-agent worktree: current `main` plus the batch's agent PRs. Pin the gecko candidate to its commit, and build with `SKINK_AGENT_SOURCE` set to that repo. Run that repo's own tests on it.
4. **Test it once.** Build the candidate, then run the final gates in `AGENTS.md` on its package, plus each PR's own check from its ledger. Read the tests that two PRs both touch.
   - If the batch changes nothing that goes into the package or its build and test scripts (docs and skills only), skip the build and run the docs checks.
   - A check that can't run here, such as another system's package, keeps its result from finalize only if nothing else in the batch touches the files it covers. Otherwise name it as untested.
5. **Drop what fails.** Find the PR behind a failure from its own check, the files involved, or by taking it out. Drop it and anything that depends on it, rebuild the candidate without it, and test again. Rule out a flake by running the failing check on `main`'s build before blaming a PR. If the culprit isn't clear, or the same failure is on `main`, stop and tell the maintainer.
6. **Land them in order.** Fetch first. If `main` isn't the commit the candidate started from, go back to step 3.
   - **Agent PRs first**, with their CI green, by that repo's rules. The tree of its `main` must equal the tested agent candidate's. Then each gecko PR that moves the pin gets `agent.txt` set to that landed commit.
   - **Then each gecko PR.** If GitHub can squash its approved head as it is, do. If it now conflicts, or needs the pin, push one commit to its branch: a merge of current `main` whose tree is the candidate's at that step. Never force-push. Those are the only commits merge-all may add, and they don't need a new approval, because they hold only what was approved and tested.
   - Squash with `gh pr merge <n> --repo samuelcole/skink-gecko --squash --match-head-commit <head>`, with the subject and body [merge](../merge/SKILL.md) step 5 describes.
   - After each one, fetch and compare: `git diff --quiet <candidate step> origin/main -- . ':(exclude)agent.txt'` exits 0, and `agent.txt` names a commit whose tree is the tested agent's. If not, stop there and tell the maintainer what landed and what didn't.
7. **Reconcile.** For each landed PR, do [merge](../merge/SKILL.md) step 6: comment on its issue, move it to Done if its outcome is delivered, and settle what's next in its project. Do step 7 once. Remove a landed PR's worktree only if it's clean and no session is working in it: besides the `pgrep` check, `lsof -a -d cwd -Fn | grep -F <path>` must find nothing. Otherwise leave it and say so.
8. **Hand back what was dropped.** Comment on the PR's issue: what failed, with which PRs and at which commits, and where the evidence is. If its session is still running, leave the issue In Review for it. If not, move the issue to Backlog, so `/start` can resume the PR. Fixing it makes a new head, which needs finalize and a new approval.
9. **Report** what landed, what was dropped or left out and why, what wasn't tested, and `main`'s new commit. Release the lock, and remove the candidate worktrees you made.
