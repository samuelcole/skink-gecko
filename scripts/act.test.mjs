import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({ resolve: (name, context, next) => next(name.replace("resource:///actors/", new URL("../src/browser/actors/", import.meta.url).href), context) });
const { alikeAs, beside, completePressContext, describe, emptyBeside, holds, pressPage, questionMeta, refusal, same, validStep } = await import("../src/browser/actors/SkinkAct.sys.mjs");

const plain = { role: "button", name: "Next", under: "Books", secret: false, goes: "", alike: 1, nth: 1, near: "", clickAlwaysAsks: false, enterAlwaysAsks: false };

test("any difference in the target stops the step, and so does a missing fact", () => {
  assert.ok(same({ ...plain }, plain));
  for (const [fact, value] of Object.entries({ role: "link", name: "Pay", under: "Checkout", secret: true, clickAlwaysAsks: "form", enterAlwaysAsks: "sensitive" })) {
    assert.ok(!same({ ...plain, [fact]: value }, plain), fact);
    const { [fact]: _, ...missing } = plain;
    assert.ok(!same(plain, missing), "missing " + fact);
  }
  assert.ok(!same(null, plain) && !same(plain, null) && !same(plain, undefined));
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

test("only the agent's own click, type and level questions bring their own details", () => {
  const ask = { kind: "actions" }, page = { site: "shop.example", tool: "buy", documentId: 7 };
  const from = (title, page) => questionMeta({ title, _meta: { skink: { ask, page: "forged" }, other: 1 } }, page);
  for (const title of ["pages__webpane_act", "pages__set_site_level"]) assert.deepEqual(from(title), { skink: { page: null, ask } });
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
  const service = { getAccessibleFor: el => el === box ? { role: 1, computedARIARole: "checkbox", name: "Use 9315 next time", DOMNode: box, getState() {} } : null };
  const { name, under } = describe(box, service);
  assert.deepEqual([name, under], ["Use [private] next time", "Welcome [private]"]);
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
function shown(el, { headings = [], accName = "Next", more = {} } = {}) {
  globalThis.Ci = { nsIAccessibleRole: {}, nsIAccessibleStates: {} };
  const page = { getConnectedShadowRoots: () => [], getElementById: () => null, defaultView: { scrollX: 0, scrollY: 0 }, querySelectorAll: what => what.startsWith("h1") ? headings : [] };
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

test("a heading nobody sees doesn't stand in for the real one", () => {
  const heading = (innerText, seen) => ({ innerText, compareDocumentPosition: () => 4, checkVisibility: how => seen || !(how?.visibilityProperty && how?.opacityProperty) });
  assert.equal(shown(button("Next"), { headings: [heading("Checkout", true), heading("Safe page", false), heading("  ", true)] }).under, "Checkout");
});

test("marks nobody sees are left out of a name, and a cut shows", () => {
  assert.equal(shown(button("Next"), { accName: "Ne\u200bxt\u202e\u{e0041}" }).name, "Next");
  assert.ok(shown(button("Buy ".repeat(80)), { accName: "Go" }).name.startsWith("Buy Buy") && shown(button("Buy ".repeat(80)), { accName: "Go" }).name.includes("… (Go)"));
});

test("a link that goes somewhere else by now isn't the same", () => {
  const link = href => ({ ...button("More"), localName: "a", href });
  assert.ok(!same(shown(link("https://a.example/2")), shown(link("https://a.example/1"))));
  assert.ok(same(shown(link("https://a.example/1")), shown(link("https://a.example/1"))));
});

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

test("a question about a tool Skink wrote says whose site it's for and has the code that runs", () => {
  const savedTool = { origin: "https://shop.example", name: "reserve", description: "Reserves it.", code: "return 1", revision: "r1" };
  assert.deepEqual(questionMeta({ title: "pages__other_example_page__reserve", _meta: { skink: { savedTool } } }),
    { skink: { page: null, saved: { site: "shop.example", does: "Reserves it.", code: "return 1" } } });
  assert.deepEqual(questionMeta({ title: "x", _meta: { skink: { savedTool: { ...savedTool, origin: "nowhere" } } } }), { skink: { page: null } });
});
