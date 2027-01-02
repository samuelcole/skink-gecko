import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve: (name, context, next) => next(name.replace("resource:///actors/", new URL("../src/browser/actors/", import.meta.url).href), context) });
const { act, alikeAs, beside, choice, choose, completePressContext, describe, emptyBeside, entryNamed, holds, listPrint, namedChoice, openList, pressPage, questionMeta, refusal, same, validStep } = await import("../src/browser/actors/SkinkAct.sys.mjs");

globalThis.Services = { uuid: { generateUUID: randomUUID } };
globalThis.Cc = { "@mozilla.org/security/hash;1": { createInstance: () => {
  const hash = createHash("sha256");
  return { init() {}, update: bytes => hash.update(bytes), finish: () => hash.digest("base64") };
} } };

const plain = { role: "button", name: "Next", nameVersion: "a version", under: "Books", secret: false, goes: "", alike: 1, nth: 1, near: "", clickAlwaysAsks: false, enterAlwaysAsks: false };

test("any difference in the target stops the step, and so does a missing fact", () => {
  assert.ok(same({ ...plain }, plain));
  for (const [fact, value] of Object.entries({ role: "link", name: "Pay", nameVersion: "another version", under: "Checkout", secret: true, clickAlwaysAsks: "form", enterAlwaysAsks: "sensitive" })) {
    assert.ok(!same({ ...plain, [fact]: value }, plain), fact);
    const { [fact]: _, ...missing } = plain;
    assert.ok(!same(plain, missing), "missing " + fact);
  }
  assert.ok(!same(null, plain) && !same(plain, null) && !same(plain, undefined) && !same(plain, true));
  for (const nameVersion of [undefined, "", 7]) assert.ok(!same({ ...plain, nameVersion }, { ...plain, nameVersion }));
});

test("what must ask runs only with its own yes", () => {
  const form = { ...plain, clickAlwaysAsks: "form" }, enter = { ...plain, enterAlwaysAsks: "form" };
  for (const [step, now, without] of [
    [{ do: "click" }, plain, ""], [{ do: "click" }, form, "now_asks"], [{ do: "press", key: "Space" }, form, "now_asks"],
    [{ do: "press", key: "Enter" }, enter, "now_asks"], [{ do: "press", key: "Enter" }, form, "now_asks"], [{ do: "press", key: "Tab" }, form, ""],
    [{ do: "type", text: "ferns" }, enter, ""], [{ do: "type", text: "ferns\n" }, plain, "now_asks"], [{ do: "type", text: "a\rb" }, plain, "now_asks"],
  ]) {
    assert.equal(refusal(step, now, false), without, JSON.stringify([step, now]));
    assert.equal(refusal(step, now, true), "", JSON.stringify([step, now]));
    if (without) for (const odd of [undefined, 1, "true"]) assert.equal(refusal(step, now, odd), without, "only true is a yes");
  }
});

test("nothing is typed into a private field, whoever said yes", () => {
  const secret = { ...plain, role: "textbox", secret: true };
  for (const step of [{ do: "type", text: "x" }, ...["Space", "Backspace", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].map(key => ({ do: "press", key }))]) {
    for (const yes of [true, false]) assert.equal(refusal(step, secret, yes), "private");
  }
  assert.equal(refusal({ do: "press", key: "Tab" }, secret, false), "");
});

test("an arrow moves a list only until it's a card's", () => {
  const month = { ...plain, role: "combobox", name: "Expiry month" }, down = { do: "press", key: "ArrowDown" };
  assert.equal(refusal(down, month, true), "");
  // It became one while the question was up: that isn't what they said yes to, and a yes wouldn't do.
  assert.ok(!same({ ...month, secret: true }, month));
  assert.equal(refusal(down, { ...month, secret: true }, true), "private");
});

test("a click doesn't choose in a card's list that's drawn open", () => {
  // The middle of one is an entry. A closed list only opens.
  const open = { ...plain, role: "listbox", name: "Expiry month" };
  for (const yes of [true, false]) {
    assert.equal(refusal({ do: "click" }, { ...open, secret: true }, yes), "private");
    assert.equal(refusal({ do: "click" }, { ...open, role: "option", secret: true }, yes), "private", "one of its entries");
    assert.equal(refusal({ do: "click" }, open, yes), "", "any other list");
    assert.equal(refusal({ do: "click" }, { ...open, role: "combobox", secret: true }, yes), "", "a closed one");
  }
});

test("an open list is known by what it is, not by what the page calls it", () => {
  const select = more => ({ localName: "select", multiple: false, size: 0, ...more });
  const inside = list => ({ localName: "option", closest: () => list });
  for (const list of [select({ size: 4 }), select({ multiple: true })]) {
    assert.equal(openList(list), list);
    assert.equal(openList(inside(list)), list);
  }
  for (const el of [select(), select({ size: 1 }), inside(select()), inside(null), { localName: "div", size: 4 }]) assert.equal(openList(el), null);
});

test("a real <select> says it's a list from the element, not a page's own role on something else", () => {
  globalThis.Ci = { nsIAccessibleRole: {}, nsIAccessibleStates: {} };
  const page = { getConnectedShadowRoots: () => [], getElementById: () => null, defaultView: { scrollX: 0, scrollY: 0 }, querySelectorAll: () => [] };
  const node = (localName, more = {}) => ({ nodeType: 1, localName, isConnected: true, ownerDocument: page, getRootNode: () => page,
    getAttribute: () => null, closest: sel => sel.split(",").includes(localName) ? node(localName, more) : null, form: null, multiple: false, size: 0, ...more });
  const described = (el, ariaRole) => describe(el, { getAccessibleFor: () => ({ role: 1, computedARIARole: ariaRole, name: "Country", DOMNode: el, getState() {} }) });
  // A closed <select>, whatever a page's own role attribute claims.
  const closed = node("select");
  assert.deepEqual([described(closed, "combobox").role, described(closed, "combobox").select], ["combobox", true]);
  assert.deepEqual([described(closed, "menu").role, described(closed, "menu").select], ["combobox", true], "a page's role doesn't hide a real select");
  // A page's own role="listbox" on something that isn't a <select>: choose()
  // can't act on it, so the agent has to be told apart from a real one.
  const custom = node("div");
  assert.deepEqual([described(custom, "listbox").role, described(custom, "listbox").select], ["listbox", false]);
});

test("a malformed step does nothing", () => {
  for (const step of [null, {}, { do: "submit" }, { do: "type" }, { do: "press", key: "F5" }, { do: "press", key: "constructor" }]) assert.ok(!validStep(step), JSON.stringify(step));
  assert.ok(validStep({ do: "press", key: "Enter" }));
});

