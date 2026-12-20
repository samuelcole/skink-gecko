---
name: start
model: sonnet
description: Resolve and claim one ready Skink Gecko task before building. Check Linear scope, human gates, dependencies, existing PRs and competing claims; isolate a worktree and write the scope ledger. Use for an SKK number, a plain-English build request, or choosing the next task.
---

# Start

Rules: [the workflow](../../../docs/agent-workflow.md). This skill prepares a task's scope, a worktree and a ledger, and records a claim in Linear. Then it invokes **orchestrate**.

1. **Resolve the request.** Skink's tracker is team `SKK` in Mozilla's Linear workspace (`linear.app/mozillaorg`), through the `linear-server-mozilla` MCP server.
   - Check the workspace once per session (`whoami`), not once per task: it must be Mozilla, and team `SKK` must be reachable. Never use another Linear connection for Skink work, even if one is available. If `SKK` can't be reached, say so and prepare locally with no remote claim.
   - With an SKK number, read the issue, its comments and its relations. For a plain-English request, search and explain the match.
   - With no task, list **Todo** yourself: one `list_issues` call (team `SKK`, state Todo), summaries only, plus the reads the recommendation below allows. SKK also holds work for other Skink repos, so mark which issues are Gecko work. Offer them grouped by project, at most two lines per issue, with a recommendation (below), and wait. Read the chosen issue in full, with all its comments and relations, only after the maintainer picks.
   - If Todo is empty, or the maintainer asks for the backlog, hand Backlog to one read-only scout (Claude Code: `skink-scout`). Brief it to read Linear only and return at most eight candidates. For each, it reports the project, labels, blockers and their states, the newest claim comment, and what the issue blocks. Rank them yourself against step 2 and the recommendation order below, offer a short list with one recommended, and wait.
   - With the Todo list, also list projects **In Progress** and In Progress issues. A project with neither a Todo nor an In Progress issue is stalled (Upkeep and Offer upstream excepted): name it, with what would restart it.
   - **Recommend one.** After the lists, pick up to three likely candidates from the summaries and read only their relations and newest few comments. Then recommend one issue, naming its project and the repo it changes, in one or two sentences on why. Prefer, in order:
     1. It's ready: no **Needs human** label, no live claim, no open blocker.
     2. It continues a stream: a comment on it says it's the next step after a merged issue (merge leaves one when it moves an issue to Todo).
     3. It unblocks the most: what it blocks, and whether a stalled project restarts with it.
     4. Its priority.

     Work in any Skink repo is eligible: a session started here may also work in skink-agent, goose or skink-memory. If a decision only the maintainer can make is recorded as open on it, say so. If no Todo issue qualifies, say so and offer the Backlog path above. A recommendation is not permission: file nothing and claim nothing until the maintainer picks.
   - Create an issue only for work the maintainer has authorized. A suggestion is not permission. File it as the workflow's [filing rules](../../../docs/agent-workflow.md#work-streams-and-filing-issues) say.
   - In Codex, once one issue is selected and confirmed in Linear, name the current thread `SKK-<n> — <short issue title>` with the Codex app tool `set_thread_title`, using `CODEX_THREAD_ID`, and verify it with `read_thread` (`includeTurns: false`). If the app tools or thread ID are unavailable, continue without guessing a thread.
2. **Check readiness.** A Todo issue was judged ready when it was put there. Check only that it has no **Needs human** label; step 4 rereads the claim. A Backlog issue, or one named by number, needs the full check: prerequisites delivered (Canceled or Duplicate blockers don't count), no live claim, and no **Needs human** label or unanswered human question. Say what would make blocked work ready.
3. **Check reality.** Fetch, then run these in one shell call:

   ```sh
   gh pr list --repo samuelcole/skink-gecko --search 'SKK-<n> in:body' --state all
   git branch -a --list '*skk-<n>-*' '*skk-<n>'
   git worktree list | grep -iE 'skk-<n>([^0-9]|$)'
   git log origin/main --oneline -E -i --grep 'SKK-<n>([^0-9]|$)'
   ```

   Searches match prefixes (SKK-1 finds SKK-12), so a hit counts only when its number is exactly `<n>`. Also read any PR links attached to the issue. Read further only on a hit.
   - A Backlog issue with a ready PR is resumed, not rebuilt.
   - An issue that's In Review, or In Progress with a live coordinator, isn't yours.
   - Work that's already delivered gets evidence and reconciliation, not a rebuild.
4. **Claim.** If the issue has no project, put it in one first, as the filing rules say, and set that project to **In Progress**. Read the status and the newest claim comment again. Then post the claim in the [workflow's format](../../../docs/agent-workflow.md#ownership) and move the issue to In Progress. In Rex, the session ID names the pane too: `rex:<REX_SESSION uuid>/<REX_BLOCK uuid>`. If someone else owns it, stop. A claim over 24 hours old with no commit or comment is abandoned; take it over with a note.
5. **Isolate.** Never switch the shared root checkout.
   - Fetch, then create the branch and worktree in one step. `--no-track` keeps the branch from tracking the base, so the first `git push -u origin` sets the right upstream:

     ```sh
     git fetch origin
     git worktree add --no-track -b sam/skk-<n>-<slug> ../skink-gecko-wt/skk-<n>-<slug> origin/main
     cd ../skink-gecko-wt/skk-<n>-<slug>
     ```

   - A worktree has no Firefox tree of its own and shouldn't get one. Check `df -h ~` (keep 15 GiB free), run `scripts/fetch-goose.sh`, then `scripts/build.sh`, which builds in a shared build slot as `AGENTS.md` says. Record the slot it used in the ledger. If the work needs tests, plan the test objdir in the slot now.
   - Work in another Skink repo gets a worktree in that repo the same way, at `~/Code/<repo>-wt/skk-<n>-<slug>` on the same branch name, off its `origin/main`. Run step 3's searches against that repo too, and follow its own build and test rules. Its PR lands before the Gecko PR that depends on it.
   - Don't silence a failing step, and don't skip parts of it to get past a failure. If it still fails, stop and record the error in the ledger.
   - To compare against the base, add a detached worktree at the base SHA. Never use `git stash`.
   - Record in the ledger the ports, the temporary profiles and the `skink.goose.dataRoot` folders you'll use.
   - Use absolute paths in every brief.
   - Name the current tab after the task where the harness allows. In Rex a tab is a window: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" skk-<n>-<slug>`. Never rename the Rex session; every tab shares it.
6. **Write the ledger** in the SKK description, using the workflow's [template](../../../docs/agent-workflow.md#ledger): outcomes, exclusions, base SHA, worktree, acceptance source, expected files and size, and open decisions. Anything on the [maintainer-decides list](../../../docs/agent-workflow.md#what-the-maintainer-decides) goes to the maintainer before coding. Keep the human-readable issue text at the top, and put the ledger in a collapsed `+++ Ledger` section at the end.
7. **Hand off** by invoking the **orchestrate** skill, which sizes the work. Don't carry on building inside this skill. Intake alone finishes nothing, unless the request was explicitly intake-only.

If you pause or abandon the work, save the ledger and return the claim to Backlog.
