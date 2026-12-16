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

## First launch: choosing a model.

skink-onboard-heading = Choose a model
skink-onboard-chatgpt = Sign in with ChatGPT
skink-onboard-chatgpt-waiting = Finish signing in in your browser…
skink-onboard-chatgpt-failed = Signing in didn't work. Try again.
skink-onboard-local = Or use a model on this computer, through Ollama:
skink-onboard-check-again = Check again
# $model (String) - a model's name, for example: gemma4:e4b
skink-onboard-use-model = Use { $model }
skink-onboard-no-ollama = Or use a model on this computer. Install Ollama from ollama.com, download a model, then choose Check again.
skink-onboard-no-models = Ollama is running but has no models yet. Download one, for example with: ollama pull gemma4:e4b. Then choose Check again.
# $model (String) - the model chosen
skink-onboard-ready = Ready. { $model } will answer.
# $model (String) - the model chosen
# $error (String) - what went wrong
skink-onboard-failed = Couldn't set up { $model }: { $error }
