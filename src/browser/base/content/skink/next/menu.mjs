/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The right-click menu for pages. Firefox's ContextMenuParent looks for two
// things in the window: `nsContextMenu`, which it gives the details of the
// click, and the popup with the id contentAreaContextMenu, which it opens.
// Nothing here sends any of the page to a model.

const { InlineSpellChecker } = ChromeUtils.importESModule("resource://gre/modules/InlineSpellChecker.sys.mjs");

const SUGGESTIONS = 5;

export function installMenu() {
  const popup = document.createXULElement("menupopup");
  popup.id = "contentAreaContextMenu";
  document.getElementById("mainPopupSet").append(popup);
  window.nsContextMenu = { contentData: null };

  const item = (label, run, enabled = true) => {
    const element = document.createXULElement("menuitem");
    element.setAttribute("label", label);
    element.toggleAttribute("disabled", !enabled);
    element.addEventListener("command", run);
    return element;
  };
  // The page has the keyboard, so its editing commands come through the window's.
  const controllerFor = name => document.commandDispatcher.getControllerForCommand(name);
  const command = (label, name) => {
    const element = item(label, () => controllerFor(name)?.doCommand(name));
    element.dataset.command = name;
    return element;
  };
  // The page says which commands work there, often just after the menu opens,
  // and in a second message if the click also gave the page the keyboard.
  function update() {
    for (const element of popup.querySelectorAll("[data-command]")) {
      const { command: name } = element.dataset;
      element.toggleAttribute("disabled", !controllerFor(name)?.isCommandEnabled(name));
    }
  }
  popup.addEventListener("commandupdate", update);
  document.commandDispatcher.addCommandUpdater(popup, "*", "*");

  function saveImage({ context, contentType, contentDisposition, referrerInfo, cookieJarSettings, principal }) {
    if (!window.internalSave) {
      Services.scriptloader.loadSubScript("chrome://global/content/contentAreaUtils.js", window);
    }
    window.urlSecurityCheck(context.mediaURL, principal);
    // To the download folder without asking, like any other download.
    window.internalSave(context.mediaURL, null, null, null, contentDisposition, contentType, false, null, null,
      referrerInfo, cookieJarSettings, null, true, null, false, principal);
  }

  /** What there is to do about what was clicked, in groups. */
  function groups(data) {
    const { context, browser, spellInfo, selectionInfo, actor } = data;
    const spelling = [];
    if (spellInfo?.overMisspelling) {
      // One for each click: clearing the last one makes the page forget this click too.
      const checker = new InlineSpellChecker();
      checker.initFromRemote(spellInfo, actor.manager);
      const words = (spellInfo.spellSuggestions ?? []).slice(0, SUGGESTIONS);
      spelling.push(
        ...words.map(word => item(word, () => checker.replaceMisspelling(word))),
        ...(words.length ? [] : [item("No suggestions", () => {}, false)]),
        item("Add to dictionary", () => checker.addToDictionary())
      );
    }
    const link = context.onLink
      ? [item("Copy link", () => Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(context.linkURL))]
      : [];
    const image = context.onImage && context.mediaURL
      ? [command("Copy image", "cmd_copyImage"), item("Save image", () => saveImage(data))]
      : [];
    const copy = () => command("Copy", "cmd_copy");
    const all = () => command("Select all", "cmd_selectAll");
    // Paste counts as working in a field that can't be changed, so it isn't offered there.
    const editing = context.onEditable || context.isDesignMode
      ? [command("Cut", "cmd_cut"), copy(), command("Paste", "cmd_paste"), all()]
      : context.onTextInput ? [copy(), all()]
      : selectionInfo && !selectionInfo.docSelectionIsCollapsed ? [copy()] : [];
    const page = [
      item("Back", () => browser.goBack(), browser.canGoBack),
      item("Forward", () => browser.goForward(), browser.canGoForward),
      item("Reload", () => browser.reload()),
    ];
    return [spelling, link, image, editing, page].filter(group => group.length);
  }

  popup.addEventListener("popupshowing", e => {
    if (e.target !== popup) return;
    popup.replaceChildren(...groups(window.nsContextMenu.contentData)
      .flatMap((group, n) => (n ? [document.createXULElement("menuseparator"), ...group] : group)));
    update();
  });
  popup.addEventListener("popuphiding", e => {
    if (e.target === popup) window.nsContextMenu.contentData?.actor.hiding();
  });

  return {
    /** Another page is on show, which the open menu isn't about. */
    close: () => popup.hidePopup(),
  };
}
