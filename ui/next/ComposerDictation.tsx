import { useState } from "react";
import { flushSync } from "react-dom";
import { DictationButton } from "./DictationButton.tsx";
import { dictationEdit } from "./dictation.ts";
import type { LocalDictation } from "./dictationMic.ts";

import { pageFullscreen, usePageFullscreen } from "./dictationVisibility.ts";

export function ComposerDictation({ source, visible, draft, replace, submit, input, command }: {
  source: LocalDictation;
  visible: boolean;
  draft: string;
  replace: (draft: string) => void;
  submit: () => void;
  input: () => HTMLTextAreaElement | null;
  command?: (words: string) => Promise<boolean | null>;
}) {
  const fullscreen = usePageFullscreen();
  const [using, setUsing] = useState<"dictation" | "commands" | null>(null); // one at a time has the microphone
  const [missed, setMissed] = useState(false);
  if (!visible || fullscreen) return null;
  const dictation = <DictationButton source={source} disabled={using === "commands"} onActive={on => setUsing(now => on ? "dictation" : now === "dictation" ? null : now)} onWords={(words, canSubmit) => {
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
  if (!source.commands || !command) return dictation;
  return <div className="skink-voice">
    {dictation}
    <DictationButton mode="commands" source={source} disabled={using === "dictation"} note={missed ? "Skink is busy. Say that again when it’s done." : ""}
      onActive={on => {
        if (on) setMissed(false);
        setUsing(now => on ? "commands" : now === "commands" ? null : now);
      }}
      onWords={async (words, _, signal) => {
        if (pageFullscreen() || signal.aborted) return;
        setMissed(false);
        // The next one waits for this one's answer.
        if (await command(words.trim()) === null && !signal.aborted) setMissed(true);
      }} />
  </div>;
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
