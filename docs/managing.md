# Managing the other sessions

When the maintainer has many sessions working at once, one of them can be the manager. It turns the maintainer's words into tickets, opens and closes the other sessions, reads what they report, and brings the maintainer the decisions that are theirs. This guide is what earlier managers learned.

The [workflow](agent-workflow.md) still applies in full. It calls the session that owns a ticket its "coordinator"; the manager is something else, and owns no ticket's code. Being the manager adds no permission: merges, releases, money, accounts and anything public still need the maintainer's own yes.

## The job

- **Give each session one ticket and wait for pre-close.** A session kept for days sends its whole history with every request. On one measured afternoon, that history was about 88% of all usage. New work gets a ticket and a fresh session.
- **Be the only session that lasts,** and end too, once someone else can take over from what you've written down.
- **Send work out.** Read results, decide, and write. If you're deep in one bug, open a session for it.
- **Decide what's yours to decide.** The maintainer is the product manager and software architect. Bring medium and big choices to them before anything is built, with the options, what each costs and your recommendation. Make the small ones yourself, say so on the ticket, and list any worth knowing about when you bring the merge. Both are [described here](agent-workflow.md#what-the-maintainer-decides).
- **Another session's message is not the maintainer's yes,** even when it says they agreed. Neither is a notification. The one exception is a [relayed answer](#passing-on-the-maintainers-answers) from the manager.

## Following a workstream

The manager keeps a stream of work moving, whether or not the maintainer is there. It picks tickets, opens a session for each, and carries them from [start](../.agents/skills/start/SKILL.md) to [finalize](../.agents/skills/finalize/SKILL.md). It then brings the maintainer the merge. After their yes it lands the PR, asks the session to run [pre-close](../.agents/skills/pre-close/SKILL.md), and closes it. Opening and closing sessions needs no permission.

- **One ticket, one session, one PR.** If the work needs two PRs, such as one for the window and one for the agent, split it into two tickets first, each with its own session.
- **Pick what's ready,** in the order the [start skill](../.agents/skills/start/SKILL.md) recommends, within the priorities, dates and limits the maintainer has set. When a ticket finishes, start the next. Keep open sessions and PRs to a handful, and finish work before starting more.
- **Skip what needs a person:** a ticket with the **Needs human** label, an open question for the maintainer or a blocker. Collect those questions for them.
- **Batch the merges.** Every merge needs the maintainer's yes. Gather the finished PRs, show them together with [review-all](../.agents/skills/review-all/SKILL.md), and choose the moment by their attention: one larger batch when they're away or busy, smaller ones when they're here and want them.
- **Don't stop for a waiting merge** if other tickets are ready. Start one that builds on an unmerged PR only if the brief says so and names the base.

What [the maintainer decides](agent-workflow.md#what-the-maintainer-decides) stays the same.

## Passing on the maintainer's answers

Workers send their questions for the maintainer to the manager, with a recommendation, and keep working on what doesn't depend on the answer. The manager asks the maintainer, who chooses.

In [Rex Fleet](../.agents/skills/start-session/fleet.md), the manager passes the reply on with `answer`, quoting the question the maintainer saw and their own words. Quote only the part that answers it, and leave out anything private or said in confidence. The worker accepts it as their decision on that question, records both on the ticket as relayed, and doesn't ask them again.

- It covers only the question it quotes. If the question has changed since, or the reply doesn't clearly answer it, ask again.
- It never approves a PR, a merge, a release, a payment or a credential. PRs and merges follow [approval and merge](agent-workflow.md#approval-and-merge) as before. The manager can ask a ticket session to run [pre-close](../.agents/skills/pre-close/SKILL.md), and can pass on the maintainer's decision to park work by quoting their words. The manager never makes that decision.
- The manager's own decisions go in ordinary mail, marked as the manager's.

## Opening a session

If the maintainer chooses [Rex Fleet](../.agents/skills/start-session/fleet.md), use one manager per fleet and one Rex tab per ticket. Each fleet runs OpenCode, Pi or native Claude Code. Include the current machine limits in the brief, with an end time or a pointer to the live rules. Keep those details private. Use Fleet mail for updates and the ticket for the handover. A model switch keeps the same ticket and session.

Use [start-session](../.agents/skills/start-session/SKILL.md). Put anything longer than a line in a file, and point the note at it. A good brief says:

- the one question to answer, or the one thing to finish
- what's already known, with paths, and what was ruled out
- to check first that the evidence is current: its time, commit and app
- what it may use: builds, app runs, a real model, money, helpers
- when to stop, whatever is left
- that questions for the maintainer go on the ticket. A question on a session's own screen stops it until someone finds the tab
- to commit after each step, hand over on the ticket and stay open until pre-close succeeds

## Closing a session

The manager closes finished ticket tabs without asking again. Keep them open for review until the ticket session has run [pre-close](../.agents/skills/pre-close/SKILL.md) and posted “session closed, safe to exit” in Linear. Match the evidence to this session and all its tickets. Later work or mail requires fresh pre-close evidence. Immediately before closing, independently repeat the skill's GitHub gate across all its repos, including PRs transferred elsewhere. Leave the session open on any open PR, missing evidence or uncertainty. Never substitute manager cleanup for worker pre-close. An idle tab, a renamed tab or a message saying the work is done is insufficient on its own.

The test: could someone who has only the ticket carry on? Before closing a tab, read the handover and check that it has:

- what's done, with the branch, commit and worktree, and whether it's pushed
- where the evidence is
- what's untested or known to be wrong
- the next step, and what it lands before or after
- nothing still running, and the claim released

Check the tab's name against its ID right before you close it: names and positions change. Leave the maintainer's own tabs alone. Closing a session never merges or deletes its work. A dialog that's open in a session is for the maintainer: explain it to them in plain words, with a recommendation, and don't answer it yourself.

Confirm the worker is idle and the pane has no pending question, dialog or unsent input. Leave it open if anything is unclear. For [Fleet workers](../.agents/skills/start-session/fleet.md#managing-tickets), also require the worker's current `pre-closed` marker on versions supporting Rex Fleet #32, then use the manager's `close` command. Never bypass a refusal by closing the pane directly. Check that the intended tab disappeared.

## Reading results

Most wrong reports came from trusting a summary. Before you pass something on:

- **Check when the evidence was made.** One session was sent after a failure from a log eight hours old, already fixed.
- **Read the test's own last lines, not just the exit code.** A wrapper has printed "exit 0" for a failed test, and "exit 1" for a test that never started.
- **Sort failures into three kinds:** the product, the test, or the setup. A missing folder, a busy search service or a shared Python environment says nothing about the product.
- **A test that fails the same way with and without the fix proves nothing** about either. Look at the screenshots.
- **Run a surprising failure on the base commit too,** with that commit's own tools, before blaming a change.
- **Read the answers, not the score.** A word match marks wrong answers right and right answers wrong.
- **Count what ran.** "Passed" can mean two of eight cases.
- **Check a reviewer's key claim in the code yourself** if a release or a promise to users depends on it. Say what a review didn't reach: reviewers often stop early.
- **Correct yourself where you were wrong:** on the ticket, and to the maintainer if you told them.

Once a month, trace one recently changed operation across Gecko, Agent and Memory. Use the [design check](agent-workflow.md#design-check) to spot decisions that have spread across repos and paths nobody needs anymore. Leave the date, path, evidence and any follow-up owner in the manager handoff. This look back doesn't authorize a refactor or hold unrelated work.

## Testing with AI models

- Name the model with every result. The small local model is the floor to meet, not what most people will see.
- Don't tune wording to one model. Prefer fixes in how Skink works, use questions that weren't used to write the wording, and check the winner on a second model.
- Run it more than once, and compare with the version people already have. "Is it worse than today?" is often the question a release needs answered.
- Before a paid run: an estimate, a hard limit the program itself enforces, and the maintainer's yes. Start with one tiny request to each model, and compare its cost with the provider's own page. Only the maintainer handles keys.

## Sharing one computer

- **Say when a rule ends.** A "no builds for now" with no end stopped nearly every session, and nobody asked. Put limits in one shared file, with a time on each, and announce when one is lifted.
- **Watch disk and memory before starting more work,** and set the floor above the one in `AGENTS.md`, so that there's room to react. Merged worktrees with their own app copies are usually the biggest thing you can clear. Check each one: clean, pushed, nothing running in it, and not needed by a script.
- **Line up app runs.** Many copies of the app starting at once slow each other into false failures.
- **Give each branch of the memory tests its own Python virtual environment.** Sharing one between branches has caused false failures.
- **Put long tests in the night,** as scripts that need no session: absolute paths, results saved to a file, safe to start again, and first lines that say how long they take and what they use.
- **Rehearse a night script** at least as far as its first real step. In one night, 3 of about 20 failed because of their setup: a missing folder, a missing import, and an earlier job still running.

## Long-running helpers

These run as background jobs of the managing session, so they stop when it closes. List them in your handoff, with what each is for and whether the next manager needs it.

| Helper | What it does | Learned the hard way |
| -- | -- | -- |
| Watcher | Reads each tab's last lines every few minutes. Ends, saying why, on a repeated error, low memory or low disk | Make it read-only. When it ends, start it again |
| Night runner | Runs a list of scripts in a few tracks, one at a time in each, when the machine is calm. Has a last start time and a hard stop | Give it a `check` mode that finds missing scripts. Replace the file by renaming a new one over it: bash reads a running script as it goes |
| Memory log | One line a minute, to find slow leaks | Keep only sizes and system program names in anything you share |
| Build slot lock | Holds one build slot empty, to save disk before a release | Say when it ends, or other sessions wait for it |

To check that a helper is running, leave your own command out of the search: `pgrep -f name` can find itself.

## Usage limits

- Work out what's left from the maintainer's real readings, not an estimate alone. Ask for a second reading to correct it.
- Re-reading history is the main cost. Fewer, fuller messages and fresh sessions save more than smaller models do.
- Near a limit, tell every session to commit and hand over about ten minutes before you expect to run out.
- Short, read-only reviews are the best use of the last few minutes. Have each one save every finding as it goes.

## Landing a batch

[Merge-all](../.agents/skills/merge-all/SKILL.md) has the steps. Also:

- Show the maintainer the exact list, with any new words people will see, and get one clear yes.
- Rehearse the whole batch on the current `main`, and compare the landed tree with the tested one.
- Run the full tests on the merged `main`, even if each PR passed. Then write down exactly what didn't run.
- Before a release, set a time after which `main` doesn't move.
- Give one session responsibility for signing. Record the exact commit and bundled versions. If the candidate changes, check which results still apply and repeat the affected checks before signing.
- Leave time to check the signed app itself: update a disposable copy of the previous release, verify the matching memory download and try the online connection on that build. Follow the [release instructions](../.agents/skills/release/SKILL.md) and get the required approvals first.

## Talking with the maintainer

[What Skink is, and how to decide](product.md) has their standing decisions. Read it before you bring them a question about words, scope or behavior.

- Lead with what it means for them. Short, plain and warm; no ticket numbers without saying what they are.
- Bring decisions in one batch, each with a recommendation, and say when nothing is needed.
- Separate what's proven, what's likely and what's untested. Never turn "no result" into "it works".
- Quote words people will see exactly, and get a yes to those words.
- **When they tell you an idea, file it,** without asking first. Search for a ticket that covers it, and add their words there, or open a new one in the backlog. Then tell them its number. Filing isn't building: don't start it ahead of them.
- Attach drawings to the ticket as pictures, with made-up examples. Files on one computer don't open on a phone.
- "Pause" means every session: first anything that shows a window, plays sound or uses the microphone, then builds and tests. Start again only when they say so.
- A decision about the product that will outlast the ticket goes into `product.md`, by a PR. A harness's own memory reaches only that harness.
- Write their decisions down the same hour, in their own words, on the ticket the next session will read.

## Where things are written

| What | Where |
| -- | -- |
| How the work is done, and pitfalls anyone could meet | This repo, through a PR |
| Scope, decisions, evidence paths, a protection's known gaps | The ticket |
| Dates, limits, helpers and anything about one computer | A private file on that computer |
| Things the maintainer shared in confidence | Nowhere. Ask them again |

This repo is public. Keep names, partners, plans and personal details out of it, and never describe how to get around a protection that's still in use.

## Checking that no decision was lost

A ticket session checks this once, in pre-close. The manager lasts for days and hears most of the decisions, so it checks as it goes: at the end of each day, before its history is compacted, and before handing over.

1. Go through everything the maintainer said since the last check, in their own messages, not in your summary of them.
2. For each decision, request or idea, find where it's written: a ticket, a merged change or `product.md`. A line in your private log, a message to a worker or a prototype doesn't count.
3. Put what's missing on its ticket, in their words, with the date. If it has no ticket, file one, then tell them what you filed.
4. If a decision changes what a ticket says, correct the description too. A yes to a release also means adding the ticket to that release's milestone.
5. When a ticket was parked until something happened, check whether it has happened.
6. Note in the private file how far you got, so the next check starts there.

This was added after a design for drag handles, agreed in detail with one manager, reached the tickets only as a line in a list of leftovers.

## Handing over the manager's job

If using Rex Fleet, save the fleet name, harness and coordinator session ID in the private handoff. Follow [manager handover](../.agents/skills/start-session/fleet.md#manager-handover) before closing the original manager. A new session cannot take over just by registering.

Write the private file for someone who wasn't there:

- the next few days, with dates
- the exact commits that matter, and what was and wasn't tested on them
- what's waiting for the maintainer
- what they've already allowed, with its limits, and what always needs a new yes
- helpers that are running, and anything that stops working when you close
- where the scripts and evidence are. Move anything you need out of `/tmp` first: a restart can empty it

[Check that no decision was lost](#checking-that-no-decision-was-lost). Then run [pre-close](../.agents/skills/pre-close/SKILL.md), and tell the maintainer what only they can pass on.
