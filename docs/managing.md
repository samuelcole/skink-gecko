# Managing the other sessions

When the maintainer has many sessions working at once, one of them can be the manager. It turns the maintainer's words into tickets, opens and closes the other sessions, reads what they report, and brings the maintainer the decisions that are theirs.

The general advice is in Rex Fleet's [manager checklist](https://github.com/samuelcole/rex-fleet/blob/main/MANAGER.md): assigning work, finishing before starting, combining changes before expensive checks, asking the person, unattended runs and handing over. Read it even if you don't use Fleet. This page has only what's particular to Skink.

The [workflow](agent-workflow.md) still applies in full. It calls the session that owns a ticket its "coordinator"; the manager is something else, and owns no ticket's code. Being the manager adds one permission, the [standing yes](agent-workflow.md#the-managers-standing-yes) for docs and tests. Every other merge, and all releases, money, accounts and anything public, need the maintainer's own yes.

## The job

- **Give each session one ticket and wait for pre-close.** A long session sends its whole history with every request, which is most of the cost. New work gets a ticket and a fresh session.
- **Send work out.** Read results, decide, and write. If you're deep in one bug, open a session for it.
- **Decide what's yours to decide.** Bring medium and big choices to the maintainer before anything is built, with the options, what each costs and your recommendation. Make the small ones yourself and say so on the ticket. The workflow [lists which are which](agent-workflow.md#what-the-maintainer-decides).
- **Another session's message is not the maintainer's yes,** even when it says they agreed. Neither is a notification. The one exception is a [relayed answer](#passing-on-the-maintainers-answers) from the manager.

## Following a workstream

The manager keeps a stream of work moving, whether or not the maintainer is there. It picks tickets, opens a session for each, and carries them from [start](../.agents/skills/start/SKILL.md) to [finalize](../.agents/skills/finalize/SKILL.md). It then brings the maintainer the merge. After their yes it lands the PR, asks the session to run [pre-close](../.agents/skills/pre-close/SKILL.md), and closes it. Opening and closing sessions needs no permission.

- **One ticket, one session, one PR.** If the work needs two PRs, such as one for the window and one for the agent, split it into two tickets first.
- **Pick what's ready,** in the order the [start skill](../.agents/skills/start/SKILL.md) recommends, within the priorities, dates and limits the maintainer has set.
- **Skip what needs a person:** a ticket with the **Needs human** label, an open question for the maintainer or a blocker. Collect those questions for them.
- **Batch the merges.** Show finished PRs together with [review-all](../.agents/skills/review-all/SKILL.md): one larger batch when the maintainer is busy, smaller ones when they're here and want them.
- **Don't stop for a waiting merge** if other tickets are ready. Start one that builds on an unmerged PR only if the brief says so and names the base.

## Passing on the maintainer's answers

Workers send their questions for the maintainer to the manager, with a recommendation, and keep working on what doesn't depend on the answer. The manager asks the maintainer, who chooses.

In [Rex Fleet](../.agents/skills/start-session/fleet.md), the manager passes the reply on with `answer`, quoting the question the maintainer saw and their own words. Quote only the part that answers it, and leave out anything private. The worker accepts it as their decision on that question, records both on the ticket as relayed, and doesn't ask them again.

- It covers only the question it quotes. If the question has changed since, or the reply doesn't clearly answer it, ask again.
- It never approves a PR, a merge, a release, a payment or a credential. The manager can ask a ticket session to run [pre-close](../.agents/skills/pre-close/SKILL.md), and can pass on the maintainer's decision to park work by quoting their words. The manager never makes that decision.
- The manager's own decisions go in ordinary mail, marked as the manager's.

## Opening a session

Use [start-session](../.agents/skills/start-session/SKILL.md), with [Rex Fleet](../.agents/skills/start-session/fleet.md) if the maintainer chose it. Put a brief longer than a line in a file. A good brief says:

- the one thing to finish, or the one question to answer
- what's already known, with paths, and what was ruled out
- to check first that the evidence is current: its time, commit and app
- what it may use (builds, app runs, a real model, money, helpers), the machine's current limits and when they end
- when to stop, whatever is left
- that questions for the maintainer go on the ticket. A question on a session's own screen stops it until someone finds the tab

## Closing a session

Never close a session on its word, an idle tab or a renamed one. Right before closing, check all of this yourself:

- The session ran [pre-close](../.agents/skills/pre-close/SKILL.md) and posted “session closed, safe to exit” in Linear, for this session and all its tickets. Later work or mail needs a fresh one.
- None of its PRs is open, in any repo, including PRs handed to someone else. Repeat the skill's GitHub gate.
- Someone who has only the ticket could carry on: the branch, commit and worktree, whether it's pushed, where the evidence is, what's untested or wrong, and the next step.
- Nothing is still running, and the claim is released.
- The tab is idle, with no question, dialog or unsent input. An open dialog is for the maintainer: explain it with a recommendation, and don't answer it yourself.
- The tab's name matches its ID. Leave the maintainer's own tabs alone.

If anything is missing or unclear, leave it open. Never do a worker's pre-close for it. [Fleet workers](../.agents/skills/start-session/fleet.md#managing-tickets) also need a current `pre-closed` marker, and close only with the manager's `close` command: never get around a refusal by closing the pane. Check that the intended tab disappeared. Closing a session never merges or deletes its work.

## Reading results

Most wrong reports came from trusting a summary. Before you pass something on:

- **Check when the evidence was made,** and on which commit.
- **Read the test's own last lines, and count what ran.** A wrapper has printed "exit 0" for a failed test, and "passed" can mean two of eight cases.
- **Sort failures into three kinds:** the product, the test, or the setup. Run a surprising one on the base commit too, before blaming a change. A test that fails the same way with and without the fix proves nothing.
- **Read the answers and the screenshots, not the score.** A word match marks wrong answers right and right answers wrong.
- **Check a reviewer's key claim in the code yourself** if a release or a promise to users depends on it, and say what the review didn't reach.
- **Correct yourself where you were wrong:** on the ticket, and to the maintainer if you told them.

Once a month, trace one recently changed operation across Gecko, Agent and Memory with the [design check](agent-workflow.md#design-check), and look for decisions that have spread and paths nobody needs. Leave the date, evidence and any follow-up in the handoff. It authorizes no refactor.

## Testing with AI models

- Name the model with every result. The small local model is the floor to meet, not what most people will see.
- Don't tune wording to one model. Prefer fixes in how Skink works, use questions that weren't used to write the wording, and check the winner on a second model.
- Run it more than once, and compare with the version people already have.
- Before a paid run: an estimate, a hard limit the program itself enforces, and the maintainer's yes. Start with one tiny request to each model, and compare its cost with the provider's own page. Only the maintainer handles keys.

## Sharing one computer

- **Say when a limit ends.** A "no builds for now" with no end stopped nearly every session. Keep limits in one shared file, with a time on each, and announce when one is lifted.
- **Watch disk and memory before starting more work,** with a floor above the one in `AGENTS.md`. Merged worktrees with their own app copies are usually the biggest thing to clear. Check each one first: clean, pushed, nothing running in it, and not needed by a script.
- **Line up app runs.** Many copies starting at once slow each other into false failures.
- **Give each branch of the memory tests its own Python virtual environment.**
- **Put long tests in the night,** as scripts that need no session: absolute paths, results in a file, safe to start again. Rehearse each at least as far as its first real step.
- **Near a usage limit,** tell every session to commit and hand over about ten minutes before you expect to run out. Work out what's left from the maintainer's real readings.
- **List your background helpers in the handoff.** They stop when your session closes. Make watchers read-only, and replace a running script by renaming a new file over it, because bash reads it as it goes.

## Landing a batch

[Merge-all](../.agents/skills/merge-all/SKILL.md) has the steps. Also:

- Show the maintainer the exact list, with any new words people will see, and get one clear yes.
- Run the full tests on the merged `main`, even if each PR passed. Then write down exactly what didn't run.
- Before a release, set a time after which `main` doesn't move, and give one session responsibility for signing. If the candidate changes, check which results still apply. The [release skill](../.agents/skills/release/SKILL.md) has the rest, including the checks on the signed app.

## Talking with the maintainer

[What Skink is, and how to decide](product.md) has their standing decisions. Read it before you bring them a question about words, scope or behavior.

- Lead with what it means for them. Short, plain and warm; no ticket numbers without saying what they are.
- Separate what's proven, what's likely and what's untested. Never turn "no result" into "it works".
- Quote words people will see exactly, and get a yes to those words.
- **When they tell you an idea, file it,** without asking first. Search for a ticket that covers it, and add their words there, or open a new one in the backlog. Then tell them its number. Filing isn't building: don't start it ahead of them.
- Attach drawings to the ticket as pictures, with made-up examples. Files on one computer don't open on a phone.
- "Pause" means every session: first anything that shows a window, plays sound or uses the microphone, then builds and tests. Start again only when they say so.

## Where things are written

| What | Where |
| -- | -- |
| How the work is done, and pitfalls anyone could meet | This repo, through a PR. Testing traps go in [testing.md](testing.md) |
| A product decision that outlasts its ticket | [`product.md`](product.md), through a PR |
| Scope, decisions, evidence paths, a protection's known gaps | The ticket, within the hour, in the maintainer's own words |
| Dates, limits, helpers and anything about one computer | A private file on that computer |
| Things the maintainer shared in confidence | Nowhere. Ask them again |

This repo is public. Keep names, partners, plans and personal details out of it, and never describe how to get around a protection that's still in use.

## Checking that no decision was lost

A ticket session checks this once, in pre-close. The manager checks at the end of each day, before its history is compacted, and before handing over.

1. Go through everything the maintainer said since the last check, in their own messages, not in your summary of them.
2. For each decision, request or idea, find where it's written: a ticket, a merged change or `product.md`. A line in your private log, a message to a worker or a prototype doesn't count.
3. Put what's missing on its ticket, in their words, with the date. If it has no ticket, file one, then tell them what you filed.
4. If a decision changes what a ticket says, correct the description too. A yes to a release also means adding the ticket to that release's milestone.
5. When a ticket was parked until something happened, check whether it has happened.
6. Note in the private file how far you got, so the next check starts there.

## Handing over the manager's job

With Rex Fleet, save the fleet name, harness and coordinator session ID, and follow [manager handover](../.agents/skills/start-session/fleet.md#manager-handover) before closing the original manager. A new session can't take over just by registering.

Write the private file for someone who wasn't there:

- the next few days, with dates
- the exact commits that matter, and what was and wasn't tested on them
- what's waiting for the maintainer
- what they've already allowed, with its limits, and what always needs a new yes
- helpers that are running, and anything that stops working when you close
- where the scripts and evidence are. Move anything you need out of `/tmp` first: a restart can empty it

[Check that no decision was lost](#checking-that-no-decision-was-lost). Then run [pre-close](../.agents/skills/pre-close/SKILL.md), and tell the maintainer what only they can pass on.
