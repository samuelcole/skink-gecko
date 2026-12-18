# Skink Gecko

Skink's own browser window, built from Firefox's source. The same React app as desktop Skink handles setup, chat, settings and history.

This repo holds only Skink's changes. A build fetches a pinned Firefox release, adds Skink's files and a small patch, and builds the result.

## What you need to run it

- A Mac with Apple silicon.

The app includes the Rust `skink` launcher and agent. On first launch, choose a local model or set up a provider. Model downloads and online providers require a network connection. If another Skink client already started the agent, Gecko connects to that instance.

The browser profiles live in `~/Library/Application Support/Skink Gecko`. Skink clients share the agent's chats and configuration in `~/Library/Application Support/Skink/goose` and the “Skink” keychain service. Data from the former Gecko-only chat stays in its original folder. This build does not import it.

## What's in it

| Path | What it is |
| --- | --- |
| `firefox.txt` | The Firefox release it builds on, by tag and commit |
| `goose.txt` | The goose it ships, by repository and commit |
| `src/` | Skink's own files, at the paths they take in Firefox's tree |
| `branding/` | Skink's names, icon and default prefs, laid over Firefox's unofficial branding |
| `patches/skink.patch` | The changes to Firefox's own files: registering Skink's page actor and files, opening Skink's window at startup, and the data folder name |
| `mozconfig` | Build options: app name `skink`, bundle ID `io.github.samuelcole.skink-gecko`, no updater, no crash reporter |
| `scripts/` | Fetch, apply, build, sign and check |

## Build it

```sh
scripts/fetch.sh        # shallow clone of the pinned Firefox release into ./firefox
scripts/apply.sh        # add Skink's files, branding and patch
scripts/fetch-goose.sh  # shallow clone of the pinned goose into ./goose
scripts/build-goose.sh  # build the Rust skink executable (release)
scripts/build.sh        # build the renderer and Firefox, package both with skink in dist/
scripts/check.sh "dist/Skink Gecko.app"
```

A full build needs about 30 GB of free disk. Firefox's build downloads its own compilers and macOS SDK on the first run.

Signing and notarizing run in CI (`.github/workflows/build.yml`), when the repository has these secrets: `APPLE_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_ID_PASSWORD` and `APPLE_TEAM_ID`. Then `scripts/check.sh "dist/Skink Gecko.app" --signed` also checks that Gatekeeper accepts the app as notarized.

## Test the packaged app

From the repo root on a Mac, with the Firefox checkout used to build it and Python 3.11 or later, run

```sh
(cd firefox && MOZCONFIG="$PWD/../mozconfig" ./mach python ../scripts/e2e.py "../dist/Skink Gecko.app")
```

The command exits nonzero on failure. Add `Skink.test_chat` before the closing parenthesis to run just the chat test. Each test writes its window screenshot and app log to `dist/e2e-results/`. Use `--output /absolute/path` to keep a separate run. The fullscreen case uses Gecko’s headless display because macOS suspends fullscreen transitions when the screen locks. The other tests open windows.

Each test launches a temporary copy with its own profile, goose data, download folder and loopback ports. Marionette selects the Skink window. The tests type into chat and send trusted mouse events to pages served locally. The bundled goose talks to a local streaming fixture, so the suite needs no model, account or key. It uses a fake microphone, camera and location, prints to a temporary PDF, and deliberately terminates one test content process to check recovery.

To also test with a local model already served by Ollama, add `--local-model "Qwen 3.6" Skink.test_onboarding`, substituting the name shown in setup.

Run `Skink.test_agent_pages` to check the agent opening a page, reading it, pointing at text, using a site tool and cancelling it. The suite also covers first launch, chat, model changes, tool removal, history after restart, bridge isolation, dialogs, permissions, popup sign-in, new panes, menus, find, fullscreen, PDF viewing, downloads, error pages and recovery. Check the native date picker, hover tooltips, real camera indicator and external application links by hand.

