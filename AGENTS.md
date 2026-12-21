# Agent instructions

Skink Gecko is Skink's own browser window, built from Firefox's source. Work here follows [`docs/agent-workflow.md`](docs/agent-workflow.md): claims, the ledger, evidence, review depth, and what the maintainer decides. This file adds what's specific to this repo.

The workflow's skills (`start`, `orchestrate`, `finalize`, `merge`, `pre-close`) are in `.agents/skills/`, and its `skink-*` worker presets are in `.claude/agents/` and `.codex/agents/`, with their roles in [`.agents/roles/`](.agents/roles/README.md). `.mcp.json` defines `linear-server-mozilla`, the Linear connection for SKK work.

## Every change goes through a PR

- Work on a `sam/skk-<n>-<slug>` branch off `main`, and open a PR to `main` with `gh pr create --repo samuelcole/skink-gecko --base main`. Never push to `main`.
- Only the maintainer approves a merge. Their `/merge` is that consent. A merge moves its issue to Done when its outcome is delivered.
- The repo is public and the tracker is internal. PR titles carry no ticket ID; the body says `Fixes SKK-<n>`. No partner material, internal strategy, tokens or personal data in code, commits or PRs.

## Build

- A worktree holds only Skink's files. Run `scripts/fetch-goose.sh` once, then `scripts/build.sh`: it takes one of two shared Firefox trees (build slots, in `~/Code/skink-gecko-builds/slot-<N>`), sets it to the pinned release (`firefox.txt`) plus this worktree's `src/`, `branding/` and patches, builds there and leaves the app in `dist/`. Don't run `scripts/fetch.sh` in a worktree: a Firefox tree of its own is about 22 GB more. A slot's first build takes about 25 minutes; later ones, from any worktree, are incremental. Check `df -h ~` first, and keep 15 GiB free.
- `scripts/slot.sh` runs any command in a synced slot (`scripts/slot.sh run -- ./mach …`) and shows which slots are busy (`scripts/slot.sh status`). A slot is locked while its command runs; when both are busy, the next build waits. Every command in a slot runs at low priority (`nice -n 15`), with 6 build jobs, and with a stripped environment, because mach's logs record the whole environment: only `HOME`, `PATH`, `TMPDIR`, `USER`, `LANG`, `MOZBUILD_STATE_PATH` and `SKINK_*` and `SHERPA_ONNX_*` variables pass through, except the notarization credentials (`SKINK_NOTARY_*`). Pass anything else inside the command (`scripts/slot.sh run -- env NAME=value ./mach …`).
- To iterate, edit `src/` in the worktree and run `scripts/build.sh --faster` (`mach build faster` and `mach package`: seconds, not minutes). Never edit a slot's tree: each sync resets it to the worktree and discards edits made there, with a warning.
- An older worktree that already has `./firefox` builds in `./firefox` after `scripts/fetch.sh` and `scripts/apply.sh`, as before.
- No CI builds the Mac app: GitHub's standard Mac runners can't compile Firefox within their six-hour limit. `scripts/release.sh` builds, signs and notarizes a release on a Mac with the signing credentials, and publishes it only with `--publish`. Publishing a release is the maintainer's call. `.github/workflows/verify-memory.yml` is a manual check of the signed Mac memory download, without Firefox.
- `.github/workflows/linux.yml` builds the Linux app, its memory archive and `.deb` on a hosted Ubuntu 24.04 runner (about two and a half hours), on manual dispatch only. Its **build** input names the release whose memory download the app uses. Test a Linux package in a local x86-64 Ubuntu machine (an emulated OrbStack machine works), never on a host you use. Emulated, the local model reads about 3 tokens a second and hits the agent's 120-second limit, so local-model checks need a native x86-64 machine. Keep the runner at the oldest supported Ubuntu: the agent needs the glibc it was built against.

## Gates for a PR

Record each command's own exit code, never through a pipe.

