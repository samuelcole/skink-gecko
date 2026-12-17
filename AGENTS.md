# Agent instructions

Skink Gecko is Skink's own browser window, built from Firefox's source. Work here follows Skink's workflow in the goose fork, [`distro/agent-workflow.md`](https://github.com/samuelcole/goose/blob/skink/distro/agent-workflow.md): claims, the ledger, evidence, review depth, and what the maintainer decides. This file adds what's specific to this repo.

## Every change goes through a PR

- Work on a `sam/skk-<n>-<slug>` branch off `main`, and open a PR to `main` with `gh pr create --repo samuelcole/skink-gecko --base main`. Never push to `main`.
- Only the maintainer approves a merge. Their `/merge` is that consent. A merge moves its issue to Done.
- The repo is public and the tracker is internal. PR titles carry no ticket ID; the body says `Fixes SKK-<n>`. No partner material, internal strategy, tokens or personal data in code, commits or PRs.

## Build

- `scripts/fetch.sh`, `scripts/apply.sh` and `scripts/build.sh` build the pinned Firefox release (`firefox.txt`) with this repo applied. A full build takes about 25 minutes on a fast Mac and 30 GB of disk. Check `df -h ~` first, and keep 15 GiB free.
- To iterate, change files in a Firefox tree that already has a full build, then run `./mach build faster` and `./mach package` (seconds, not minutes). Copy each change back to the same path under `src/` and check the two are identical with `cmp`. This repo is the source of truth, and a change that exists only in the tree is lost.
- CI (`.github/workflows/build.yml`) builds, signs and notarizes when someone starts it by hand. It doesn't run on PRs. Publishing a release is the maintainer's call.

## Gates for a PR

Record each command's own exit code, never through a pipe.

- `scripts/check.sh "<packaged app>"` exits 0.
- The issue's rendered check runs on the packaged app: failing before the change, passing after. Save its output in `~/.skink-dev/evidence/SKK-<n>/` and scan the output for tokens.
- One independent review at the depth the workflow asks for. What pages can reach, permissions and the agent's link to the browser are deep at minimum.

## Rendered checks

- Never test on the maintainer's own copy of the app or its profile. Copy the packaged app to a temporary folder, start it with its own `--profile` and `--no-remote`, and stop only what you started.
- To drive it, set `marionette.port` (a free port) in the profile's `user.js`, then start the app with `--marionette` and `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`. Connect with `start_session(capabilities={"moz:windowless": True})` in the chrome context, and pick the window whose `windowtype` is `skink:app`. Run the client with `./mach python` from the Firefox tree.
- A window started with `--marionette` reports `navigator.webdriver = true` to every page, and Cloudflare's bot check then loops: a sign-in page behind it (OpenAI's) sends you from one check to the next. For a sign-in the maintainer does by hand, start the window without `--marionette` (and drop `marionette.port` from `user.js`); read the result from goose's data root afterwards.
- Without an agent: set `skink.goose.path` to a missing file, and the chat says the agent is missing. With one: set `skink.goose.dataRoot` to a temporary folder, which also keeps goose off the keychain. With neither pref, the app uses its own goose data in `~/Library/Application Support/Skink Gecko/goose`: real data, so set `skink.goose.dataRoot` for any check. `skink.goose.dataRoot` also keeps goose's model downloads inside it; Firefox's home folder ignores `$HOME` on macOS, so setting `HOME` doesn't.
- Serve test pages from a temporary folder on `127.0.0.1`.

## Pitfalls

- `mach package` can hang on Mozilla's desktop notifier. Stop its `terminal-notifier` process.
- mach's debug build logs (`~/.mozbuild/logs/build/` or the state path's `logs/`) dump the build's whole environment, including every API key in your shell. One agent read a whole log while debugging, which sent the maintainer's tokens to its model. Run mach with a stripped environment (`env -i HOME="$HOME" PATH="$PATH" MOZBUILD_STATE_PATH=… ./mach …`), and read its logs only with `tail` or `grep`, never in full.
- Two full builds at once can lock up a Mac: one panicked with a watchdog timeout under concurrent Firefox builds. Run builds as `nice -n 15 env MOZ_PARALLEL_BUILD=6 CARGO_BUILD_JOBS=6 ./mach …`, and check for another session's build first.
- `nsIURI.host` throws for an address with no host (`about:blank`, `data:`). Read `displayHost` inside a `try`, or compare `spec`.
- Firefox blocks `window.open` while a page loads. A test page that opens a popup on load needs `dom.disable_open_during_load` set to `false`.
- Apple's CDN cuts the macOS SDK download short in CI, and Firefox's own retry can't recover. `scripts/macos-sdk.sh` resumes it and checks its hash.
