/* The page's side of clicking and typing: what an element is, whether using it
 * must ask the person, and doing one step to it. skink-agent decides; this
 * describes the page as it is now, and refuses a step if anything about its
 * target differs from what was decided on. The rules read structure, never
 * words, so they hold in any language. They began as goose's
 * (ui/src/webPaneAct.ts). */

import { cardNumber, conceal, plain, privateFields, readNode, secretField } from "resource:///actors/SkinkOutline.sys.mjs";

const ACTIVE = "a[href],button,input,select,textarea,label,summary,[contenteditable]";
const TEXT_TYPES = new Set(["text", "search", "tel", "url", "email", "number"]);
// Typed whole, as the page gets them: 2027-01-14, 14:30.
const TIME_TYPES = new Set(["date", "time", "datetime-local", "month", "week"]);
// Pressing Enter in these doesn't send the form they're in.
const NO_ENTER = new Set(["button", "checkbox", "radio", "file", "reset", "hidden", "range", "color"]);
const KEYS = { Enter: 13, Escape: 27, Tab: 9, Space: 32, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 };
const FACTS = ["role", "name", "nameVersion", "under", "secret", "goes", "alike", "nth", "near", "clickAlwaysAsks", "enterAlwaysAsks"];
const nameSalts = new WeakMap();

// The readable name is shortened. Bind approval to the full redacted names
// without sending them or retaining them in chrome. The agent echoes this fact.
function versionOfName(document, names) {
  let salt = nameSalts.get(document);
  if (!salt) nameSalts.set(document, salt = Services.uuid.generateUUID().toString());
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(hash.SHA256);
  const bytes = new TextEncoder().encode(JSON.stringify([salt, ...names]));
  hash.update(bytes, bytes.length);
  return hash.finish(true);
}
const SHOW_MS = 400;

/** What a click on `el` really uses: the button around an icon, or the field a label is for. */
export function used(el) {
  const active = el.closest(ACTIVE);
  return (active?.localName === "label" && active.control) || active || el;
}

/** Whether the person could see it. Only what's plainly out of sight counts as
 * hidden: something covered, or in doubt, counts as there. */
export function inSight(el) {
  if (el.localName === "input" && el.type === "hidden") return false;
  if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
  const box = el.getBoundingClientRect(), win = el.ownerDocument.defaultView;
  if (!box.width || !box.height) return false;
  // Off the page's top or left edge, where no scrolling reaches.
  return box.right + win.scrollX > 0 && box.bottom + win.scrollY > 0;
}

/** false, "form" (it sends one) or "sensitive" (it's beside a password, card or payment field). */
export function alwaysAsks(el, key) {
  const target = used(el);
  const tag = target.localName, type = target.type;
  const form = target.form ?? target.closest("form");
  const button = tag === "button" || (tag === "input" && ["submit", "image", "button", "reset"].includes(type));
  // Enter in a field sends its form with the form's own first button.
  const fromField = key === "Enter" && tag === "input" && !NO_ENTER.has(type) && !button;
  const sender = fromField ? [...(form?.elements ?? [])].find(e => e.type === "submit") ?? target : target;
  if (form && (fromField || ["submit", "image"].includes(sender.type))) {
    const method = sender.getAttribute("formmethod") ?? form.getAttribute("method") ?? "get";
    if (method.trim().toLowerCase() === "post") return "form";
  }
  // Here Enter is a line break, which many message boxes send on. Typing one asks too.
  if (key === "Enter" && (tag === "textarea" || target.isContentEditable)) return "form";
  const page = target.ownerDocument;
  // With no form, the whole page counts, fields inside its components too.
  const trees = form ? [form] : [page, ...page.getConnectedShadowRoots()];
  const fields = form ? [...form.elements, ...form.querySelectorAll("[autocomplete]")] : trees.flatMap(tree => [...tree.querySelectorAll("input,select,textarea")]);
  if (fields.some(field => secretField(field) && inSight(field))) return "sensitive";
  const pays = frame => frame.hasAttribute("allowpaymentrequest") || /(^|[\s;])payment(\s|;|$)/i.test(frame.getAttribute("allow") ?? "");
  return trees.flatMap(tree => [...tree.querySelectorAll("iframe")]).some(frame => pays(frame) && inSight(frame)) ? "sensitive" : false;
}

// Without marks that nobody sees, or that turn the words around them, and
// without the letters icon fonts draw their pictures with. In one Unicode
// form, so an accent stored as a letter and one stored apart still match.
// \p{Default_Ignorable_Code_Point} covers most of what leaves nothing to see
// (joiners, selectors, Hangul fillers); a blank braille cell isn't in it.
const clean = text => plain(text ?? "").normalize("NFC")
  .replace(/[\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}\u2800]/gu, "").replace(/\s+/g, " ").trim();