- `scripts/check.sh "<packaged app>"` exits 0.
- The issue's rendered check runs on the packaged app: failing before the change, passing after. Save its output in `~/.skink-dev/evidence/SKK-<n>/` and scan the output for tokens.
- One independent review at the depth the workflow asks for. What pages can reach, permissions and the agent's link to the browser are deep at minimum.

## Rendered checks

- Never test on the maintainer's own copy of the app or its profile. Copy the packaged app to a temporary folder, start it with its own `--profile` and `--no-remote`, and stop only what you started.
- To drive it, set `marionette.port` (a free port) in the profile's `user.js`, then start the app with `--marionette` and `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`. Connect with `start_session(capabilities={"moz:windowless": True})` in the chrome context, and pick the window whose `windowtype` is `skink:app`. Run the client with `./mach python` from a Firefox tree: `scripts/slot.sh run -- ./mach python "$PWD/<script>" …`, with absolute paths, since the command runs in the slot.
- A window started with `--marionette` reports `navigator.webdriver = true` to every page, and Cloudflare's bot check then loops: a sign-in page behind it (OpenAI's) sends you from one check to the next. For a sign-in the maintainer does by hand, start the window without `--marionette` (and drop `marionette.port` from `user.js`); read the result from goose's data root afterwards.
- Always set `skink.goose.dataRoot` to a temporary folder for checks. It isolates the supervisor, discovery file, agent data and model downloads and disables keychain access. Without it, the app connects to the real shared Skink service. Firefox's home folder ignores `HOME` on macOS. To test missing-agent handling, point `skink.goose.path` at a missing file too.
- Serve test pages from a temporary folder on `127.0.0.1`.
- Read the screenshots, not only the check's pass list. A check of the pane strip once passed while every site name was cut to "127.": it measured the label's own box, which wasn't clipped, while the button around it was. Measure what's visible against the box that clips it (the range's rect inside the button's rect), and make the check fail on the bad build before trusting it.

## Pitfalls

