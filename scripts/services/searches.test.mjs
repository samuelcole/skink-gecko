// node scripts/services/searches.test.mjs
// Which addresses count as a site's own search, and that nothing the person
// typed is in what's kept (SkinkSearchParent.sys.mjs).
import assert from "node:assert";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../src/browser/actors/SkinkSearchParent.sys.mjs", import.meta.url));
const { searchResultAddress: s } = await import("data:text/javascript;base64," + source.toString("base64"));
const o = "https://shop.example";
assert.deepEqual(s(o + "/search?q=garden%20birds", "Garden  birds"), { path: "/search", key: "q" });
assert.deepEqual(s(o + "/sch/i.html?_nkw=caf%C3%A9+cups&_sacat=0", "café cups"), { path: "/sch/i.html", key: "_nkw" });
// A box called "q" says nothing about a word that starts with one.
assert.deepEqual(s(o + "/search?q=quilts", "quilts"), { path: "/search", key: "q" });
for (const [a, w] of [["/search?q=a%20ferns", "ferns"], ["/search/ferns?q=ferns", "ferns"], ["/s/%2566erns?q=ferns", "ferns"], ["/s/f-e-rns?q=ferns", "ferns"],
  ["/cafe/x?q=caf%C3%A9", "café"], ["/ana/search?q=Ana%20Silva", "Ana Silva"], ["/al/search?q=al%20green", "al green"], ["/search?q=ferns&was=ferns", "ferns"],
  ["/search?ferns=ferns", "ferns"], ["/search?q1=ferns", "ferns"], ["/search#q=ferns", "ferns"], ["/ferns", "ferns"],
  ["/jo/search?q=joan", "joan"], ["/a/l/search?q=al", "al"], ["/JO/search?q=Jo", "Jo"]])
  assert.equal(s(o + a, w), null, a);
// A page can name its box after what's being typed. A piece of a typed word, or of the words run together, is refused.
for (const [a, w] of [["/search?quill=quillfeather", "quillfeather"], ["/search?lantern=lanterns", "lanterns"], ["/search?qu=quilts", "quilts"],
  ["/search?feather=quillfeather", "quillfeather"], ["/search?anasil=Ana%20Silva", "Ana Silva"], ["/search?x_quil=quilts", "quilts"]])
  assert.equal(s(o + a, w), null, a);
assert.equal(s("http://shop.example/search?q=ferns", "ferns"), null);
assert.equal(s("https://me@shop.example/search?q=ferns", "ferns"), null);

// A box that has held a password teaches nothing, shown or not (SkinkSearchChild.sys.mjs).
globalThis.JSWindowActorChild = class {};
const child = readFileSync(new URL("../../src/browser/actors/SkinkSearchChild.sys.mjs", import.meta.url));
const { searchWords } = await import("data:text/javascript;base64," + child.toString("base64"));
const box = more => ({ localName: "input", type: "text", name: "q", id: "", value: "quillfeather", defaultValue: "", hasBeenTypePassword: false, ...more });
const typed = (...fields) => searchWords({ elements: fields.map(box) });
assert.equal(typed({}), "quillfeather");
assert.equal(typed({ type: "password", hasBeenTypePassword: true }), null);
assert.equal(typed({ hasBeenTypePassword: true }), null, "a password that's shown");
assert.equal(typed({}, { name: "p", value: "", hasBeenTypePassword: true }), null, "an empty one beside the words");
console.log("ok");
