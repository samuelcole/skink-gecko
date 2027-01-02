/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { QuestionScroll } from "./QuestionScroll.tsx";

/** The one box in the chat: for a question, right above the reply, and for what
 * Skink forgot, under the message that asked. Nothing else gets one without
 * the maintainer's yes (DESIGN.md). */
export function Card({ actions, children, className = "", ...rest }: { actions: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={`skink-card ${className}`.trim()}>
      {children}
      <div className="skink-permission-actions">{actions}</div>
    </div>
  );
}

/** What a question says. It's always drawn in this order, whatever is asked. */
export interface Asked {
  /** For tests: which question it is. */
  kind?: string;
  /** What's big about it, in bold. */
  warnings?: string[];
  question: ReactNode;
  /** An AI may store what's sent: the question is a warning itself, in
   * orange, and the safe answer is the filled one. */
  stores?: boolean;
  /** What's still empty on the page, in bold. */
  empty?: ReactNode;
  /** The thing itself: steps, a text, values. */
  thing?: ReactNode;
  /** What to know before answering, in quiet ink. */
  know?: ReactNode[];
}

/** How long yes takes to work, like Firefox's own permission dialogs: the
 * question can appear under a click that was already on its way. It counts
 * from when the question is on show, not from when it came. */
const YES_DELAY_MS = 1000;

/** Every question Skink asks in the chat. Give each one its own `key`, so the
 * wait for yes starts over. */
export function Question({ asked, testId, label, shown, yes, no }: {
  asked: Asked;
  testId: string;
  label: string;
  /** Not behind the bar of a narrow window. */
  shown: boolean;
  yes: { label: string; onPress: () => void };
  no: { label: string; testId: string; onPress: () => void };
}) {
  const { kind, warnings = [], question, stores, empty, thing, know = [] } = asked;
  const [armed, setArmed] = useState(false);
  const yesRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setArmed(true), YES_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setArmed(false);
    };
  }, [shown]);
  // The question goes once it's answered. If it has the keyboard, that goes
  // back to the reply.
  useLayoutEffect(() => {
    const buttons = yesRef.current?.parentElement;
    return () => {
      if (buttons?.contains(document.activeElement)) document.querySelector<HTMLElement>("[data-testid=composer-input]")?.focus();
    };
  }, []);
  const toKnow = know.map((words, index) => <p key={index} className="skink-ask-know">{words}</p>);
  const buttons = [
    <button key="yes" ref={yesRef} type="button" data-testid="permission-allow" className={stores ? "skink-plain" : "skink-main"} disabled={!armed} onClick={yes.onPress}>
      {yes.label}
    </button>,
    <button key="no" type="button" data-testid={no.testId} className={stores ? "skink-main" : "skink-plain"} onClick={no.onPress}>
      {no.label}
    </button>,
  ];
  return (
    <Card data-testid={testId} role="group" aria-label={label} className="skink-permission" actions={stores ? buttons.reverse() : buttons}>
      <QuestionScroll>
        <div data-testid={kind} className="skink-ask">
          <div role="alert">
            {/* First, so no small window or large text can cut it off. */}
            {warnings.map(warning => (
              <p key={warning} data-testid="page-question-warning" className="skink-ask-warning">{warning}</p>
            ))}
            <p className={stores ? "skink-may-store" : undefined}>{question}</p>
            {empty && <p data-testid="page-question-empty" className="skink-ask-warning">{empty}</p>}
            {!thing && toKnow}
          </div>
          {thing}
          {/* Heard with the question, without all of a long list before it. */}
          {thing && know.length > 0 && <div role="alert">{toKnow}</div>}
        </div>
      </QuestionScroll>
    </Card>
  );
}