test("only the agent's web search can say it looked in completed tasks", () => {
  const from = (title, flag, page) => questionMeta({ title, _meta: { skink: { lookedInCompletedTasks: flag } } }, page).skink;
  assert.deepEqual(from("pages__web_search", true), { page: null, lookedInCompletedTasks: true });
  assert.deepEqual(from("pages__web_search", "true"), { page: null });
  assert.deepEqual(from("other__web_search", true), { page: null });
  const page = { site: "shop.example", tool: "search" };
  assert.deepEqual(from("pages__web_search", true, page), { page });
});

test("only the agent's own click, type, level and Play questions bring their own details", () => {
  const ask = { kind: "actions" }, page = { site: "shop.example", tool: "buy", documentId: 7 };
  const from = (title, page) => questionMeta({ title, _meta: { skink: { ask, page: "forged" }, other: 1 } }, page);
  for (const title of ["pages__webpane_act", "pages__set_site_level", "pages__browser_control"]) assert.deepEqual(from(title), { skink: { page: null, ask } });
  for (const title of ["shop__buy", "pages__webpane_act2", "other__webpane_act", "pages__webpane_open", undefined])
    assert.deepEqual(from(title), { skink: { page: null } }, title);
  // A page's tool never does, whatever it's called.
  assert.deepEqual(from("pages__webpane_act", page), { skink: { page: { site: "shop.example", tool: "buy" } } });
  assert.deepEqual(questionMeta({ title: "pages__webpane_act" }), { skink: { page: null } });
});

test("a private value stays out of what a question calls a target", () => {
  globalThis.Ci = { nsIAccessibleRole: {}, nsIAccessibleStates: {} };
  const code = { localName: "input", type: "text", value: "9315", getAttribute: name => name === "autocomplete" ? "cc-csc" : null };
  const pin = { localName: "input", type: "password", value: "24681012", getAttribute: () => null };
  const page = { getConnectedShadowRoots: () => [], getElementById: () => null, defaultView: { scrollX: 0, scrollY: 0 },
    querySelectorAll: what => what.startsWith("input") ? [code, pin] : what.startsWith("h1") ? [heading] : [] };
  const heading = { compareDocumentPosition: () => 4, checkVisibility: () => true, innerText: "Welcome 24681012" };
  const label = { localName: "label", parentNode: page };
  code.parentNode = label;
  const box = { nodeType: 1, localName: "input", type: "checkbox", isConnected: true, ownerDocument: page, getRootNode: () => page,
    getAttribute: () => null, closest: () => null, form: null };
  label.control = box;
  code.checkVisibility = pin.checkVisibility = () => false;
  const service = { getAccessibleFor: el => el === box ? { role: 1, computedARIARole: "checkbox", name: `Use ${code.value} next time`, DOMNode: box, getState() {} } : null };
  const facts = describe(box, service);
  assert.deepEqual([facts.name, facts.under], ["Use [private] next time", "Welcome [private]"]);
  code.value = "3498";
  assert.equal(describe(box, service).nameVersion, facts.nameVersion, "the comparison only uses the redacted name");
});

test("the question says what a button shows, when its label says something else", () => {
  globalThis.Ci = { nsIAccessibleRole: {}, nsIAccessibleStates: {} };
  const page = { getConnectedShadowRoots: () => [], getElementById: () => null, defaultView: { scrollX: 0, scrollY: 0 }, querySelectorAll: () => [] };
  const named = (name, innerText, more = {}) => {
    const el = { nodeType: 1, localName: "button", type: "button", isConnected: true, ownerDocument: page, getRootNode: () => page, getAttribute: () => null,
      closest: () => null, form: null, innerText, matches: () => false, querySelector: () => null, ...more };
    return describe(el, { getAccessibleFor: () => ({ role: 1, computedARIARole: "button", name, DOMNode: el, getState() {} }) }).name;
  };
  assert.equal(named("Show details", "Buy for $40"), "Buy for $40 (Show details)");
  assert.equal(named("Next", "Next"), "Next");
  assert.equal(named("Shelf A B", "SHELF\n\tA B"), "Shelf A B", "case and layout alone don't give a second name");
  assert.equal(named("Shelf AB", "Shelf A B"), "Shelf A B (Shelf AB)", "different word boundaries give different names");
  assert.equal(named("Close dialog", "\u00d7"), "Close dialog", "a sign isn't words");
  assert.ok(named("Show details ".repeat(60), "Buy for $40").startsWith("Buy for $40 ("), "a long label can't push it out");
  assert.equal(named("Add Moss and Stone to your list", "Add"), "Add (Add Moss and Stone to your list)");
  assert.equal(named("Don't pay", "Pay"), "Pay (Don't pay)", "a label with the same words in it can say the opposite");
  assert.equal(named("Menu", ""), "Menu");
  assert.equal(named("Search", "typed words", { localName: "textarea" }), "Search", "what's in a field isn't its name");
  assert.ok(named("Open", "x".repeat(500)).length <= 256);
});

test("the empty boxes beside a button, by name", () => {
  const hidden = { values: new Set(), all: new Set(), around: new Set() };
  const box = (name, value = "", more = {}) => ({ localName: "input", type: "text", value, labels: name ? [{ innerText: name }] : [], placeholder: "", disabled: false, readOnly: false,
    getAttribute: () => null, checkVisibility: () => true, ...more });
  const place = (fields, parentElement = null, more = {}) => ({ localName: "div", parentElement, matches: () => false, querySelectorAll: () => fields, ...more });
  const button = (parentElement, more = {}) => ({ localName: "button", type: "button", form: null, parentElement, matches: () => true, closest: () => null, ...more });
  const body = place([box("Search the site")], null, { matches: what => what.includes("body") });
  const near = (...fields) => emptyBeside(button(place([], place(fields, body))), hidden);
  assert.deepEqual(near(box("Book"), box("Your review", "it was lovely")), ["Book"]);
  assert.deepEqual(near(box("Book", "Moss")), []);
  assert.deepEqual(near(box("", "", { placeholder: "Your name" }), box("", "")), ["Your name", "a box with no name"]);
  // What can't be typed in, or isn't Skink's to fill, isn't worth a word.
  assert.deepEqual(near(box("Old", "", { disabled: true }), box("Fixed", "", { readOnly: true }), box("Tick", "", { type: "checkbox" }),
    box("Password", "", { type: "password" }), box("Gone", "", { checkVisibility: () => false })), []);
  // Nothing beside it: the page's other boxes have nothing to do with it.
  assert.deepEqual(emptyBeside(button(place([], body)), hidden), []);
  assert.deepEqual(emptyBeside(button(body, { form: place([box("Message")]) }), hidden), ["Message"]);
  assert.deepEqual(emptyBeside({ ...button(place([box("Book")], body)), matches: () => false }, hidden), [], "only a button");
  assert.equal(near(...Array.from({ length: 9 }, (_, i) => box("Box " + i))).length, 5);
});

