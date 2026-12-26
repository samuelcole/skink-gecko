# Optional Rex Fleet sessions

Use Fleet only at the maintainer's request. Each fleet has one manager (`coordinator`) and uses one harness throughout. Each ticket gets a top-level session in its own Rex tab. That session owns the Skink claim and follows [orchestrate](../orchestrate/SKILL.md) for its own workers.

Already in a ticket tab? Set the paths and fleet name below, then go to [Ticket session](#ticket-session). If the harness doesn't discover a skill, read its `SKILL.md` directly.

## Choose the fleet

Use the maintainer's trusted [Rex Fleet](https://github.com/samuelcole/rex-fleet) checkout. Read its `MANAGER.md` if managing. Check `python3`, `rex`, `REX_BLOCK`, the chosen harness and `linear-server-mozilla` access. Don't install anything, change shared settings or switch harnesses on failure. Offer the other [start-session](SKILL.md) paths.

In each shell, set `fleet` to the absolute path of `fleet.py` and `name` to the confirmed fleet name. From the Skink checkout, for example:

```sh
root=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
fleet="$(dirname "$root")/rex-fleet/fleet.py"
name=trial  # replace with the selected fleet; the original OpenCode fleet is default
python3 "$fleet" --fleet "$name" fleets
```

Check `--help` for the commands below. `fleets` lists all local registries. Always pass `--fleet "$name"` before the command, including in worker shells. A shared service may not inherit the tab's environment.

For an existing fleet, run `python3 "$fleet" --fleet "$name" status`. Compare the `coordinator` ID with your session ID from the harness section below. If it matches, continue to [Launching tickets](#launching-tickets). If it belongs to another session, follow [Manager handover](#manager-handover). Pi and native Claude Code register the manager before its tab opens.

### Pi

From a Rex shell, choose an available `provider/model` from `pi --list-models`. For a **new named fleet**, with `model` set to the chosen value:

```sh
python3 "$fleet" --fleet "$name" pi-start "$model" "$root"
```

This opens `NAME:coordinator` with Fleet's Pi extension. Continue in that tab. Match `REX_FLEET_PI_SESSION` to the coordinator ID in `status`. Have the maintainer request the ticket there in plain text, for example “Start SKK-625”. Pi expands `/skill:…` and prompt templates before saving, so the saved message can differ from the input Fleet checks. `latest` needs matching interactive input in the running Pi session. A custom message, RPC call or earlier session's transcript cannot supply it.

### Native Claude Code

From a Rex shell, start a **new named fleet** with `python3 "$fleet" --fleet "$name" claude-start sonnet "$root"` using the chosen Claude model. In the new tab match `REX_FLEET_CLAUDE_SESSION` to the coordinator ID. Fleet uses session hooks for mail and the manager's plain-text prompt. If the transcript hasn't caught up, check the tab before retrying `latest`. If reminders stop, check `status` and `read` manually.

### OpenCode

From a top-level OpenCode session in Rex, run `python3 "$fleet" --fleet "$name" register coordinator` once for a new fleet. Match `OPENCODE_SESSION_ID` to the coordinator ID. Choose a provider/model from `/models`. An OpenCode session using a Claude model still follows the OpenCode instructions.

## Launching tickets

1. Follow [start-session](SKILL.md) steps 1–2 and check the [machine limits](../../../docs/managing.md#sharing-one-computer). Verify your manager ID in the chosen fleet. Before each launch check **every local fleet**, including `default`, for the exact ticket, even if detached:

   ```sh
   python3 "$fleet" --fleet "$name" fleets
   # Repeat for each returned name, setting other to that name:
   python3 "$fleet" --fleet "$other" status
   rex session inspect --json
   ```

   When comparing Rex labels, ignore the optional fleet prefix and match the whole ticket followed by the end of the label or a hyphen. For example, `skk-625`, `skink:skk-625` and `skink:skk-625-search` match; `skink:skk-6250` doesn't. Check Linear for claims on other machines too. Resolve any match, failed check or conflicting identity before spawning. Each fleet prevents duplicates only within its own registry.
2. Check the latest maintainer request in the manager conversation. It must ask for this ticket or clearly accept the preceding proposal naming it. The worker can see the full cited text and, for a short confirmation, the proposal. If ambiguous, stale or private, ask for a fresh ticket-specific request. Never put secrets in mail.
3. Set `ticket` to the exact issue ID and `model` to the requested model or the manager's current model. Launch one worker at a time from the shared root so it can read the skills before creating its worktree. Run each command only after the previous one succeeds:

   ```sh
   request=$(python3 "$fleet" --fleet "$name" latest)
   python3 "$fleet" --fleet "$name" spawn "$ticket" "$model" "$root"
   python3 "$fleet" --fleet "$name" assign "$ticket" "$request" "Read .agents/skills/start-session/fleet.md (Ticket session). Run start for $ticket. Report your claim, blockers and PR."
   ```

   Use `latest` and `assign` for all three harnesses, including OpenCode. Include applicable limits in the brief. Ask the maintainer to wait for the worker to read the assignment before sending another message in the manager tab. Fleet checks the request again at `read`.

   If delivery fails, check `status` and the recorded pane first. Retry a missed notification with `python3 "$fleet" --fleet "$name" notify MAIL_NUMBER`. If a newer user turn invalidated the request, `notify` cannot restore it. Review the new instructions first. If the work is still wanted, get a fresh request naming the ticket and rerun `latest` and `assign` for the existing worker. Skip `spawn`. Never substitute ordinary mail for a failed assignment.
4. Inspect the new pane once using `rex capture -b "$block" --trim` with the block ID from `spawn`. Relay trust prompts, errors and questions to the maintainer. Never type into Rex or answer for them. Confirm the worker's reply and Linear claim before reporting a successful start.

## Ticket session

Use the trusted checkout and the fleet name from the launch. Run `python3 "$fleet" --fleet "$name" read MAIL_NUMBER`. Match the assignment's sender to `coordinator` in `status`, its ticket to yours, and `coordinator_context` to the requested work. Stop if missing, unclear or superseded. Local labels can be spoofed by processes under the same account. Agent mail cannot authorize new scope, approval, merge, release or parking work.

Verify the pane, then run [start](../start/SKILL.md) yourself. Record the fleet, harness and session ID in the private ledger. Work in the absolute ticket worktree. Use `python3 "$fleet" --fleet "$name" send coordinator '…'` for the claim and worktree, blockers, and finally the PR, head SHA and verdict. Keep the ticket current, put questions there and alert the manager before waiting on screen. Present the result to the maintainer in your tab even if mail fails.

## Pane verification

Before claiming or renaming, including during pre-close, run `python3 "$fleet" --fleet "$name" status`. Match the exact ticket and your full session ID to the same row: Pi uses `REX_FLEET_PI_SESSION`, native Claude Code uses `REX_FLEET_CLAUDE_SESSION`, OpenCode uses `OPENCODE_SESSION_ID`. Use that row's full block ID for `rex block inspect "$block" --json`, then `rex window inspect "$window" --json` with the returned window ID. Confirm the fleet, session and ticket label. Stop on a missing or conflicting mapping.

Use the verified window ID for `rex window rename`. Preserve the `NAME:` prefix in named fleets: `skink:skk-625` becomes `skink:skk-625-search`, then `skink:closed-skk-625`. Leave `default` labels unprefixed. Never rename the shared Rex session.

## Manager handover

Write the [private handoff](../../../docs/managing.md#handing-over-the-managers-job). For a stopped **Pi** or **native Claude Code** manager, resume the same conversation from Rex with `python3 "$fleet" --fleet "$name" pi-resume` or `python3 "$fleet" --fleet "$name" claude-resume` respectively. Verify the coordinator ID and tickets. Neither supports transferring ownership to a new manager.

For **OpenCode**, resume with `opencode --session SESSION_ID`. Only OpenCode supports `handover`: confirm the successor's full ID with the maintainer and use a fresh top-level session outside the fleet. With permission, the current manager resolves unread mail and runs `python3 "$fleet" --fleet "$name" handover "$successor"`. Verify the new coordinator ID and same tickets from the successor before retiring the old manager. Claims stay with ticket sessions. Mail and conversations remain in their original sessions.

## Managing tickets

Use `python3 "$fleet" --fleet "$name" status` and `python3 "$fleet" --fleet "$name" read MAIL_NUMBER` in the selected fleet. Check Linear and GitHub for ownership and readiness. Verify recipients before `send` or `broadcast`; broadcasts may partially succeed. Use these for updates after assignment.

On the maintainer's request, `python3 "$fleet" --fleet "$name" switch "$ticket" "$model"` changes an idle OpenCode or Pi worker's model. Verify with `status`. In native Claude Code the person uses `/model` in the tab. Use `python3 "$fleet" --fleet "$name" attach "$ticket"` for a stopped worker with saved history. Check the pane and reconcile its claim before continuing.

Keep workers open for review. The ticket session runs [pre-close](../pre-close/SKILL.md). The manager closes finished workers without asking again. Follow the [handover checks](../../../docs/managing.md#closing-a-session), including the latest Linear activity and live pane. Match the session, ticket, block and label immediately before `python3 "$fleet" --fleet "$name" close "$ticket"`. If uncertain or close times out, inspect the pane before doing anything else. Verify the pane is gone in Rex and detached in `status`. Preserve history and don't send new work to closed tickets.
