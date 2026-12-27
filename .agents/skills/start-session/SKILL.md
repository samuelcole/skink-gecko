---
name: start-session
description: Start SKK issues in separate sessions, when the maintainer asks or as the manager of a workstream, or manage existing Rex Fleet ticket sessions. For work in this session use start.
---

# Start a session

The new session does everything in [start](../start/SKILL.md), claim included, so claim nothing here and make no worktree. The maintainer's request opens a session. So does the [manager](../../../docs/managing.md#following-a-workstream), who may start ready tickets without asking each time. In any other session, recommending a ticket opens nothing.

Use [Rex Fleet](fleet.md) only when the maintainer asks for it or has chosen it for this manager session. In Fleet mode, go straight to [managing tickets](fleet.md#managing-tickets) for existing sessions. For new tickets, do steps 1–2 below first.

Without Rex, open nothing. Give the maintainer the command for a fresh terminal in the root checkout, e.g. `claude "/start SKK-<n>"` for Claude Code. In any other harness, ask it to run [start](../start/SKILL.md) for the ticket. One terminal can handle one issue at a time.

1. **Pick the issues.** Use the SKK numbers the maintainer gave, or the ones they just agreed to. With neither, the manager picks the next ready tickets, as [following a workstream](../../../docs/managing.md#following-a-workstream) says. Any other session recommends as start's step 1 does, and waits.
2. **Look before opening.** Read all of them in one `RetrieveEntities`, as the workflow's [Linear calls](../../../docs/agent-workflow.md#linear-calls) gives it: title, status, blockers and the newest claim. Comments come oldest first, so if `hasMore` is true, read the last ones too. Don't open one that's Done or In Review, or whose newest claim is under 24 hours old and not released: say which, and who holds it. An older claim with no commit or comment since is abandoned, and start takes it over. If one is blocked, or has the **Needs human** label, say so and ask; a manager working unattended leaves it and takes the next one. Check `df -h ~`: each session's worktree takes about 3 GB, and 15 GiB must stay free. If they won't all fit, open the most important and say what's left.
3. **Open one tab each,** one after another. In Fleet mode follow [launching tickets](fleet.md#launching-tickets) instead of steps 3–5. For Claude Code in Rex:

   ```sh
   .agents/skills/start-session/open-tab.sh SKK-<n> <slug> ["<note>"]
   ```

   The slug is two to four lowercase words from the title, joined by hyphens. Add a note only for something the ticket doesn't say, such as another session working on the same files: one line, no secrets. The tab opens in the background, so the maintainer's own tab keeps focus. The script fails if the ticket already has a tab here, or if Claude didn't start. Don't open a second tab after a failure: look at the first one.
4. **Check they started.** After about 20 seconds, `rex block capture -b <block>` for each, with the block ID the script printed. It should show start at work. A question on screen is for the maintainer: pass it on, and don't answer it for them.
5. **Report** each tab's name and what it's building, in plain words, and any question it's likely to ask them. Don't wait for the sessions or manage them: each one reports to the maintainer itself.