test("the words around a button come from the smallest part of the page that says more", () => {
  const hidden = { values: new Set(["24681012"]), all: new Set(["24681012"]), around: new Set() };
  const part = (innerText, parentElement = null, body = false) => ({ innerText, parentElement, matches: () => body });
  const body = part("Everything on the page ".repeat(40), null, true);
  const card = part("Blue tent\nTwo people, from Ravi\nRemove", part("Your things on the list\nBlue tent\nTwo people, from Ravi\nRemove", body));
  assert.equal(beside(part("Remove", part("Remove", card)), hidden), "Your things on the list Blue tent Two people, from Ravi Remove");
  assert.equal(beside(part("OK", part("Code 24681012 OK", body)), hidden), "Code [private] OK");
  assert.equal(beside(part("Go", part("x".repeat(401), body)), hidden), "Go", "too much says nothing about it");
  assert.equal(beside(null, hidden), "");
});

/** A page with one thing on it, as describe() reads it. */
const documentWith = (headings = []) => ({ getConnectedShadowRoots: () => [], getElementById: () => null, defaultView: { scrollX: 0, scrollY: 0 }, querySelectorAll: what => what.startsWith("h1") ? headings : [] });
function shown(el, { headings = [], accName = "Next", more = {}, page = documentWith(headings) } = {}) {
  globalThis.Ci = { nsIAccessibleRole: {}, nsIAccessibleStates: {} };
  const whole = part => Object.assign(part, { nodeType: 1, isConnected: true, ownerDocument: page, getRootNode: () => page, getAttribute: part.getAttribute ?? (() => null), form: null, matches: () => false, querySelector: () => null });
  whole(el);
  if (el.control) whole(el.control);
  const names = new Map([[el, accName], [el.control, more.control]]);
  return describe(el, { getAccessibleFor: x => ({ role: 1, computedARIARole: x.localName === "input" ? "checkbox" : "button", name: names.get(x) ?? "", DOMNode: x, getState() {} }) });
}
const button = (innerText, more = {}) => ({ localName: "button", type: "button", innerText, closest: () => null, ...more });

test("a label is named with what it presses", () => {
  const label = control => { const el = { localName: "label", innerText: "Remember me", control, closest: () => el }; return el; };
  const box = () => ({ localName: "input", type: "checkbox", closest: () => null });
  assert.equal(shown(label(box()), { accName: "Remember me", more: { control: "Remember me" } }).name, "Remember me");
  assert.equal(shown(label(box()), { accName: "Remember me", more: { control: "Delete account" } }).name, "Remember me (Delete account)");
  assert.equal(shown(label(box()), { accName: "Remember me", more: { control: "Me" } }).name, "Remember me (Me)", "also when its words are in the label");
});

test("a field is named by the label people see", () => {
  const field = { localName: "input", type: "text", labels: [{ innerText: "Card number", checkVisibility: () => true }], closest: () => null };
  assert.equal(shown(field, { accName: "Email" }).name, "Card number (Email)");
});

test("a field marked as required keeps its plain name", () => {
  const field = { localName: "select", type: "select-one", closest: () => null };
  for (const label of ["Region *", "* Region", "Region"]) assert.equal(shown({ ...field, labels: [{ innerText: label, checkVisibility: () => true, contains: () => false }] }, { accName: "Region" }).name, "Region", label);
});

test("a label that's only a mark doesn't hide a list's name, and another name still does", async () => {
  const label = (innerText, picture = null) => ({ innerText, checkVisibility: () => true, contains: () => false, querySelector: () => picture });
  const reason = async (...labels) => {
    const list = live(listOf(["Peru"], ["Portugal"]), { nodeType: 1, labels: labels.map(one => typeof one === "string" ? label(one) : one), closest: () => null, getRootNode: () => page, matches: () => false, querySelector: () => null, form: null, hasAttribute: () => false });
    const page = { getConnectedShadowRoots: () => [], getElementById: () => null, querySelectorAll: what => what === "select" ? [list] : [], defaultView: list.ownerDocument.defaultView };
    list.ownerDocument = page;
    return namedChoice(list, "Portugal", nothingPrivate, { getAccessibleFor: () => ({ name: "Country" }) }, "Country").reason;
  };
  assert.equal(await reason("Country", "*"), undefined);
  assert.equal(await reason("*"), undefined);
  assert.equal(await reason("Country", "City"), "private");
  // A picture has no text here, and a sign can mean something.
  for (const other of ["", "€"]) assert.equal(await reason("Country", other), "private", other);
  assert.equal(await reason("Country", label(" *", {})), "private", "a picture beside the mark");
});

test("two lists with one name are left to the person, wherever the other one is", () => {
  const reason = (other, inShadow = false) => {
    const named = called => live(listOf(["Peru"], ["Portugal"]), { called, nodeType: 1, labels: [], closest: () => null, matches: () => false, querySelector: () => null, form: null, hasAttribute: () => false });
    const list = named("Country"), more = other === undefined ? [] : [named(other)];
    const root = lists => ({ querySelectorAll: what => what === "select" ? lists : [], getElementById: () => null });
    const page = { ...root(inShadow ? [list] : [list, ...more]), getConnectedShadowRoots: () => inShadow ? [root(more)] : [], defaultView: list.ownerDocument.defaultView };
    for (const one of [list, ...more]) Object.assign(one, { ownerDocument: page, getRootNode: () => page });
    return namedChoice(list, "Portugal", nothingPrivate, { getAccessibleFor: one => ({ name: one.called }) }, "Country").reason;
  };
  assert.equal(reason(), undefined);
  assert.equal(reason("City"), undefined);
  for (const inShadow of [false, true]) assert.equal(reason("Country", inShadow), "unusual");
  assert.equal(reason("Country *"), "unusual", "a required mark doesn't tell them apart");
});

test("a step isn't done on anything that has left the page it was asked about", async () => {
  const touched = [];
  const page = { defaultView: {} };
  const list = more => ({ isConnected: true, ownerDocument: page, scrollIntoView() { touched.push("scrolled"); throw new Error("went on"); }, ...more });
  for (const step of [{ do: "choose", option: "Portugal" }, { do: "click" }]) {
    for (const el of [undefined, list({ isConnected: false }), list({ ownerDocument: { defaultView: page.defaultView } })]) {
      assert.deepEqual(await act(el, step, { document: page, approved: true }), { ok: false, reason: "stale" });
    }
    assert.deepEqual(touched, []);
  }
  // The same thing where it was does go on.
  await assert.rejects(act(list(), { do: "click" }, { document: page, approved: true }), /went on/);
});

test("a list whose names are all private isn't called empty", () => {
  const list = live(listOf(["Seat 1"], ["Seat 12"]));
  assert.deepEqual(choice(list, "Missing", { around: new Set(), all: new Set(["1"]) }), { reason: "private" });
  assert.deepEqual(choice(live(listOf([""])), "Missing", nothingPrivate).names, []);
});

