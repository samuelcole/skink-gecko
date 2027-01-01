/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The new UI's update prompt: a bar across the top of the window.

const { CHANGED, SkinkUpdate, startUpdates } = ChromeUtils.importESModule(
  "resource:///actors/SkinkUpdate.sys.mjs"
);

const { tasksWorking } = ChromeUtils.importESModule("resource:///actors/SkinkUIHost.sys.mjs");

function html(name, text) {
  const element = document.createElementNS("http://www.w3.org/1999/xhtml", name);
  element.textContent = text;
  return element;
}

const WINDOWS = Services.appinfo.OS === "WINNT";
let asking = false; // whether to stop the tasks Skink is working on

function button(text, press) {
  const element = html("button", text);
  element.addEventListener("click", press);
  return element;
}

function restart() {
  if (!asking && tasksWorking()) {
    asking = true;
    render();
    return;
  }
  asking = false;
  SkinkUpdate.restart();
}

function later() {
  asking = false;
  render();
}

function contents({ state, failed }) {
  if (state === "unwritable") {
    return [html("span", "Skink can’t update itself from here. Move it to your Applications folder, then open it again.")];
  }
  if (state === "starting") {
    return [html("span", "Starting the update…")];
  }
  if (asking) {
    return [
      html("span", "Skink is still working. Restarting now stops it."),
      button("Restart now", restart),
      button("Later", later),
    ];
  }
  const text = !WINDOWS ? "An update is ready. Skink installs it when you quit."
    : failed ? "Skink wasn’t updated. Nothing has changed."
    : "An update is ready. Windows may ask for your permission to install it.";
  return [html("span", text), button(failed ? "Try again" : "Restart to update", restart)];
}

function render() {
  document.getElementById("skink-update")?.remove();
  const status = SkinkUpdate?.status;
  if (!status || status.state === "idle") {
    return;
  }
  const bar = html("div", "");
  bar.id = "skink-update";
  bar.setAttribute("role", "status");
  bar.append(...contents(status));
  document.getElementById("shell-body").before(bar);
}

Services.obs.addObserver(render, CHANGED);
window.addEventListener("unload", () => Services.obs.removeObserver(render, CHANGED), { once: true });
render();
startUpdates();