// What Firefox shows for an entry, never just the label attribute: that stays
// empty on screen only when it's absent, not when it's there but blank.
// (`renderedLabel` is chrome-only; a plain object in a test has none.)
const labelOf = option => option.renderedLabel ?? option.label;
// Cut where it has to be, and it shows.
const cut = (text, most) => text.length > most ? text.slice(0, most - 1).replace(/[\ud800-\udbff]$/, "").trimEnd() + "…" : text;
const inView = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });

function headingAbove(el, hidden) {
  let last = "";
  for (const heading of el.ownerDocument.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")) {
    if (!(heading.compareDocumentPosition(el) & 4)) break; // 4: el follows it
    if (inView(heading)) last = clean(conceal(heading.innerText ?? "", hidden)) || last;
  }
  return cut(last, 160);
}

// What's written on a button made from an input: its value, or Firefox's own
// word when it has none. A picture's own words are the nearest there is.
const FORM_WORDS = "chrome://global/locale/layout/HtmlForm.properties";
const onButton = el => el.type === "image" ? el.alt : el.hasAttribute("value") || el.type === "button" ? el.value
  : Services.strings.createBundle(FORM_WORDS).GetStringFromName(el.type === "reset" ? "Reset" : "Submit");

// A page can label a button "Show details" and write "Buy for $40" on it, or
// name a field one thing for a screen reader and another beside it. The person
// sees what's written, so that comes first when the label differs: one with the
// same words in it can still say the opposite, "Pay" and "Don't pay". What a
// field is called does no harm, so there the label only has to have the words.
// "Country *" is the same field as "Country": the mark says it must be filled in,
// and a page often keeps it from a screen reader, or draws it with a style.
const unmarked = text => clean(text.replace(/^[\s*\u2217\uff0a]+|[\s*\u2217\uff0a]+$/gu, ""));
const comparedWords = text => text.replace(/\s+/g, " ").trim().toLowerCase();
const sameWords = (a, b) => comparedWords(a) === comparedWords(b);
function seen(el, name, hidden) {
  const field = ["input", "select", "textarea"].includes(el.localName);
  const written = ["submit", "button", "reset", "image"].includes(el.type), pressed = !field || written || ["checkbox", "radio"].includes(el.type);
  if (el.isContentEditable) return { name, words: "" };
  const label = field && [...(el.labels ?? [])].find(inView);
  // A wrapping label's innerText includes the entries themselves. Firefox's
  // accessible name excludes the list when reading its own label.
  if (el.localName === "select" && label?.contains(el)) return { name, words: "" };
  const text = el.localName === "input" && written ? onButton(el) : field ? label?.innerText : el.innerText;
  const words = clean(conceal(text ?? "", hidden, hidden.around.has(el) ? hidden.all : undefined)), short = cut(words, 100);
  const told = pressed ? sameWords(name, words) : name.toLowerCase().includes(unmarked(words).toLowerCase());
  return { name: !/[\p{L}\p{N}]/u.test(words) || told ? name : name ? `${short} (${name})` : short, words };
}

const PRESSED = "button,a[href],summary,[role=button],[role=link],[role=menuitem],[role=checkbox],input:is([type=submit],[type=button],[type=image],[type=checkbox])";
// Cheap enough to ask of every button on a page, which innerText isn't.
const called = el => (el.ariaLabel || el.textContent || el.value || "").replace(/\s+/g, " ").trim().toLowerCase();

/** The words in the largest part of the page around it that holds none of `others`. */
function rowOf(el, others, hidden) {
  let row = null;
  for (let place = el.parentElement; place && !place.matches("body,html") && !others.some(other => place.contains(other)); place = place.parentElement) row = place;
  if (!row) return "";
  let words = row.innerText ?? "";
  for (const button of row.querySelectorAll(PRESSED)) if (!button.matches("a[href],[role=link]") || button === el) words = words.replace(button.innerText || "\0", " ");
  return cut(clean(conceal(words, hidden, hidden.around.has(row) ? hidden.all : undefined)), 80);
}

/**
 * How many things to press go by this one's name, which of them it is, and the
 * words in its row if they tell it apart. A list can use the same button again
 * for another row, so these are compared too.
 */
export function alikeAs(el, hidden) {
  const own = called(el), alone = { alike: 1, nth: 1, near: "" };
  if (!el.matches?.(PRESSED)) return alone;
  const all = [];
  for (const one of el.getRootNode().querySelectorAll(PRESSED)) {
    if (one === el || (called(one) === own && inView(one))) all.push(one);
  }
  if (all.length < 2) return alone;
  const words = of => rowOf(of, all.filter(one => one !== of), hidden);
  // With so many, looking through every row would hold the page up. Its place
  // among them is always true.
  const near = all.length > 100 ? "" : words(el);
  return { alike: all.length, nth: all.indexOf(el) + 1, near: near && all.some(one => one !== el && words(one) === near) ? "" : near };
}

/** Outlines what a question is about, for as long as it's open. The page can
 * see this or take it away, so the question's words never rely on it. */
