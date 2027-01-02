---
name: start
model: sonnet
description: Resolve and claim one ready Skink Gecko task before building. Check Linear scope, human gates, dependencies, existing PRs and competing claims; isolate a worktree and write the scope ledger. Use for an SKK number, a plain-English build request, or choosing the next task.
---

# Start

If this ticket was dispatched through Rex Fleet, follow the [ticket session instructions](../start-session/fleet.md#ticket-session) for sender checks and progress reports. The manager's assignment picks the ticket, so don't wait for the maintainer to confirm it. All intake, claim and worktree steps below still apply. Other sessions skip Fleet.

Rules: [the workflow](../../../docs/agent-workflow.md). One ticket for each session: if this one has already resolved a ticket, say so and offer a [new session](../start-session/SKILL.md). This skill prepares a task's scope, a worktree and a ledger, and records a claim in Linear. Then it invokes **orchestrate**.

1. **Resolve the request.** Skink's tracker is team `SKK` in Mozilla's Linear workspace (`linear.app/mozillaorg`), through the `linear-server-mozilla` MCP server.
   - Make every Linear call exactly as the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls) gives it: field names, the team ID and the view are there, and a guessed one fails and costs a retry.
   - Check the workspace once per session (`GetCurrentUser`), not once per task: it must be Mozilla, and team `SKK` must be reachable. Never use another Linear connection for Skink work, even if one is available. If `SKK` can't be reached, say so and prepare locally with no remote claim.
   - With an SKK number, read the issue, its comments and its relations, starting from the last session's handover if there is one. For a plain-English request, search and explain the match.
   - With no task, after the workspace check, make these three reads before offering anything, and no others:
     1. One `ListIssues` for **Todo and In Progress** together (facet `all`, `status: {$is: ["Todo", "In Progress"]}`), selecting `identifier`, `title`, `status`, `priority`, `labels` (names) and `project` (name). Never use the `backlog` facet for this: it leaves out Todo, and an empty Todo list from it is wrong.
     2. One `ListProjects` for the team, selecting `name` and `status`.
     3. One `RetrieveEntities` for up to three candidates together (below).

     Summaries only. SKK also holds work for other Skink repos, so mark which issues are Gecko work. Offer them grouped by project, at most two lines per issue, with a recommendation (below), and wait. Read the chosen issue in full, with all its comments and relations, only after the maintainer picks, in one `RetrieveEntities`.
   - If Todo is empty, or the maintainer asks for the backlog, hand Backlog to one read-only scout (Claude Code: `skink-scout`). Codex has no scout preset: there, make the same two calls yourself and report the same fields. Brief the scout to read Linear only, with one `ListIssues` (facet `all`, `status: {$is: "Backlog"}`) and one batched `RetrieveEntities` for the candidates, as the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls) gives them, and to return at most eight candidates. For each, it reports the project, labels, blockers and their states, the newest claim comment, and what the issue blocks. Rank them yourself against step 2 and the recommendation order below, offer a short list with one recommended, and wait.
   - From the same two lists, name the projects **In Progress** and the In Progress issues. A project with neither a Todo nor an In Progress issue is stalled (Upkeep and Offer upstream excepted): name it, with what would restart it.
   - **Recommend one.** After the lists, pick up to three likely candidates from the summaries and read only their relations and newest three comments, in one `RetrieveEntities` call for all of them, plus one more for any candidate whose comment list shows `hasMore` (comments come oldest first; the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls) says how to read the newest). Then recommend one issue, naming its project and the repo it changes, in one or two sentences on why. Prefer, in order:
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
   - A Backlog issue with a ready PR is resumed, not rebuilt. If merge-all dropped it, its newest comment says what failed: start there.
   - An issue that's In Review, or In Progress with a live coordinator, isn't yours.
   - Work that's already delivered gets evidence and reconciliation, not a rebuild.
4. **Claim.** If the issue has no project, put it in one first, as the filing rules say, and set that project to **In Progress** (`UpdateProject`). Make each call below as the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls) gives it. Read the status and the newest claim comment again (comments come oldest first); the full read after the maintainer's pick counts if nothing else happened in between. Then post the claim in the [workflow's format](../../../docs/agent-workflow.md#ownership) (`PostComment`) and move the issue to In Progress (`UpdateIssue`). Write the ledger in step 6 with one more `UpdateIssue`. In Rex, the session ID names the pane too: `rex:<REX_SESSION uuid>/<REX_BLOCK uuid>`. If someone else owns it, stop. A claim over 24 hours old with no commit or comment is abandoned; take it over with a note.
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
   - Name the current tab after the task where the harness allows. For a Fleet ticket, use [pane verification](../start-session/fleet.md#pane-verification) before renaming and preserve any `NAME:` fleet prefix. For other Rex tabs: `rex window rename "$(rex block inspect "$REX_BLOCK" | awk '/^window:/{print $2}')" skk-<n>-<slug>`. Never rename the Rex session; every tab shares it.
6. **Write the ledger** in the SKK description, using the workflow's [template](../../../docs/agent-workflow.md#ledger): outcomes, exclusions, base SHA, worktree, acceptance source, expected files and size, and open decisions. Anything on the [maintainer-decides list](../../../docs/agent-workflow.md#what-the-maintainer-decides) goes to the maintainer before coding. Keep the human-readable issue text at the top, and put the ledger in a collapsed `+++ Ledger` section at the end.
7. **Hand off** by invoking the **orchestrate** skill, which sizes the work. Don't carry on building inside this skill. Intake alone finishes nothing, unless the request was explicitly intake-only.

If you pause or abandon the work, save the ledger and return the claim to Backlog.
