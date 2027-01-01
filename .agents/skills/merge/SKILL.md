---
name: merge
description: Land one Skink Gecko PR now, once the maintainer has explicitly approved it (merge-all lands several). Check that the PR is exactly what finalize gated, squash into main with a head guard, reconcile Linear and resources, bring the root checkout up to date, and get the landed session closed. Only the maintainer's approval starts this.
---

# Merge

Rules: [the workflow](../../../docs/agent-workflow.md#approval-and-merge), which says what counts as approval. The maintainer typing `/merge` is consent for the PR it names or the one PR this session has open. To land several PRs, use [merge-all](../merge-all/SKILL.md). If the target or the consent is unclear, ask first.

1. **Identify the approved work.** Find the PR number and its current head on `samuelcole/skink-gecko`. Read the finalize ledger and the maintainer's actual instruction. Approval of one PR doesn't cover others. If there's no finalize record, run finalize first.
2. **Check the guards.** Fetch without touching the shared root. Every one must hold:
   - The PR is open, not a draft, targets `main` and GitHub reports it mergeable. Its latest verdict is READY. Recheck draft state and the latest verdict under the landing lock immediately before each squash, including dependencies. Stop on withdrawal or uncertainty.
   - Its head is the head finalize recorded as READY, or one merge-all carried it to (a `carried` comment, as [review-all](../review-all/SKILL.md) step 2 reads it). A rerun may instead find the pin commit from step 3 already pushed: accept it only if `git diff --name-only <ready-head> <head>` prints just `agent.txt`, `git rev-list --count <ready-head>..<head>` is 1, and `agent.txt` names the dependency's landed commit.
   - `origin/main` is the `main` finalize gated on. This guard is the exception to handing back: if it's the only one that fails, the approval still holds. Release the lock if you hold it, and land the PR as a batch of one, with [merge-all](../merge-all/SKILL.md) steps 2 to 9 in place of steps 3 to 8 here.
   - Every PR it depends on is either merged, or open at the head finalize recorded with its CI passed and covered by the maintainer's approval. The approval covers a dependency only if the maintainer's own words name it, or they typed `/merge` after this session said in the same conversation that it would land both. Otherwise ask.
   - The ledger has no unresolved required finding.

   Merge repairs nothing before the merge. If any other guard fails, say which, hand the PR back to finalize, and stop. Whatever finalize then pushes is a new head and needs the maintainer's approval again.

   When they all hold, take the landing lock as merge-all step 2 says, fetch, and check `origin/main` and the PR's head once more. Release it as soon as step 5's checks of the landed commit are done, before any rebuild, and however this ends.
3. **Land dependencies first.** Merge an open dependency (a skink-agent PR behind `agent.txt`) with the same guards. Its squash is a new commit, and `agent.txt` must name a commit on that repo's `main`. Moving the pin is the one commit merge makes itself, and only when the landed commit has exactly the gated tree: `git rev-parse <gated-agent-head>^{tree}` equals `git rev-parse <landed-agent-commit>^{tree}`. Then add one commit to the PR that changes only `agent.txt`, from the gated agent head to the landed commit, and push it. The agent is built from a `git archive` of the pinned commit, so the package doesn't change and the gates still hold. Comment `carried <approved SHA> to <pin commit>` on the PR before pushing it. It needs no new approval, because the agent's code is what was approved and tested; name it in your report. If the trees differ, hand back to finalize.
4. **Say what else it needs.** Nothing deploys or releases on merge. Name anything that needs a separate act, such as a signed release (`scripts/release.sh`), or offering a change upstream. A merge authorizes none of those.
5. **Merge the named head.** Squash by default. Write the subject and body from `git diff <base>...<approved-head>`, not from the commit list. Keep `Fixes SKK-<n>` in the body, and name each **Also fixed** item. End it with the `Co-Authored-By` trailers that `AGENTS.md` asks for. Run `gh pr merge <n> --repo samuelcole/skink-gecko --squash --match-head-commit <head>` (the READY head, or the pin commit from step 3) with `--subject ... --body ...`. No admin override, force-push, or fallback when a guard fails. Verify the landed commit and its message.
   - `--match-head-commit` guards the head, not the base: another PR can land on `main` between the guard check and the squash. Fetch, and compare the landed commit's parent with the `main` finalize gated on.
   - If they match, confirm the landed tree is the head you merged: `git rev-parse <merged-head>^{tree}` equals `git rev-parse <landed>^{tree}`.
   - If `main` moved during the squash, compare the landed change with the gated one (`git diff <landed>^ <landed>` against `git diff <gated-base> <gated-commit>`), release the lock, and rerun the gates on the landed commit in a clean worktree. Until they pass, the PR is merged but not verified. A failure there is a fix on `main`, which you report to the maintainer straight away.
6. **Reconcile.**
   - Comment on the SKK issue with the approved head, the landed commit, the checks run, and remaining work.
   - If you're the Fleet manager and the PR is tracked, run `pr-release` now. Its session can't finish pre-close until you do.
   - Make the Linear changes below with the inputs and state IDs in the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls).
   - Move the issue to Done only when its required outcome is delivered. Merged isn't always delivered: an issue that still needs a pin, a packaged check or a signed trial goes to Backlog with the exact next steps. That alone doesn't keep its session open.
   - **Follow the project.** The issue's Linear project is its work stream (see the workflow's [Work streams and filing issues](../../../docs/agent-workflow.md#work-streams-and-filing-issues)). The next session starts fresh from `/start`, so settle what comes next in Linear, not in the chat:
     - **Next:** move the project's next issue to **Todo**, with a comment saying which issue it continues and why. If it needs a decision only the maintainer can make, ask now, while they're here, and record the answer on it. If the obvious next step has no issue, file it in the project, in Todo.
     - **Complete:** if the project's goal is delivered and nothing open is left in it, set the project to **Completed**.
     - **Dropped:** only the maintainer cancels a project; record their reason in its description.

     An issue with no project gets one now, as when filing. Name the outcome in your report.
   - If another project (Firefox, goose, skink-agent) should take the change too, file a separate **Upstream** issue for offering it, as the workflow's [Human-only work](../../../docs/agent-workflow.md#human-only-work) section describes. Don't keep the delivered issue open for that.
   - Account for workers, app instances, profiles, data roots, worktrees and their Firefox trees. Remove only clean, integrated work. Before removing a worktree, let the process check stop you: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }`, then `git worktree remove <path>`. If anything is running there, find out whose it is first, and never `--force` past it.
   - Report merged and verified separately.
7. **Bring the root checkout up to date.** Sessions load skills and the workflow from the root checkout, so it should match `main` after a merge. Find it with `ROOT=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")`. Run `git fetch origin`, then, only if `git -C "$ROOT" symbolic-ref --short HEAD` is `main` and `git -C "$ROOT" status --porcelain --untracked-files=no` is empty, run `git -C "$ROOT" merge --ff-only origin/main`. Otherwise, or if the fast-forward refuses, leave the root as it is and report its branch and why. The root may hold the maintainer's own work: never stash, reset, switch branches, or commit there.
8. **Close the landed session.** Merging isn't finished until each session whose PR landed is closed, or the maintainer knows why it's open.
   - **It's this session:** deal with any others first, then run [pre-close](../pre-close/SKILL.md). Skip this if you're the manager, or already in pre-close.
   - **You're its Fleet manager:** ask the session to run pre-close, unless `status` already shows it pre-closed. Once `status` does, do every check in [closing a session](../../../docs/managing.md#closing-a-session) and close its tab, without waiting to be asked. Don't mail it in between: that clears its `pre-closed` record.
   - **Another session in your fleet:** tell the manager what landed. The manager does the rest.
   - **Outside Fleet:** you can't ask another session to pre-close or close its tab. It may wake by itself when its PR lands. Otherwise, tell the maintainer which tab needs pre-close. They close it.
   - **Its tab is already closed:** say so. There's nothing to ask it.

   A session with another open PR, unfinished work or a failed pre-close check stays open. Tell the maintainer which one and why.

A merge is the maintainer's judgment. The agent carries it out and records it.
