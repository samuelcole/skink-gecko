import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { giveReading } from "../src/browser/actors/SkinkOutline.sys.mjs";

// Exercise the actual sandbox prelude and JSON bridge. The packaged actor
// check covers Gecko parsing, selector matching and blocked resource loads.
test("a fetched HTML reader shares the detached parse and leaves raw text intact", async t => {
  const box = createContext({});
  box.Promise = runInContext("Promise", box);
  const saved = { Cu: globalThis.Cu, ChromeUtils: globalThis.ChromeUtils };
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
  const link = { localName: "a", textContent: "An answer", attributes: [{ name: "href", value: "next" }] };
  let parses = 0, requests = 0;
  const end = giveReading({ document, AbortController,
    DOMParser: class {
      parseFromString(text, type) {
        assert.equal(text, source);
        assert.equal(type, "text/html");
        parses++;
        return { body: { textContent: "An answer" }, querySelectorAll: sel => sel === "main a" ? [link] : [] };
      }
    },
    async fetch(url, options) {
      assert.equal(url, origin + "/article");
      assert.equal(options.mode, "same-origin");
      assert.equal(options.credentials, "same-origin");
      requests++;
      const response = new Response(source);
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
  await assert.rejects(runInContext(`(async () => {
    const raw = await fetch('/article');
    const html = await raw.html();
    Object.prototype.toJSON = () => ({ id: 0 });
    return html.text();
  })()`, box), /no such fetched page/i);
});
