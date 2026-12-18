/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html, nothing } from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button-group.mjs";

export const ANSWER_EVENT = "ai-agent-permission:answer";

/**
 * One chat card asking the user to allow or deny a single action, whether
 * the ask comes from an ACP agent's own mode (`AcpAgent.sys.mjs`'s
 * askPermission) or from Firefox's own rule for an ACP-driven call
 * (`PageActions.sys.mjs`'s confirm) - the two ask independently, but when
 * they're for the same action they share one of these cards and one
 * answer. Shown the same way every other confirmation card in this window
 * is: attached as `toolUIData` on the turn's current assistant message
 * (`ChatConversation.sys.mjs`'s addUIToolToCurrentMessage/updateToolUI), and
 * answered by bubbling an `AIChatContent:ToolUIUpdate` event up to
 * `ai-window.mjs`, which routes it to `AcpAgent.sys.mjs`'s own
 * handleAgentPermissionUpdate instead of ToolUI.sys.mjs's native tab-tool
 * table.
 *
 * @property {string} question - The question itself, already a complete
 *   English sentence (e.g. "Allow Claude to use “write_note”?" or "Allow
 *   example.com to run “search”?") - plain text set by the caller, not a
 *   Fluent message, matching how the tab-modal dialog this card replaces
 *   already formatted its own title. Named "question", not "title", so it
 *   doesn't double as this element's own tooltip.
 * @property {string} detail - Further detail: the tool's own description,
 *   or its input, clipped.
 * @property {boolean} answered - Whether this card has already been
 *   answered (disables its buttons; set by the caller once resolved).
 */
export class AiAgentPermission extends MozLitElement {
  static properties = {
    question: { type: String },
    detail: { type: String },
    answered: { type: Boolean },
  };

  constructor() {
    super();
    this.question = "";
    this.detail = "";
    this.answered = false;
  }

  #respond(allow) {
    if (this.answered) {
      return;
    }
    this.dispatchEvent(
      new CustomEvent(ANSWER_EVENT, {
        bubbles: true,
        composed: true,
        detail: { allow },
      })
    );
  }

  #handleAllow = () => this.#respond(true);
  #handleDeny = () => this.#respond(false);

  render() {
    return html`
      <link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/ai-agent-permission.css"
      />
      <div class="agent-permission-wrapper">
        <p class="agent-permission-title">${this.question}</p>
        ${this.detail
          ? html`<p class="agent-permission-detail">${this.detail}</p>`
          : nothing}
        <moz-button-group class="agent-permission-actions">
          <moz-button
            ?disabled=${this.answered}
            data-l10n-id="agent-permission-confirmation-deny"
            @click=${this.#handleDeny}
          ></moz-button>
          <moz-button
            type="primary"
            ?disabled=${this.answered}
            data-l10n-id="agent-permission-confirmation-allow"
            @click=${this.#handleAllow}
          ></moz-button>
        </moz-button-group>
      </div>
    `;
  }
}

customElements.define("ai-agent-permission", AiAgentPermission);
