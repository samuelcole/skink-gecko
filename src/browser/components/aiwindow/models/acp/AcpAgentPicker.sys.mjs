/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// SKK-301 unit 6: Smart Window's settings list the ACP agents this Mac
// actually has, instead of asking for a raw command. Choosing one writes the
// same prefs AcpAgent.sys.mjs already reads (command/args/env/agentName/
// sharedService/enabled), so that module needs no change. Detection only
// ever looks at the filesystem - it never runs a found binary.

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  AcpAgent: "moz-src:///browser/components/aiwindow/models/acp/AcpAgent.sys.mjs",
});

// ChromeUtils.importESModule caches by URL, so calling this on every
// detect() is cheap; declareLazy's key must match an export's own name,
// which "isAvailable" (deliberately generic in AcpSharedServiceConnection)
// doesn't.
function sharedServiceModule() {
  return ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/acp/AcpSharedServiceConnection.sys.mjs"
  );
}

const NONE_ID = "none";
const CUSTOM_ID = "custom";
const SKINK_ID = "skink";
const GOOSE_ID = "goose";
const CLAUDE_CODE_ID = "claude-code";

const ACP_PREF = "browser.smartwindow.acp.enabled";
const COMMAND_PREF = "browser.smartwindow.acp.command";
const ARGS_PREF = "browser.smartwindow.acp.args";
const ENV_PREF = "browser.smartwindow.acp.env";
const NAME_PREF = "browser.smartwindow.acp.agentName";
const SHARED_SERVICE_PREF = "browser.smartwindow.acp.sharedService";
// Test-only: a colon-joined list of directories that replaces PATH and the
// usual install locations below, so a check's fake binaries are all
// detect() ever finds, whatever is really installed on the machine running
// the check. Unset (the default) in production.
const SEARCH_DIRS_OVERRIDE_PREF =
  "browser.smartwindow.acp.agentSearchDirsOverride";

function home() {
  return Services.dirsvc.get("Home", Ci.nsIFile).path;
}

/**
 * Directories a binary installed on this Mac is likely to sit in, beyond
 * whatever PATH Firefox itself was started with - which is minimal when
 * Firefox is launched from Finder rather than a shell.
 */
function extraSearchDirs() {
  const dirs = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    PathUtils.join(home(), ".local", "bin"),
    PathUtils.join(home(), ".cargo", "bin"),
  ];
  const npmPrefix = Services.env.get("NPM_CONFIG_PREFIX");
  if (npmPrefix) {
    dirs.push(PathUtils.join(npmPrefix, "bin"));
  }
  return dirs;
}

function searchDirs() {
  const override = Services.prefs.getStringPref(SEARCH_DIRS_OVERRIDE_PREF, "");
  if (override) {
    return override.split(":").filter(Boolean);
  }
  const pathDirs = (Services.env.get("PATH") ?? "").split(":").filter(Boolean);
  return [...pathDirs, ...extraSearchDirs()];
}

/**
 * Finds a named binary by looking, never by running it: Firefox's own PATH
 * first, then the usual install locations. Returns the first regular file
 * found, or null.
 */
