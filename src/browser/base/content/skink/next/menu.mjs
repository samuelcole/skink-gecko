/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The right-click menu for pages. Firefox's ContextMenuParent looks for two
// things in the window: `nsContextMenu`, which it gives the details of the
// click, and the popup with the id contentAreaContextMenu, which it opens.
// Nothing here sends any of the page to a model.

const { InlineSpellChecker } = ChromeUtils.importESModule("resource://gre/modules/InlineSpellChecker.sys.mjs");

const { SkinkAgent } = ChromeUtils.importESModule("resource:///actors/SkinkAgent.sys.mjs");

const SUGGESTIONS = 5;

// The menu, button and shortcuts are all the person's own move. Record
// both the takeover and who requested the load before changing the page.
export function moveInHistory(browser, forward) {
  // One entry at a time, like voice navigation. The person may never have
  // clicked in a page Skink opened before moving on to the next one.
  if (!(forward ? browser.canGoForward : browser.canGoBackIgnoringUserInteraction)) return;
  SkinkAgent.userInput(browser, forward ? "forward" : "back");
  SkinkAgent.localAddresses.moving(browser);
  if (forward) browser.goForward(false);
  else browser.goBack(false);
}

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
  // The clicked page's own editing commands. Not the window's: those are for
  // whatever has the keyboard, which may still be on its way to the page.
  let commands = null;
  const command = (label, name) => {
    const from = commands;
    const element = item(label, () => from.doCommand(name));
    element.dataset.command = name;
    return element;
  };
  // The page says which commands work there, often just after the menu opens.
  function update() {
    for (const element of popup.querySelectorAll("[data-command]")) {
      element.toggleAttribute("disabled", !commands.isCommandEnabled(element.dataset.command));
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
    commands = actor.manager.getActor("Controllers");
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
      item("Back", () => moveInHistory(browser, false), browser.canGoBackIgnoringUserInteraction),
      item("Forward", () => moveInHistory(browser, true), browser.canGoForward),
      // Marked as the person's, as Firefox marks going back and forward.
      item("Reload", () => {
        SkinkAgent.localAddresses.moving(browser);
        const history = browser.browsingContext?.sessionHistory;
        history?.count ? history.reload(Ci.nsIWebNavigation.LOAD_FLAGS_USER_ACTIVATION) : browser.reload();
      }),
    ];
    return [spelling, link, image, editing, page].filter(group => group.length);
  }

  popup.addEventListener("popupshowing", e => {
    if (e.target !== popup) return;
    // Emptied first: the last menu's items are about another click.
    popup.replaceChildren();
    try {
      popup.append(...groups(window.nsContextMenu.contentData)
        .flatMap((group, n) => (n ? [document.createXULElement("menuseparator"), ...group] : group)));
      update();
    } catch (error) {
      // The page went away between the click and now.
      console.error(error);
      e.preventDefault();
    }
  });
  popup.addEventListener("popuphiding", e => {
    if (e.target === popup) window.nsContextMenu.contentData?.actor.hiding();
  });

  return {
    /** Another page is on show, which the open menu isn't about. */
    close: () => popup.hidePopup(),
  };
}
