/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Asks before a conversation goes to an AI that hasn't had it. The browser
// asks, not the agent, and only it can count the answer as a yes.

import type { ReactNode } from "react";
import type { ShareAsked } from "../src/wire/client.ts";

// Everything it says is here. It has to stay true: a remembered thing can be
// another chat's own words, so it can't say that other chats stay private.
const words = (provider: string) => ({
  question: `Share this conversation with ${provider}?`,
  what: "It gets what’s written here, the pages Skink read for it, and the name and address of the page that’s open. It also gets things Skink remembers that seem related to what you say, which can come from your other chats. Your sign-ins stay private.",
});
export const SHARE = "Share";
const NOT_NOW = "Not now";

export function ShareQuestion({ asked, yes, onNo }: { asked: ShareAsked; yes: ReactNode; onNo: () => void }) {
  const { question, what } = words(asked.provider);
  return (
    <div data-testid="share-question" role="group" aria-label={question} className="skink-permission">
      <div className="skink-permission-scroll" role="alert">
        <p>{question}</p>
        <p className="skink-share-what">{what}</p>
      </div>
      <div className="skink-permission-actions">
        {yes}
        <button type="button" data-testid="share-no" className="skink-plain" onClick={onNo}>
          {NOT_NOW}
        </button>
      </div>
    </div>
  );
}
