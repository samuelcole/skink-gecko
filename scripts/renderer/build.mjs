/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { mkdtempSync, readFileSync, mkdirSync, copyFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { neutralFallbacks, swapDeviceWording, swapComputerWording, onThisComputerSource, localModelsDescriptionSource } from "./deviceWording.mjs";
const { build } = await import(pathToFileURL(resolve("../node_modules/vite/dist/node/index.js")));
const bridge = readFileSync(new URL("bridge.js", import.meta.url), "utf8");

// Skink writes its own files in this repo's ui/src/ now, not in the pinned
// goose fork: ui/src/ is an overlay on goose's own src/, keyed by existence,
// not by a fixed list, so a new file placed there needs no bookkeeping
// elsewhere. A relative import from an overlay file resolves against the
// real ui/src/ first; only a miss there falls back to the importer's old
// place in the goose tree (which still has every file goose itself added,
// since that tree is never edited), and a bare import from an overlay file
// resolves as if it were still at that old place too, so it finds
// goose/ui/node_modules by walking up from there instead of from ui/src/,
// keeping the old renderer on its own dependencies. A resolution under goose's
// src/ is redirected to the ui/src/ copy whenever one exists there.
const repoUiSrc = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const gooseSrc = resolve("src"); // cwd is goose/ui/desktop during the build.
function relFromDir(baseDir, absPath) {
  const rel = relative(baseDir, absPath);
  return rel.startsWith("..") ? null : rel;
}
// Vite names modules with forward slashes on every system; a Windows path must match them.
const slashes = p => p.replaceAll("\\", "/");
function isFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

// Patch only the Gecko build. Keep the pinned Electron checkout pristine.
const stage = mkdtempSync(join(tmpdir(), "skink-renderer-"));
process.on("exit", () => rmSync(stage, { recursive: true, force: true }));
const patch = fileURLToPath(new URL("gecko.patch", import.meta.url));
const overrides = new Map();
for (const [, name] of readFileSync(patch, "utf8").matchAll(/^--- a\/(src\/.*)$/gm)) {
  const overlay = join(repoUiSrc, name.slice("src/".length));
  const source = isFile(overlay) ? overlay : name;
  const target = join(stage, name);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  overrides.set(slashes(resolve(source)), target);
}
execFileSync("git", ["apply", patch], { cwd: stage });

function omit(source, start, end, replacement = "") {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error("Renderer changed: " + start);
  return source.slice(0, from) + replacement + source.slice(to);
}

function replace(source, before, after) {
  if (!source.includes(before)) throw new Error("Renderer changed: " + before);
  return source.replace(before, after);
}

await build({
  configFile: "vite.renderer.config.mts",
  base: "./",
  build: { outDir: process.argv[2], emptyOutDir: true },
  plugins: [{
    name: "skink-gecko",
    enforce: "pre",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        // MCP App frames load from the sandbox proxy (scripts/services/appProxy.js),
        // a loopback port chosen at startup.
        html = html.replace(/<script>[\s\S]*?<\/script>/, "")
          .replace(/content="default-src[^"]+"/, `content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-src http://127.0.0.1:*; form-action 'none'; base-uri 'none';"`);
        return replace(html, 'src="./src/renderer.tsx">', '>import "virtual:skink";');
      },
    },
    async resolveId(source, importer, options) {
      if (source === "virtual:skink") return "\0skink";
      // ui/src/wire/client.ts: the one typed implementation of the
      // SkinkRequest/SkinkResponse wire, which bridge.js (loaded as the
      // "\0skink" virtual module below) is a thin layer over.
      if (source === "skink-wire") return slashes(resolve("../../../ui/src/wire/client.ts"));
      const redirectIfOverlaid = (resolved) => {
        if (!resolved) return resolved;
        const [path, query = ""] = resolved.id.split("?");
        const rel = relFromDir(gooseSrc, path);
        if (rel === null) return resolved;
        const overlay = join(repoUiSrc, rel);
        return isFile(overlay) ? { ...resolved, id: slashes(overlay) + (query ? "?" + query : "") } : resolved;
      };
      const importerAbs = importer ? resolve(importer) : null;
      const importerRel = importerAbs ? relFromDir(repoUiSrc, importerAbs) : null;
      if (importerRel !== null) {
        if (source.startsWith(".")) {
          // The overlay wins when the sibling exists there for real.
          const direct = await this.resolve(source, importer, { ...options, skipSelf: true });
          if (direct) return direct;
          const viaGoose = await this.resolve(source, join(gooseSrc, importerRel), { ...options, skipSelf: true });
          return redirectIfOverlaid(viaGoose);
        }
        // A bare import needs goose/ui/node_modules, found only by walking
        // up from the goose tree.
        const viaGoose = await this.resolve(source, join(gooseSrc, importerRel), { ...options, skipSelf: true });
        return redirectIfOverlaid(viaGoose);
      }
      const direct = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (direct || !source.startsWith(".") || !importerAbs) return redirectIfOverlaid(direct);
      // A miss on a relative import from a goose-side importer: try the
      // same relative path from the overlay's mirror of that importer's own
      // directory, for a goose file (one gecko.patch touches, say)
      // importing a sibling that only exists as a new overlay file, with no
      // counterpart in the goose tree at all.
      const gooseImporterRel = relFromDir(gooseSrc, importerAbs);
      if (gooseImporterRel === null) return direct;
      const viaOverlay = await this.resolve(source, join(repoUiSrc, gooseImporterRel), { ...options, skipSelf: true });
      return redirectIfOverlaid(viaOverlay);
    },
    load(id) { if (id === "\0skink") return bridge + '\nwindow.electron.currentLevel = (await import("/src/acp/siteLevels.ts")).currentLevel; window.electron.agentMayDrivePane = (await import("/src/acp/paneControl.ts")).agentMayDrivePane; await import("/src/renderer.tsx");'; },
    transform(code, id) {
      // The bundle is built on the system it ships for.
      const mac = process.platform === "darwin";
      if (id.includes("/src/i18n/compiled/")) {
        const filename = id.slice(id.lastIndexOf("/") + 1);
        // "this Mac" (SKK-405) already says the right thing on macOS, so
        // this only runs off it. "this computer" (SKK-448) never said the
        // right thing anywhere, so it runs on every platform.
        if (!mac) code = swapDeviceWording(code, filename);
        const catalog = JSON.parse(swapComputerWording(code, filename, mac));
        // The first-run suggestions are disabled below. Don't ship their
        // unused prompts in the classic window's language bundles either.
        for (const key of Object.keys(catalog)) {
          if (key.startsWith("tryThese.")) delete catalog[key];
        }
        return JSON.stringify(catalog);
      }
      // English fallbacks behind the catalogs' device wording, on every system.
      const fallback = neutralFallbacks(code, id);
      const neutral = fallback !== code;
      code = fallback;
      if (id.endsWith("/src/components/Hub.tsx") || id.endsWith("/src/components/BaseChat.tsx")) {
        const hub = id.endsWith("/Hub.tsx");
        const place = hub ? "  const handleStartLiveVoice =" : "  const sessionLoaded =";
        const component = overrides.has(id) ? readFileSync(overrides.get(id), "utf8") : code;
        const source = hub ? component.replaceAll("initialMessage: { msg: userMessage, images }", "initialMessage: input") : component;
        return replace(source, place, `
  useEffect(() => {
    const receive = (e) => {
      if (${hub ? 'isCreatingSession || window.electron.currentChat' : '!isActiveSession || !session || chatState !== ChatState.Idle || acpRecovering || window.electron.currentChat !== sessionId'}) return;
      if (!document.querySelector('[data-testid=chat-input]') || e.defaultPrevented) return;
      e.preventDefault();
      const { words, id } = JSON.parse(e.detail);
      void handleSubmit({msg: words, images: [], skinkSpeech: id});
    };
    window.addEventListener("SkinkSpeech", receive);
    return () => window.removeEventListener("SkinkSpeech", receive);
  });
` + place);
      }
      if (id.endsWith("/src/components/McpApps/McpAppRenderer.tsx")) {
        // Each site's frames get their own sandbox origin (scripts/services/appProxy.js).
        const source = replace(code, "async function fetchMcpAppProxyUrl(csp: McpUiResourceCsp | null): Promise<string | null> {",
          "async function fetchMcpAppProxyUrl(csp: McpUiResourceCsp | null, site?: string): Promise<string | null> {");
        return replace(replace(source, "window.electron.getAcpUrl()", "window.electron.getAcpUrl(site)"),
          "fetchMcpAppProxyUrl(pendingCsp).then(", "fetchMcpAppProxyUrl(pendingCsp, siteOrigin).then(");
      }
      if (id.endsWith("/src/hooks/useChatSession.ts")) {
        const place = "      const messagesForStore = clearsConversation";
        return replace(code, place, `      if (input.skinkSpeech) newMessage.skinkSpeech = input.skinkSpeech;
` + place);
      }
      if (id.endsWith("/src/components/settings/app/MemoryCard.tsx")) {
        const source = replace(code, "  const intl = useIntl();", `
  const intl = useIntl();
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [working, setWorking] = useState(false);
  async function changeMemory(copy: boolean) {
    setWorking(true);
    try {
      if (copy) {
        await window.electron.memory.adopt();
        setState(prev => prev ? {...prev, canAdopt:false} : prev);
        setNotice("Copied. Turn on memory to use the copy. The original is unchanged.");
      } else {
        const result = await window.electron.memory.forget(query);
        setNotice(result);
        setQuery("");
      }
    } catch {
      setNotice(copy ? "Could not copy memory. The original is unchanged." : "Could not forget that memory.");
    } finally { setWorking(false); }
  }`);
        const toggle = replace(source, "    await setMemoryBackend(checked);", `
    setNotice("");
    try {
      await setMemoryBackend(checked);
    } catch {
      setState(prev => prev ? {...prev, enabled:!checked} : prev);
      setNotice("Memory settings could not be changed. Please try again.");
    }`);
        return replace(toggle, "        {renderStatus()}", `
        <p className="text-sm text-text-muted">Other local clients using this Skink can recall and save memories while memory is on.</p>
        {state?.canAdopt && <Button disabled={working} onClick={() => changeMemory(true)}>Copy memory from this browser profile</Button>}
        {renderStatus()}
        {enabled && state?.server === "ready" && <div className="flex gap-2">
          <input className="min-w-0 flex-1 bg-transparent" aria-label="Memory to forget" placeholder="What should Skink forget?"
            maxLength={1000} value={query} onChange={e => setQuery(e.target.value)} />
          <Button disabled={working || !query.trim()} onClick={() => changeMemory(false)}>Forget</Button>
        </div>}
        {notice && <p role="status">{notice}</p>}`);
      }
      // The renderer caches settings for a chat. Recheck its destination
      // before using saved site notes, even when settings were cached locally.
      if (id.endsWith("/src/skink/memory/memoryBridge.ts")) {
        return replace(code, "export function getSessionMemorySettings(sessionId: string): Promise<MemorySettings> {",
          `export async function getSessionMemorySettings(sessionId: string): Promise<MemorySettings> {
  if (!(await window.electron.chatLocalMemory(sessionId).catch(() => false))) return OFF_SETTINGS;`);
      }
      if (id.endsWith("/src/acp/webPane.ts")) {
        const run = "    return await runSiteToolTool(sessionId, args, callId, siteToolsHost);";
        return replace(readFileSync(overrides.get(id), "utf8"), run,
          '    if (!(await learnedMapsOn(sessionId))) return {text:"Saved tools unavailable.", isError:true};\n' + run);
      }
      if (id.endsWith("/src/skink/memory/turnMemory.ts")) {
        // Keep the typed-message claim and disclosure exception. The agent
        // supplies its own context and writes once after a successful turn.
        const withReceipts = replace(code, "bridge.noteTyped(sessionId, claimed.text)",
          "bridge.noteTyped(sessionId, claimed.text, message.id)") +
          '\nwindow.electron.on("memory.receipt", ([id, records]) => rememberRecall(id, records));\n';
        const source = omit(withReceipts, "  const settings = await getSessionMemorySettings(sessionId);",
          "  return memories.map(memoryResourceBlock);");
        return omit(replace(source, "  return memories.map(memoryResourceBlock);", "  return [];"),
          "  void getSessionMemorySettings(sessionId).then", "\n}");
      }
      if (id.endsWith("/src/acp/prompt.ts")) {
        const place = "      prompt: [...recallBlocks,";
        return replace(code, place, `      ...(message.skinkSpeech ? { _meta: { skinkSpeech: message.skinkSpeech } } : {}),
` + place);
      }
      if (id.endsWith("/src/components/settings/providers/ProviderGrid.tsx")) {
        // goose saves this card's sign-in as a custom provider, which the agent
        // can't do, so Otari's key would be made and then lost. Signing in is on
        // the Welcome screen and in Web search.
        return replace(code, "!isOnboarding && otariCardMatches(query, otari.saved)", "false");
      }
      if (id.endsWith("/src/components/ToolCallWithResponse.tsx"))
        return replace(code, "onClick={toggleExpand}", 'data-testid="tool-disclosure" aria-expanded={isExpanded} onClick={toggleExpand}');
      if (id.endsWith("/src/components/ChatInput.tsx"))
        return omit(omit(readFileSync(overrides.get(id), "utf8"), "{/* Left: working directory", "{/* Spacer */}"),
          "{/* Right: extension selector */}", "{liveVoice && (", "</>)}")
          .replace('data-testid="chat-input"', 'data-testid="chat-input" aria-label={intl.formatMessage(i18n.consumerPlaceholder)}')
          .replace("disabled={isTranscribing}", 'data-testid="voice-dictation" aria-pressed={isRecording} disabled={isTranscribing}');
      if (/\/src\/acp\/(pageGrants|siteLevels|toolGrants)\.ts$/.test(id)) {
        const source = overrides.has(id) ? readFileSync(overrides.get(id), "utf8") : code;
        return source.replaceAll("localStorage.getItem(", "window.electron.permissions.getItem(")
          .replaceAll("localStorage.setItem(", "window.electron.permissions.setItem(");
      }
      if (id.endsWith("/settings/models/bottom_bar/ModelsBottomBar.tsx")) {
        const picker = readFileSync(new URL("ChatModel.tsx", import.meta.url), "utf8");
        const source = onThisComputerSource(readFileSync(overrides.get(id), "utf8"), mac);
        return replace(source, "export default function ModelsBottomBar({",
          picker + `
export default function ModelsBottomBar(props: ModelsBottomBarProps) {
  return props.sessionId ? <ChatModel key={props.sessionId} {...props} /> : <DefaultModel {...props} />;
}
function DefaultModel({`);
      }
      if (overrides.has(id)) return readFileSync(overrides.get(id), "utf8");
      if (id.endsWith("/src/components/onboarding/OnboardingGuard.tsx"))
        return replace(code, "max-w-2xl w-full mx-auto", "max-w-5xl w-full mx-auto");
      if (id.endsWith("/src/components/onboarding/ProviderSelector.tsx")) {
        return readFileSync(new URL("ProviderSelector.tsx", import.meta.url), "utf8");
      }
      if (id.endsWith("/SuggestedLocalModel.tsx"))
        return code.replaceAll("onClick={onChooseOtari}", "hidden");
      // Pure upstream components with no other override: English's
      // defaultMessage literal (see deviceWording.mjs) is the only thing
      // naming "this computer" here, on every platform.
      if (id.endsWith("/src/components/MessageList.tsx"))
        return onThisComputerSource(code, mac);
      if (id.endsWith("/src/components/settings/models/subcomponents/SwitchModelModal.tsx"))
        return localModelsDescriptionSource(code, mac);
      if (id.endsWith("/src/components/onboarding/OnboardingSuccess.tsx"))
        return onThisComputerSource(replace(code, "<CeilingQuestion />", ""), mac);
      if (id.endsWith("/src/components/Layout/NavigationPanel.tsx"))
        return replace(replace(code, "return appsExtensionEnabled;", "return false;"),
          "return developerModeEnabled;", "return false;");
      if (id.endsWith("/src/components/settings/SettingsView.tsx"))
        return code.replace(/<TabsTrigger\s+value="(sharing|prompts|keyboard|auth|websites)"[\s\S]*?<\/TabsTrigger>/g, "");
      if (id.endsWith("/src/components/settings/chat/ChatSettingsSection.tsx"))
        return `
          import { DictationSettings } from "../dictation/DictationSettings";
          import { LiveVoiceSettings } from "./LiveVoiceSettings";
          export default function ChatSettingsSection() {
            return <div className="space-y-4"><p>Dictation sends audio to the provider you choose. Live voice uses your OpenAI dictation key and starts a separate conversation without chat history or tools.</p><LiveVoiceSettings /><DictationSettings /></div>;
          }`;
      if (id.endsWith("/src/components/sessions/SessionListView.tsx")) {
        // The native store supports rename and confirmed deletion only.
        const button = handler => '<button\n            onClick={' + handler + '}';
        code = omit(code, button("handleOpenInNewWindowClick"), button("handleEditClick"));
        code = omit(code, button("handleDuplicateClick"), button("handleDeleteClick"));
        code = omit(code, '<DropdownMenu>', '</div>\n      </Card>');
        code = omit(code, '<div className="flex items-center gap-2">\n                  <Button',
          '<div className="flex-1 min-h-0 relative">', '</div></div></div>');
        code = omit(code, '<input\n        ref={fileInputRef}', '<EditSessionModal');
        return replace(code, 'opacity-0 group-hover:opacity-100 has-data-[state=open]:opacity-100 transition-opacity', '');
      }
      if (id.endsWith("/src/components/SessionActionsHeader.tsx"))
        return omit(code, '<DropdownMenuItem disabled={isDuplicating}', '</DropdownMenuContent>');
      if (id.endsWith("/src/skink/firstRun/TryThese.tsx")) return "export default function TryThese(){return null}";
      if (id.endsWith("/src/components/settings/app/ListeningCard.tsx"))
        return readFileSync(new URL("OtariSearch.tsx", import.meta.url), "utf8");
      if (id.endsWith("/src/components/settings/app/AppSettingsSection.tsx")) {
        const app = omit(code, '<div className="flex items-center justify-between">', "{/* Developer mode */}");
        return omit(app, '<Card className="rounded-lg">\n        <CardHeader className="pb-0">\n          <CardTitle className="mb-1">{intl.formatMessage(i18n.helpTitle)}', "{/* Version Section")
          .replace("import ListeningCard", "import OtariSearch")
          .replace("<ListeningCard />", "<OtariSearch />")
          .replace("<MemoryCard />", '{window.appConfig.get("localMemory") && <MemoryCard />}');
      }
      if (id.endsWith("/src/styles/main.css")) return code.replace(/@font-face\s*\{[^}]*cash-f\.squarecdn\.com[^}]*\}/g, "") + `
        :focus-visible {
          outline: 2px solid light-dark(#0959c7, #87c5ff);
          outline-offset: 2px;
        }
        @media (forced-colors: active) {
          :focus-visible { outline-color: Highlight; }
        }
      `;
      if (neutral) return code;
    },
  }],
});
