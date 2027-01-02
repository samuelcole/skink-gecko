# Agent instructions

Skink Gecko is Skink's own browser window, built from Firefox's source. Work here follows [`docs/agent-workflow.md`](docs/agent-workflow.md): claims, the ledger, evidence, review depth, and what the maintainer decides. This file adds what's specific to this repo.

The workflow's skills (`start`, `start-session`, `orchestrate`, `finalize`, `approve`, `review-all`, `merge`, `merge-all`, `release`, `pre-close`) are in `.agents/skills/`, and its `skink-*` worker presets are in `.claude/agents/` and `.codex/agents/`, with their roles in [`.agents/roles/`](.agents/roles/README.md). `.mcp.json` defines `linear-server-mozilla`, the Linear connection for SKK work.

## How the new UI looks

[`DESIGN.md`](DESIGN.md) is the visual design for the new UI (`ui/next/` and `src/browser/base/content/skink/next/`): colors, type, layout, motion and each part of the window, in light and dark. Read it before changing anything people see there. The mockups it describes are in `mockups/window/` and open in any browser.

## Every change goes through a PR

- Work on a `sam/skk-<n>-<slug>` branch off `main`, and open a PR to `main` with `gh pr create --repo samuelcole/skink-gecko --base main`. Never push to `main`.
- Only the maintainer approves a merge, with `/approve`, `/merge` or `/merge-all`. The one exception is the manager's [standing yes](docs/agent-workflow.md#the-managers-standing-yes) for docs and tests. A merge moves its issue to Done when its outcome is delivered.
- The repo is public and the tracker is internal. PR titles carry no ticket ID; the body says `Fixes SKK-<n>`. No partner material, internal strategy, tokens or personal data in code, commits or PRs.

## Commit attribution

Every commit an AI agent writes, or substantially helps write, ends with a `Co-Authored-By` trailer. It names the model that did the work, with its version, and the harness that ran it. Workers that commit under a coordinator's brief do this too.

```text
Co-Authored-By: <model and version> (<harness>) <model vendor's address>
```

For example:

```text
Co-Authored-By: Claude Opus 5.6 (Claude Code) <noreply@anthropic.com>
Co-Authored-By: gpt-6.3-astra (Pi) <codex@openai.com>
Co-Authored-By: Gemini 4 Neon (Pi) <176961590+gemini-code-assist[bot]@users.noreply.github.com>
```

- Name the model that actually ran, not the one you asked for.
- Use the model vendor's address, not the harness's: `noreply@anthropic.com` for Anthropic, `codex@openai.com` for OpenAI, `176961590+gemini-code-assist[bot]@users.noreply.github.com` for Google. For another vendor, use the address of its official GitHub account if it has one.
- If your harness adds its own trailer, replace it with one in this format. Don't add a second.
- A squash merge replaces the branch's commit messages, so its message carries one trailer for each model and harness that wrote them.
- Leave older commits as they are.

## Build

