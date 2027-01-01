import assert from "node:assert/strict";
import { test } from "node:test";

// Exercise the real browser-side request observer with mock HTTP channels.
globalThis.ChromeUtils = { defineESModuleGetters() {} };
class HttpChannel {}
globalThis.Ci = { nsIHttpChannel: HttpChannel, nsIProxiedChannel: class {}, nsIContentPolicy: { TYPE_DOCUMENT: 6 } };
globalThis.Cr = { NS_BINDING_ABORTED: 1 };
globalThis.Services = {
  obs: { addObserver() {} },
  eTLD: { getBaseDomain: () => "library.example" },
};
const { SkinkAgent } = await import("../src/browser/actors/SkinkAgent.sys.mjs");
const local = SkinkAgent.localAddresses;
const browser = {};
const site = { prePath: "https://library.example", asciiHostPort: "library.example" };

function request(prePath, userPass = "") {
  const channel = Object.assign(new HttpChannel(), {
    URI: { prePath, asciiHostPort: new URL(prePath).host, userPass },
    loadInfo: {
      externalContentPolicyType: Ci.nsIContentPolicy.TYPE_DOCUMENT,
      targetBrowsingContext: { top: { embedderElement: browser } },
      redirectChainIncludingInternalRedirects: [{}],
    },
    cancel(reason) { this.canceled = reason; },
  });
  local.observe(channel, "http-on-modify-request");
  return channel.canceled ?? null;
}

test("show's navigation guard holds HTTP redirects to the exact origin", async () => {
  await local.keepTo(browser, site, async chosen => {
    assert.equal(request(site.prePath), null);
    for (const target of ["https://search.library.example", "https://library.example:444", "http://library.example"]) {
      assert.equal(request(target), Cr.NS_BINDING_ABORTED, target);
    }
    assert.equal(request(site.prePath, "user:password"), Cr.NS_BINDING_ABORTED);
    local.takenOver(browser);
    assert.equal(chosen(), true);
    assert.equal(request("https://search.library.example"), null);
  }, { exactOrigin: true });
});

test("the existing site search guard still allows a different subdomain", async () => {
  await local.keepTo(browser, site, async () => {
    assert.equal(request("https://search.library.example"), null);
  });
});
