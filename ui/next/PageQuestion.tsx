/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { Fragment } from "react";
import { agentSays, heading, listed, longSentence, longText, sentence, stillEmpty, warnings, type AskedStep, type LevelAsk, type PageAsk, type Part } from "./pageAsk.ts";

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
            <Says step={step} />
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
