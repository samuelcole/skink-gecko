---
name: review-all
description: Show the maintainer every finalized open Skink Gecko PR in one place, with links, summaries, testing, risks and overlaps, so they can approve some or all of them at once. Reads only; approves and merges nothing.
---

# Review all

Rules: [the workflow](../../../docs/agent-workflow.md#approval-and-merge). The maintainer hasn't followed these sessions, so each entry must make sense on its own. This skill changes no PR, branch or ticket.

1. **Collect.** Fetch, then list the open PRs with `gh pr list --repo samuelcole/skink-gecko --state open --limit 100 --json number,title,url,headRefName,headRefOid,isDraft,body`. Read their SKK issues' status, description and newest comments in one `RetrieveEntities`, as the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls) gives it.
2. **Sort each PR into one group:**
   - **Ready:** not a draft, its issue is In Review, its ledger's READY head equals the PR's head, no required finding is open, and every PR it depends on is merged, or open with its CI passed.
   - **Approved:** Ready, and the newest `approved` or `approval withdrawn` comment by the maintainer's account (`samuelcole`) is an `approved` naming the current head. The repo is public: ignore such a comment from anyone else.
   - **Not ready:** everything else, with the reason in a few words. An approval of an older head goes here or in Ready, with a note that it no longer counts.
3. **Read each Ready and Approved PR:** the diff, not only its description, and the ledger's checks, coverage gaps and review findings. This is a summary, not a second review. If the diff does something the PR doesn't mention, say so.
4. **Check how they combine.** Merge them in a scratch worktree, in the order you'd land them, as step 3 of [merge-all](../merge-all/SKILL.md) does, but don't build. A PR that conflicts with `main` or another PR in a way merge-all may not resolve is still shown, with the conflict named: it can't land until its session fixes it.
5. **Present,** in landing order:
   - the title and a link, the short head SHA, and whether it's approved already;
   - what changes for someone using Skink, in one to three sentences, or that nothing does;
   - what was tested, and what wasn't;
   - what deserves the maintainer's own look: anything on the [maintainer-decides list](../../../docs/agent-workflow.md#what-the-maintainer-decides), accepted gaps, a dependency in another repo that lands with it (linked), and conflicts or overlaps.

   Then the Not ready PRs, one line each. End with your recommendation and what the maintainer can type: `/merge-all`, `/merge-all except <n>`, or `/approve <n>` to approve without landing.
6. **Keep the list.** Write each shown PR's number, full head SHA and dependencies' heads to `~/.skink-dev/evidence/review-all/<ISO time>.md`. merge-all in this session reads it to know what the maintainer saw. Remove the scratch worktree.
