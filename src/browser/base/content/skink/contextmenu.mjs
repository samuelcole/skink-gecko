/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Skink's own right-click menu for pages. Firefox's ContextMenuParent hands the
// click's details to `window.nsContextMenu.contentData` and opens the popup with
// id contentAreaContextMenu; Skink fills it with a short list of its own.
export function installContextMenu(window, { openPane, askAgent }) {
  const { document } = window;
  const popup = document.createXULElement("menupopup");
  popup.id = "contentAreaContextMenu";
  document.getElementById("mainPopupSet").append(popup);
  window.nsContextMenu = { contentData: null };

  const item = (label, run) => {
    const mi = document.createXULElement("menuitem");
    mi.setAttribute("label", label);
    mi.addEventListener("command", run);
    return mi;
  };
  // The focused remote page takes edit commands through the window's command dispatcher.
  const command = cmd => document.commandDispatcher.getControllerForCommand(cmd)?.doCommand(cmd);
  const copyText = text =>
    Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);

  popup.addEventListener("popupshowing", e => {
    if (e.target != popup) {
      return;
    }
    const data = window.nsContextMenu.contentData;
    const { context, browser, selectionInfo } = data;
    const selected = selectionInfo?.fullText?.trim();
    const items = [];
    if (context.onLink) {
      items.push(item("Open link in new pane", () => openPane(context.linkURL, data.principal)));
      items.push(item("Copy link", () => copyText(context.linkURL)));
    }
    if (context.onImage && context.mediaURL) {
      items.push(item("Open image in new pane", () => openPane(context.mediaURL, data.principal)));
    }
    if (selected) {
      items.push(item("Copy", () => command("cmd_copy")));
      items.push(item("Ask Skink about this", () => askAgent(selected, browser.currentURI.spec)));
    }
    if (context.onEditable) {
      items.push(item("Paste", () => command("cmd_paste")));
    }
    items.push(item("Back", () => browser.goBack()));
    items.push(item("Reload", () => browser.reload()));
    popup.replaceChildren(...items);
  });
  popup.addEventListener("popuphiding", e => {
    if (e.target == popup) {
      window.nsContextMenu.contentData?.actor.hiding();
    }
  });
}
