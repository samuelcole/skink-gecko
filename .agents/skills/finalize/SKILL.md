---
name: finalize
description: Review and verify a Skink Gecko change against its acceptance at an exact head, update docs and the Linear ledger, open a PR that stands on its own and stop for the maintainer's decision. Never authorizes its own merge.
---

# Finalize

Rules: [the workflow](../../../docs/agent-workflow.md). This is the gate between a builder's claim and the maintainer's decision. It never consents to a merge. It hands over a PR that is ready to land as it stands. READY holds until the PR itself changes: when `main` moves, the session that lands the PR tests it on the new `main`, so don't rebuild a READY PR just to keep up.

Before re-finalizing a ready PR, even at the same head, record a superseding BLOCKED verdict (rechecking), return the PR to draft with `gh pr ready <number> --undo` and verify it. On failure at any step, keep the PR in draft, record BLOCKED with the reason and report any inability to withdraw readiness. Never rely on stale READY evidence.

1. **Freeze the scope.** Record the base and head, and `git diff <base>...HEAD`. Record uncommitted work separately. Review the whole change against the current SKK acceptance. Any later push reopens the claims it touches.
2. **Review at the workflow's tier.** At standard tier, dispatch one fresh [skink-finder](../../../docs/harness-agents.md#codex) with **correctness** first, and copy, docs, coverage and effects in other files second. Add finders only for distinct risk areas. What pages can reach, permissions, the agent's link to the browser, memory and secrets are deep at minimum. Include the [design check](../../../docs/agent-workflow.md#design-check) in the independent review. Hand off its conclusion and any hold or resolution with the reviewed heads in the ledger. A material design regression is a required finding. Report a review you did yourself as self-review; it doesn't replace independent review. Record the tier, why, and what actually ran.
3. **Triage and repair.** Each finding needs a file, line, failure scenario and evidence. Classify it as required, regression, adjacent flaw, or disproved. Confirm it in the checkout before fixing. Fix adjacent flaws here under the workflow's [leave-it-better rule](../../../docs/agent-workflow.md#leave-it-better-than-you-found-it); ticket only what that rule excludes. Material fixes get reviewed again within their scope.
4. **Review coverage.** Map each required outcome and each changed behavior to a test at the right boundary. Add missing edge, failure and regression cases. Cite the recorded red for each regression test. Record the mapping and the gaps. A material gap blocks readiness unless the maintainer accepts it.
5. **Run the final gates** in `AGENTS.md`, at the exact head, on a package built from it. Check that the packaged files match `src/` (unzip them from `omni.ja`). Record the commands and results. Record each command's own exit code (`cmd > log 2>&1; echo "exit=$?" >> log`), never through a pipe, and treat anything but 0 as failed, whatever its summary says. Skips, timeouts and unrelated failures are named gaps, not passes. Record the `origin/main` you gated on; if `main` has moved past the branch's base, merge it in first and gate that.
6. **Use the change where it's visible.** Run a copy of the packaged app headless with its own profile and a temporary `skink.goose.dataRoot`, use a real model where the behavior depends on one, do the real interaction, and read the screenshots and the console. For page work, use a real page served from `127.0.0.1`. Save the output in `~/.skink-dev/evidence/SKK-<n>/` and scan it for tokens.
7. **Check what's public.** Read the diff, the commit messages and the PR text you're about to publish for non-public partner material, internal-only detail, tokens and personal data. The repo is public.
8. **Update docs and lessons.** Put new and changed behavior into `README.md` and the area docs. Put Gecko pitfalls into `AGENTS.md`, and process lessons into `docs/agent-workflow.md` or the relevant skill. Say when nothing needs updating.
9. **Package.** If publishing is authorized: commit through normal hooks, follow [early drafts](../../../docs/agent-workflow.md#early-drafts) before pushing any revision to `origin`, and update the same PR in place. Only if none exists, create one with `gh pr create --repo samuelcole/skink-gecko --base main --draft`. Never push to `main` directly.
   - The title has no ticket ID. The body has `Fixes SKK-<n>`.
   - The body covers the problem, the change, the testing (including what wasn't tested), the Firefox files patched and why, and what's left.
   - List every flaw fixed along the way under **Also fixed**.
   - Mention other tickets with a few words of description.
   - No security detail from internal tickets.

   A change that needs a PR in another repo (a skink-agent change behind `agent.txt`) opens that PR first, and the Gecko PR names it as a dependency.

   Without authorization, preserve the branch and ask.
10. **Wait for CI.** skink-gecko has no PR CI; repos that do (skink-agent) must pass on the PR and on every PR it depends on, at their pushed heads. A failure is repaired here, at the fix's scope, and every gate it touches reruns. Don't give READY while CI is pending or red.
11. **Present.** Only after all gates pass and the remote head matches, mark the draft ready with `gh pr ready <number>`. Immediately verify the open, non-draft state and gated SHA again. On a mismatch or uncertainty, withhold READY, restore draft status on the confirmed open PR with `gh pr ready <number> --undo`, report any failure and restart affected gates. If checks fail, keep the draft and report the blocker. For a ready PR, update the ledger with the PR, the head, the gated `main`, each dependency's head and CI result, and the evidence. Attach the PR link to the issue, and move it to **In Review** (state IDs in the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls)). Another session may review and land the PR from the ledger alone, so give the exact command for the issue's own check there, and what it needs. Give a verdict, **READY FOR REVIEW** at the full head SHA or **BLOCKED: <reason>**, and record it in the ledger. After a later push, record the new verdict too: the newest one decides. For a READY PR, say the maintainer can type `/approve` (land it with the next batch) or `/merge` (land it now), then stop.
12. **Watch the PR.** If your harness wakes you when a background command ends, run `scripts/watch-pr.sh <n>` in the background, once per PR. If not, skip this: the maintainer runs pre-close when they're ready. When it ends, act on what it prints:
    - `merged <commit>`: fetch, and check that the commit is on `origin/main`. If this session has no other unfinished work, run [pre-close](../pre-close/SKILL.md); its standing permission covers this. Otherwise say what landed and what's left.
    - `dropped <head SHA>`: read the newest comment on the SKK issue, tell the maintainer what failed, and fix it. It's the same claim, so no new permission is needed. Then finalize again from step 1 and start a new watch.
    - `closed`: tell the maintainer, and leave everything as it is.

Any push after READY, including one the maintainer asks for, comes back through finalize from step 1, at the scope of what it touches, before the PR is ready again.