async function findBinary(name) {
  const seen = new Set();
  for (const dir of searchDirs()) {
    if (!dir || seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    const candidate = PathUtils.join(dir, name);
    try {
      const info = await IOUtils.stat(candidate);
      if (info.type === "regular") {
        return candidate;
      }
    } catch {
      // Not there; keep looking.
    }
  }
  return null;
}

/**
 * The environment a locally spawned agent needs to find its own config and
 * login the way it would from a shell - Connection.start() in AcpAgent.sys.mjs
 * passes exactly this object as the child's whole environment, nothing more.
 */
function runtimeEnv() {
  const env = {};
  for (const key of ["HOME", "PATH", "USER"]) {
    const val = Services.env.get(key);
    if (val) {
      env[key] = val;
    }
  }
  return env;
}

/**
 * The agents this Mac actually has, each ready to write straight into the
 * ACP prefs AcpAgent.sys.mjs reads. Order is display order.
 *
 * @returns {Promise<Array<{id: string, l10nId: string, sharedService: boolean, command: string, args: string[], env: object, agentName: string}>>}
 */
async function detect() {
  const found = [];
  if (await sharedServiceModule().isAvailable()) {
    found.push({
      id: SKINK_ID,
      l10nId: "smart-window-agent-skink",
      sharedService: true,
      command: "",
      args: [],
      env: {},
      agentName: "Skink",
    });
  }
  const goose = await findBinary("goose");
  if (goose) {
    found.push({
      id: GOOSE_ID,
      l10nId: "smart-window-agent-goose",
      sharedService: false,
      command: goose,
      args: ["acp"],
      env: runtimeEnv(),
      agentName: "goose",
    });
  }
  // The ACP adapter Claude Code ships as (@agentclientprotocol/claude-agent-acp);
  // its own bin name, not "claude" (Claude Code's own CLI doesn't speak ACP).
  const claudeCode = await findBinary("claude-agent-acp");
  if (claudeCode) {
    found.push({
      id: CLAUDE_CODE_ID,
      l10nId: "smart-window-agent-claude-code",
      sharedService: false,
      command: claudeCode,
      args: [],
      env: runtimeEnv(),
      agentName: "Claude Code",
    });
  }
  return found;
}

/**
 * Which radio option matches the prefs as they stand: "none" (ACP off),
 * one of detected's ids (prefs match that candidate exactly), or "custom"
 * (ACP on with a command detect() doesn't recognize).
 *
 * @param {Array<object>} detected - detect()'s result
 */
function currentChoiceId(detected) {
  if (!Services.prefs.getBoolPref(ACP_PREF, false)) {
    return NONE_ID;
  }
  if (Services.prefs.getBoolPref(SHARED_SERVICE_PREF, false)) {
    return detected.some(a => a.id === SKINK_ID) ? SKINK_ID : CUSTOM_ID;
  }
  const command = Services.prefs.getStringPref(COMMAND_PREF, "");
  const match = detected.find(a => !a.sharedService && a.command === command);
  return match ? match.id : CUSTOM_ID;
}

/**
 * Writes the prefs for the user's choice, then ends any live agent
 * connection - a chat turn already in flight must not reach the old agent
 * once the choice changes. Prefs are written first so that shutdown()'s own
 * chip refresh (it tells every open chat to re-check now) already sees the
 * new choice, not the one being replaced. "custom" leaves today's raw
 * command, args and env untouched; only "none" and a detected id overwrite
 * them.
 *
 * @param {string} id - NONE_ID, CUSTOM_ID, or one of detected's ids
 * @param {Array<object>} detected - detect()'s result
 */
function choose(id, detected) {
  if (id === NONE_ID) {
    Services.prefs.setBoolPref(ACP_PREF, false);
  } else if (id === CUSTOM_ID) {
    Services.prefs.setBoolPref(SHARED_SERVICE_PREF, false);
    Services.prefs.setBoolPref(ACP_PREF, true);
  } else {
    const agent = detected.find(a => a.id === id);
    if (!agent) {
      return;
    }
    Services.prefs.setBoolPref(SHARED_SERVICE_PREF, agent.sharedService);
    Services.prefs.setStringPref(COMMAND_PREF, agent.command);
    Services.prefs.setStringPref(ARGS_PREF, JSON.stringify(agent.args));
    Services.prefs.setStringPref(ENV_PREF, JSON.stringify(agent.env));
    Services.prefs.setStringPref(NAME_PREF, agent.agentName);
    Services.prefs.setBoolPref(ACP_PREF, true);
  }
  lazy.AcpAgent.shutdown();
}

// A single namespace export, like AcpAgent's own, so a one-string
// declareLazy entry (keyed "AcpAgentPicker") can find it.
export const AcpAgentPicker = {
  NONE_ID,
  CUSTOM_ID,
  detect,
  currentChoiceId,
  choose,
};
