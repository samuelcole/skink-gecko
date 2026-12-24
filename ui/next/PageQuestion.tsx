/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { agentSays, heading, listed, longSentence, longText, moreBelow, sentence, stillEmpty, warnings, type AskedStep, type LevelAsk, type PageAsk, type Part } from "./pageAsk.ts";

/** Someone else's words, kept apart from the window's: quoted, as plain text,
 * and unable to turn the words around them around. */
function Words({ parts }: { parts: Part[] }) {
  return parts.map((part, index) => <Fragment key={index}>{typeof part === "string" ? part : <bdi className={part.own ? "skink-ask-own" : undefined}>“{part.quote}”</bdi>}</Fragment>);
}

/** The AI's reason or guess, labeled as its own. */
function Says({ step }: { step: AskedStep }) {
  const says = agentSays(step);
  return (
    says && (
      <p data-testid="page-question-says" className="skink-ask-says" data-guess={says.guess || undefined}>
        {says.label} <bdi>“{says.words}”</bdi>
      </p>
    )
  );
}

function StepList({ steps }: { steps: AskedStep[] }) {
  const listRef = useRef<HTMLOListElement | null>(null);
  // Null when the whole list fits.
  const [below, setBelow] = useState<number | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current!;
    const count = () => {
      const bottoms = Array.from(list.children, line => line.getBoundingClientRect().bottom);
      setBelow(list.scrollHeight > list.clientHeight + 1 ? moreBelow(bottoms, list.getBoundingClientRect().bottom) : null);
    };
    const sized = new ResizeObserver(count);
    sized.observe(list);
    // Larger text makes the lines taller without changing the list's own box.
    for (const line of list.children) sized.observe(line);
    list.addEventListener("scroll", count, { passive: true });
    return () => {
      sized.disconnect();
      list.removeEventListener("scroll", count);
    };
  }, [steps]);
  return (
    <>
      <ol ref={listRef} className="skink-ask-steps" data-testid="page-question-steps" tabIndex={0} aria-label="Everything Skink wants to do">
        {steps.map((step, index) => {
          const { what, where } = listed(step);
          return (
            <li key={index}>
              <Words parts={what} />
              {where.length > 0 && (
                <small>
                  <Words parts={where} />
                </small>
              )}
              <Says step={step} />
            </li>
          );
        })}
      </ol>
      {/* It keeps its line at the end of the list, so Allow doesn't move. */}
      {below !== null && (
        <p className="skink-ask-more" data-testid="page-question-more" data-none={below === 0 || undefined}>
          {below > 0 ? `${below} more below` : "\u00a0"}
        </p>
      )}
    </>
  );
}

/** All of a long text, which scrolls by itself: where it goes stays in view. */
function LongText({ text }: { text: string }) {
  const ref = useRef<HTMLQuoteElement | null>(null);
  const [more, setMore] = useState<boolean | null>(null); // null when it all fits
  useLayoutEffect(() => {
    const box = ref.current!;
    const look = () => setMore(box.scrollHeight > box.clientHeight + 1 ? box.scrollTop + box.clientHeight < box.scrollHeight - 2 : null);
    const sized = new ResizeObserver(look);
    sized.observe(box);
    sized.observe(box.firstElementChild!);
    box.addEventListener("scroll", look, { passive: true });
    return () => {
      sized.disconnect();
      box.removeEventListener("scroll", look);
    };
  }, [text]);
  return (
    <>
      <blockquote ref={ref} className="skink-ask-text" data-testid="page-question-text" tabIndex={0} aria-label="Everything Skink wants to type">
        <bdi>“{text}”</bdi>
      </blockquote>
      {/* It keeps its line at the end of the text, so Allow doesn't move. */}
      {more !== null && (
        <p className="skink-ask-more" data-testid="page-question-more" data-none={!more || undefined}>
          {more ? "More below" : "\u00a0"}
        </p>
      )}
    </>
  );
}

/** Skink asking to go further on a site. A yes lasts for this task. */
export function LevelQuestion({ ask: { site, from, to, why } }: { ask: LevelAsk }) {
  return (
    <div data-testid="level-question" className="skink-ask">
      <p role="alert">
        In this task, Skink wants to go from “{from}” to “{to}” on {site}.
      </p>
      {why && (
        <p className="skink-ask-says">
          Skink's reason: <bdi>“{why}”</bdi>
        </p>
      )}
    </div>
  );
}

/** What Skink wants to do on a page. Allow and Deny belong to whoever shows it. */
export function PageQuestion({ ask }: { ask: PageAsk }) {
  const several = ask.steps.length > 1;
  const long = longText(ask);
  const empty = stillEmpty({ empty: [...new Set(ask.steps.flatMap(step => step.empty))] });
  return (
    <div data-testid="page-question" className="skink-ask">
      <div role="alert">
        <p className={several ? "skink-ask-heading" : undefined}>{several ? heading(ask) : <Words parts={long === null ? sentence(ask) : longSentence(ask)} />}</p>
        {!several &&
          warnings(ask.steps[0]).map(warning => (
            <p key={warning} data-testid="page-question-warning" className="skink-ask-warning">
              {warning}
            </p>
          ))}
        {empty && (
          <p data-testid="page-question-empty" className="skink-ask-warning">
            <Words parts={empty} />
          </p>
        )}
      </div>
      {long !== null && <LongText text={long} />}
      {several ? <StepList steps={ask.steps} /> : <Says step={ask.steps[0]} />}
    </div>
  );
}