Local fixtures exercise OAuth with PKCE, provider-specific search, revocation, microphone permissions and the memory sidecar transport. The sidecar fixture installs a local zip and checks retention, recall in another chat and turning memory off. It uses the test interpreter and downloads no model.

## How it works

- At startup, Firefox's command-line handler opens Skink's window (`chrome://browser/content/skink/skink.xhtml`) instead of a tabbed browser window. Pass `--browser` to get a normal window.
- `scripts/build-renderer.sh` uses the pinned checkout's Node and pnpm tools, lockfile, ACP client and message catalogs. The Vite plugin in `scripts/renderer` applies Gecko adaptations to temporary copies. Firefox packages the bundle in `omni.ja`.
- Only the chat browser in the Skink window can use the parent actor. It validates the requesting document, settings, links and allowed ACP operations. The renderer runs without chrome privileges. The parent calls `bin/skink start`, checks the local service certificate against discovery and opens the authenticated WebSocket. Closing the window disconnects the UI and leaves the shared service running.
- React positions the web pane and manages its tools and approvals. Gecko loads the site in a separate remote browser. A chat can open and read HTTP(S) pages, highlight text and close its pane. Grant access to use a site's own WebMCP tools. Stop cancels the running call in the document that offered the tool.
- The pages extension uses a per-chat loopback binding. Gecko supplies its credentials to the agent, keeps them out of React and revokes them when the chat or connection closes.
- Developer mode starts off on a fresh agent. Turning it off requires a second extension listing to confirm removal from open chats. If that check fails, Skink keeps the setting on and shows a warning.
- The build bundles the portable parts of the pinned Otari, search and memory services into a Gecko parent module. The app uses Gecko for OAuth loopback callbacks, encrypted profile storage and subprocesses. Node is only a build dependency.
- A saved Otari keeps web searches on Otari even if the key is unavailable. Without a saved Otari, search uses Keenable.
- Pages may advertise a same-origin MCP server with a link. Skink waits for a site grant and checks each call against the chat’s approval settings. Navigation ends access to the old document.

## Live site tools

Live tools are experimental and off by default. They require both `browser.smartwindow.pageActions.enabled` and `browser.smartwindow.liveSiteTools.enabled`. Enable both before opening React chat. With a site visible beside the chat, ask Skink to save, list or run a tool for its exact origin. Guiding mode blocks runs. The ACP publisher interface remains separate.

A tool runs a synchronous function against the current website window. It can call site functions, change account data and send requests with your signed-in access. Approve only code you trust. Approval applies to the exact origin and code until you remove or replace the tool. Old snapshot approvals do not transfer. Right-click the page and choose **Review tool** to inspect or remove a grant. Private and container tabs are excluded.

The browser counts synchronous JavaScript steps and checks elapsed time in the page and its existing same-origin frames. This cannot stop native operations or later work started by the website. The browser stops waiting after two seconds. Check the site before retrying an interrupted action. The size limits apply to source, JSON input and returned JSON, with no per-tool memory quota.

## Limits

- Memory starts off. Signed releases include a digest for a separately signed and notarized Skink-Memory.zip. Turning memory on downloads that release’s archive, checks its SHA-256 before unpacking and uses the included embedding model offline. Unsigned development builds have no published download. Earlier downloaded runtimes stay in the profile after an upgrade.
- Live voice and dictation need a configured provider and microphone permission. The suite uses fake audio for dictation and checks that a failed WebRTC offer allows a retry. It does not place a real call.
- No updater. A new build is a new download.
- Protected video (Widevine DRM) doesn't play: that needs a license from Google.
- Passkeys work with security keys and phones (QR code), but not iCloud Keychain or Touch ID. Those need an entitlement that Apple grants per app.
- Firefox's own menus can still open a normal Firefox window.
- Builds for Apple silicon only.

## License

Skink's files are under the [Mozilla Public License 2.0](LICENSE), like the Firefox source they patch.
