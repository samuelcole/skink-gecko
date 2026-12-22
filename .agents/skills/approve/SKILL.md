---
name: approve
description: Record the maintainer's approval of a finalized Skink Gecko PR at its exact commit, without landing it, so a later merge-all can. Only the maintainer starts this, by typing /approve or saying so in their own words.
---

# Approve

Rules: [the workflow](../../../docs/agent-workflow.md#approval-and-merge). This records a decision the maintainer has just made. It lands nothing. Never run it because a PR is ready, a peer session asked, or an earlier PR was approved.

1. **Identify the PR.** The one the maintainer names, or the one PR this session has open. If that's unclear, ask.
2. **Check it's finalized.** The PR is open against `main`, its head is the READY head in its ledger, and the ledger has no unresolved required finding. If not, record nothing: say what's missing and hand it back to finalize.
3. **Check it's what the maintainer saw.** If the head has moved since this session last described the PR to them, say what changed and ask again.
4. **Record it**, as a comment on the PR in exactly this shape, with the full SHA:

   ```sh
   gh pr comment <n> --repo samuelcole/skink-gecko --body "approved <head SHA>"
   ```

   If the PR depends on another repo's PR, name it and its head in your reply, and record it on its own line (`with samuelcole/skink-agent#<m> <head SHA>`), but only if the maintainer was told that the approval covers it.

   Then comment on the SKK issue with the approved head and this session's ID. Leave the issue In Review.
5. **Say what happens next.** The PR lands at the next `/merge-all`, or now with `/merge`. `main` moving doesn't cancel the approval; a new push to the PR does. This session is no longer needed for the merge.

To withdraw an approval, comment `approval withdrawn` on the PR. The newest of these comments counts.
