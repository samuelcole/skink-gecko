# Skink Gecko

Skink's own browser window, built from Firefox's source. The same React app as desktop Skink handles setup, chat, settings and history.

This repo holds only Skink's changes. A build fetches a pinned Firefox release, adds Skink's files and a small patch, and builds the result.

## What you need to run it

- A Mac with Apple silicon.

On first launch, choose **On this Mac** or **Codex**. The local option downloads [Nemotron 3.5 Bolt E4B](https://huggingface.co/unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF/tree/b738967d6da3441a7d1c71fcec15e49e32e16ecd) from Hugging Face (5.1 GB, UD-Q4_K_XL). We recommend 16 GB of memory or more. You can cancel and restart the download. Skink checks the size and SHA-256 digest before installing it in `~/Library/Application Support/Skink/models` and reuses the model on subsequent launches. Saved local selections from earlier builds still work. **Change provider…** restarts the chat window and returns to setup.

Codex requires the installed CLI on the app's search path (`~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` or system paths). Run `codex login` with ChatGPT before selecting it. Confirming the choice allows Skink to send messages, tool schemas and tool results including page text to OpenAI until you switch providers. Memory and learned site notes are available only in local chat. Switching to Codex pauses memory without changing your local preference. The CLI selects its default model. A failed startup returns to setup.

**Use saved Otari** appears only for profiles with encrypted Otari records in `skink.otari.providers`. This build reads existing records and does not add sign-in. Confirm the server before Skink requests its model list. Skink prefers Mistral Large 4 and otherwise uses the first eligible chat model on that server. Messages, tool definitions and tool results can include page content. Removing the saved credential ends the connection. Each server has separate plaintext history in `native/gateways/<endpoint hash>/chats.json`.

**Include page text when opening links** starts unchecked in each window. Enabling it lets the agent receive the usual untrusted page read alongside navigation metadata for successful HTTP(S) opens. Disabling it leaves the separate read tool available. Site tools still require permission.

Browser profiles live in `~/Library/Application Support/Skink Gecko`. Completed chat text is stored unencrypted in `~/Library/Application Support/Skink/native/chats.json`. Codex chats are stored separately in `native/codex/chats.json` under the same support directory. Only one agent can own each store at a time. There is no import of existing Goose history.

## What's in it

| Path | What it is |
| --- | --- |
| `firefox.txt` | The Firefox release it builds on, by tag and commit |
| `goose.txt` | Goose checkout used to build the React renderer |
| `agent.txt` | Exact skink-agent source commit |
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
export SKINK_AGENT_SOURCE="$HOME/Code/skink-agent"
git clone https://github.com/samuelcole/skink-agent.git "$SKINK_AGENT_SOURCE"
scripts/build.sh        # build the renderer and Firefox, package both with skink in dist/
scripts/check.sh "dist/Skink Gecko.app"
```

Install CMake 3.24+ and Ninja. The local agent checkout must contain the commit in `agent.txt`. The build exports that revision and packages the resulting binary in `Contents/Resources/bin/skink-agent`. To update, write the reviewed commit from `git -C "$SKINK_AGENT_SOURCE" rev-parse HEAD` to `agent.txt`, check the readiness version in SkinkUIParent and both build and check scripts, then rebuild and run the tests below. CI clones the same public repository and builds the pinned commit.

A full build needs about 30 GB of free disk. Firefox's build downloads its own compilers and macOS SDK on the first run.

Signing and notarizing run in CI (`.github/workflows/build.yml`), when the repository has these secrets: `APPLE_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_ID_PASSWORD` and `APPLE_TEAM_ID`. Then `scripts/check.sh "dist/Skink Gecko.app" --signed` also checks that Gatekeeper accepts the app as notarized.

## Test the packaged app

Set MODEL to an absolute path to a local GGUF. The reference model is Nemotron 3.5 Bolt E4B Q4_K_XL. With Python 3.11+ and the Firefox build checkout, run

```sh
app="$PWD/dist/Skink Gecko.app"
python3 "$SKINK_AGENT_SOURCE/tests/compat.py" "$app/Contents/Resources/bin/skink-agent" "$MODEL"
(cd firefox && ./mach python ../scripts/test_native.py "$app" "$MODEL" ../dist/native-results)
(cd firefox && ./mach python ../scripts/test_native.py "$app" "$MODEL" ../dist/native-results Native.test_allow Native.test_deny)
```

The default gateway test uses an encrypted fixture and a loopback server. Select `Native.test_gateway_permission` to verify the approval prompt and search result against the public Tale site using the same simulated gateway.

To opt in to a live Codex test with synthetic text and a loopback page, run

```sh
(cd firefox && ./mach python ../scripts/test_native.py "$app" "$MODEL" ../dist/native-results Native.test_codex)
```

The default tests use temporary profiles, synthetic loopback pages and the reference Nemotron file. To exercise a real 5.1 GB download, cancellation, verification and local chat, select `Native.test_download` in place of `Native.test_codex` above. The explicit `Native.test_allow` and `Native.test_deny` run uses the public Tale site and checks whether the Middlemarch search reaches the browser after Allow Once or Deny, including a fresh decision after restart. The native suite also runs compatible service and page tests from e2e.py.

Local fixtures exercise OAuth with PKCE, provider-specific search, revocation, microphone permissions and the memory sidecar transport. The sidecar fixture installs a local zip with the test interpreter. It checks retention, local model sampling, recall across chats and turning memory off. It downloads no model. An offline Codex CLI fixture checks that automatic recall and memory sampling stay out of hosted chat.

## How it works

- At startup, Firefox's command-line handler opens Skink's window (`chrome://browser/content/skink/skink.xhtml`) instead of a tabbed browser window. Pass `--browser` to get a normal window.
- `scripts/build-renderer.sh` uses the pinned checkout's Node and pnpm tools, lockfile, ACP client and message catalogs. The Vite plugin in `scripts/renderer` applies Gecko adaptations to temporary copies. Firefox packages the bundle in `omni.ja`.
- Only the chat browser in the Skink window can use the parent actor. It validates the requesting document, settings, links and allowed ACP operations. The renderer runs without chrome privileges. The parent launches skink-agent, checks its readiness line, then exchanges ACP over private standard streams. Disconnect closes stdin and ends the model worker.
- React positions the web pane and manages its tools and approvals. Gecko loads the site in a separate remote browser. A chat can open and read HTTP(S) pages, highlight text and close its pane. The native agent can request Tale’s publisher search with approval. Stop cancels the running call in the document that offered the tool.
- The pages extension uses a per-chat loopback binding. Gecko supplies its credentials to the agent, keeps them out of React and revokes them when the chat or connection closes.
- The build bundles the portable parts of the pinned Otari, search and memory services into a Gecko parent module. The app uses Gecko for OAuth loopback callbacks, encrypted profile storage and subprocesses. Node is only a build dependency.
- Use **Settings → App → Web search** to sign in to Otari or disconnect. This does not switch chat providers. A saved Otari keeps web searches on Otari even if the key is unavailable. Without a saved Otari, search uses Keenable.
- Pages may advertise a same-origin MCP server with a link. Skink waits for a site grant and checks each call against the chat’s approval settings. Navigation ends access to the old document.
- The pinned standalone agent supports web search, pane close, approved linked server tools and saved site tools. Recalled text is supplied for one turn. Memory service requests use the local model without chat history or tools.

## Live site tools

Live tools are experimental and off by default. They require both `browser.smartwindow.pageActions.enabled` and `browser.smartwindow.liveSiteTools.enabled`. Enable both before opening React chat. With a site visible beside the chat, ask Skink to save, list or run a tool for its exact origin. Guiding mode blocks runs. The ACP publisher interface remains separate.

A tool runs a synchronous function against the current website window. It can call site functions, change account data and send requests with your signed-in access. Approve only code you trust. Approval applies to the exact origin and code until you remove or replace the tool. Old snapshot approvals do not transfer. Right-click the page and choose **Review tool** to inspect or remove a grant. Private and container tabs are excluded.

The browser counts synchronous JavaScript steps and checks elapsed time in the page and its existing same-origin frames. This cannot stop native operations or later work started by the website. The browser stops waiting after two seconds. Check the site before retrying an interrupted action. The size limits apply to source, JSON input and returned JSON, with no per-tool memory quota.

## Limits

- Memory starts off. Signed releases include a digest for a separately signed and notarized Skink-Memory.zip. Turning memory on downloads that release’s archive, checks its SHA-256 before unpacking and uses the included embedding model offline. Unsigned development builds have no published download. Earlier downloaded runtimes stay in the profile after an upgrade.
- Dictation sends recordings to OpenAI, Groq or ElevenLabs. The separate Voice commands control supports local dictation in opt-in builds. Live voice uses the OpenAI dictation key for a separate conversation. Chat history, transcripts and agent tools are unavailable in that conversation. The tests use fake audio, a local WebRTC peer and a failed offer followed by a retry.
- No updater. A new build is a new download.
- Protected video (Widevine DRM) doesn't play: that needs a license from Google.
- Passkeys work with security keys and phones (QR code), but not iCloud Keychain or Touch ID. Those need an entitlement that Apple grants per app.
- Firefox's own menus can still open a normal Firefox window.
- Builds for Apple silicon only.

### Optional local dictation on macOS

For a local GGUF chat, set SKINK_PARAKEET_MODEL to the Parakeet TDT 110M int8 directory (encoder, decoder and joiner .int8.onnx files plus tokens.txt), SHERPA_ONNX_INCLUDE to the directory containing sherpa-onnx/c-api/c-api.h, and SHERPA_ONNX_LIB to the directory containing libsherpa-onnx-c-api.dylib and libonnxruntime.dylib before running scripts/build.sh. These inputs must be installed locally. Without them the normal build omits dictation.

Start listening to submit completed utterances in order to an idle chat with an empty composer. If the microphone sends only silence at startup, check the selected input device and wait for “Listening on this Mac”. Recognition runs locally after a pause. No audio is written. Chat text and learned shortcuts persist in plaintext. Stop listening to discard the pending queue. A changed document or chat can require repeating the request.

Shortcuts start empty. A single control can run directly after three successful trials that agree with local Ollama nemotron-bolt:latest. Inspect, correct or forget them under Shortcuts. If available, local Ollama nemotron-bolt:latest independently checks hits without acting. With the agent disconnected, a learned control can still run. Pending receipts for an existing chat are stored in voice-history.json in the profile until that chat reloads. Page-defined tools require approval each time and are never replayed from a saved page binding.

For packaged queue and cancellation checks, set SKINK_VOICE_WAV to an absolute path to a short spoken WAV and run scripts/test_native.py with Native.test_overlap, Native.test_quiet_start and Native.test_stop_queue. Native.test_voice_controls checks click selection, zoom learning, site restrictions, process exit and history recovery with the installed Ollama teacher.

## License

Skink's files are under the [Mozilla Public License 2.0](LICENSE), like the Firefox source they patch.
