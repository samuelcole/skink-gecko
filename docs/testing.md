# Testing Skink

Read this when you write, run or debug a check. The rules that always apply are in [`AGENTS.md`](../AGENTS.md#rendered-checks), and the commands for each suite are in the [README](../README.md#test-the-packaged-app). Most of what follows once made a check pass or fail for the wrong reason.

## Starting and driving the app

- **Setup.** Set `marionette.port` (a free port) in the profile's `user.js`. Start the app with `--marionette` and `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`. Connect with `start_session(capabilities={"moz:windowless": True})` in the chrome context, and pick the window whose `windowtype` is `skink:app`. Run the client as `scripts/slot.sh tool -- ./mach python "$PWD/<script>" …`, with absolute paths, because it runs in the tools tree.
- **Sign-ins by hand.** With `--marionette`, every page sees `navigator.webdriver = true`, and Cloudflare's bot check loops. When the maintainer signs in, start the window without it, drop `marionette.port`, and read the result from the data root afterwards.
- **Blocked https.** `run_app()` in `scripts/test_ui_next.py` often adds `NO_DOWNLOADS`, a proxy that nothing listens on: when the app names a memory download and the check passes no `memory`, and when it passes a real archive. Local pages still load, but real sites and sign-ins fail. A check that needs the web sets `extra_prefs={"network.proxy.type": 0}`.
- **Shipped defaults.** Marionette normally applies Firefox's recommended automation prefs. It turns off health-report upload and system add-on updates and can replace the Remote Settings server. Set `remote.prefs.recommended=false` in the test profile before startup when checking the shipped defaults or live Remote Settings. Block network access explicitly in checks that don't need it.
- **A missing agent.** To test it, point `skink.goose.path` at a missing file as well as setting the data root.
- **Record what you tested.** Another session can rebuild the app in its `dist/` between two of your runs. Copy the app first, and take the agent commit and checksum from the copy.
- **Waiting for a process to quit.** One that your test started still answers `kill -0` after it exits, until the test collects it with `os.waitpid`.
- **Shared helpers.** `scripts/test_update.py` borrows `run_app` and others from `UINext`. When one starts using another attribute or method of `UINext`, add that to `Update` too, or no update check starts.
- **Missing modules.** When every test in a `node --test` file fails with `ERR_MODULE_NOT_FOUND`, the worktree has no `ui/node_modules`. That isn't a red test.
- **Keep other Pythons off `PATH`.** Run app checks with your normal `PATH`. Once, a queue put its own Python 3.12 first, and a check failed with `No module named 'psutil'`. The likely cause, not reproduced, is that mach rebuilt the Python environment that every session shares. Set such a `PATH` only for the command that needs it.

## Reading the new window

- The task list is in `#root`, and the open conversation is in `#conversation-root`.
- Words you send are hidden in the conversation until they've traveled there from the box. Wait for the text, not the element.
- Text can arrive before the window settles. Wait about a second and a half before a screenshot, or it shows an old status or a half-faded row.
- A completed task's page stays for 5 seconds because of Undo. The 5 seconds run only while the task isn't open, pointed at or focused, and start again after that. Also, a reopened page can briefly read `about:blank`. Wait for the state, not for a time.
- With `skink.tasks.several` on, two tasks on the local AI take turns: the second says "Waiting for this Mac's AI". For two at once, use a stand-in online AI, as `errands()` in `scripts/test_ui_next.py` does.
- A task that began on the local AI asks before it's shared with an online one. A check that switches AI in an existing task must answer that question, or it waits for its full timeout.

## Prompts, menus and pages

- Firefox's prompts (`PopupNotifications`) are windows of their own. Screenshots don't show them, and `getBoundingClientRect` is relative to the prompt. Compare `getOuterScreenRect()` with the page's position plus `mozInnerScreenX`/`Y`.
- A menu command run through `Services.appShell.hiddenDOMWindow` works even when nobody can see that menu. While Skink's window is open, macOS shows only the Skink menu. Say which case a check covers. Submenus fill in as they open: send them `popupshowing` first.
- Firefox blocks `window.open` while a page loads. For a test page that does this, set `dom.disable_open_during_load` to `false`.
- `document.querySelectorAll("audio,video")` misses players inside a shadow root. Walk the shadow roots too.
- Cookies match by host, not port, so two servers on `127.0.0.1` share them. To isolate one, deny it cookies with `Services.perms.addFromPrincipal(principal, "cookie", Ci.nsICookiePermission.ACCESS_DENY, …)`.
- To test the camera or microphone indicator, set `media.navigator.permission.fake` as well as `media.navigator.streams.fake`. With only the second, Firefox reports no capture.
- With Skink as the default browser, opening an address through the system throws `NS_ERROR_FILE_NOT_FOUND`, and `ChatGPT.open` turns that into `BrowserUnavailable`. A stand-in must throw the same.

## Models and the agent

- **A long page is cut twice** before the local model sees it: the browser passes on 30,000 characters (`MAX_READ` in `SkinkUIHost.sys.mjs`), and the agent keeps 12,288 bytes (`toolContext()` in skink-agent). Check that the passage survived both before you blame the model.
- **Stand-in search results must not contain the answer.** One did, and three runs looked as if the model had read the page. Make the check open the page and find the words there.
- **`SKINK_TEST_SEARCH_URL` redirects only the agent's own search.** The old window brings its own, which goes to the live service: ask only made-up questions there.
- **Who asks for permission depends on the window.** In the old one the browser's prompt asks (`SKINK_BROWSER_APPROVALS=1`), and goose's own approval card never appears. In the new one the agent asks.
- **A page's own tools** (`…_page__<name>`) go to online models only in the new window. In the old window, and in the `test_gateway*` checks that use it, only the local model gets them, so a gateway check of a site tool's approval there proves nothing.
- **To check what the agent allows, without a model,** set `SKINK_SCRIPTED_AGENT` to skink-agent's `memory-agent` test build at the `agent.txt` commit (`cmake --preset cpu`, then `cmake --build --preset cpu --target memory-agent`). A message ending in `CALL [{"name": …, "arguments": {…}}]` makes exactly those calls. Checks that need it skip without it.
- **Set `SKINK_TEST_NEEDS_EYES=1` with a scripted agent that marks handoffs,** as the one at today's `agent.txt` commit does. Without it, `test_a_bot_check_goes_to_the_person` and the sign-in part of `test_skink_on_pages_as_they_really_are` look for the older wording and fail, and `test_only_a_live_page_gets_the_handoff` is skipped.
- **A stand-in agent decides whether a task counts as typed.** The window sends `typed` when it adds a task, and marks the task's first message as typed only if the agent's copy of the task gives that back. `SCRIPTED_AGENT` in `scripts/test_ui_next.py` doesn't keep it, so every task started with it goes out as not typed. The stand-in in `scripts/test_ui_wire.py` keeps it.
- **Words in a box are saved every half second** (`skink/drafts`), so how many of those messages the agent gets depends on how fast the keys came. A check that compares everything the agent is sent sets them aside, as `scripts/test_ui_wire.py` does.
- **The Mac agent runs on the GPU,** so a busy CPU barely slows it. To test slow answers and the agent's 120-second limit, build `skink-agent` with the same `cpu` preset and swap it in.
- **`scripts/test_native.py` takes a model file as its second argument.** Only `test_gateway*` checks run with `unused`; the rest time out. A small GGUF will do unless the check needs the model's own identity (`test_chatgpt_switch_local`, `test_provider_switch`, `test_installed_model`): those need the exact pinned Nemotron file.
- **goose's screens in the old window can offer things skink-agent doesn't implement.** `METHODS` in `SkinkUIParent.sys.mjs` says what may be asked, not what gets an answer. Use the screen, against a stand-in server, before you call it harmless.

### Swapping in another agent

This is a quick check, never a gate: the signature it leaves says nothing about privacy prompts, the keychain or notarization. Never do it in `dist/`.

1. Copy the app to a temporary folder with `ditto`, and replace `Contents/Resources/bin/skink-agent` there.
2. Sign the agent, then the app, or the agent never starts: `codesign --force --sign - "<app>/Contents/Resources/bin/skink-agent"`, then `codesign --force --sign - --preserve-metadata=entitlements "<app>"`. If the app was built in a worktree and signing it fails with "resource fork, Finder information, or similar detritus not allowed", sign only the agent.
3. Check that the copy's own agent is running once the app is open.

### Voice

Tests in `scripts/test_native.py` that use `say()` or `skinkPaneHost.dictate()` pass text and never run the recognizer. They turn on `skink.voice.legacy`, and still need `Contents/Resources/bin/parakeet/recognize`, which only a build with `SKINK_VOICE=1` has; without it they fail with "dictate is not a function". To run them anyway, put an executable placeholder there in a copy of the app, and sign it as above. Tests that recognize speech need the real files.

## Checking a build

- To see what a preprocessed file becomes, run Firefox's own preprocessor: `scripts/slot.sh tool -- ./mach python python/mozbuild/mozbuild/preprocessor.py [-D XP_MACOSX] -o <out> <file>`. Leave out `-D XP_MACOSX` to see another system's version. An `#include` resolves beside the input, so copy the file and its includes into a scratch folder with the same layout, never into a slot.
- `scripts/check.sh "<app>" --signed` needs `Skink-Memory.zip` beside the app, and the app's path first. Check an older release with the script from its own commit: `main`'s expects files added since.
- The memory tests refuse an archive that isn't notarized. Before a release is signed, give the last release's `Skink-Memory.zip` as `SKINK_MEMORY_ARCHIVE` and the new one as `SKINK_MEMORY_ARCHIVE_NEXT`. The new one's own download is then still untested.
- `SKINK_MEMORY_ARCHIVE` and `SKINK_MEMORY_ARCHIVE_NEXT` must be different files. With the same file for both, `run_app()` in `scripts/test_ui_next.py` treats the new one as the old one and never installs it, and the test times out waiting for memory to be `installed`.
- `test_a_password_saved_before_an_update_stays_here` needs release 4's `Skink-Memory.zip` as `SKINK_MEMORY_ARCHIVE`. Releases 5 and 6 don't save the password in the first place, so the test fails with "the earlier version saved it".
- To see which macOS privacy prompts a first launch raises, run `tccutil reset All io.github.samuelcole.skink-gecko`, then capture `/usr/bin/log stream --predicate 'process == "tccd"'` during the launch. Other sessions' copies share the bundle ID: tell yours apart by its profile.
- The updater tests fail on an overloaded Mac, because macOS takes far longer to check an app. Repeat them when it's calm, and don't raise their time limit.

## Trusting a result

- A fault seen once isn't explained until the old app fails on demand. Delay the test page's answer by set amounts rather than repeating the check and hoping.
- After merging `main` into a long branch, compare each function call that both sides changed. A merge without conflicts once dropped an argument, and only an app check noticed.
- To see a check fail on a broken app without a build, replace one file inside `browser/omni.ja` in a copy of the packaged app. Python's `zipfile` can write the new archive, and a test's fresh profile has no cache of the old one. Run the check first against a copy that was rewritten with nothing changed. Never do it in `dist/`.
- After changing a script that a release depends on, make one of its last steps fail on purpose. A check can pass its first steps and skip the rest in silence.

## Mochitests

The repo has none today. If a change needs one:

- The shipping mozconfig has `--disable-tests`. Copy it without that flag, set `MOZ_OBJDIR=@TOPSRCDIR@/obj-skink-tests`, and run `scripts/slot.sh run -- env MOZCONFIG=<that file> ./mach build -j6`. The first in each slot is a full build.
- Run `./mach mochitest --headless`. Browser-chrome tests also need `--setpref skink.app.enabled=false`, or the runner waits for a window that never comes.
- Create an event promise (`BrowserTestUtils.waitForNewTab`) before the action that triggers it, or it can miss the event and hang.
- `SpecialPowers.pushPrefEnv` can revert a pref after the next `add_task` has started. Each task sets the prefs it needs.
- `fetch()` drops the `Origin` header in chrome tests. To test an Origin check, build the request on an `nsIHttpChannel`.
- Output from `console.createInstance()` reaches `nsIConsoleAPIStorage.addLogEventListener`, not `console-api-log-event` observers.
