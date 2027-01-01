/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asks before a conversation goes to an AI that hasn't had it. The browser
// asks, not the agent, and only it can count the answer as a yes.

import type { ReactNode } from "react";
import { QuestionScroll } from "./QuestionScroll.tsx";
import type { ShareAsked } from "../src/wire/client.ts";

// Everything it says is here. It has to stay true: a remembered thing can be
// another chat's own words, so it can't say that other chats stay private.
const words = (provider: string) => ({
  question: `Share this conversation with ${provider}?`,
  what: "It gets what’s written and looked up here, the pages in this task, and things Skink remembers that seem related, even from other chats. Your sign-ins stay private.",
});
export const USE_ANYWAY = "Use it anyway";
export const ANOTHER_AI = "Choose another AI";
export const SHARE = "Share";
export const NOT_NOW = "Not now";
export const OPENAI_RETENTION = "OpenAI says it stores content and, on personal plans, may use it to train its models.";
export const shareLabel = (asked: ShareAsked) => asked.custom ? "Use it" : asked.instead ? USE_ANYWAY :
  asked.retention ? `Send to ${asked.provider}` : SHARE;

export function ShareQuestion({ asked, yes, onNo }: { asked: ShareAsked; yes: ReactNode; onNo: () => void }) {
  const { question, what } = asked.instead ? { question: asked.instead, what: "" } : words(asked.provider);
  const heading = asked.retention ? `Send this chat to ${asked.provider}?` : question;
  const fromZero = asked.retention === "fromZero";
  // Even a hosted offering may use the organization’s key at send time.
  // The catalog mark and transcript do not establish a no-training policy.
  // https://docs.otari.ai/reference/api-reference/catalog#get-catalog-model
  const earlier = "Otari says the AI you’ve used here doesn’t store your messages.";
  const destination = asked.provider === "ChatGPT" ?
    `ChatGPT stores ${fromZero ? "them" : "your messages"}, and may learn from them unless you’ve turned that off in its settings.` :
    "Skink can’t tell whether this Otari AI stores your messages or learns from them.";
  return (
    <div data-testid="share-question" role="group" aria-label={heading} className="skink-permission">
      <QuestionScroll>
        <div role="alert">
          <p className={asked.instead && "skink-may-store"}>{heading}</p>
          {asked.retention && <p className="skink-share-what">
            {fromZero && `${earlier} `}{destination}
          </p>}
          {what && <p className="skink-share-what">{what}</p>}
        </div>
      </QuestionScroll>
      <div className="skink-permission-actions">
        {!asked.instead && yes}
        <button type="button" data-testid="share-no" className={asked.instead ? "skink-main" : "skink-plain"} onClick={onNo}>
          {asked.instead && !asked.custom ? ANOTHER_AI : NOT_NOW}
        </button>
        {asked.instead && yes}
      </div>
    </div>
  );
}

/** The agent's own question, before an online AI sees tasks done with another.
 * `known`: all of those that fit are known to be another AI's. */
export function OldTasksQuestion({ to, known }: { to: string; known: boolean }) {
  return (
    <div role="alert">
      <p>Share old tasks with {to}?</p>
      <p className="skink-share-what">
        A different AI {known ? "did" : "may have done"} them. {to} gets what’s written in the ones that fit.
      </p>
    </div>
  );
}
