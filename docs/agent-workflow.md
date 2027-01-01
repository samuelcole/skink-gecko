# Skink Gecko agentic coding workflow

Skink Gecko is Skink's own browser window, built from Firefox's source in the public repo `samuelcole/skink-gecko`. This workflow is for building it. `AGENTS.md` has the build, the PR gates and Gecko's pitfalls, and [testing](testing.md) has the traps in checks; this document has the process around them.

**start → orchestrate → finalize → maintainer-approved merge.** These are procedures, not agents. They work in one terminal or with parallel workers. Finalize stops at a PR, and only the maintainer authorizes a merge, apart from the manager's [standing yes](#the-managers-standing-yes) for docs and tests. **release** ships what has merged, when the maintainer asks for a build. **pre-close** is cleanup at the end of a session, and a merge leads straight to it. Follow the skill's permission rules. Keep the session open until none of its PRs are open and pre-close succeeds, even after approval or reassignment.

A session resolves one ticket, then closes. Record decisions, reasons and next steps as you go, on the ticket, in the PR or in the docs, so that closing costs nothing. If you find new work, file a ticket for a new session. Don't take it on yourself. Fixes that [Leave it better](#leave-it-better-than-you-found-it) allows still belong in your change. This is for sessions that own a ticket. Only the [manager](managing.md) stays open longer, and it writes its decisions onto tickets too.

| Skill | Outcome |
| --- | --- |
| [start](../.agents/skills/start/SKILL.md) | One ready SKK issue, a recorded claim, an isolated worktree, a scope ledger |
| [start-session](../.agents/skills/start-session/SKILL.md) | Start each requested issue in a separate session, optionally managed through [Rex Fleet](../.agents/skills/start-session/fleet.md) |
| [orchestrate](../.agents/skills/orchestrate/SKILL.md) | Thin units built red then green, and integrated on the feature branch |
| [finalize](../.agents/skills/finalize/SKILL.md) | A reviewed, verified change with evidence at its exact head, and a PR waiting for the maintainer |
| [approve](../.agents/skills/approve/SKILL.md) | The maintainer's approval of one PR recorded at its exact commit, for a later merge-all |
| [review-all](../.agents/skills/review-all/SKILL.md) | Every finalized open PR shown to the maintainer in one list |
| [merge](../.agents/skills/merge/SKILL.md) | The approved PR landed on `main`, reconciled, the root checkout brought up to date, and its session closed or the reason given |
| [merge-all](../.agents/skills/merge-all/SKILL.md) | Every approved or just-shown PR tested together once and landed, with any that fail handed back |
| [release](../.agents/skills/release/SKILL.md) | A signed, tested build published with release notes, once the maintainer says so |
| [pre-close](../.agents/skills/pre-close/SKILL.md) | Work preserved, everything left recorded where `/start` finds it, unmerged work merged or explicitly parked by the maintainer, claims released, owned resources stopped |

The rules are stated here once, and the skills point back to them. Worker roles are in [roles](../.agents/roles/README.md), and their harness bindings are in [harness-agents](harness-agents.md). A session that manages the others for the maintainer follows [managing](managing.md). Before choosing words, scope or behavior that people will see, read [what Skink is, and how to decide](product.md).

"The maintainer" means Skink's lead, Sam.

## Portable execution

