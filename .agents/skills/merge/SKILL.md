---
name: merge
description: Land a Skink Gecko PR the maintainer has explicitly approved. Check that the PR is exactly what finalize gated, squash into main with a head guard, reconcile Linear and resources, and bring the root checkout up to date. Only the maintainer's approval starts this.
---

# Merge

Rules: [the workflow](../../../docs/agent-workflow.md). Approval is the maintainer's GitHub review, the maintainer's Linear comment naming the PR, or the maintainer's words in this session; the maintainer typing `/merge` is that consent. Nothing else counts. If the target or the consent is unclear, ask first.

1. **Identify the approved work.** Find the PR number and its current head on `samuelcole/skink-gecko`. Read the finalize ledger and the maintainer's actual instruction. Approval of one PR doesn't cover others. If there's no finalize record, run finalize first.
2. **Check the guards.** Fetch without touching the shared root. Every one must hold:
   - The PR is open, targets `main`, and GitHub reports it mergeable.
   - Its head is the head finalize recorded as READY, and `origin/main` is the `main` finalize gated on.
   - Every PR it depends on is merged, or open at the head finalize recorded with its CI passed.
   - The ledger has no unresolved required finding.

   Merge repairs nothing before the merge. If a guard fails, say which, hand the PR back to finalize, and stop. A head finalize hasn't gated needs finalize again and then the maintainer's approval again; a moved `main` needs finalize's gates on the merged tree, but not new approval, since the approved head hasn't changed.
3. **Land dependencies first.** A dependency in another repo (a skink-agent PR behind `agent.txt`) is merged first, with the same guards, when the maintainer's approval covers it. Its squash is a new commit, and `agent.txt` must name a commit on that repo's `main`. This is the one change merge makes itself: if `git diff --stat <gated-agent-head> <landed-agent-commit>` is empty, the agent source is unchanged, so set `agent.txt` to the landed commit, commit and push it, and merge that head. The approval covers it and nothing needs rebuilding. If the trees differ, `main` moved under the dependency: hand back to finalize.
4. **Say what else it needs.** Nothing deploys or releases on merge. Name anything that needs a separate act, such as a signed release (`scripts/release.sh`), or offering a change upstream. A merge authorizes none of those.
5. **Merge the named head.** Squash by default. Write the subject and body from `git diff <base>...<approved-head>`, not from the commit list. Keep `Fixes SKK-<n>` in the body, and name each **Also fixed** item. Run `gh pr merge <n> --repo samuelcole/skink-gecko --squash --match-head-commit <head> --subject ... --body ...`. No admin override, force-push, or fallback when a guard fails. Verify the landed commit and its message.
   - `--match-head-commit` guards the head, not the base: another PR can land on `main` between the guard check and the squash. Fetch, and compare the landed commit's parent with the `main` finalize gated on.
   - If they match, confirm the landed tree is the one finalize gated: `git diff --stat <gated-commit> <landed>` is empty (apart from an `agent.txt` moved in step 3).
   - If `main` moved, compare the landed change with the gated one (`git diff <landed>^ <landed>` against `git diff <gated-base> <gated-commit>`), and rerun the gates on the landed commit in a clean worktree. Until they pass, the PR is merged but not verified. A failure there is a fix on `main`, which you report to the maintainer straight away.
6. **Reconcile.**
   - Comment on the SKK issue with the approved head, the landed commit, the checks run, and remaining work.
   - Move the issue to Done only when its required outcome is delivered. Partial work stays partial, with next actions recorded.
   - **Follow the project.** The issue's Linear project is its work stream (see the workflow's [Work streams and filing issues](../../../docs/agent-workflow.md#work-streams-and-filing-issues)). The next session starts fresh from `/start`, so settle what comes next in Linear, not in the chat:
     - **Next:** move the project's next issue to **Todo**, with a comment saying which issue it continues and why. If it needs a decision only the maintainer can make, ask now, while they're here, and record the answer on it. If the obvious next step has no issue, file it in the project, in Todo.
     - **Complete:** if the project's goal is delivered and nothing open is left in it, set the project to **Completed**.
     - **Dropped:** only the maintainer cancels a project; record their reason in its description.

     An issue with no project gets one now, as when filing. Name the outcome in your report.
   - If another project (Firefox, goose, skink-agent) should take the change too, file a separate **Upstream** issue for offering it, as the workflow's [Human-only work](../../../docs/agent-workflow.md#human-only-work) section describes. Don't keep the delivered issue open for that.
   - Account for workers, app instances, profiles, data roots, worktrees and their Firefox trees. Remove only clean, integrated work. Before removing a worktree, let the process check stop you: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }`, then `git worktree remove <path>`. If anything is running there, find out whose it is first, and never `--force` past it.
   - Report merged and verified separately.
7. **Bring the root checkout up to date.** Sessions load skills and the workflow from the root checkout, so it should match `main` after a merge. Find it with `ROOT=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")`. Run `git fetch origin`, then, only if `git -C "$ROOT" symbolic-ref --short HEAD` is `main` and `git -C "$ROOT" status --porcelain --untracked-files=no` is empty, run `git -C "$ROOT" merge --ff-only origin/main`. Otherwise, or if the fast-forward refuses, leave the root as it is and report its branch and why. The root may hold the maintainer's own work: never stash, reset, switch branches, or commit there.

A merge is the maintainer's judgment. The agent carries it out and records it.
