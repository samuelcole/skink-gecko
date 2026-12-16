# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

## Skink's chat panel, in its own Gecko window.

skink-chat-log =
    .aria-label = Chat
skink-chat-input =
    .placeholder = Ask Skink
skink-chat-send = Send
skink-chat-stop = Stop

# $text (String) - what the user typed
skink-chat-you-said = You: { $text }
# $text (String) - what a scheduled turn asked, with no one at the keyboard
skink-chat-timer-said = ⏰ { $text }

# $action (String) - what Skink wants to do, for example: click “Buy now” on example.com
skink-chat-permission-wants = Skink wants to { $action }.
skink-chat-allow-once = Allow once
skink-chat-allow-always = Always allow
skink-chat-deny = Deny
skink-chat-deny-always = Always deny
