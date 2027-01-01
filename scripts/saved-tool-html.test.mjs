import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { giveReading } from "../src/browser/actors/SkinkOutline.sys.mjs";

// Exercise the actual sandbox prelude and JSON bridge. The packaged actor
// check covers Gecko parsing, selector matching and blocked resource loads.
test("a fetched HTML reader shares the detached parse and leaves raw text intact", async t => {
  const box = createContext({});
  box.Promise = runInContext("Promise", box);
  const saved = { Cu: globalThis.Cu, ChromeUtils: globalThis.ChromeUtils, DOMParser: globalThis.DOMParser };
  t.after(() => Object.assign(globalThis, saved));
  globalThis.Cu = { exportFunction: fn => fn };
  globalThis.ChromeUtils = { now: () => performance.now() };
  const dbg = {
    executeInGlobal: source => ({ return: { call: (_, ...args) => ({ return: runInContext(source, box)(...args) }) } }),
    makeDebuggeeValue: value => value,
  };
  const origin = "https://plain.example";
  const document = {
    documentURI: origin + "/", baseURI: origin + "/", nodePrincipal: { originNoSuffix: origin },
    title: "Open page", body: { innerText: "Open page" }, querySelectorAll: () => [],
  };
  const source = '<main><a href="next">An answer</a></main>';
  const privateText = "a-fake-password";
  const field = { localName: "input", type: "password", defaultValue: privateText,
    getAttribute: () => null, removeAttribute(name) { assert.equal(name, "value"); this.defaultValue = ""; } };
  const privateSource = `<input type=password value=${privateText}><p>${privateText}</p>`;
  const link = { localName: "a", textContent: "An answer", attributes: [{ name: "href", value: "next" }] };
  let parses = 0, requests = 0;
  globalThis.DOMParser = class {
    parseFromString(text, type) {
      parses++;
      assert.equal(type, "text/html");
      if (text === privateSource) return {
        body: { textContent: privateText },
        documentElement: { get outerHTML() { return `<p>${privateText}</p>`; } },
        querySelectorAll: sel => sel === "input,textarea,select" ? [field] : [],
      };
      assert.equal(text, source);
      return { body: { textContent: "An answer" }, querySelectorAll: sel => sel === "main a" ? [link] : [] };
    }
  };
  const end = giveReading({ document, AbortController,
    DOMParser: class { constructor() { throw new Error("page parser was used"); } },
    async fetch(url, options) {
      assert.ok([origin + "/article", origin + "/private"].includes(url));
      assert.equal(options.mode, "same-origin");
      assert.equal(options.credentials, "same-origin");
      requests++;
      const response = new Response(url.endsWith("/private") ? privateSource : source);
      Object.defineProperty(response, "url", { value: origin + "/books/article" });
      return response;
    },
  }, box, dbg, assert.fail);
  t.after(end);
  const got = await runInContext(`(async () => {
    const raw = await fetch('/article');
    const html = await raw.html();
    return JSON.stringify([
      await raw.text(), await page.text(), await html.text(), await html.text(),
      (await html.all('main a'))[0].href, (await raw.all('main a'))[0].text,
      Object.isFrozen(html), Object.keys(html), typeof DOMParser, typeof document,
    ]);
  })()`, box);
  assert.deepEqual(JSON.parse(got), [source, "Open page", "An answer", "An answer",
    origin + "/books/next", "An answer", true, ["all", "text"], "undefined", "undefined"]);
  assert.equal(parses, 1);
  assert.equal(requests, 1);
  const hidden = await runInContext(`(async () => {
    const reply = await fetch('/private');
    return JSON.stringify([await reply.html().text(), await reply.text()]);
  })()`, box);
  assert.deepEqual(JSON.parse(hidden), ["[private]", "<p>[private]</p>"]);
  assert.equal(field.defaultValue, "", "remove the value from the detached DOM, not just the reply");
  await assert.rejects(runInContext(`(async () => {
    const raw = await fetch('/article');
    const html = await raw.html();
    Object.prototype.toJSON = () => ({ id: 0 });
    return html.text();
  })()`, box), /no such fetched page/i);
});
