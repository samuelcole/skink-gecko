/* A page as a screen reader hears it, for webpane_snapshot: roles, names,
 * values and states, one line each, with a ref on what Skink can point at.
 * The format is goose's (ui/src/webPaneAxTree.ts), read from Firefox's own
 * accessibility tree. Nothing here changes the page.
 *
 * Never keep an nsIAccessible past a read: while one is alive, accessibility
 * stays on for the page's whole process. Refs keep the page's own elements. */

const MAX_NAME_CHARS = 200;
const MAX_NESTING = 400;
const MAX_LINK_URL_CHARS = 400;
// Wrappers that only group other things. Their children show in their place.
const FLATTENED = new Set(["", "generic", "none", "presentation"]);
// Firefox names these after everything inside them, which the lines below say
// again, and joins it: a struck-out $9.99 with raised cents reads "$999".
const NAMED_BY_CONTENT = new Set(["listitem", "row", "cell", "gridcell", "label", "paragraph", "term", "definition"]);
const TRACKING = new Set(["fbclid", "gclid", "gclsrc", "dclid", "msclkid", "yclid", "_ga", "ref_src", "spm",
  "mc_cid", "mc_eid", "igshid"]);

const quote = text => {
  const clean = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(clean.length > MAX_NAME_CHARS ? clean.slice(0, MAX_NAME_CHARS) + "…" : clean);
};

// Filters the query as written: URLSearchParams would re-encode what's left.
function withoutTracking(search) {
  if (!search) return "";
  const parts = search.slice(1).split("&");
  const kept = parts.filter(part => {
    try {
      const key = decodeURIComponent(part.split("=", 1)[0].replace(/\+/g, " ")).toLowerCase();
      return !key.startsWith("utm_") && !TRACKING.has(key);
    } catch {
      return true;
    }
  });
  if (kept.length === parts.length) return search;
  return kept.length ? "?" + kept.join("&") : "";
}

/** A link's address without tracking. Nothing for a jump within the page, or
 * for one too long to show: a cut address would open a page that isn't there. */
export function linkAddress(href, pageUrl) {
  const url = URL.parse(href, pageUrl || undefined);
  if (!url || !["http:", "https:"].includes(url.protocol)) return "";
  const search = withoutTracking(url.search);
  const page = URL.parse(pageUrl);
  if (page && (url.hash || url.href.endsWith("#")) && url.origin === page.origin &&
      url.pathname === page.pathname && search === withoutTracking(page.search)) return "";
  // Escaped past the host, so a page can't write a "[ref=e3]" of its own.
  const head = url.href.slice(0, url.href.indexOf("/", url.protocol.length + 2));
  const address = head + (url.pathname + search + url.hash).replace(/\[/g, "%5B").replace(/\]/g, "%5D");
  return address.length > MAX_LINK_URL_CHARS ? "" : address;
}

/** What a password or card field holds is never read, its length included. */
export function secretField(el) {
  return el?.localName === "input" && (el.type === "password" ||
    /(^|\s)(cc-\S+|current-password|new-password|one-time-code)(\s|$)/i.test(el.getAttribute("autocomplete") || ""));
}

/**
 * read(node) gives {role, name, value, states, element, text, skip} and
 * children(node) its children: the two places that touch Firefox.
 * Stops at `limit` characters or once `now()` passes `until`, says which, and
 * returns what it had: `stopped` is "", "length", "time" or "depth".
 */
export function formatTree(root, { read, children, pageUrl = "", firstRef = 1, limit = 1_000_000,
    until = Infinity, now = () => 0, withRefs = true }) {
  const lines = [], refs = new Map();
  let length = 0, seen = 0, stopped = "", lastHeading;

  const emit = (line, target) => {
    const ref = target && `e${firstRef + refs.size}`;
    const full = ref ? `${line} [ref=${ref}]` : line;
    if (length + full.length + 1 > limit) {
      stopped = "length";
      return false;
    }
    lines.push(full);
    length += full.length + 1;
    if (ref) refs.set(ref, target);
    return true;
  };

  const visit = (node, depth, parentName, nesting) => {
    if (nesting > MAX_NESTING) {
      stopped ||= "depth"; // this branch only: the rest of the page still shows
      return true;
    }
    if (++seen % 32 === 0 && now() > until) {
      stopped = "time";
      return false;
    }
    const { role, name, value, states, element, text, skip } = read(node);
    if (skip) return true;
    const inside = (childDepth, inherited) => {
      for (const child of children(node)) {
        if (!visit(child, childDepth, inherited, nesting + 1)) return false;
      }
      return true;
    };
    const indent = "  ".repeat(depth);
    if (text) {
      return !name.trim() || name.trim() === parentName.trim() || emit(`${indent}- text ${quote(name)}`);
    }
    if (FLATTENED.has(role)) return inside(depth, parentName);
    const secret = secretField(element);
    const shown = NAMED_BY_CONTENT.has(role) ? "" : name;
    const address = role === "link" && element?.href ? linkAddress(String(element.href), pageUrl) : "";
    const line = `${indent}- ${role}` + (shown ? ` ${quote(shown)}` : "") +
      (value && value !== name && role !== "link" && !secret ? ` value=${quote(value)}` : "") +
      states.map(state => ` [${state}]`).join("") + (address ? ` -> ${address}` : "");
    const target = withRefs && element && role !== "document" ?
      { el: element, role, name: shown, ...(lastHeading ? { under: lastHeading } : {}) } : undefined;
    if (!emit(line, target)) return false;
    if (role === "heading" && name) lastHeading = name;
    // A field's text is its value: shown above, or not at all.
    return ["input", "textarea", "select"].includes(element?.localName) || inside(depth + 1, shown);
  };

  visit(root, 0, "", 0);
  return { outline: lines.join("\n"), refs, stopped };
}

