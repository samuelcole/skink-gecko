import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { DictationButton } from "./DictationButton.tsx";
import { dictationEdit } from "./dictation.ts";
import type { LocalDictation } from "./dictationMic.ts";

// Gecko sets this attribute when a page takes over the chrome window. The
// CSS hides both composer surfaces, independently of the conversation edge.
const fullscreenAttr = "inDOMFullscreen";
const pageFullscreen = () => document.documentElement.hasAttribute(fullscreenAttr);
function followFullscreen(changed: () => void) {
  const observer = new window.MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true, attributeFilter: [fullscreenAttr, fullscreenAttr.toLowerCase()],
  });
  return () => observer.disconnect();
}

export function ComposerDictation({ source, visible, draft, replace, submit, input }: {
  source: LocalDictation;
  visible: boolean;
  draft: string;
  replace: (draft: string) => void;
  submit: () => void;
  input: () => HTMLTextAreaElement | null;
}) {
  const fullscreen = useSyncExternalStore(followFullscreen, pageFullscreen);
  if (!visible || fullscreen) return null;
  return <DictationButton source={source} onWords={(words, canSubmit) => {
    // A helper result may already be queued when Gecko sets the attribute.
    if (pageFullscreen()) return;
    const edit = dictationEdit(draft, words, canSubmit);
    if (!edit) return;
    if ("submit" in edit) return submit();
    const mayFocus = ownsKeyboard(input());
    // Commit before focusing or handling another completed phrase.
    flushSync(() => replace(edit.append));
    const field = input();
    if (field && mayFocus && ownsKeyboard(field)) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    }
  }} />;
}

function ownsKeyboard(field: HTMLTextAreaElement | null): boolean {
  if (!field) return false;
  const doc = field.ownerDocument;
  const focused = doc.activeElement;
  // Words still land in the draft if the keyboard has moved to a page,
  // another field, or another window. Don't bring it back from there.
  return doc.hasFocus() && (!focused || focused === doc.body || focused === doc.documentElement || focused === field ||
    (!!field.form && focused.closest(".skink-dictation")?.closest("form") === field.form));
}