test("a heading nobody sees doesn't stand in for the real one", () => {
  const heading = (innerText, seen) => ({ innerText, compareDocumentPosition: () => 4, checkVisibility: how => seen || !(how?.visibilityProperty && how?.opacityProperty) });
  assert.equal(shown(button("Next"), { headings: [heading("Checkout", true), heading("Safe page", false), heading("  ", true)] }).under, "Checkout");
});

test("marks nobody sees are left out of a name, and a cut shows", () => {
  assert.equal(shown(button("Next"), { accName: "Ne\u200bxt\u202e\u{e0041}" }).name, "Next");
  assert.ok(shown(button("Buy ".repeat(80)), { accName: "Go" }).name.startsWith("Buy Buy") && shown(button("Buy ".repeat(80)), { accName: "Go" }).name.includes("… (Go)"));
});

test("a link that goes somewhere else by now isn't the same", () => {
  const page = documentWith();
  const link = href => shown({ ...button("More"), localName: "a", href }, { page });
  assert.ok(!same(link("https://a.example/2"), link("https://a.example/1")));
  assert.ok(same(link("https://a.example/1"), link("https://a.example/1")));
});

for (const source of ["visible", "accessible"]) {
  test(`the full ${source} name is compared but only the short name is sent`, () => {
    const page = documentWith(), prefix = "Garden layout and directions. ".repeat(12);
    const name = (end, doc = page) => shown(button(source === "visible" ? prefix + end : "Garden"),
      { page: doc, accName: source === "accessible" ? prefix + end : "Garden" });
    const first = name("North"), after = name("South");
    assert.equal(first.name, after.name, "the readable name stayed the same");
    assert.ok(!JSON.stringify(after).includes("South"));
    assert.ok(same(name("North"), first));
    assert.ok(!same(after, first));
    assert.ok(!same(name("North", documentWith()), first), "the comparison value is document-local");
  });
}

test("a card number is never typed, whatever the field is called", () => {
  const field = { ...plain, role: "textbox", name: "Reference" };
  assert.equal(refusal({ do: "type", text: "4111 1111 1111 1111" }, field, true), "private");
  assert.equal(refusal({ do: "type", text: "2027 01 14" }, field, true), "");
});

/** A small tree: [name, ...children], where a child that is a string is text and one with `press` is a button. */
function tree(node, parentElement = null) {
  if (typeof node === "string") return { text: node };
  const { press, kids = [], body } = node;
  const el = { localName: press ? "button" : "div", type: "button", parentElement, form: null, ariaLabel: node.label ?? null,
    matches: what => !!(press && what.includes("button")) || !!(body && what.includes("body")), checkVisibility: () => !node.gone };
  const children = press ? [{ text: press }] : kids.map(kid => tree(kid, el));
  el.kids = children;
  Object.defineProperty(el, "textContent", { get: () => children.map(kid => kid.text ?? kid.textContent).join("") });
  Object.defineProperty(el, "innerText", { get: () => children.map(kid => kid.text ?? kid.innerText).join("\n") });
  el.all = () => children.filter(kid => !kid.text).flatMap(kid => [kid, ...kid.all()]);
  el.contains = other => other === el || el.all().includes(other);
  el.querySelectorAll = () => el.all().filter(one => one.localName === "button");
  return el;
}

test("one of several buttons with the same name is told apart by its row", () => {
  const hidden = { values: new Set(), all: new Set(), around: new Set() };
  const row = (...kids) => ({ kids });
  const page = (...kids) => { const root = tree({ body: true, kids }); const all = root.querySelectorAll(); for (const el of all) el.getRootNode = () => root; return all; };
  const [first, , second] = page(row("Blue tent", "Two people, $40", { press: "Remove" }, { press: "Save for later" }), row("Camp stove", { press: "Remove" }));
  assert.deepEqual(alikeAs(first, hidden), { alike: 2, nth: 1, near: "Blue tent Two people, $40" });
  assert.deepEqual(alikeAs(second, hidden), { alike: 2, nth: 2, near: "Camp stove" });
  // Nothing in the row says which.
  const [bare] = page(row({ press: "Remove" }), row({ press: "Remove" }), row({ press: "Remove" }));
  assert.deepEqual(alikeAs(bare, hidden), { alike: 3, nth: 1, near: "" });
  // Nor when another row says the same.
  const twins = page(row("Blue tent", { press: "Remove" }), row("Blue tent", { press: "Remove" }));
  assert.deepEqual(alikeAs(twins[1], hidden), { alike: 2, nth: 2, near: "" });
  // The only one, or the only one that shows, needs no telling apart.
  const [only] = page(row("Blue tent", { press: "Remove" }), row("Camp stove", { press: "Remove", gone: true }));
  assert.deepEqual(alikeAs(only, hidden), { alike: 1, nth: 1, near: "" });
  const [long] = page(row("x ".repeat(200), { press: "Remove" }), row({ press: "Remove" }));
  assert.ok(alikeAs(long, hidden).near.length <= 80);
});

test("a unique button needs uncut, nonprivate context around it", () => {
  const hidden = { values: new Set(), all: new Set(["secret detail"]), around: new Set() };
  const context = (...kids) => {
    const root = tree({ body: true, kids: [...kids, { press: "Approve" }] });
    const [el] = root.querySelectorAll();
    root.querySelectorAll = () => []; // no media or form fields
    root.ownerDocument = { defaultView: { getComputedStyle: () => ({}) } };
    return completePressContext(el, "Approve", hidden, new Map());
  };
  assert.deepEqual(JSON.parse(context("Review", "Blue tent")), ["Review Blue tent Approve", []]);
  assert.notEqual(context("Review", "Blue tent"), context("Review", "Red tent"));
  assert.equal(context(), "");
  assert.equal(context("x".repeat(400)), "");
  assert.equal(context("secret detail"), "");
  assert.equal(context("x".repeat(392)), ""); // 400 with the separating space and button
  // The packaged retry fixture puts its heading and button directly in body.
  const bell = tree({ body: true, kids: ["Bell", { press: "Ring the bell" }] });
  const [ring] = bell.querySelectorAll();
  bell.querySelectorAll = () => [];
  bell.ownerDocument = { defaultView: { getComputedStyle: () => ({}) } };
  assert.deepEqual(JSON.parse(completePressContext(ring, "Ring the bell", hidden, new Map())), ["Bell Ring the bell", []]);
});

