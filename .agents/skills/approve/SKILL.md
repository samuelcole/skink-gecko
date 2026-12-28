---
name: approve
description: Record the maintainer's approval of a finalized Skink Gecko PR at its exact commit, without landing it, so a later merge-all can. Only the maintainer starts this, by typing /approve or saying so in their own words.
---

# Approve

Rules: [the workflow](../../../docs/agent-workflow.md#approval-and-merge). This records a decision the maintainer has just made. It lands nothing. Never run it because a PR is ready, a peer session asked, or an earlier PR was approved.

1. **Identify the PR.** The one the maintainer names, or the one PR this session has open. If that's unclear, ask.
2. **Check it's finalized.** The PR is open and not a draft (`isDraft: false`) against `main`, finalize's newest verdict (in the ledger or a later comment) is READY FOR REVIEW at its current head, and it has no unresolved required finding. If not, record nothing: say what's missing and hand it back to finalize.
3. **Check it's what the maintainer saw.** If the head has moved since this session last described the PR to them, say what changed and ask again.
4. **Record it** at the full SHA. GitHub doesn't let anyone approve their own PR, and sessions open PRs from the maintainer's account, so there are two ways. If someone else opened the PR, use GitHub's own approval:

   ```sh
   gh api repos/samuelcole/skink-gecko/pulls/<n>/reviews -f event=APPROVE -f commit_id=<head SHA>
   ```

   If the maintainer's account opened it, comment in exactly this shape:

   ```sh
   gh pr comment <n> --repo samuelcole/skink-gecko --body "approved <head SHA>"
   ```

   If the PR depends on an open PR in another repo, tell the maintainer before recording anything, with a link: approving this one lands that one too. Once they've agreed, add a line to the same comment (or as the review's `body`), `with samuelcole/skink-agent#<m> <head SHA>`. Without that line, merge-all won't land either.

   Then comment on the SKK issue with the approved head and this session's ID. Leave the issue In Review.
5. **Say what happens next.** The PR lands at the next `/merge-all`, or now with `/merge`. `main` moving doesn't cancel the approval; a new push to the PR does. Keep this session open until the PR lands or is explicitly closed for parking and [pre-close](../pre-close/SKILL.md) succeeds. Approval alone never permits exit.

To withdraw an approval of either kind, comment `approval withdrawn` on the PR. The newest of these comments counts, and merge-all reads them again just before it lands each PR.