Rex and Rex Fleet are optional. Use `start` directly for a single ticket. For a manager with one tab per ticket, ask `start-session` to use [Rex Fleet with OpenCode, Pi or native Claude Code](../.agents/skills/start-session/fleet.md). Its agent messages carry no maintainer authority, except a [relayed answer](managing.md#passing-on-the-maintainers-answers), which settles only the question it quotes and never approves a PR or a merge. The current manager may also ask a ticket session to run [pre-close](../.agents/skills/pre-close/SKILL.md).

OpenCode v2 reads [opencode.json](../opencode.json) for the same Linear endpoint as `.mcp.json`. Keep the server name and URL in sync. Sign in to `linear-server-mozilla` through `/mcps` in OpenCode when working on tracked issues.

Use a skill by name if your harness discovers it. Otherwise read its `SKILL.md`. No particular vendor, model, MCP server or hook is required. Without workers, run the same passes one after another and call the review a self-review. Tooling changes how the work is done, never the bar for evidence.

Linear is team **Skink / SKK** in Mozilla's internal workspace (`linear.app/mozillaorg`), reached through the MCP server `linear-server-mozilla` defined in [`.mcp.json`](../.mcp.json). Check that you're in that workspace before reading or writing anything; an empty result from another workspace says nothing about Skink's queue. Read summaries first, and read full issues only for the few you might take. Page through results before claiming you saw a whole queue. If Linear is down, prepare locally and say that no remote claim exists.

### Linear calls

The server's tools take exact field names, and every guess costs a failed call and a retry. Use these as given:

- **Load the tools once.** In Claude Code, load every Linear tool the skill will use in one `ToolSearch` (`select:` with a comma-separated list), not one at a time.
- **Workspace check, once per session:** `GetCurrentUser` with `select: {organization: {select: {name: true, slug: true}}}`. The organization's slug must be `mozillaorg`. It's `slug`, not `urlKey`.
- **Team SKK** is `6149ecb0-d7f7-4921-b089-98729b6b3743`. Don't look it up. If a call with it fails, `ListTeams` with `query: "SKK"` once.
- **Issues by status:** `ListIssues` with `view: {type: "Team", teamId: <SKK>, facet: "all"}` and `filter: {status: {$is: ["Todo", "In Progress"]}}`. Use facet `all`: the `backlog` facet leaves out Todo and returns nothing for it. The field is `status`, never `state`, and it takes `$is` or `$not` with a name or a list of names, never `$eq` or `{name: …}`.
- **Projects:** `ListProjects` with `view: {type: "Team", teamId: <SKK>}`, `limit: 50`, and `select: {id: true, name: true, status: true}`. A project's field is `status`, not `state`.
- **Paging.** Each list result has `totalCount`. If you've seen fewer items than that, call again with `skip` set to the number seen so far before drawing conclusions from the list, such as that a project is stalled.
- **Several issues at once:** one `RetrieveEntities` with every identifier in `entities` (`{type: "Issue", id: "SKK-<n>"}`), selecting only what you need, such as `relations: true` and `comments: {select: {createdAt: true, body: {limit: 3}}}`. That gives every comment, cut to its first three lines. Comments come **oldest first**, so `comments: {limit: 3}` returns the three oldest, not the newest: read the newest from the end of the list. A claim is a one-line comment, so three lines is enough. If the comment list shows `hasMore`, read again with `offset` at `totalCount` minus three.
- **Moving an issue:** `UpdateIssue` with `state: {id: …}`, from SKK's states: Backlog `ebc0f813-6a69-4a54-90ad-c8ef93e02597`, Todo `761b314f-b1e5-4aa2-89a8-8a2c16e2cf20`, In Progress `91bd213a-0701-4508-9cf1-e0f6077ad636`, In Review `63ad9176-acd8-4b38-b7e7-f046302086d1`, Done `52085f44-b46f-4921-af08-f4c4a93a81d9`. Don't look them up. One `UpdateIssue` can set the state, the description and links together, and takes the issue's UUID (`id` from any read), not `SKK-<n>`.
- **Commenting:** `PostComment` with `target: {type: "Issue", id: <issue UUID>}` and `body`.
- **A project's status:** `UpdateProject` with `project: {id: …}` and `status: {id: …}`: Planned `120075ff-a478-4c9e-bc9a-6baf45a66d49`, In Progress `6cc50430-b9ee-41d6-8d01-f14cb3f165f6`, Completed `645b5208-2213-4dc5-bd35-f32444cc8253`, Canceled `070928f3-da1c-498d-8897-89bac6e92ad1`.

## Repositories and branches

| Remote | Repo | Use |
| --- | --- | --- |
| `origin` | `samuelcole/skink-gecko` (public) | Where branches and PRs live |

- `main` is the integration branch every PR targets. Nobody pushes to it directly.
- Feature branches are `sam/skk-<n>-<slug>`, the name Linear suggests, based on `origin/main`.
- Worktrees go in `../skink-gecko-wt/skk-<n>-<slug>`. A worktree holds no Firefox tree: `scripts/build.sh` builds in a shared build slot (`scripts/slot.sh`, described in `AGENTS.md`).
- Pass `--repo samuelcole/skink-gecko` to every `gh pr` and `gh issue` command.
- The repo holds only Skink's changes. Firefox's own files change only through `patches/skink.patch`, which stays as small as it can, so moving to a new Firefox release stays cheap. Moving to one is a normal SKK issue that changes `firefox.txt` and the patch.
- Pinned builds: `agent.txt` names the skink-agent commit and `goose.txt` the goose commit the React renderer is built from. A change to either project itself is made in its own repo, by that repo's rules; this repo only moves the pin.

## Early drafts

At the first coherent, safe commit on the ticket branch, the owning session immediately pushes and opens a draft to `main` with `gh pr create --repo samuelcole/skink-gecko --base main --draft`. Don't wait for checks or review. First check the diff, commits and PR text against [public repo rules](#public-repo-internal-tracker). Respect no-push instructions and all publication, deployment and human gates. Open required companion PRs first and name them as dependencies. If blocked, preserve the local commit and record the blocker instead.

Use the normal title and `Fixes SKK-<n>` rules. Say what's done and which checks are pending or failed. Link the URL and head to the active claim in the private ledger; keep the issue In Progress and the session open. Look up the branch's existing PR before creating one. Update the same PR as work continues. Before pushing a revision to a ready PR, return it to draft with `gh pr ready <number> --undo`, verify draft state and invalidate stale readiness in the ledger. If uncertain, stop before pushing. A draft is not READY or approval. Finalize still gates review readiness at the exact head.

## Ownership

The states mean exactly this:

| State | Meaning |
| --- | --- |
| **Todo** | Nobody holds it, and it's next in its project: ready to start, and offered first. Merge puts a project's next issue here. |
| **Backlog** | Nobody holds it, and it isn't next. Backlog also records blocked or deferred work, with what's still in the way. |
| **In Progress** | A live session is working on it right now. |
| **In Review** | A PR is up and waiting for the maintainer, or approved and waiting for merge-all. The coordinator still owns it; the session running merge-all may land it. |
| **Done** | The required outcome is merged to `main`, with evidence. |

A **claim** is a Linear comment in this exact shape. Post it just before work begins, after reading the issue's status again:

```text
claim <harness>/<session-id> <ISO-8601 time> <absolute worktree> <branch>
```

`<session-id>` is the most specific live ID the harness gives one agent. In Rex that's the session plus the pane, `rex:<REX_SESSION uuid>/<REX_BLOCK uuid>`, because every pane in a Rex session shares the session ID.

The newest claim comment is the owner. If someone else owns it, stop and ask. A claim with no commit or comment for 24 hours is abandoned: post a new claim noting the takeover, and continue from the preserved branch. Under 24 hours, ask the maintainer.

An In Review issue with a live coordinator can't be resumed by another session. A Backlog issue with a ready PR can: resume that branch and PR, never rebuild them. At every pause, handoff or end, set your issue to the state that's true.

Reconcile only this session's claims, unless the maintainer asks for a cleanup of the whole board.

## Work streams and filing issues

Each Linear **project** is one stream of work: a goal, the issues that reach it, and an end. Its state says where the stream stands, so a stream is followed or ended on purpose, never dropped by accident:

| Project state | Meaning |
| --- | --- |
| **Planned** | Filed, nothing started. |
| **In Progress** | Work is open. A project in progress with nothing in Todo or In Progress is stalled, and `/start` shows it. |
| **Completed** | Its goal is delivered. Merge sets this when the project's last issue lands. |
| **Canceled** | Dropped. Only the maintainer cancels a project, with a reason in its description. |

Two standing projects never complete: **Upkeep** (flakes, small bugs, docs pitfalls, workflow fixes), which stays In Progress, and **Offer upstream** (Upstream issues), which stays Planned until the maintainer starts offering them. Neither counts as stalled.

**Filing an issue.** Any session may file known work. Starting it takes the maintainer's request, or the [manager's choice](managing.md#following-a-workstream). Before filing, search for an existing issue. Then:

- **Put it in a project.** Pick the stream it moves forward. If none fits, create a project in **Planned** with a one-line goal and a "done when", and name it in your report so the maintainer can rename, merge or cancel it. A one-off goes in Upkeep.
- **Set its state.** Backlog, unless it's the obvious next step of its project and ready to start (nothing blocking, no question for the maintainer): then Todo.
- **Write it for a person first.** Lead with what's wrong or wanted, in plain words, then **Done when** and **Not included**. Agent detail (files, line numbers, evidence paths) goes in a collapsed **Agent notes** section at the end.
- **Labels:** Bug, Feature or Improvement; **Needs human** only for a named human act; **Upstream** for a change Firefox, goose or skink-agent itself should take.
- **Relations:** mark what blocks it, and relate it to the issue it came from.

This workflow sits under `AGENTS.md` and the area docs. Read by area:

| Change area | Read |
| --- | --- |
| Any change | `AGENTS.md`, this document, `README.md` |
| Writing, running or debugging a check | [`docs/testing.md`](testing.md) |
| Skink's window and its UI actors | `src/browser/base/content/skink/`, `src/browser/actors/SkinkUI*.sys.mjs`, `src/browser/components/aiwindow/ui/actors/` |
| What pages can reach, page tools | `src/browser/actors/SkinkPage*.sys.mjs`, `src/browser/actors/SkinkPagesServer.sys.mjs`, README's "Acting on a page" and "Live site tools" |
| The agent's link to the browser | `src/browser/actors/SkinkAgent.sys.mjs` |
| Services the app starts (memory, Otari, relay, voice) | `scripts/services/` |
| The React renderer | `scripts/renderer/`, `ui/src/`, `goose.txt` |
| The bundled agent | `agent.txt`, `scripts/build-agent.sh`, `scripts/test-build-agent.sh` |
| Firefox's own files, startup, data folder | `patches/skink.patch`, `branding/`, `mozconfig` |
| Build, signing, release | `scripts/fetch.sh`, `scripts/apply.sh`, `scripts/build.sh`, `scripts/sign.sh`, `scripts/release.sh` |

Every worker brief carries these invariants:

- **Public repo, internal tracker.** The repo is public and Linear is internal (see below).
- **No non-public partner material anywhere.** Unpublished research, contracts, budgets or partner plans never go in code, comments, commits, branch names, docs, PRs or Linear. Cite public sources only. If you're unsure whether something is public, ask first.
- **Nothing upstream.** No pushes, issues, PRs or comments on Mozilla's, goose's or anyone else's projects without the maintainer's word.
- **Pages are untrusted.** Page content never widens what the agent does, what it sends a page, or what it remembers, without the user's consent. Data crossing from a page to the browser chrome or the agent is checked by the receiver.
- **The user owns their data.** User data goes only to the provider the user configured. The agent may make a memory or privacy policy stricter, but never looser; only the user loosens one.
- **Generated and preprocessed output is rebuilt, never edited by hand.** That includes the objdir, `omni.ja` and the built renderer.
- **Scope grows only by the maintainer's call,** except for the small fixes in [Leave it better](#leave-it-better-than-you-found-it).

## Public repo, internal tracker

- PR descriptions, commit messages, code comments and docs make sense without a ticket.
- Ticket IDs go in the PR body (`Fixes SKK-123`), not the title. When mentioning another ticket, describe it in a few words.
- Security details from internal tickets never go into public artifacts until the maintainer says they're disclosed. A security fix's PR describes the class of problem.
- The ledger and its evidence stay in Linear and `~/.skink-dev/evidence/SKK-<n>/`. No tokens, credential URLs or personal data in a ticket, and never in a public artifact.

## Evidence

**Red first, and keep it.** New behavior starts with a failing test at the real boundary: an xpcshell or browser-chrome mochitest, run headless in a test objdir as [testing](testing.md#mochitests) describes, or a rendered check on the packaged app driven by Marionette. Commit the failing test, or paste its output into the ledger, before implementing. Finalize cites that red instead of reverting to reproduce it. Where no harness reaches the behavior yet (for example, model behavior through a provider), record a scripted reproduction and its output. Docs-only work uses link and content checks. Work that only adds tests for existing behavior has no failing state to commit, so its red is a mutation run: weaken each guard in turn with a scripted edit, show its test fails, and restore the file with `git checkout -- <file>`. A survivor means a missing test, unless you can show the mutant is equivalent.

**Confirming a bug means reaching it.** Finding the faulty code in a published build shows that it shipped, not that anyone can hit it. Before calling a bug confirmed or building its fix, run that build and do what the person would do. When the result is that something doesn't happen, add a control where it does, so a check that never got that far can't pass for an answer. One fix was built, reviewed and nearly merged for a button that the published app never shows.

**Review at the depth the change earns.** How far the change reaches sets the tier:

- *quick*: low-risk docs and config.
- *standard*: ordinary behavior, with one independent finder.
- *deep*: changes across several areas, or any protected boundary.
- *max*: broad, high-risk work.

These areas are deep at minimum, whatever the diff size: what pages can reach (page actors, page tools, page text sent to a model), permissions and tool approval, the agent's link to the browser, memory, and secrets. The standard finder's first angle is **correctness**; copy, docs, test coverage and effects in other files come second. Self-review is called self-review.

Each PR, or set of companion PRs, gets a fresh reviewer session, because a long-lived one resends its old reviews with every new one. It stays for that PR's rechecks, then runs pre-close and closes when the PR merges, closes or is dropped, even though it owns no PR.

**Coverage is reviewed, not assumed.** Map each required outcome and each changed behavior to a test at the right boundary. Add missing edge, failure and regression cases. Material gaps block readiness unless the maintainer accepts the risk.

**Final gates** are the ones in `AGENTS.md`: `scripts/check.sh "<packaged app>"` exits 0, the issue's rendered check fails before the change and passes after, and one independent review at the tier above. Add the mochitests the change touches. Before trusting a build, unzip the packaged files you changed from `omni.ja` and compare them with `src/`.

- A skip or a timeout is not a pass.
- No CI runs on skink-gecko PRs; local evidence is the gate. A companion PR in a repo with CI (skink-agent) must also pass its CI before finalize gives READY, though a local run can [stand in for the Mac job](#agent-prs).

**Rendered checks** follow `AGENTS.md`: a copy of the packaged app in a temporary folder, headless, with its own `--profile`, `--no-remote` and `skink.goose.dataRoot` set to a temporary folder. Use a real model where the behavior depends on one, do the real interaction, serve test pages from `127.0.0.1`, and read the screenshots, the browser console and the agent's data root.

**Size.** Estimate the unit before coding. At the first full review, record `git diff --shortstat <base>...HEAD` over the paths you own. If those changes grow past twice the estimate, or 1.5 times that first-review figure, pause and audit: check acceptance, group causes, then keep, defer or discard. Neither baseline moves.

**Durable knowledge.** Finalize updates `README.md` and the area docs for changed behavior, and records verified lessons in `AGENTS.md` (Gecko pitfalls), [testing](testing.md) (traps in checks), this document (process) or the relevant skill, or says none is needed. Chat, PR comments, Linear ledgers and comments, and a harness's own memory are not the record of a lesson: only checked-in docs reach every agent, harness and machine.

## Shared local resources

Worktrees isolate source, not the machine. These are shared, so take turns with them and record their use in the ledger:

- **Skink's real data.** `~/Library/Application Support/Skink/` (the agent's data, chats and models) and `~/Library/Application Support/Skink Gecko/` (browser profiles), with secrets in the keychain. Never delete or reset them. Checks set `skink.goose.dataRoot` to a temporary folder, which also keeps keychain access off.
- **The maintainer's installed app and its shared Skink service.** Never test on it or its profile, never stop it, and never overwrite a binary it runs from.
- **Builds.** Builds share two Firefox trees, the build slots in `~/Code/skink-gecko-builds/slot-<N>`. `scripts/build.sh` and `scripts/slot.sh run` take a free slot and hold its lock while they run, so at most two builds run at once, and later ones wait in the order they asked. Tests on a packaged app and signing don't take a slot: `scripts/slot.sh tool` runs up to eight at once in a source tree they share. A slot's first build is full (about 25 minutes and 22 GB with the Firefox clone); later ones are incremental. Commands in a slot run at low priority with a stripped environment, and `scripts/build.sh` caps its jobs at 6. Give a direct `./mach build` its own `-j6`, and outside a slot run it as `nice -n 15 env CARGO_BUILD_JOBS=6 ./mach build -j6`. Check `df -h ~` and keep 15 GiB free. An older worktree with its own `./firefox` should drop it once its work is merged.
- **Ports.** Marionette and test servers take a free port each. Check with `lsof -nP -iTCP:<port> -sTCP:LISTEN` before binding. Stop only the processes you started.
- **Local models.** Don't download or delete models in the real data folder. A real-model test run takes a place in `scripts/slot.sh`'s model queue before it loads a model, up to three at once (`SKINK_MODEL_COUNT`), and frees it once the app and agent have both stopped (`scripts/model_place.py`'s `take()`, wired into `e2e.py`, `test_native.py` and `test_ui_next.py`), so sessions no longer need to look for each other's checks first. Start a real-model run in the background: an agent's own command timeout counts time spent waiting for a place. A waiting run keeps its tool slot, so don't queue more than a few at a time: eight real-model runs at once would leave no slot for tests that don't need the model.
- **Building the bundled agent.** `scripts/build-agent.sh` (llama.cpp via cmake) takes a place in its own queue, `scripts/slot.sh agent`, up to two compiles at once (`SKINK_AGENT_COUNT`): compiling is CPU-bound, unlike the model queue's GPU-bound work, so it doesn't share a place count with it. A skink-agent checkout can queue a compile the same way, from a Skink Gecko checkout: `<gecko checkout>/scripts/slot.sh agent -- cmake --build …`.

## Known pitfalls

Gecko's own pitfalls are in `AGENTS.md`, and testing traps in [testing](testing.md). These are about the process, and each has cost a real session time or produced a wrong result.

- **Never use `git stash`** to compare against the base or to capture red evidence. The stash stack is shared by every worktree, so `stash pop` in one can pop another's. Use a detached worktree (`git worktree add --detach <dir> <base>`) or `git show <base>:<path>`. Read-only roles must not run `stash`, `reset`, `checkout` or anything else that changes git state.
- **Judge a check by its own exit code, not by its summary or a wrapper's.** A command line's exit code is its last command's, and a pipe reports the last command's code too, so `mach test … | grep passed` hides a failure. Send the output to a file and record the code right after (`cmd > log 2>&1; echo "exit=$?" >> log`), then read the file. Anything but 0 is a failure, whatever the summary says.
- **A test step that exits with an error and no test results is a broken command, not a flake.** Read its log before calling it flaky or rerunning it.
- **zsh doesn't split variables on spaces.** Pass separate arguments, or use arrays, when scripting commands with several flags.
- **A process check must be able to stop a worktree removal.** `pgrep -fl <path>; git worktree remove <path>` runs the removal whatever pgrep finds. Make the check a gate: `pgrep -fl <path> && { echo "running in <path>"; exit 1; }`, then the removal. Never `--force` past it.
- **The root checkout's skills can be older than `origin/main`.** A session loads skills and this document from the checkout it starts in. Before trusting a setup step that fails, compare with `git show origin/main:<path>`: the fix may already be there.
- **A mutant counts as caught only against a passing baseline.** Run the exact test command unmutated first and record that it passes, and record which test failed for each mutant.
- **Commit before a mutant run.** Each mutant ends with `git checkout -- <file>`, which restores the last commit, not the file as you left it. Check `git status` is clean before the first mutant.
- **macOS `sed` has no `\b`.** `sed -i '' 's/\bname\b/new/g'` matches nothing and exits 0. Use `perl -pi -e`, then grep for the old name.
- **Agent presets aren't always available right away.** A running session picks up new or changed `skink-*` presets on its own schedule, and loses them on a branch without them. A restart loads them. If you can't wait, run a built-in agent at the preset's model with the role brief, and record the deviation.
- **Write test data from what the running app reports, not from another source's names.** Log the real values (labels, titles, paths, tool names) from the packaged app before writing a fixture for them.
- **Read a model check's actual prompts before trusting its results.** A prompt built from a missing value reads `undefined`, and the model's "wrong" answer may be the right one.

## Design check

Before a substantial change, trace one operation in the plan. Who owns the state and decides policy? Which side calls which, through what interface? Each task is isolated: its stop, waiting, permission, chosen AI and cleanup belong to it, and anything tasks share needs a stated reason. Compare the simplest alternative, including reusing or removing a path, and name a test that would catch a boundary violation. A small edit that moves a decision across a boundary counts; a local correction needs no extra write-up.

Explore with rough, reversible changes. Say what you're trying to learn and when you'll discard or consolidate the experiment. Before readiness, remove temporary paths and check the surviving design again.

For model work, plan held-out variants and have the reviewer inspect misses as well as passes. Even in prototypes, hold changes that infer intent or repair answers with magic words, semantic regexes or branches tailored to a task or evaluation. Parsing a documented format is fine. Keep the original failures, report unassisted model results separately from system results and disclose retries and fallbacks. Never weaken tests or scoring to turn a miss into a pass.

Use the same path for every publisher's declared capabilities and explicitly learned behavior. Block demo-site exceptions, tool-name fingerprints, host-specific prompt hints and privileged defaults. Before claiming generality, repeat the check with renamed tools and on an unrelated site.

Before readiness, the independent reviewer follows the operation in the resulting system, across unchanged callers and companion changes too. Check the plan against the code and tests. Could one path now bypass a decision or keep a stale copy? Would removing a layer leave the same guarantees? What can now be deleted? Moving code into more files proves nothing about who owns it.

Hold even a green change for a material design regression. In the existing finding, show where the change causes harm, the simplest remedy you see and what test or inspection would clear the hold. For example, if two panes now decide when a grant expires, show how they can disagree; have both ask the existing owner and verify revocation in both. Taste, line counts and a preference for another abstraction aren't grounds to block. Recheck the remedy and affected paths only. Take a disputed tradeoff to the maintainer rather than reopening the design each round.

## Leave it better than you found it

A flaw you notice while working is yours to fix in this change: bugs, stale docs, dead code, misleading names, missing tests. So are design flaws: something the whole app owns that belongs to one task, two ways of doing the same thing, or a special case a simpler rule would remove. Filing it as a new ticket costs a later session the context you already have.

Fold the fix in when all of these hold:

- it isn't on the [maintainer-decides list](#what-the-maintainer-decides);
- you can verify it to the same bar as the rest of the change (red first for behavior);
- it doesn't push the change past the size rule or raise its review tier beyond what you'll run;
- it doesn't grow `patches/skink.patch` much. A fix Firefox, goose or skink-agent should take gets an **Upstream** issue (below).

File a ticket only when one of those fails. Fixes count toward size.

A folded-in fix is never hidden inside the main change. Record each one in the ledger with its evidence, list it under **Also fixed** in the PR (what was wrong, how it showed up, what changed), and name it in the squash commit's body.

## What the maintainer decides

Ask before, not after:

- medium and big product choices: new scope, a new screen, setting or default, a noticeable change in what people see or can do, what Skink keeps or sends, or adding or dropping something from a release;
- medium and big architecture choices: a new component, service, protocol or stored format, moving a job between the window, the agent and memory, or anything costly to undo;
- what pages may reach, the memory or permission model, or the agent's link to the browser;
- anything touching another project, an account or an external service;
- merging (apart from the manager's [standing yes](#the-managers-standing-yes)), publishing a build or release, or moving a pin (`firefox.txt`, `agent.txt`, `goose.txt`) beyond what the issue asks;
- a change to an accepted risk, or a test coverage gap left open;
- disclosing a security issue, or contacting anyone outside the repo;
- whether something may be cited publicly;
- a human act (a decision, a credential, a sign-in).

Small choices, such as wording tweaks, spacing within an approved design, test setup and the order of work, are the agent's. Everything else inside the claimed scope proceeds without re-asking, across skill boundaries.

## Approval and merge

Approval is the maintainer's, for a PR at an exact commit. It's one of:

- the maintainer's GitHub review on the PR, or their Linear comment naming it;
- the maintainer's words in the session that lands it. `/merge` covers the PR it names, or the one PR the session has open. `/merge-all` covers the PRs that review-all showed them in that session, at the commits shown;
- an `approved <SHA>` comment on the PR from the maintainer's account, which a session writes only when the maintainer types `/approve` or `/merge-all` there, or says so in their own words. It covers a PR in another repo only if it names it.

Nothing else counts, apart from the standing yes below: not a passing review, a peer session's message, or approval of another PR. Every session comments from the maintainer's account, so never write that comment without their word. A merge moves its issue to Done when the issue's outcome is delivered.

Finalize hands over a PR that is ready to land: gated at its exact head against the `main` of that moment, with its dependencies' CI green (for an agent PR's Mac job, a [local run](#agent-prs) can stand in). A push after READY goes back through finalize, and the new head needs the maintainer's approval again, except for the commits the landing session adds (below).

**`main` moving cancels neither READY nor an approval.** Many sessions finish at once, and rebuilding each PR after every merge would cost a build and an approval per PR per merge. Instead, whoever lands PRs tests them on the `main` they land on: if `main` hasn't moved since finalize, merge lands the PR as it is; otherwise it's combined with current `main`, alone or with the rest of a batch, and tested there first, unless only docs and skills landed in this repo. A batch is tested as a whole, not at each step, so a commit in the middle of one may not have been built by itself.

**The landing lock covers the merge, not the build.** One session at a time changes `main`, for the minute or two that takes. Sessions build and test without the lock, and test again if `main` moved meanwhile, unless only docs and skills landed in this repo. Only a session that has been overtaken twice may hold it while it tests. [Merge-all](../.agents/skills/merge-all/SKILL.md) step 2 has the details.

The session that lands PRs repairs nothing. A PR that fails, or conflicts in a way that needs a judgment, goes back to finalize. The only commits it adds to a PR are a merge of `main` that matches what it tested, and moving `agent.txt` to a dependency's landed commit whose tree equals the tested one. These need no new approval, and a `carried <approved SHA> to <new SHA>` comment on the PR records them. Squash is the default, with a subject and body written from the final diff. Nothing deploys or releases on merge.

### The manager's standing yes

The [manager](managing.md) may merge a PR that changes only Rex Fleet, docs or tests without asking each time. Every check and review the rules call for must pass first, a Rex Fleet change needs a way to undo it ready beforehand, and the manager tells the maintainer right after. It covers no other session. Changes to the agents' own rules always wait for the maintainer's yes, even though they're docs: `AGENTS.md`, the skills and worker roles, this workflow and the manager guide. The maintainer also still approves every change to the app, agent or memory code, every pin move (`firefox.txt`, `agent.txt`, `goose.txt`, `memory.txt`), and every release. If the maintainer has asked to read a PR first, it waits for them.

### Agent PRs

- **GitHub's Mac run.** A full run of the same Mac job on the maintainer's Mac, at the exact commit and with its logs saved, can stand in for GitHub's before a merge. Where a skill asks for an agent PR's CI to be green, this counts for the Mac job only. Linux and Windows still run on GitHub. GitHub's Mac run still happens after the merge: fix or undo what it catches, and don't release until it passes.
- **Agent changes that affect the browser** get the relevant checks in the packaged app before they merge.

## Human-only work

The **Upstream** label marks anything Skink wants changed in another project (Firefox, goose, skink-agent), whether or not Skink carries a patch meanwhile. When work shows another project should change, open an SKK issue with this label rather than leaving a note in a PR: say what Skink wants, what Skink does meanwhile, and the outcome that closes it. Offering anything upstream is the maintainer's call.

Keep fixing and offering apart. An issue whose fix reaches Skink's users goes to Done, even when another project should change too. Offering the change is its own Upstream issue, filed at merge time and linked to the original. Don't reopen a delivered issue, or hold it open, to keep it on the Upstream list.

The **Needs human** label means a named human act is required: a decision, a permission, a credential, a sign-in. It doesn't mean "difficult" or "idle". Agents skip labeled issues and any work blocked on them.

## Ledger

Keep one current ledger in the SKK description, linked from the PR, so a fresh session needs nothing else. Evidence files (sanitized logs, screenshots, receipts) live in `~/.skink-dev/evidence/SKK-<n>/`. The PR carries what a public reader needs; the ledger carries the rest.

```text
SKK / coordinator / claim (harness, session, time, worktree, branch) / base SHA:
required outcomes and exclusions:
maintainer's decisions / open questions / blockers:
units: files, dependencies, owner, disposition:
red: test and where its failing run is recorded:
checks: command / exit code / base→head / artifact path:
app: packaged build / profile and data root / interactions / console and screenshots / limits:
coverage: outcome → test / gaps:
review: tier and why / independent or self / findings and dispositions:
docs updated / lessons recorded / none needed:
Firefox files patched, and why:
PR / state (In Review, Backlog) / approval source:
ready: READY head / gated origin/main / each dependency PR's head and CI result:
shared resources used: ports, PIDs, data roots, Firefox trees:
remaining work / next action / owner:
project: the next issue moved to Todo, or the project completed, or canceled by the maintainer (date, why):
```