function reviewContext(elements, { shadow = false, roots = [], getComputedStyle = (el, pseudo) => el.styles?.[pseudo ?? "self"] ?? {}, icon = null } = {}) {
  const root = tree({ body: true, kids: ["Review", { press: "Approve" }] });
  const [el] = root.querySelectorAll();
  const owns = el.contains;
  el.contains = other => other === icon || owns(other);
  root.querySelectorAll = selector => selector === "*" ? elements : elements.filter(node => selector.split(",").includes(node.localName));
  const contains = root.contains;
  root.contains = node => elements.includes(node) || contains(node);
  root.ownerDocument = { defaultView: { getComputedStyle }, getConnectedShadowRoots: () => shadow ? [{ host: root }] : roots };
  return completePressContext(el, "Approve", { values: new Set(), all: new Set() }, new Map());
}

function contextElement(localName, more = {}) {
  return Object.defineProperties({ localName, checkVisibility: () => true, getAttribute: () => null }, Object.getOwnPropertyDescriptors(more));
}

test("the same button beside a different photo or alt text isn't a repeat", () => {
  const photo = (currentSrc, alt = "A tent") => contextElement("img", { currentSrc, alt });
  const first = reviewContext([photo("https://a.example/blue.png")]);
  assert.ok(first);
  assert.notEqual(first, reviewContext([photo("https://a.example/red.png")]));
  assert.notEqual(first, reviewContext([photo("https://a.example/blue.png", "Another tent")]));
  const unseen = { ...photo("https://a.example/red.png"), checkVisibility: () => false };
  assert.equal(first, reviewContext([unseen, photo("https://a.example/blue.png")]));
});

test("changed field values or checked states distinguish the next item", () => {
  const value = value => contextElement("input", { type: "text", value });
  const first = reviewContext([value("Blue tent")]);
  assert.ok(first);
  assert.notEqual(first, reviewContext([value("Red tent")]));
  const check = checked => contextElement("input", { type: "checkbox", value: "yes", checked });
  assert.notEqual(reviewContext([check(true)]), reviewContext([check(false)]));
});

for (const [kind, element] of [
  ["password", contextElement("input", { type: "password", get value() { throw Error("read a password"); } })],
  ["card field", contextElement("input", { type: "text", getAttribute: () => "cc-number", get value() { throw Error("read a card field"); } })],
  ["unmarked card number", contextElement("input", { type: "text", value: "4111 1111 1111 1111" })],
  ...["canvas", "video", "frame", "iframe", "svg", "object", "embed", "audio", "math"].map(tag => [tag, contextElement(tag)]),
]) {
  test(`a context with ${kind} can't identify a repeat`, () => assert.equal(reviewContext([element]), ""));
}

test("a context with a shadow root can't identify a repeat", () => {
  assert.equal(reviewContext([], { shadow: true }), "");
});

for (const [tag, type] of [["input", "text"], ["select", "select-one"]]) {
  test(`Firefox's own ${tag} shadow root doesn't prevent comparing field values`, () => {
    const field = contextElement(tag, { type, value: "Blue tent" });
    const roots = [{ host: field, mode: "closed", isUAWidget: () => true }];
    const first = reviewContext([field], { roots });
    assert.ok(first);
    assert.equal(first, reviewContext([field], { roots }));
    field.value = "Red tent";
    assert.notEqual(first, reviewContext([field], { roots }));
  });
}

test("a closed author root still prevents identifying a repeat beside native fields", () => {
  const field = contextElement("select", { type: "select-one", value: "Blue tent" });
  const host = contextElement("div");
  const roots = [
    { host: field, mode: "closed", isUAWidget: () => true },
    { host, mode: "closed", isUAWidget: () => false },
  ];
  assert.equal(reviewContext([field, host], { roots }), "");
});

test("a CSS picture in a visible element or its generated content leaves the ordinary question", () => {
  for (const where of ["self", "::before", "::after"]) {
    for (const property of ["backgroundImage", "maskImage", "borderImageSource", "listStyleImage", "content"]) {
      const picture = contextElement("div", { styles: { [where]: { [property]: 'url("picture.png")' } } });
      assert.equal(reviewContext([picture]), "", `${property} of ${where}`);
    }
  }
  const hidden = contextElement("div", { checkVisibility: () => false, styles: { self: { backgroundImage: 'url("picture.png")' } } });
  assert.equal(reviewContext([hidden]), reviewContext([]));
});

test("a large section gives up before reading styles", () => {
  const elements = Array.from({ length: 500 }, () => contextElement("div"));
  assert.equal(reviewContext(elements, { getComputedStyle() { throw Error("read styles of a large section"); } }), "");
});

test("a plain section or an SVG icon in the pressed button can still identify a repeat", () => {
  const plainContext = reviewContext([]);
  assert.ok(plainContext);
  assert.equal(plainContext, reviewContext([]));
  const icon = contextElement("svg");
  assert.equal(reviewContext([icon], { icon }), plainContext);
  assert.equal(reviewContext([icon]), "", "the exception is only for the pressed button's own icon");

  const root = tree({ body: true, kids: ["Review", { press: "Approve" }, { press: "Next" }] });
  const [approve, next] = root.querySelectorAll();
  approve.contains = other => other === icon;
  root.querySelectorAll = () => [approve, next, icon];
  root.ownerDocument = { defaultView: { getComputedStyle: () => ({}) } };
  const hidden = { values: new Set(), all: new Set() }, cache = new Map();
  assert.ok(completePressContext(approve, "Approve", hidden, cache));
  assert.equal(completePressContext(next, "Next", hidden, cache), "", "a shared cache must not share the exception");
});

test("a repeat page key follows only the same address in the same task pane", () => {
  const shown = (spec, global = { documentPrincipal: { origin: "https://example.test" } }) => ({
    global, uri: { spec, equals: other => spec === other.spec },
  });
  let keys = 0;
  const mint = () => String(++keys);
  const home = "https://example.test/review";
  const first = shown(home + "?next=1#item");
  const pane = new Map();
  const key = pressPage(pane, first, first, mint);
  const lookup = next => pressPage(pane, next, next, mint);
  assert.ok(key);
  const reloaded = shown(first.uri.spec);
  assert.equal(lookup(reloaded), key);
  const query = shown(home + "?next=2#item", first.global);
  const fragment = shown(home + "?next=1#other", first.global);
  assert.notEqual(lookup(query), key);
  assert.notEqual(lookup(fragment), key);
  assert.equal(pressPage(pane, first, query, mint), undefined);
  assert.equal(pressPage(pane, first, reloaded, mint), undefined);
  assert.notEqual(pressPage(new Map(), first, first, mint), key);
});

test("the count is right, however many there are", () => {
  const hidden = { values: new Set(), all: new Set(), around: new Set() };
  const root = tree({ body: true, kids: Array.from({ length: 150 }, (_, i) => ({ kids: ["Item " + i, { press: "Add" }] })) });
  const all = root.querySelectorAll(); for (const el of all) el.getRootNode = () => root;
  assert.deepEqual(alikeAs(all[119], hidden), { alike: 150, nth: 120, near: "" });
});

