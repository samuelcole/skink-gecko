/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { siteName, siteStep, sitesSet, usualStep, withSite, withUsual, type Acting } from "./siteLimits.ts";

const SHOP = "https://shop.example";
const NEWS = "https://news.example";

test("with nothing saved, or nonsense, Skink asks first", () => {
  for (const acting of [{}, { ceiling: "4" }, { ceiling: 9 }, { ceiling: null, origins: [] }, { origins: { [SHOP]: null } }, { origins: { [SHOP]: { ceiling: "x" } } }] as Acting[]) {
    assert.deepEqual([usualStep(acting), siteStep(acting, SHOP), sitesSet(acting)], [1, 1, []], JSON.stringify(acting));
  }
});

test("each step saves what the agent reads as that step", () => {
  assert.deepEqual(withSite({}, SHOP, 0).origins, { [SHOP]: { ceiling: 1, useAsDefault: false } });
  assert.deepEqual(withSite({}, SHOP, 2).origins, { [SHOP]: { ceiling: 4, useAsDefault: true } });
  assert.deepEqual(withSite({ ceiling: 1 }, SHOP, 1).origins, { [SHOP]: { ceiling: 3, useAsDefault: false } });
  for (const usual of [0, 1] as const) {
    for (const step of [0, 1, 2] as const) {
      assert.equal(siteStep(withSite(withUsual({}, usual), SHOP, step), SHOP), step);
    }
  }
});

test("a limit of 4 that still asks is Ask me first, and never the usual for every site", () => {
  assert.equal(siteStep({ origins: { [SHOP]: { ceiling: 4, useAsDefault: false } } }, SHOP), 1);
  assert.equal(siteStep({ origins: { [SHOP]: { ceiling: 4, useAsDefault: "yes" } } }, SHOP), 1);
  assert.equal(usualStep({ ceiling: 4, useAsDefault: true }), 1);
  assert.equal(siteStep({ ceiling: 4, useAsDefault: true }, SHOP), 1);
});

test("the old pointing level reads as You drive", () => {
  assert.equal(usualStep({ ceiling: 2 }), 0);
  assert.equal(siteStep({ origins: { [SHOP]: { ceiling: 2 } } }, SHOP), 0);
});

test("choosing the usual step takes the site off the list", () => {
  const set = withSite(withSite({}, SHOP, 2), NEWS, 0);
  assert.deepEqual(sitesSet(set), [{ origin: NEWS, step: 0 }, { origin: SHOP, step: 2 }]);
  const back = withSite(set, SHOP, 1);
  assert.deepEqual(sitesSet(back), [{ origin: NEWS, step: 0 }]);
  assert.deepEqual(back.origins, { [NEWS]: { ceiling: 1, useAsDefault: false } });
});

test("moving the usual there and back changes no site", () => {
  const set = withSite(withSite({}, SHOP, 2), NEWS, 0);
  const moved = withUsual(set, 0);
  assert.deepEqual(sitesSet(moved), [{ origin: SHOP, step: 2 }]);
  assert.equal(siteStep(moved, NEWS), 0);
  assert.deepEqual(sitesSet(withUsual(moved, 1)), sitesSet(set));
});

test("a change keeps everything it doesn't know, and what it was given", () => {
  const acting = { ceiling: 3, later: { a: 1 }, origins: { [SHOP]: { ceiling: 4, useAsDefault: true, note: "n" }, [NEWS]: { ceiling: 1 } } };
  const before = structuredClone(acting);
  assert.deepEqual(withSite(acting, SHOP, 0), {
    ceiling: 3,
    later: { a: 1 },
    origins: { [SHOP]: { ceiling: 1, useAsDefault: false, note: "n" }, [NEWS]: { ceiling: 1 } },
  });
  assert.deepEqual(withSite(acting, SHOP, 1).origins, { [SHOP]: { note: "n" }, [NEWS]: { ceiling: 1 } });
  assert.deepEqual(withUsual(acting, 0), { ...before, ceiling: 1 });
  assert.deepEqual(acting, before);
});

test("a site's name is its address without https, which alone goes unsaid", () => {
  assert.deepEqual([SHOP, "http://shop.example", "https://shop.example:8443"].map(siteName), ["shop.example", "http://shop.example", "shop.example:8443"]);
});