// skink-agent cuts a tool result at 12,288 bytes (tool_context.h), so what one
// call returns has to stay under that with its header, in any script.
const MAX_SHOWN_BYTES = 10_000;
const bytes = text => new TextEncoder().encode(text).length;
const clip = (text, max) => {
  if (bytes(text) <= max) return text;
  let out = "";
  let used = 3; // the ellipsis
  for (const char of text) {
    used += bytes(char);
    if (used > max) break;
    out += char;
  }
  return out + "…";
};

/** A long outline in parts of whole lines, each named by its first headings. */
export function outlineParts(outline, size = MAX_SHOWN_BYTES) {
  const chunks = [];
  let current = [], length = 0;
  const flush = () => {
    if (current.length) chunks.push(current);
    current = [];
    length = 0;
  };
  for (const line of outline.split("\n")) {
    // A heading starts a new part once this one is mostly full.
    const more = bytes(line) + 1;
    if (length + more > size || (length > size / 2 && /^\s*- heading "/.test(line))) flush();
    current.push(line);
    length += more;
  }
  flush();
  return chunks.map(lines => {
    const headings = lines.map(line => line.match(/^\s*- heading ("(?:[^"\\]|\\.)*")/)?.[1]).filter(Boolean).map(name => JSON.parse(name));
    return { text: lines.join("\n"), about: headings.length ?
      `headings ${headings.slice(0, 4).join("; ")}${headings.length > 4 ? "; …" : ""}` : `starts ${lines[0].trim().slice(0, 80)}` };
  });
}

/** The list of parts, short enough to arrive whole however many there are. */
export function outlineIndex(parts, size = MAX_SHOWN_BYTES) {
  const each = Math.min(200, Math.floor(size / parts.length) - 12); // "Part 123: " and its line end
  return parts.map((part, i) => `Part ${i + 1}: ${clip(part.about, each)}`).join("\n");
}

/** The states goose's outline shows, from Firefox's bits. */
export function stateNames(bits, S, { role, level }) {
  const on = bit => !!(bits & bit);
  const out = [];
  if (role === "heading" && level) out.push(`level=${level}`);
  if (on(S.STATE_CHECKABLE)) out.push(on(S.STATE_MIXED) ? "checked=mixed" : on(S.STATE_CHECKED) ? "checked" : "checked=false");
  if (on(S.STATE_PRESSED)) out.push("pressed");
  if (on(S.STATE_SELECTED)) out.push("selected");
  if (on(S.STATE_EXPANDED)) out.push("expanded");
  else if (on(S.STATE_COLLAPSED)) out.push("expanded=false");
  if (on(S.STATE_UNAVAILABLE)) out.push("disabled");
  if (on(S.STATE_REQUIRED)) out.push("required");
  if (on(S.STATE_INVALID)) out.push("invalid");
  return out;
}

/**
 * Reads the document this actor belongs to. Accessibility is on in this
 * process only while the read runs, unless something else has it on: Firefox
 * counts its users, so letting go here can't switch off a screen reader's.
 */
export async function readOutline(document, { firstRef = 1, limit, ms = 400, withRefs } = {}) {
  const win = document.defaultView;
  const { nsIAccessibleRole: R, nsIAccessibleStates: S } = Ci;
  const service = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
  let root = service.getAccessibleFor(document);
  // The tree is built just after it's asked for. A page that's still loading
  // is read as it stands: some never finish.
  for (let i = 0; i < 100 && !root?.childCount; i++) {
    await new Promise(resolve => win.setTimeout(resolve, 5));
    root = service.getAccessibleFor(document);
  }
  if (!root) return null;
  const read = acc => {
    const kind = acc.role;
    if (kind === R.ROLE_LISTITEM_MARKER || kind === R.ROLE_WHITESPACE) return { skip: true };
    if (kind === R.ROLE_TEXT_LEAF || kind === R.ROLE_STATICTEXT) return { text: true, name: acc.name || "" };
    const node = acc.DOMNode;
    const element = node?.nodeType === 1 && node.ownerDocument === document ? node : undefined;
    const role = kind === R.ROLE_DOCUMENT ? "document" : acc.computedARIARole;
    const bits = {}, extra = {};
    acc.getState(bits, extra);
    let level;
    if (role === "heading") {
      try {
        level = acc.attributes.getStringProperty("level");
      } catch {}
    }
    return { role, name: acc.name || "", value: secretField(element) ? "" : acc.value || "", element,
      states: stateNames(bits.value, S, { role, level }) };
  };
  function* children(acc) {
    for (let child = acc.firstChild; child; child = child.nextSibling) yield child;
  }
  return formatTree(root, { read, children, pageUrl: document.documentURI, firstRef, limit, withRefs,
    until: win.performance.now() + ms, now: () => win.performance.now() });
}
