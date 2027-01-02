/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Fragment } from "react";
import { heading, listed, longSentence, longText, sentence, stillEmpty, warnings, type AskedStep, type LevelAsk, type PageAsk, type Part } from "./pageAsk.ts";
import type { Asked } from "./Question.tsx";

/** Someone else's words, kept apart from the window's: quoted, as plain text,
 * and unable to turn the words around them around. */
function Words({ parts }: { parts: Part[] }) {
  return parts.map((part, index) => <Fragment key={index}>{typeof part === "string" ? part : <bdi className={part.own ? "skink-ask-own" : undefined}>“{part.quote}”</bdi>}</Fragment>);
}

function StepList({ steps }: { steps: AskedStep[] }) {
  return (
    <ol className="skink-ask-steps" data-testid="page-question-steps" data-scrolls="" tabIndex={0} aria-label="Everything Skink wants to do">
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
          </li>
        );
      })}
    </ol>
  );
}

/** All of a long text, which scrolls by itself: where it goes stays in view. */
function LongText({ text }: { text: string }) {
  return (
    <blockquote className="skink-ask-text" data-testid="page-question-text" data-scrolls="" tabIndex={0} aria-label="Everything Skink wants to type">
      <bdi>“{text}”</bdi>
    </blockquote>
  );
}

/** Skink asking to look for something with a site's own search. */
export const siteSearchQuestion = (parts: Part[]): Asked => ({ question: <Words parts={parts} /> });

/** Skink asking to go further on a site. A yes lasts for this task. */
export const levelQuestion = ({ site, from, to, why }: LevelAsk): Asked => ({
  kind: "level-question",
  question: `In this task, Skink wants to go from “${from}” to “${to}” on ${site}.`,
  know: why ? [<>Skink's reason: <bdi>“{why}”</bdi></>] : [],
});

/** What Skink wants to do on a page. */
export function pageQuestion(ask: PageAsk): Asked {
  const several = ask.steps.length > 1;
  const long = longText(ask);
  const empty = stillEmpty({ empty: [...new Set(ask.steps.flatMap(step => step.empty))] });
  return {
    kind: "page-question",
    warnings: several ? [] : warnings(ask.steps[0]),
    question: several ? heading(ask) : <Words parts={long === null ? sentence(ask) : longSentence(ask)} />,
    empty: empty && <Words parts={empty} />,
    thing: several ? <StepList steps={ask.steps} /> : long !== null && <LongText text={long} />,
  };
}