export function outline(els, mayScroll) {
  const [first] = els;
  if (mayScroll && first) {
    const box = first.getBoundingClientRect(), win = first.ownerDocument.defaultView;
    if (box.top < 0 || box.bottom > win.innerHeight || box.left < 0 || box.right > win.innerWidth)
      first.scrollIntoView({ block: "center", behavior: win.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  // Amber between two dark lines, so it shows on any page.
  const held = { outline: "3px solid #f5a623", outlineOffset: "1px", boxShadow: "0 0 0 1px #1c1c1c, 0 0 0 5px #1c1c1c" };
  const shown = els.map(el => el.animate([held, held], { duration: 1000, iterations: Infinity }));
  return () => { for (const one of shown) one.cancel(); };
}

/** The list this is, or is an entry of, if its entries all show: a click there
 * chooses one. What the page calls it doesn't count. */
export function openList(el) {
  const list = el.localName === "option" ? el.closest("select") : el;
  return list?.localName === "select" && (list.multiple || list.size > 1) ? list : null;
}

/** The element as it is now, or null if it can't be used or described. */
export function describe(el, service, hidden) {
  if (!el?.isConnected) return null;
  // These words reach the AI and the question, so they hide what the outline hides.
  hidden ??= privateFields(el.ownerDocument);
  const read = of => {
    const acc = service.getAccessibleFor(of);
    return acc && readNode(acc, el.ownerDocument, Ci.nsIAccessibleRole, Ci.nsIAccessibleStates, hidden);
  };
  const about = read(el);
  if (!about?.role) return null;
  const accessible = clean(about.name);
  const shown = seen(el, accessible, hidden);
  // Pressing a label presses what it's for, which may go by another name.
  const target = used(el);
  const other = el.localName === "label" && target !== el ? clean(read(target)?.name) : "";
  let name = shown.name;
  if (other && !sameWords(name, other)) name = name ? `${cut(name, 120)} (${other})` : other;
  // For clicks and arrows, classify the control the step actually touches.
  const open = openList(el) ?? openList(target);
  const list = open ?? (target.localName === "select" ? target : null);
  if (list) name = containsCard(name) ? "" : entry(name);
  // Whether this is a list is said from the element itself: a page's own role
  // never hides it, which matters for a closed one, whose AX role it could set.
  // `select` says the role came from a real <select>, never from a page's own
  // role on something else: a div with role="listbox" still reads "listbox",
  // but choose() can't act on it, so the agent must tell the two apart.
  const names = [accessible, shown.words, other];
  const nameVersion = versionOfName(el.ownerDocument, list ? names.map(word => containsCard(word) ? "" : word) : names);
  return { role: open ? (el.localName === "option" ? "option" : "listbox") : list ? "combobox" : about.role.slice(0, 64), name: cut(name, 256), nameVersion, under: headingAbove(el, hidden),
    secret: !!secretField(list ?? target), select: !!list,
    ...alikeAs(target, hidden),
    goes: target.localName === "a" ? String(target.href ?? "") : "", // never shown, only compared
    clickAlwaysAsks: alwaysAsks(el), enterAlwaysAsks: alwaysAsks(el, "Enter") };
}

// Not the page's own timer, which stops if the page goes: what waits on it would
// never end, and accessibility would never be let go of.
function sleep(ms) {
  const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Accessibility is off between looks, and Firefox builds its tree just after it's asked for.
async function tree(els) {
  const service = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
  for (let i = 0; i < 100 && els.some(el => el?.isConnected && !service.getAccessibleFor(el)); i++) await sleep(5);
  return service;
}

/**
 * The boxes beside a button that have nothing in them, by name: in its form, or
 * in the nearest part of the page that holds any. Only what's there to see: what
 * it means is for the AI and the person to judge. None that Skink can't fill.
 */
export function emptyBeside(el, hidden) {
  if (!el?.matches?.("button,summary,[role=button],input:is([type=submit],[type=image],[type=button])")) return [];
  const boxes = place => [...place.querySelectorAll("input,textarea,select")].filter(box =>
    (box.localName !== "input" || TEXT_TYPES.has(box.type) || TIME_TYPES.has(box.type)) && !box.disabled && !box.readOnly && !secretField(box) &&
    box.checkVisibility({ visibilityProperty: true }));
  let place = el.form, found = place ? boxes(place) : [];
  for (place = el.parentElement; !el.form && !found.length && place && !place.matches("body,main,[role=main],html"); place = place.parentElement) found = boxes(place);
  return found.filter(box => !box.value).slice(0, 5).map(box =>
    plain(conceal(box.labels?.[0]?.innerText || box.getAttribute("aria-label") || box.placeholder || "", hidden)).slice(0, 60) || "a box with no name");
}

/** What a field without a name has in it, to tell it by. Nothing private. */
export function holds(el, name, hidden) {
  if (name || !["input", "select", "textarea"].includes(el?.localName) || secretField(el)) return "";
  if (el.localName === "input" && !TEXT_TYPES.has(el.type) && !TIME_TYPES.has(el.type)) return "";
  const value = (el.localName === "select" ? (el.selectedOptions[0] ? labelOf(el.selectedOptions[0]) : undefined) : el.value) ?? "";
  if (el.localName === "select") return tellsPrivate(value, hidden) ? "" : cut(entry(value), 40);
  return cardNumber(value) ? "" : cut(clean(conceal(value, hidden, hidden.all)), 40);
}

/** The words on the page around it, up to a few lines: what tells one "Remove" from another. */
export function beside(el, hidden) {
  let words = "";
  for (let place = el; place && !place.matches("body,main,[role=main],html"); place = place.parentElement) {
    const said = plain(place.innerText ?? "").replace(/\s+/g, " ").trim();
    if (said.length > 400) break;
    words = conceal(said, hidden, hidden.around.has(place) ? hidden.all : undefined);
  }
  return words;
}

// A unique name isn't enough when a page swaps in the next item without
// changing the heading. This identity stays in the browser. It is separate
// from beside(), whose short text excerpt is for the model.
export function completePressContext(el, name, hidden, cache) {
  let section = el;
  while (section && !section.matches("body,main,[role=main]")) section = section.parentElement;
  if (!section) return "";
  const read = () => {
    const limit = 400;
    const elements = section.querySelectorAll("*");
    if (elements.length >= 500) return null; // including the section itself
    const view = section.ownerDocument?.defaultView;
    if (!view) return null;
    const words = clean(section.innerText);
    const usable = text => typeof text === "string" && text.length < limit && !conceal(text, hidden, hidden.all).includes("[private]");
    if (!usable(words)) return null;
    // Chrome's list includes closed author roots as well as Firefox's own
    // widget roots. The form controls' values are read from their hosts below.
    const roots = section.ownerDocument?.getConnectedShadowRoots?.() ?? [];
    if (section.getRootNode?.()?.host ||
        roots.some(root => section.contains(root.host) && root.isUAWidget?.() !== true)) return null;
    const parts = [], svgs = [];
    const unsupported = new Set(["canvas", "video", "frame", "iframe", "object", "embed", "audio", "math"]);
    const field = new Set(["input", "select", "textarea"]);
    const hasPicture = (node, pseudo) => {
      const style = view.getComputedStyle(node, pseudo);
      return [style.backgroundImage, style.maskImage, style.borderImageSource, style.listStyleImage]
        .some(image => image && image !== "none") || /\burl\s*\(/i.test(style.content);
    };
    let size = words.length;
    for (const node of [section, ...elements]) {
      const { localName: tag, type } = node;
      if (unsupported.has(tag) || secretField(node)) return null;
      if (tag === "svg") svgs.push(node);
      if (inView(node) && [null, "::before", "::after"].some(pseudo => hasPicture(node, pseudo))) return null;
      if (tag !== "img" && !field.has(tag)) continue;
      let part;
      if (tag === "img" || (tag === "input" && type === "image")) {
        if (!inView(node)) continue;
        const src = node.currentSrc || node.src;
        if (!src || !usable(src) || !usable(node.alt)) return null;
        part = ["image", src, node.alt];
      } else {
        if (type === "hidden" || type === "button" || type === "submit" || type === "reset") continue;
        // File names don't identify the contents and can be private.
        if (type === "file") return null;
        const values = tag === "select" && node.multiple ? [...node.selectedOptions].map(option => option.value) : [node.value];
        if (values.some(value => !usable(value) || cardNumber(value))) return null;
        part = [tag, type ?? "", ...values];
        if (type === "checkbox" || type === "radio") part.push(node.checked);
      }
      size += JSON.stringify(part).length;
      if (size >= limit) return null;
      parts.push(part);
    }
    const key = JSON.stringify([words, parts]);
    return key.length < limit ? { words, extra: parts.length > 0, svgs, key } : null;
  };
  if (!cache.has(section)) cache.set(section, read());
  const result = cache.get(section);
  // The cache belongs to the section; the icon exception belongs only to the
  // button being checked, not to any other button in that section.
  if (!result || result.svgs.some(svg => !el.contains(svg)) ||
      (!result.extra && (!result.words || sameWords(result.words, name)))) return "";
  return result.key;
}

// Only the opaque keys leave browser chrome, not the address or context.
export function pressKey(keys, identity, mint) {
  const key = keys.get(identity) ?? mint();
  keys.delete(identity);
  if (keys.size >= 32) keys.delete(keys.keys().next().value);
  keys.set(identity, key);
  return key;
}

export function pressPage(keys, shown, now, mint) {
  if (!keys || !now || shown.global !== now.global || shown.uri.spec.length > 2048 || !now.uri.equals(shown.uri)) return undefined;
  return pressKey(keys, `${shown.global.documentPrincipal.origin}\n${shown.uri.spec}`, mint);
}

// An entry's name in a list, as people read it. Never cut: a name too long to
// show in full is left to the person, by the caller.
// Keep double marks distinct from apostrophes through the agent's and
// question's quote escaping (for example, inches versus feet).
const entry = label => clean(label).replace(/["\u201c-\u201f\uff02]/gu, "″");
// The same without the marks that skink-agent takes out of a page's words, so
// that a name the AI was given still finds its entry. ' and \u2019 are one name.
const MARKS = /["'[\]\u2018-\u201f\uff02\uff3b\uff3d]/gu;
const key = label => clean(entry(label).replace(MARKS, ""));
// The same words however they're stored: full-width digits are digits here.
const folded = text => plain(key(text).normalize("NFKC"));
// Check numbers inside a label too, also with other digits right beside them.
// No name needs a longer run of digits than this looks through.
const containsCard = text => [...folded(text).matchAll(/\d(?:[\s./\p{Pd}\u2212]*\d){11,}/gu)].some(([run]) => {
  const digits = run.replace(/\D/g, "");
  return digits.length > 60 || [...digits].some((_, from) =>
    [12, 13, 14, 15, 16, 17, 18, 19].some(length => from + length <= digits.length && cardNumber(digits.slice(from, from + length))));
});
/** Whether the page's words hold a private value, as they're written or in
 * another spelling of the same characters. */
function tellsPrivate(text, hidden) {
  const other = hidden.folded ??= { all: new Set([...hidden.all].map(folded).filter(Boolean)) };
  return containsCard(text) || plain(conceal(text, hidden, hidden.all)) !== plain(text) ||
    conceal(folded(text), other, other.all) !== folded(text);
}
// What the page draws with no box at all is never offered or chosen, whether
// that's the hidden attribute or its own display: none.
const barred = option => !!(option.disabled || option.parentNode?.disabled || option.hidden || option.parentNode?.hidden ||
  option.ownerDocument?.defaultView?.getComputedStyle(option).display === "none" ||
  (option.parentNode?.localName === "optgroup" && option.ownerDocument?.defaultView?.getComputedStyle(option.parentNode).display === "none"));
// Right in the list, or in a group that is. Firefox counts entries deeper than
// that too, by rules of its own, so a list with one is left to the person.
const plainIn = (list, option) => option.parentNode === list ||
  (option.parentNode?.localName === "optgroup" && option.parentNode.parentNode === list);
// The entry's own optgroup, by its label, or "" with none.
const groupOf = option => option.parentNode?.localName === "optgroup" ? option.parentNode.label : "";

/** The one entry with this name, or why there's none. One that can't be chosen
 * still counts when it shares its name: nobody could tell which was meant. */
export function entryNamed(list, name) {
  const wanted = typeof name === "string" ? key(name) : "";
  if (!wanted) return { reason: "no_entry" };
  const options = [...list.options];
  if (!options.every(option => plainIn(list, option))) return { reason: "unusual" };
  const index = options.findIndex(option => key(labelOf(option)) === wanted);
  if (index < 0) return { reason: "no_entry" };
  const option = entry(labelOf(options[index]));
  // Still refuse twins that differ only by punctuation.
  const bare = text => clean(text.replaceAll("″", ""));
  const nameOnly = bare(wanted);
  if (options.some((other, i) => i !== index && bare(key(labelOf(other))) === nameOnly)) return { reason: "same_name" };
  return barred(options[index]) ? { reason: "no_entry" } : { index, option };
}

/** A short mark for everything in a list, in order, which another list doesn't
 * share. It tells a list that has changed, and guards against nothing more: a
 * page can do what it likes with any choice. (cyrb53) */
export function listPrint(list) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  const all = JSON.stringify([...list.options].map(option => [labelOf(option), option.value, barred(option), groupOf(option) || null]));
  for (let i = 0; i < all.length; i++) {
    const code = all.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  // An unnamed list is identified in the question by the entry it holds.
  return list.selectedIndex + ":" + (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// A label can point elsewhere, and a script can replace an option with one
// whose text and value are identical. Bind the question to both DOM nodes
// without keeping either alive after the page drops it.
const identities = new WeakMap();
let nextIdentity = 0;
function identity(node) {
  if (!identities.has(node)) identities.set(node, ++nextIdentity);
  return identities.get(node);
}

/** The entry a step wants and the list it's in, or why it can't be chosen. If
 * no entry has the name, the names there are: an outline shows only the one
 * that's chosen now. */
export function choice(list, name, hidden) {
  // Only the list's own ref binds it to the question. A label can be
  // redirected to another control without changing the label's ref.
  if (list.localName !== "select") return { reason: "not_list" };
  if (secretField(list)) return { reason: "private" }; // and nothing about what's in it
  if (list.multiple) return { reason: "takes_several" }; // choosing one would drop the others
  const { index, option, reason } = entryNamed(list, name);
  if (reason === "no_entry") {
    const wanted = typeof name === "string" ? key(name).toLowerCase() : "";
    const near = one => !!wanted && (one.toLowerCase().includes(wanted) || wanted.includes(one.toLowerCase()));
    const all = [...list.options].filter(one => !barred(one) && key(labelOf(one)));
    const names = all.filter(one => !tellsPrivate(labelOf(one), hidden)).map(one => key(labelOf(one)));
    if (all.length && !names.length) return { reason: "private" }; // not an empty list
    return { reason, names: [...names.filter(near), ...names.filter(one => !near(one))].slice(0, 300), count: names.length };
  }
  if (reason) return { reason };
  const group = groupOf(list.options[index]);
  if ([labelOf(list.options[index]), group].some(text => tellsPrivate(text, hidden))) return { reason: "private" };
  if (index === list.selectedIndex) return { reason: "already" };
  const mark = `${identity(list)}:${identity(list.options[index])}:${listPrint(list)}`;
  return { option, group: entry(group), list: mark };
}

/** A direct list ref needs one unambiguous, complete name. Never guess
 * between two lists or let an ARIA override hide a conflicting label. */
export function namedChoice(el, option, hidden, service, name) {
  if (el.localName !== "select") return { reason: "not_list" };
  if (secretField(el)) return { reason: "private" };
  const called = list => entry(service.getAccessibleFor(list)?.name ?? "");
  if (!name || name !== called(el) || tellsPrivate(service.getAccessibleFor(el)?.name ?? "", hidden) ||
      // A label that's only "*" names nothing, unless there's a picture in it.
      [...el.labels].some(label => inView(label) && !(/^\s*[*\u2217\uff0a][\s*\u2217\uff0a]*$/u.test(label.innerText) && !label.querySelector("img,svg,[role=img]")) && (label.contains(el) ?
        el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") : unmarked(entry(label.innerText)) !== unmarked(name)))) {
    return { reason: "private" };
  }
  const doc = el.ownerDocument;
  for (const root of [doc, ...doc.getConnectedShadowRoots()]) {
    for (const other of root.querySelectorAll("select")) {
      if (other !== el && key(unmarked(called(other))) === key(unmarked(name))) return { reason: "unusual" };
    }
  }
  return choice(el, option, hidden);
}

/** What each of these is now. null for any that can't be used. Changes nothing.
 * `options` has the entry each step wants to choose, or null. */
export async function targets(document, els, options = []) {
  const service = await tree(els);
  const hidden = privateFields(document);
  els = els.map(el => el?.ownerDocument === document ? el : null);
  const now = els.map(el => describe(el, service, hidden)), cache = new Map();
  const choices = els.map((el, i) => now[i] && typeof options[i] === "string" ?
    namedChoice(el, options[i], hidden, service, now[i].name) : null);
  choices.forEach((found, i) => { if (found?.list) Object.assign(now[i], found); });
  return { targets: now, choices, holds: els.map((el, i) => holds(el, now[i]?.name, hidden)), empty: els.map(el => emptyBeside(el, hidden)), around: els.map(el => beside(el, hidden)),
    pressContexts: els.map((el, i) => now[i]?.role === "button" && now[i]?.alike === 1 && now[i]?.name
      ? completePressContext(el, now[i].name, hidden, cache) : "") };
}

/** Every fact, and nothing missing: an odd answer never counts as the same. */
export function same(now, expect, step) {
  const facts = step?.do === "choose" ? [...FACTS, "option", "list"] : FACTS;
  return !!now && !!expect && typeof expect === "object" && typeof now.nameVersion === "string" && !!now.nameVersion &&
    facts.every(fact => fact in expect && now[fact] !== undefined && now[fact] === expect[fact]);
}

/** Why a step may not run on a target that is what it was, or "". */
export function refusal(step, now, approved) {
  // An arrow moves a list, such as the month a card runs out, and a click in one
  // that's drawn open chooses what's under it.
  const changes = step.do === "type" || step.do === "choose" || (step.do === "click" && ["listbox", "option"].includes(now.role)) ||
    (step.do === "press" && (["Space", "Backspace", "Delete"].includes(step.key) || step.key.startsWith("Arrow")));
  // A field the site doesn't mark as one for cards can still ask for a card.
  if (changes && (now.secret || cardNumber(step.text ?? step.option ?? ""))) return "private";
  if (approved === true) return "";
  if (step.do === "type") return /[\r\n]/.test(step.text) ? "now_asks" : "";
  if (step.do === "click" || step.key === "Space") return now.clickAlwaysAsks ? "now_asks" : "";
  return step.key === "Enter" && (now.enterAlwaysAsks || now.clickAlwaysAsks) ? "now_asks" : "";
}

/** What the window learns about a question besides the call itself. Only the
 * agent's own search, click, type, level and Play questions bring details: a page's tool or
 * another server could otherwise word its own. */
export function questionMeta({ title, _meta }, page) {
  if (!page && title === "pages__web_search" && _meta?.skink?.lookedInCompletedTasks === true)
    return { skink: { page: null, lookedInCompletedTasks: true } };
  // A tool Skink wrote. The site is the one its code is for, not what the
  // agent calls it.
  const saved = _meta?.skink?.savedTool;
  const site = saved && URL.parse(String(saved.origin))?.host;
  if (site) return { skink: { page: null, saved: { site, does: String(saved.description), code: String(saved.code) } } };
  const ask = !page && ["pages__webpane_act", "pages__set_site_level", "pages__browser_control"].includes(title) && _meta?.skink?.ask;
  return { skink: { page: page ? { site: page.site, tool: page.tool } : null, ...(ask ? { ask } : {}) } };
}

/** The parent sends these, but a malformed step still does nothing. */
export function validStep(step) {
  return step?.do === "click" || (step?.do === "type" && typeof step.text === "string") ||
    (step?.do === "choose" && typeof step.option === "string" && !!key(step.option)) ||
    (step?.do === "press" && Object.hasOwn(KEYS, step.key));
}

function select(list, index, stillChosen) {
  list.selectedIndex = index;
  const win = list.ownerDocument.defaultView;
  list.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
  // An input handler can redraw the list. Don't send change for a replacement.
  if (stillChosen && !stillChosen()) return false;
  list.dispatchEvent(new win.Event("change", { bubbles: true }));
  return true;
}

/** Chooses the entry with this name. "" if it did, or why not. */
export function choose(list, name) {
  const { index, option } = entryNamed(list, name);
  if (index === undefined) return "changed";
  const win = list.ownerDocument.defaultView;
  const original = list.options[index], value = original.value, group = groupOf(original);
  const stillChosen = () => !list.multiple && list.isConnected && list.ownerDocument.defaultView === win &&
    list.options[list.selectedIndex] === original && plainIn(list, original) && original.value === value &&
    groupOf(original) === group && entry(labelOf(original)) === option;
  return select(list, index, stillChosen) && stillChosen() ? "" : "unconfirmed";
}

/** Moves a list to its next or previous choice that can be chosen. A real arrow key
 * would open the list's menu on a Mac, over whatever the person is doing. */
function pick(list, by) {
  const { options } = list;
  if (list.multiple) return false; // it would drop the person's other choices
  let to = list.selectedIndex + by;
  while (options[to] && barred(options[to])) to += by;
  if (!options[to]) return false;
  select(list, to);
  return true;
}

/** Sends a key to one element. False if only a real keyboard would do: Tab
 * moves the focus, and editing keys work only in a field that has it. Null if
 * it can't be told whether the key did anything. */
function press(target, key) {
  if (key === "Tab") return false;
  if (target.localName === "select") return key.startsWith("Arrow") && pick(target, ["ArrowDown", "ArrowRight"].includes(key) ? 1 : -1);
  const win = target.ownerDocument.defaultView;
  // Whether the page's own code took the key. Firefox also counts one it used itself.
  const send = type => {
    let taken = false;
    const look = event => { taken = event.defaultPreventedByContent; };
    const system = { mozSystemGroup: true };
    win.addEventListener(type, look, system);
    try {
      win.windowUtils.dispatchDOMEventViaPresShellForTesting(target, new win.KeyboardEvent(type,
        { key: key === "Space" ? " " : key, code: key, keyCode: KEYS[key], bubbles: true, cancelable: true, composed: true, view: win }));
    } finally {
      win.removeEventListener(type, look, system);
    }
    return taken;
  };
  const chosen = () => target.isContentEditable ? target.innerHTML : target.type === "radio" ? target.checked : target.value;
  const before = chosen();
  // Firefox presses a button for a key only if it has the focus, so Skink does
  // it, unless the page has: that's what the key was for, and it was judged so.
  const presses = (key === "Enter" && target.matches("a[href],button,summary,input:is([type=submit],[type=image],[type=button],[type=reset])")) ||
    (key === "Space" && target.matches("button,summary,input:is([type=submit],[type=image],[type=button],[type=reset],[type=checkbox],[type=radio])"));
  let handled, began = false, clicked = false;
  const seen = () => { clicked = true; };
  if (presses) target.addEventListener("click", seen, { capture: true, once: true });
  try {
    handled = send("keydown");
    began = true;
    // Radio buttons move on the second event; nothing else needs it for an arrow.
    if (!handled && (["Enter", "Space"].includes(key) || (target.type === "radio" && key.startsWith("Arrow")))) handled = send("keypress");
    send("keyup");
  } catch {
    if (!began) return false; // it can't be sent into a component's own tree
    // The page took the element away as the key went down, so it did something.
    if (!handled) return null;
  } finally {
    target.removeEventListener("click", seen, true);
  }
  if (presses) {
    if (!handled && !clicked) target.click();
    return true;
  }
  const edits = target.localName === "textarea" ? ["Enter", "Space", "Backspace", "Delete"] : ["Space", "Backspace", "Delete"];
  const field = target.localName === "textarea" || (target.localName === "input" && TEXT_TYPES.has(target.type));
  // An arrow in a radio group that changed nothing didn't work either.
  const picks = key.startsWith("Arrow") && target.type === "radio";
  const wrote = target.isContentEditable && ["Enter", "Space", "Backspace", "Delete"].includes(key);
  if (handled || !((field && edits.includes(key)) || picks || wrote) || chosen() !== before) return true;
  // Many a chat sends on Enter without saying it took the key, and empties its
  // box a moment later. Called undone, the message could go out twice.
  return key === "Enter" ? null : false;
}

/** Replaces what a rich text box holds, as execCommand does for a page's own toolbar. */
async function write(target, text, acting) {
  const { ownerDocument: doc } = target;
  doc.getSelection().selectAllChildren(target);
  const plain = value => value.replace(/\s+/g, " ").trim();
  acting(true);
  try {
    doc.execCommand(text ? "insertText" : "delete", false, text);
  } finally {
    acting(false); // what's typed from here on is the person's
  }
  // Some editors take the text themselves and show it a moment later.
  for (let i = 0; i < 20 && plain(target.innerText) !== plain(text); i++) await sleep(25);
  return plain(target.innerText) === plain(text);
}

/**
 * Does one step. `taken()` says whether the person has used the page since it
 * began, `stopped()` whether nobody waits for it any more, and `hidden()`
 * whether the page has to be on show and isn't any more. Between the last look at the target and the action nothing is awaited,
 * so the page's own scripts can't run in between.
 */
export async function act(el, step, { document, expect, approved, taken, acting, stopped = () => false, hidden = () => false }) {
  const no = reason => ({ ok: false, reason });
  if (!validStep(step)) return no("failed");
  if (!el?.isConnected || el.ownerDocument !== document) return no("stale");
  const doc = el.ownerDocument, win = doc.defaultView;
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.animate([{ outline: "3px solid #f5a623" }, { outline: "3px solid #f5a623" }], SHOW_MS);
  await sleep(SHOW_MS);
  const service = await tree([el]);
  if (!el.isConnected || doc.defaultView !== win) return no("stale");

  if (stopped()) return no("failed");
  if (hidden()) return no("hidden");
  if (taken()) return no("page_in_use");
  const hiddenFields = privateFields(doc);
  const now = describe(el, service, hiddenFields);
  if (now && step.do === "choose") {
    if (el.ownerDocument !== document || used(el) !== el) return no("changed");
    Object.assign(now, namedChoice(el, step.option, hiddenFields, service, now.name));
  }
  const refused = same(now, expect, step) ? refusal(step, now, approved) : "changed";
  if (refused) return no(refused);
  const target = used(el);
  if (target.matches(":disabled") || target.closest("[inert],[aria-disabled=true i]")) return no("disabled");
  // Whatever is under the pointer has to be what was judged. A checkbox drawn
  // by its label is clicked there, as a person would.
  const middle = shown => {
    const box = shown.getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    const hit = inSight(shown) && el.getRootNode().elementFromPoint(x, y);
    return hit && used(hit) === target ? { x, y } : null;
  };
  let at = middle(el);
  if (!at && step.do === "click") for (const label of target.labels ?? []) at ??= middle(label);
  if (!at) return no("covered");
  const { x, y } = at;

  acting(true);
  try {
    if (step.do === "click") {
      const pressAddress = doc.documentURI;
      const pressContext = now.role === "button" && now.alike === 1 && now.name
        ? completePressContext(el, now.name, hiddenFields, new Map()) : "";
      for (const type of ["mousemove", "mousedown", "mouseup"]) win.synthesizeMouseEvent(type, x, y, { button: 0, clickCount: 1 });
      return { ok: true, pressAddress, pressContext };
    }
    // Nothing here takes the focus, in the page or the app: the person may be
    // typing somewhere else, and none of it may land in a page.
    if (step.do === "choose") {
      const wrong = choose(target, step.option);
      return wrong ? no(wrong) : { ok: true };
    }
    if (step.do === "type") {
      if (target.isContentEditable) return await write(target, step.text, acting) ? { ok: true } : no("failed");
      if (target.readOnly || !(target.localName === "textarea" || (target.localName === "input" && (TEXT_TYPES.has(target.type) || TIME_TYPES.has(target.type))))) return no("not_text");
      // Tried on a copy first: Firefox empties a date box given anything else.
      const copy = target.cloneNode();
      copy.value = step.text;
      if (target.localName === "input" && copy.value !== step.text) return no("bad_value");
      target.setUserInput(step.text); // as Firefox's own autofill does
      // Firefox sends this for an input that isn't focused, but not for a textarea.
      if (target.localName === "textarea") target.dispatchEvent(new win.Event("change", { bubbles: true }));
      // Some pages look at what was typed only when a key comes up. Alone, that does nothing else.
      win.windowUtils.dispatchDOMEventViaPresShellForTesting(target, new win.KeyboardEvent("keyup", { key: "Unidentified", bubbles: true, composed: true, view: win }));
      return target.value === step.text ? { ok: true } : no("failed");
    }
    const pressed = press(target, step.key);
    return pressed ? { ok: true } : no(pressed === null ? "unconfirmed" : "needs_keyboard");
  } finally {
    acting(false);
  }
}
