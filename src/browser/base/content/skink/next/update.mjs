/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The new UI's update prompt: a bar across the top of the window.

const { CHANGED, SkinkUpdate, startUpdates } = ChromeUtils.importESModule(
  "resource:///actors/SkinkUpdate.sys.mjs"
);

function html(name, text) {
  const element = document.createElementNS("http://www.w3.org/1999/xhtml", name);
  element.textContent = text;
  return element;
}

function render() {
  document.getElementById("skink-update")?.remove();
  const { state } = SkinkUpdate.status;
  if (state === "idle") {
    return;
  }
  const bar = html("div", "");
  bar.id = "skink-update";
  bar.setAttribute("role", "status");
  if (state === "ready") {
    const button = html("button", "Restart to update");
    button.addEventListener("click", () => SkinkUpdate.restart());
    bar.append(html("span", "An update is ready. Skink installs it when you quit."), button);
  } else {
    bar.append(html("span", "Skink can’t update itself from here. Move it to your Applications folder, then open it again."));
  }
  document.getElementById("shell-body").before(bar);
}

Services.obs.addObserver(render, CHANGED);
window.addEventListener("unload", () => Services.obs.removeObserver(render, CHANGED), { once: true });
render();
startUpdates();