test("a button whose row is another one by now isn't the same", () => {
  assert.ok(!same({ ...plain, near: "Camp stove" }, { ...plain, near: "Blue tent" }));
});

test("an icon font's letters are left out, and a name isn't said twice", () => {
  assert.equal(shown(button("\ue8b5 Leave now \ue5c5"), { accName: "\ue8b5 Leave now \ue5c5" }).name, "Leave now");
  assert.equal(shown(button("\ue8b5 Leave now \ue5c5"), { accName: "Leave now" }).name, "Leave now");
});

test("what a field without a name holds, unless it's private", () => {
  const hidden = { values: new Set(), all: new Set(["4821"]), around: new Set() };
  const field = (value, more = {}) => ({ localName: "input", type: "text", value, getAttribute: () => null, ...more });
  assert.equal(holds(field("9:41 AM"), "", hidden), "9:41 AM");
  assert.equal(holds(field("9:41 AM"), "Time", hidden), "", "a name is enough");
  assert.equal(holds(field("made-up", { type: "password" }), "", hidden), "");
  assert.equal(holds(field("4111 1111 1111 1111"), "", hidden), "");
  assert.ok(!holds(field("code 4821"), "", hidden).includes("4821"));
  assert.equal(holds({ localName: "select", selectedOptions: [{ label: "Leave now" }], getAttribute: () => null }, "", hidden), "Leave now");
  assert.equal(holds(button("Next"), "", hidden), "");
});

// A list as a page has it. An entry is [label, more].
const listOf = (...entries) => {
  const list = { localName: "select", type: "select-one", selectedIndex: 0, getAttribute: () => null };
  list.options = entries.map(([label, more = {}]) => ({ label, value: label, disabled: false, hidden: false, parentNode: list, ...more }));
  // A group sits right in its list, as on a real page.
  for (const { parentNode } of list.options) if (parentNode !== list) parentNode.parentNode = list;
  return list;
};
const group = (label, disabled = false) => ({ localName: "optgroup", label, disabled });

test("an entry in a list is found by its whole name, and only if there's one", () => {
  const list = listOf(["Peru"], ["  Portugal\n"], ["Portugal (Azores)"], ["Georgia", { parentNode: group("Countries") }], ["Georgia", { parentNode: group("States") }]);
  assert.deepEqual(entryNamed(list, "Portugal"), { index: 1, option: "Portugal" });
  for (const name of ["Port", "portugal", "Spain", "", " ", null, undefined, 1]) assert.equal(entryNamed(list, name).index, undefined, String(name));
  assert.equal(entryNamed(list, "Spain").reason, "no_entry");
  assert.equal(entryNamed(list, "Georgia").reason, "same_name");
});

test("an entry that can't be chosen isn't, and one that shares its name still counts", () => {
  for (const [what, more] of Object.entries({ disabled: { disabled: true }, hidden: { hidden: true }, group: { parentNode: group("Europe", true) } })) {
    assert.equal(entryNamed(listOf(["Peru"], ["Portugal", more]), "Portugal").reason, "no_entry", what);
    assert.equal(entryNamed(listOf(["Portugal"], ["Portugal", more]), "Portugal").reason, "same_name", what);
  }
});

test("a list that differs in any way isn't the same list", () => {
  const before = listPrint(listOf(["Peru"], ["Portugal"]));
  assert.equal(listPrint(listOf(["Peru"], ["Portugal"])), before);
  for (const [what, list] of Object.entries({
    order: listOf(["Portugal"], ["Peru"]), more: listOf(["Peru"], ["Portugal"], ["Spain"]), fewer: listOf(["Portugal"]),
    value: listOf(["Peru"], ["Portugal", { value: "ES" }]), disabled: listOf(["Peru"], ["Portugal", { disabled: true }]),
    hidden: listOf(["Peru", { hidden: true }], ["Portugal"]), group: listOf(["Peru"], ["Portugal", { parentNode: group("Europe") }]),
    // Joined without care, these read the same as the first.
    joined: listOf(["Peru\nPortugal"]), split: listOf(["Peru", { value: "Peru,Portugal" }]),
  })) assert.notEqual(listPrint(list), before, what);
});

test("choosing needs a name, and a card's or a code's list is the person's", () => {
  assert.ok(validStep({ do: "choose", option: "Portugal" }));
  for (const option of [undefined, null, "", " ", 1]) assert.ok(!validStep({ do: "choose", option }), String(option));
  for (const yes of [true, false]) {
    assert.equal(refusal({ do: "choose", option: "2031" }, { ...plain, role: "combobox", secret: true }, yes), "private");
    assert.equal(refusal({ do: "choose", option: "Portugal" }, { ...plain, role: "combobox" }, yes), "");
  }
});

// What choosing looks at besides the entries themselves.
const live = (list, more = {}) => Object.assign(list, { closest: () => list, multiple: false, isConnected: true, dispatchEvent() {},
  ownerDocument: { defaultView: { Event: class { constructor(type) { this.type = type; } } } }, ...more });
const nothingPrivate = { around: new Set(), all: [] };

test("approval binds the original list and entry even if replacements look identical", () => {
  const make = () => live(listOf(["Peru"], ["Portugal"]));
  const list = make();
  const mark = one => choice(one, "Portugal", nothingPrivate).list;
  const before = mark(list);
  assert.equal(mark(list), before);
  assert.notEqual(mark(make()), before);
  list.options[1] = { ...list.options[1] };
  assert.notEqual(mark(list), before);
});

test("an indirect reference can't choose whatever list a label points at", () => {
  const control = live(listOf(["Peru"], ["Portugal"]));
  const span = { localName: "span", closest: () => ({ localName: "label", control }) };
  assert.equal(choice(span, "Portugal", nothingPrivate).reason, "not_list");
});

test("input changing the selection stops change before it can save another entry", () => {
  const sent = [];
  const list = live(listOf(["Peru"], ["Portugal"]), { dispatchEvent(event) {
    sent.push(event.type);
    list.selectedIndex = event.type === "input" ? 0 : 1;
  } });
  assert.equal(choose(list, "Portugal"), "unconfirmed");
  assert.deepEqual(sent, ["input"]);
});

test("a single choice can't become a multiple choice during input", () => {
  const list = live(listOf(["Peru"], ["Portugal"], ["Spain"]), { dispatchEvent() {
    list.multiple = true;
    list.options[2].selected = true;
  } });
  assert.equal(choose(list, "Portugal"), "unconfirmed");
});

test("a card number inside a longer name is private too", () => {
  const number = "Visa 4111 1111 1111 1111 ending today";
  const list = live(listOf(["None"], [number], ["Business", { parentNode: group(number) }]));
  assert.deepEqual(choice(list, "Missing", nothingPrivate).names, ["None", "Business"]);
  assert.deepEqual(choice(list, "Business", nothingPrivate), { reason: "private" });
});