- `mach package` can hang on Mozilla's desktop notifier. Stop its `terminal-notifier` process.
- To check a published release, download both its zips: `scripts/check.sh "<app>" --signed` also checks the memory archive and fails unless `Skink-Memory.zip` sits beside the app. The app path comes first; `--signed` second. Check an older release with the script from its own commit (a detached worktree at the release SHA): `main`'s script expects files added since and fails on them.
- mach's debug build logs (`~/.mozbuild/logs/build/` or the state path's `logs/`) dump the build's whole environment, including every API key in your shell. One agent read a whole log while debugging, which sent the maintainer's tokens to its model. Run mach with a stripped environment (`env -i HOME="$HOME" PATH="$PATH" MOZBUILD_STATE_PATH=… ./mach …`), and read its logs only with `tail` or `grep`, never in full.
- Two full builds at once can lock up a Mac: one panicked with a watchdog timeout under concurrent Firefox builds. Run builds as `nice -n 15 env MOZ_PARALLEL_BUILD=6 CARGO_BUILD_JOBS=6 ./mach …`, and check for another session's build first.
- `nsIURI.host` throws for an address with no host (`about:blank`, `data:`). Read `displayHost` inside a `try`, or compare `spec`.
- Firefox blocks `window.open` while a page loads. A test page that opens a popup on load needs `dom.disable_open_during_load` set to `false`.
- Files listed with `*` in a `jar.mn` (`skink.xhtml`) are preprocessed: a line that starts with `#`, even inside a `<style>` block, is a preprocessor command, and the build fails with `INVALID_CMD`. Qualify such selectors (`div#chat`).
- A failed preprocessor run can leave a cut-off file in the slot's `obj-skink/dist/bin` (`scripts/slot.sh status` names the slot), and later builds don't regenerate it: one packaged `skink.xhtml` was 1 KB and ended mid-`<style>`. Before trusting a build, unzip the packaged file from `omni.ja` and compare it with `src/` (`cmp` for files copied as they are; size and content for preprocessed ones). Delete a stale output and run `scripts/build.sh --faster`.
- A flex item with `overflow: hidden` can shrink below its content. Labels in a scrolling strip need `flex: none`, with the part that may shorten (the title) given its own `max-width`.
- `scripts/build-agent.sh` builds `agent.txt` from `../skink-agent` relative to the worktree, which is a separate clone in `~/Code/skink-gecko-wt/`, not your skink-agent worktree. When the pin names an unpushed commit, set `SKINK_AGENT_SOURCE` to a repo that has it (`SKINK_AGENT_SOURCE=~/Code/skink-agent scripts/build.sh`). Read the build's own exit code: the agent step can fail after `mach package` has already printed success.
- Run every test and app launch headless. Use `./mach mochitest --headless`, and `--headless` or `MOZ_HEADLESS=1` when you start the app. Screens are often locked and several workers run at once, so a visible window steals focus. A locked screen also hangs the browser-chrome runner, which waits for its window to take focus. Don't count a visible window as proof that anyone saw it.
- Browser-chrome tests need `--setpref skink.app.enabled=false`. Skink's branding opens its own `skink:app` window at startup, and the test runner waits for a `navigator:browser` window that never comes.
- The shipping mozconfig has `--disable-tests`, so tests need their own objdir. Copy the mozconfig without that flag and set `MOZ_OBJDIR=@TOPSRCDIR@/obj-skink-tests`, then build and test in a slot: `scripts/slot.sh run -- env MOZCONFIG=<that file> ./mach build`. The first one in each slot is a full build; after that it's shared by every worktree.
- `fetch()` drops the `Origin` header in chrome tests. To test an Origin check, build the request on an `nsIHttpChannel`.
- `SpecialPowers.pushPrefEnv` reverted a pref only after the next `add_task` had started. A task that depends on a pref sets it itself.
- Debug output from `console.createInstance()` doesn't reach `console-api-log-event` observers. Listen with `nsIConsoleAPIStorage.addLogEventListener`.
- A Lit component under test needs an external `chrome://` module script. browser.xhtml's CSP blocks `win.eval` and inline module scripts, and `ChromeUtils.importESModule` has no `document`.
- Create a `BrowserTestUtils.waitForNewTab` (or any event promise) before the action that triggers it, not after. A `SpecialPowers.spawn` round trip through a remote content frame, an actor chain and `openPreferences()` can finish before the `await` on it returns, so a listener attached afterward can miss the event already fired and hang for the test's full timeout.
- Cookies match by host, not port: two loopback servers on different ports (`http://127.0.0.1:<port>`) share cookies even though their storage is separate. Deny cookies to an origin you mean to isolate (`Services.perms.addFromPrincipal(principal, "cookie", Ci.nsICookiePermission.ACCESS_DENY, …)`).
- The page beside the chat is a `<browser>` drawn over the chat's document (`syncPageArea` in `app.mjs`), so nothing goose's renderer draws can stack above it, whatever its `z-index`. A dropdown, tooltip or toast that reaches into the page's area is hidden under it. `scripts/renderer/gecko.patch` hides the page while a dialog or menu is open (`WebPaneHost.tsx`); nothing else is handled. Don't add workarounds one component at a time: the fix is a UI shell that holds the pages in its own layout, as a chrome document. goose's Electron app draws popups over the page, so its tests won't show this; check with a page open.
- In an esbuild plugin, calling `build.resolve()` from inside your own `onResolve` hook re-enters that same hook, even with a different `pluginName`, and recurses until it runs out of memory. `scripts/services/build.mjs` resolves its `ui/src/` overlay with plain filesystem lookups for this reason. Vite's `this.resolve(…, {skipSelf: true})` doesn't have this problem.
- `scripts/test_native.py`'s second argument is a model file. Only `test_gateway*` checks run without one (pass `unused`); the others time out waiting for the React document. A small GGUF works for checks that don't judge the model's answers.
