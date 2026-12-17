// A tiny, static module script, loaded with a real
// `<script type="module" src="...">` so it runs with this document's own
// `document`/`customElements` in scope - what chat-assistant-error.mjs (a
// Lit UI component, unlike a plain *.sys.mjs logic module) needs just to
// load. head.js's renderedErrorText() can't do this with an inline script:
// browser.xhtml's CSP refuses both eval() and an unhashed inline script,
// but allows one loaded from a chrome: URL - exactly what a mochitest
// support file is served as.
const ready = import(
  "chrome://browser/content/aiwindow/components/chat-assistant-error.mjs"
).then(({ ChatAssistantError }) => {
  document.addEventListener("skk301-render-chat-assistant-error", async e => {
    const el = new ChatAssistantError();
    el.error = e.detail;
    el.getErrorInformation();
    document.l10n.addResourceIds(["browser/aiWindowContent.ftl"]);
    const text = await document.l10n.formatValue(
      el.errorText?.header,
      el.errorText?.args
    );
    document.dispatchEvent(
      new CustomEvent("skk301-chat-assistant-error-result", {
        detail: {
          header: el.errorText?.header ?? null,
          text,
          hasButton: !!el.actionButton,
          buttonLabel: el.actionButton?.label ?? null,
        },
      })
    );
  });
});
ready.then(() => document.dispatchEvent(new CustomEvent("skk301-chat-assistant-error-ready")));