test("an entry that can't be named without a private value isn't offered for approval", () => {
  const list = live(listOf(["None"], ["Seat 1"], ["Seat 2"]));
  const hidden = { around: new Set(), all: new Set(["1", "2"]) };
  assert.equal(choice(list, "Seat 1", hidden).reason, "private");
});

test("a list whose entries don't sit plainly in it or in its own groups is left to the person", () => {
  // Firefox still counts an entry inside a <div> inside a group as that group's.
  for (const disabled of [false, true]) {
    const list = live(listOf(["None"], ["Today"]));
    const cancel = { ...group("Cancel my order", disabled), parentNode: list };
    list.options[1].parentNode = { localName: "div", parentNode: cancel };
    const found = choice(list, "Today", nothingPrivate);
    assert.ok(found.reason && !found.option, JSON.stringify(found));
    assert.equal(choice(list, "Missing", nothingPrivate).names, undefined, "nothing in it is suggested either");
    assert.equal(choose(list, "Today"), "changed");
    assert.equal(list.selectedIndex, 0);
  }
});

test("an entry moved out of its plain place while it's chosen doesn't confirm the choice", () => {
  const list = live(listOf(["None"], ["Today"]), { dispatchEvent() {
    list.options[1].parentNode = { localName: "div", parentNode: { ...group("Cancel my order"), parentNode: list } };
  } });
  assert.equal(choose(list, "Today"), "unconfirmed");
});

test("a card number is found with other digits right before or after it", () => {
  for (const number of ["Card 1 - 4111 1111 1111 1111", "4111 1111 1111 1111 2", "12 4111111111111111 34", "\uff14\uff11\uff11\uff11 1111 1111 1111"]) {
    const list = live(listOf(["None"], [number], ["Business", { parentNode: group(number) }]));
    assert.deepEqual(choice(list, "Missing", nothingPrivate).names, ["None", "Business"], number);
    assert.deepEqual(choice(list, number, nothingPrivate), { reason: "private" }, number);
    assert.deepEqual(choice(list, "Business", nothingPrivate), { reason: "private" }, number);
  }
  // Long numbers that hold no card number are still names.
  const order = "Order 1000 0000 0000 0000 0000";
  assert.equal(choice(live(listOf(["None"], [order])), order, nothingPrivate).option, order);
});

test("a private value is found however the page spells it", () => {
  const nfd = "Cafe\u0301-2026", nfc = "Caf\u00e9-2026", wide = "Caf\u00e9-\uff12\uff10\uff12\uff16";
  for (const secret of [nfd, nfc]) for (const label of [nfd, nfc, wide]) {
    const hidden = { around: new Set(), all: new Set([secret]) };
    const list = live(listOf(["None"], [label], ["Business", { parentNode: group(label) }]));
    const which = JSON.stringify([secret, label]);
    assert.deepEqual(choice(list, "Missing", hidden).names, ["None", "Business"], which);
    assert.deepEqual(choice(list, label, hidden), { reason: "private" }, which);
    assert.deepEqual(choice(list, "Business", hidden), { reason: "private" }, which);
    list.selectedOptions = [list.options[1]];
    assert.equal(holds(list, "", hidden), "", which);
  }
});

test("a cleaned card number is neither suggested nor shown as a group", () => {
  const number = "4111\u200b1111 1111 1111";
  const list = live(listOf(["None"], [number], ["Business", { parentNode: group(number) }]));
  assert.deepEqual(choice(list, "Missing", nothingPrivate).names, ["None", "Business"]);
  assert.deepEqual(choice(list, "Business", nothingPrivate), { reason: "private" });
});

test("the list's name preserves double marks too", () => {
  const list = live(listOf(["Peru"], ["Portugal"]), { closest: () => null });
  assert.equal(shown(list, { accName: '6" pipe' }).name, "6″ pipe");
});

test("a group that is hidden by its style hides its entries too", () => {
  const parentNode = group("Europe");
  const ownerDocument = { defaultView: { getComputedStyle: el => ({ display: el === parentNode ? "none" : "block" }) } };
  const list = live(listOf(["Peru"], ["Portugal", { parentNode, ownerDocument }]));
  assert.deepEqual(choice(list, "Portugal", nothingPrivate).names, ["Peru"]);
});

test("a card number in a group stays private", () => {
  const list = live(listOf(["None"], ["Business", { parentNode: group("4111 1111 1111 1111") }]));
  assert.deepEqual(choice(list, "Business", nothingPrivate), { reason: "private" });
});

test("a menu identified by its current selection must still have that selection", () => {
  const list = live(listOf(["Peru"], ["Spain"], ["Portugal"]));
  const before = choice(list, "Portugal", nothingPrivate);
  list.selectedIndex = 1;
  assert.notEqual(choice(list, "Portugal", nothingPrivate).list, before.list);
});

test("a replacement with the same label doesn't confirm the choice", () => {
  const list = live(listOf(["Peru"], ["Portugal"]), { dispatchEvent() {
    list.options[1] = { ...list.options[1], value: "other" };
  } });
  assert.equal(choose(list, "Portugal"), "unconfirmed");
});