The [README](README.md#build-it) explains the build, its queues and the Linux and Windows packages. The rules:

- **Worktrees share two Firefox trees** (build slots). Run `scripts/fetch-goose.sh` once, then `scripts/build.sh`, which leaves the app in `dist/`. Don't run `scripts/fetch.sh` in a worktree: a tree of its own takes 22 GB more. Check `df -h ~` first and keep 15 GiB free. A slot's first build takes about 25 minutes; later ones are incremental.
- **To iterate, run `scripts/build.sh --faster`.** It usually needs no slot, and takes one by itself when it does. Releases always use a full build.
- **Never edit a slot's tree or the tools tree.** Each sync resets a slot to the worktree and discards edits made there.
- **Pick the right queue.** `scripts/slot.sh run -- …` is only for commands that need a build (`./mach build`, mochitests). `scripts/slot.sh tool -- …` is for everything that only needs Firefox's tools (`./mach python` for a rendered check, signing). `scripts/slot.sh agent -- …` is for compiling skink-agent, also from a skink-agent checkout. Model tests take their own place. `scripts/slot.sh status` shows who is waiting.
- **Start real-model runs in the background.** Your command's timeout counts the time spent waiting for a place.
- **Cap every direct build.** Full builds side by side once crashed the Mac. Give `./mach build` its own `-j6`, because mach ignores `MOZ_PARALLEL_BUILD`. Outside a slot, run `nice -n 15 env CARGO_BUILD_JOBS=6 ./mach build -j6`, after checking for another session's build.
- **Slot commands get a stripped environment,** because mach logs all of it. Pass anything else inside the command: `scripts/slot.sh tool -- env NAME=value ./mach …`.
- **Never read a mach log in full** (`~/.mozbuild/logs/build/`, or `logs/` in the state path). Debug logs hold the whole environment, including every API key in your shell, and one agent sent the maintainer's tokens to its model that way. Use `tail` or `grep`. Outside a slot, run mach with `env -i HOME="$HOME" PATH="$PATH" MOZBUILD_STATE_PATH=… ./mach …`.
- **The agent comes from the commit in `agent.txt`.** If no local skink-agent checkout has it, the build stops: fetch there, or set `SKINK_AGENT_SOURCE`.
- **No CI builds the Mac app.** `scripts/release.sh` builds, signs and notarizes it on a Mac, and publishes only with `--publish`, which is the maintainer's call. Follow the [release skill](.agents/skills/release/SKILL.md). The notary key stays in 1Password: `op run --env-file ~/.config/skink/notary.env -- scripts/release.sh`, in a terminal with Full Disk Access (without it, `op` says "No accounts configured").
- **Linux and Windows build on GitHub, on manual dispatch.** Test their packages only on throwaway machines, never on a computer someone uses; that includes `scripts/check-windows-install.ps1`. Keep the Linux runner at the oldest supported Ubuntu, because the agent needs the glibc it was built against. An emulated x86-64 machine is too slow for local-model checks. The Windows scripts run in Git's bash, which has no `unzip`, `shasum`, `rsync` or `zip`: use `$SYSTEMROOT/System32/tar.exe` and `sha256sum`.

## Gates for a PR

Record each command's own exit code, never through a pipe. That includes the build's: installing the agent can fail after `mach package` has printed success.

- `scripts/check.sh "<packaged app>"` exits 0.
- The issue's rendered check runs on the packaged app: failing before the change, passing after. Save its output in `~/.skink-dev/evidence/SKK-<n>/` and scan the output for tokens.
- One independent review at the depth the workflow asks for. What pages can reach, permissions and the agent's link to the browser are deep at minimum.

## Rendered checks

Before you write, run or debug a check, read [Testing Skink](docs/testing.md). It has the setup and the traps that made checks pass or fail for the wrong reason. These rules always apply:

- **Never test on the maintainer's own copy of the app or its profile.** Copy the packaged app to a temporary folder, start it with its own `--profile` and `--no-remote`, and stop only what you started.
- **Always set `skink.goose.dataRoot` to a temporary folder.** Without it, the app connects to the real shared Skink service, with its data and keychain. Changing `HOME` doesn't isolate Firefox on macOS.
- **Run every test and app launch headless:** `--headless`, or `MOZ_HEADLESS=1`. A visible window steals focus, and a locked screen can hang the run.
- **Don't open a Mac copy of the app from a new folder each time.** macOS keeps about 6.5 MB for each new path until a restart, and once held 10 GB. Get the folder from `app_place.folder()` (`scripts/app_place.py`), or keep one fixed path.
- Serve test pages from a temporary folder on `127.0.0.1`.
- Read the screenshots, not only the check's pass list. A check of the pane strip once passed while every site name was cut to "127.": it measured the label's own box, which wasn't clipped, while the button around it was. Measure what's visible against the box that clips it (the range's rect inside the button's rect), and make the check fail on the bad build before trusting it.

## Pitfalls

**Window files**

- `skink.xhtml` and `next/shell.xhtml` are XML. A stray `<`, even in a CSS comment, gives a blank window with no error anywhere. Write element names in words there. Before a build, parse the file: `python3 -c "import xml.dom.minidom as m; m.parse(path)"` (for a preprocessed file, parse the [preprocessor's output](docs/testing.md#checking-a-build)).
- Files marked `*` in a `jar.mn` (`skink.xhtml`) are preprocessed. A line that starts with `#`, even indented, is read as a command and fails with `INVALID_CMD`: write `div#chat`, not `#chat`.
- A failed preprocessor run can leave a cut-off file in the slot's `obj-skink/dist/bin`, which later builds keep. Before trusting a build, compare the packaged file in `omni.ja` with `src/`. Delete a stale one and build again.
- In the new window `document.body` is null, and `document.activeElement` is null once the focused element is removed. Treat null as "nothing has the keyboard".
- In the old window, the page is drawn over the chat, so no menu or tooltip can appear above it, whatever its `z-index`. The new window fixes this. Don't add workarounds one component at a time.
- The old window never loads its English translation files. Change English words in each component's `defaultMessage` (see `onThisComputerSource` in `scripts/renderer/deviceWording.mjs`).

**Firefox's own code**

- Firefox's prompts and menus can expect parts of a Firefox window that Skink's lacks (`gBrowser`, `ConfirmationHint`, `#identity-icon-box`). The prompt closes as if it worked, and nothing happens: Save on a password prompt once saved nothing. Check the result, not that the prompt went away.
- A menu item with a `command=` attribute never reaches the menu bar's own `command` listener. Catch it with a capturing listener on the window, and add new commands to `KEPT_COMMANDS`, as `SkinkMenus.sys.mjs` does.
- `nsIURI.host` throws for an address with no host (`about:blank`, `data:`). Read `displayHost` inside a `try`, or compare `spec`.
- `AbortSignal.timeout()` throws "Could not find window" in a `.sys.mjs` module. Use an `AbortController` with `setTimeout` from `Timer.sys.mjs`.

**The agent and its services**

- Read skink-agent's code at the commit in `agent.txt`, or at `origin/main` after a fetch (`git -C ~/Code/skink-agent show <commit>:<path>`). Local checkouts are often old, and one diagnosis blamed causes already fixed.
- `otari.disconnect` needs the full saved address (`https://otari.ai/api/v1`). `otari.chatServers` gives only origins: with one of those it answers `none`, and the key goes on working.

**Shell and git**

- Git can open an editor and hang your shell: one plain `git tag <name>` stopped a session for seven hours. Use `git tag -m "…"`, and `GIT_EDITOR=true` for merges and rebases.
- `git merge -F -` doesn't read standard input and merges nothing. Use `-m`, and check that `HEAD` moved.
- In zsh, `$REV:path` can be read as a variable with a modifier. Write `${REV}:path`, in `git show` and `git push` alike. `log` is a builtin too: use `/usr/bin/log`.
- Save `$?` before a line that runs `$(date)`, or you report `date`'s exit code.
- If `mach package` hangs, stop its `terminal-notifier` process.

**The Windows installer**

- NSIS's `RMDir /r` goes through a link to another folder and deletes what's there. In Skink's installer code use `SkinkDelete` (`skink-cleanup.nsh`), which removes only the link.
- Mozilla's installer skips an option that is quoted whole: write `/InstallDirectoryPath="C:\a b"`, not `"/InstallDirectoryPath=C:\a b"`. In PowerShell, `Start-Process -Credential` passes on your own `TEMP`. The other user can't write there, so the installer stops at a "7-Zip" message nobody sees: set `TEMP` and the profile folders to theirs first, as `scripts/check-windows-update.ps1` does.
