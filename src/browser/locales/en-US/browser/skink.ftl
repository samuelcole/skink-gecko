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
skink-chat-settings = Settings

# $model (String) - the model answering, for example: gpt-6.3-astra
skink-chat-model = { $model }
    .title = Change the model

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

## Settings, shown in the chat

skink-settings-heading = Settings
skink-settings-developer =
    .label = Developer mode
    .description = Gives the agent a terminal and access to your files.
skink-settings-developer-on = Developer mode is on.
skink-settings-developer-off = Developer mode is off.
skink-settings-failed = Couldn't change this setting. Try again.
skink-settings-unread = Couldn't load settings. Close them and try again.
skink-settings-done = Done

## First launch: choosing a model.

skink-onboard-heading = Choose how Skink thinks
# $model (String) - the model answering now
skink-onboard-keep = Keep { $model }
skink-onboard-online-title = Online
# $operator (String) - who runs the service, for example: Mozilla.ai
skink-onboard-online-line = Run by { $operator }. Ready in seconds.
skink-onboard-online-connect = Connect
skink-onboard-online-cancel = Cancel
skink-onboard-online-waiting = Finish signing in to Otari beside this chat.
skink-onboard-online-failed = Signing in to Otari didn't work. Try again.
skink-onboard-online-timeout = Signing in to Otari took too long. Try again.
skink-onboard-online-busy = Another Skink window is already signing in to Otari.
skink-onboard-online-no-model = Otari has no model Skink can use right now. Choose another way.
skink-onboard-account-title = Your account
skink-onboard-account-line = ChatGPT and others.
skink-onboard-chatgpt = Sign in with ChatGPT
skink-onboard-chatgpt-waiting = Finish signing in to ChatGPT beside this chat.
skink-onboard-chatgpt-failed = Signing in didn't work. Try again.
skink-onboard-local-title = On this computer
# $size (String) - the download size in GB, for example: 4.7
skink-onboard-local-line = Private. { $size } GB download.
# $model (String) - a model's plain name, for example: Nemotron 3.5
skink-onboard-local-use = Use { $model }
skink-onboard-local-starting = Starting the download…
# $percent (Number) - how much has downloaded, 0 to 100
# $size (String) - the download size in GB
skink-onboard-local-progress = Downloading… { $percent }% of { $size } GB
skink-onboard-local-cancel = Cancel
skink-onboard-local-cancelled = Download stopped.
skink-onboard-local-too-small = This Mac doesn't have enough memory to run a model itself. Sign in instead.
# $model (String) - a model's plain name
# $size (String) - free space needed, in GB
skink-onboard-local-low-disk = { $model } needs { $size } GB free on this Mac. Free up space, or sign in instead.
# $model (String) - the model chosen
skink-onboard-ready = Ready. { $model } will answer.
# $model (String) - the model chosen
# $error (String) - what went wrong
skink-onboard-failed = Couldn't set up { $model }: { $error }