test("the names the AI is given can be sent back as they are", () => {
  const long = "x".repeat(119);
  const odd = live(listOf(["None"], ["C\u00f4te d\u2019Ivoire"], ["6\" pipe [steel]"], ["A\u200bB"], [long + " one, " + "y".repeat(20)]));
  const { reason, names, count } = choice(odd, "Nowhere", nothingPrivate);
  assert.deepEqual([reason, names.length, count], ["no_entry", 5, 5]);
  for (const name of names.slice(1)) assert.ok(choice(odd, name, nothingPrivate).list, name);
  // The agent drops these marks from a page's words.
  assert.ok(names.every(name => !/[[\]"\u2018\u2019\u201c\u201d\u200b]/u.test(name)), names.join("|"));
  assert.ok(choice(odd, "C\u00f4te d'Ivoire", nothingPrivate).list, "a plain apostrophe is the same name");
});

test("a yes to an arrow or a choice ends when the list becomes a card's", () => {
  const month = { ...plain, role: "combobox", name: "Expiry month" };
  for (const step of [{ do: "press", key: "ArrowDown" }, { do: "choose", option: "05" }]) {
    assert.equal(refusal(step, month, true), "");
    assert.ok(!same({ ...month, option: "05", list: "1", secret: true }, { ...month, option: "05", list: "1" }, step), "it isn't what was agreed to");
    assert.equal(refusal(step, { ...month, secret: true }, true), "private");
  }
});

test("a double quote in a measurement never turns into a single quote", () => {
  const list = live(listOf(["None"], ['6" pipe', { parentNode: group('8" stock') }]));
  const missing = choice(list, "6' pipe", nothingPrivate);
  assert.equal(missing.reason, "no_entry");
  assert.ok(missing.names.includes("6″ pipe"));
  for (const name of ['6" pipe', '6″ pipe']) {
    const found = choice(list, name, nothingPrivate);
    assert.equal(found.option, "6″ pipe");
    assert.equal(found.group, "8″ stock");
  }
});

test("two entries that would look the same in the question are the same name", () => {
  assert.equal(choice(live(listOf(["None"], ["6 pipe"], ["6\" pipe"])), "6 pipe", nothingPrivate).reason, "same_name");
  // A long name is never cut here, so two long names that differ only at the
  // end are still told apart, not merged into one.
  const start = "x".repeat(130);
  assert.ok(choice(live(listOf(["None"], [start + " a"], [start + " b"])), start + " a", nothingPrivate).list, "told apart in full");
});

test("the same name however it's stored, and marks nobody sees don't count", () => {
  const nfc = "Caf\u00e9", nfd = "Cafe\u0301"; // one precomposed letter, the other a letter plus a combining accent
  assert.notEqual(nfc, nfd, "stored differently");
  for (const [stored, typed] of [[nfc, nfd], [nfd, nfc]])
    assert.deepEqual(entryNamed(listOf(["Peru"], [stored]), typed), { index: 1, option: nfc }, JSON.stringify([stored, typed]));
  // Marks with nothing to see (a filler, a blank braille cell, a joiner, a
  // selector) don't make two names different, or keep a name from matching.
  const marked = "Ivory\u3164\u2800\u034f\ufe0f Coast";
  assert.deepEqual(entryNamed(listOf(["Peru"], [marked]), "Ivory Coast"), { index: 1, option: "Ivory Coast" });
  // A name with nothing visible at all can't be chosen, and isn't offered.
  const blank = listOf(["Peru"], ["\u3164\u2800\u034f\ufe0f"]);
  assert.equal(entryNamed(blank, "\u3164\u2800\u034f\ufe0f").reason, "no_entry");
  assert.equal(choice(live(blank), "Nowhere", nothingPrivate).names.length, 1, "the blank entry isn't offered");
});

test("what's drawn with no box at all, display: none included, can't be offered or chosen", () => {
  const styled = display => ({ defaultView: { getComputedStyle: () => ({ display }) } });
  const shown = listOf(["Peru"], ["Portugal", { ownerDocument: styled("block") }]);
  assert.deepEqual(entryNamed(shown, "Portugal"), { index: 1, option: "Portugal" });
  const none = listOf(["Peru"], ["Portugal", { ownerDocument: styled("none") }]);
  assert.equal(entryNamed(none, "Portugal").reason, "no_entry");
  assert.equal(choice(live(none), "Nowhere", nothingPrivate).names.length, 1, "not offered either");
});

test("what Firefox shows wins over an empty label attribute", () => {
  // renderedLabel is chrome-only; a plain option in a test has none, so the
  // ordinary label is used, as it is everywhere else in these tests.
  const list = listOf(["Peru"], ["", { renderedLabel: "Portugal", label: "" }]);
  assert.deepEqual(entryNamed(list, "Portugal"), { index: 1, option: "Portugal" });
});

test("the names nearest to what was asked for come first, and only what can be chosen", () => {
  const list = live(listOf(["Peru"], ["Spain"], ["Gone", { disabled: true }], [""], ["Portugal"]));
  assert.deepEqual(choice(list, "Portugal (mainland)", nothingPrivate).names, ["Portugal", "Peru", "Spain"]);
  const many = live(listOf(...Array.from({ length: 5000 }, (_, i) => ["Entry " + i])));
  const found = choice(many, "Nowhere", nothingPrivate);
  assert.ok(found.names.length <= 300 && found.count === 5000);
});

test("what isn't one plain list of choices is refused, and a private one names nothing", () => {
  const list = more => live(listOf(["Peru"], ["Portugal"]), more);
  assert.equal(choice(list({ localName: "div" }), "Portugal", nothingPrivate).reason, "not_list");
  assert.equal(choice(list({ multiple: true }), "Portugal", nothingPrivate).reason, "takes_several");
  assert.equal(choice(list(), "Peru", nothingPrivate).reason, "already");
  assert.deepEqual(choice(list({ getAttribute: name => name === "autocomplete" ? "cc-exp" : null }), "Spain", nothingPrivate), { reason: "private" });
});

test("a choice needs the same entry in the same list, and nothing missing", () => {
  const step = { do: "choose", option: "Portugal" }, asked = { ...plain, option: "Portugal", list: "1" };
  assert.ok(same({ ...asked }, asked, step));
  assert.ok(!same({ ...asked, list: "2" }, asked, step) && !same({ ...asked, option: "Peru" }, asked, step));
  for (const lacks of ["option", "list"]) {
    const { [lacks]: _, ...rest } = asked;
    assert.ok(!same(rest, rest, step), "neither side says " + lacks);
  }
});

test("choosing sends what a person's choice does, and says when it didn't last", () => {
  const sent = [];
  const list = live(listOf(["Peru"], ["Portugal"]), { dispatchEvent: event => sent.push(event.type) });
  assert.equal(choose(list, "Portugal"), "");
  assert.deepEqual([list.selectedIndex, sent], [1, ["input", "change"]]);
  const back = live(listOf(["Peru"], ["Portugal"]), { dispatchEvent() { back.selectedIndex = 0; } });
  assert.equal(choose(back, "Portugal"), "unconfirmed");
  // The page took the list away while handling the choice: that may or may
  // not have done something, never a plain yes.
  const gone = live(listOf(["Peru"], ["Portugal"]), { dispatchEvent() { gone.isConnected = false; gone.selectedIndex = -1; } });
  assert.equal(choose(gone, "Portugal"), "unconfirmed");
  const lacks = live(listOf(["Peru"], ["Spain"]), { dispatchEvent: () => assert.fail("nothing was chosen") });
  assert.equal(choose(lacks, "Portugal"), "changed");
  assert.equal(lacks.selectedIndex, 0);
});

test("a question about a tool Skink wrote says whose site it's for and has the code that runs", () => {
  const savedTool = { origin: "https://shop.example", name: "reserve", description: "Reserves it.", code: "return 1", revision: "r1" };
  assert.deepEqual(questionMeta({ title: "pages__other_example_page__reserve", _meta: { skink: { savedTool } } }),
    { skink: { page: null, saved: { site: "shop.example", does: "Reserves it.", code: "return 1" } } });
  assert.deepEqual(questionMeta({ title: "x", _meta: { skink: { savedTool: { ...savedTool, origin: "nowhere" } } } }), { skink: { page: null } });
});
