# Skink Gecko

Skink's own browser window, built from Firefox's source.

This repo holds only Skink's changes. A build fetches a pinned Firefox release, adds Skink's files and a small patch, and builds the result.

Skink turns off Firefox feature rollouts, studies and Firefox Labs. Feature changes come with Skink updates, not Mozilla experiments. This does not turn off Firefox’s Remote Settings service.

## Using it

Skink opens to your to-do list. Type what you want to do and press Enter, or pick one of the suggestions. Shift+Enter starts a task but keeps you on the list. To open a page without asking the AI, type just its web address.

A thin line shows that the page is loading. The × beside Back stops it; that button becomes **Reload** when the load ends. Either the page’s × or Skink’s **Stop** ends both the load and Skink’s turn in that task. Reload also ends that turn, without clearing your reply draft or touching your other tasks.

Skink doesn’t warn you about known scam or malware sites, as Firefox and Chrome do. Check the address before you sign in, pay or open a download.

The first time you start a task with the AI, choose **Otari**, **On this Mac** (or this computer) or **ChatGPT**. **Not now** leaves the task on your list. Press the AI’s name to see the available stops, such as **Quick**, **Everyday** and **Deep**. A new stop applies to the next message, not one already sent or waiting. To switch providers, choose **Change AI**. The current provider’s card shows the exact model when known. **Using now** marks the default for new tasks. **Signed in** means you’re signed in to another AI you can choose. If continuing a conversation would send it to another online provider, Skink asks first. Choose **Share** or **Not now**. You can still read the conversation if you say no.

When ChatGPT offers **Deep**, Skink asks for high effort if the model supports it. If not, Skink uses the highest effort below high, or the lowest above it if those are the only listed levels. If the model lists no levels, ChatGPT uses its own default.

Use a video’s full-screen button to watch without the task list or conversation. Skink briefly shows which site is full screen. Press Escape to return to your task.

### Work with tasks

Choose **New task** (Command+N or Command+T on a Mac, Ctrl+N or Ctrl+T elsewhere) to start something else. Each task has its own conversation and pages. Select a task to return to them. Up to four tasks can use an online AI at once. This computer’s own AI takes one task at a time. If you send a reply while Skink is answering, **Take back** puts the waiting reply back in the box.

Tick the circle beside a task to complete it. The task leaves the list, but you can find it again by typing words from its name or conversation in the box. Under **Completed**, open a match to read it, choose **Reopen** to put it back on the list, or **Remove** to delete the task and its conversation after confirmation. Removing a task doesn’t erase memories.

When a conversation gets too long for the AI, Skink can leave earlier messages out of the request. They stay in your task. If the latest question and its page results still won’t fit, try asking for less at once.

After a restart, an older task may have to wait for Skink to finish answering in another task. The conversation says it’s still opening until its messages appear.

If a button changes before Skink can press it, Skink may look again and try again. When that works, open the steps under the answer to see the failed try. If the retry fails, the failure stays in view.

### Settings and sign-in

On a Mac, choose **Skink → Settings…**. Use **Change** beside **Where Skink’s AI runs** to choose another AI, **Sign out** beside an Otari or ChatGPT account to disconnect it, or **Use Skink** to make Skink your default browser. Signing out keeps your tasks and memories.

On a Mac, Skink keeps running after you close its window. Click it in the Dock, or choose **File → New task**, to open the window again. Pages in the **History** and **Bookmarks** menus open in Skink. Menu items that need Firefox’s own window, such as New Tab, aren’t shown.

If a reply is too long to send, it stays in the box for you to shorten. There’s no **Try again**: that would resend the previous message.

If ChatGPT or Otari asks you to sign in again, choose **Sign in again**, reconnect, then press **Try again** to resend your message. For Otari, Skink fills in the server that refused the message, including `/v1` or `/api/v1` for a custom server. If Skink can’t tell which server it was, the address is blank. If the service refuses the request or reaches a limit, you can choose another AI instead. Skink says when Otari reports that there isn't enough credit for a request. It doesn't infer that from a payment error alone. When the agent marks a retry of a message that got no answer and took no action, **Try again** shows the message once with its answer. Typing the same words again starts a separate turn. If Skink already opened the address you asked for, **Try again** leaves the page in place. If you closed it, the AI can open it again if needed. Typing the request again opens it anew.

## The old window

These two sections apply only when `skink.ui.next` is `false`. The old window has its own chats and setup. Its chats don’t appear on the new window’s task list.

### Manage saved chats

Open **Session History** to rename a chat with the pencil or delete it with the trash button. Confirm the chat name before deleting. Closing a chat keeps its transcript. Deleting removes the stored transcript from the selected provider on this machine and leaves separate memory entries alone. If the agent cannot save the change, the original chat remains available.

In **Session History**, press Command+F to search saved messages from the selected provider. Any word you enter can match part of a message. ASCII case is ignored. Titles are excluded, so renaming a chat leaves the results unchanged. Clear the field to see all chats again.

The native history view omits archive, export, import, duplication and opening a separate window. Each provider directory keeps a numeric `chat-sequence` beside `chats.json` so deleted chat IDs are never assigned again.

After a restart, revisiting a chat reopens its last saved web address. Chats you leave unopened make no restore requests. Closing the pane forgets its address. If a restored page returns HTTP 404 or 410, Skink closes the pane and forgets the address. A temporary error such as 503 keeps the address available for retry. Entering another address takes priority over a pending restore.

### Switch models during a chat

After the first reply, use the model name beside the message box to pick a model for your next message. Finish or stop a reply first. The menu includes the installed local model, saved Otari servers and the active ChatGPT sign-in. Use **Manage providers…** at the top to return to setup and change the default for new chats.

Your draft stays in place. Loading another Otari server’s model list asks for permission and sends no messages. Before a hosted destination changes, Skink asks whether to share earlier messages and replies, including anything quoted from pages, tools or memory. Only the selected chat goes with you. Raw tool results stay behind. Your other chats aren't sent, but Skink may send things it remembers from them that seem related to what you say. The new model can request page content through the usual tools.

The first completed reply saves the choice for this chat. If switching fails, Skink keeps the previous choice and does not resend your message. Reopen the conversation from the original provider’s **Session History**.

## What you need to run it

- A Mac with Apple silicon and macOS 14 or later;
- an x86-64 PC running Windows 11. Run `skink-<version>+<N>-setup.exe`; choose the default setup to install Skink. Windows SmartScreen may warn before running it, especially if it isn't signed; or
- an x86-64 PC running Ubuntu 24.04 or newer (or another distribution with glibc 2.39 and GTK 3). Install the `.deb` with `sudo apt install ./skink-gecko_<version>_amd64.deb`; it adds **Skink** to the applications menu and `skink-gecko` to the path.

To install on a Mac, download `Skink.zip` from the newest pre-release on this repository's [Releases](../../releases) page, open it, and drag **Skink** to Applications. (`Skink-Gecko.zip` is the same app for installed copies to update from. It holds `Skink Gecko.app`, the name they look for.) It is signed and notarized, so it opens without a security warning. You don't need `Skink-Memory.zip`: the app downloads memory from the same release and checks its digest itself. The browser profile lives in `~/Library/Application Support/Skink Gecko`, apart from Firefox's; chats, models and memory live in `~/Library/Application Support/Skink`. After that it [updates itself](#updates).

On Windows, run `skink-<version>+<N>-setup.exe` from the same page. After that Skink [updates itself](#updates), from Release 7 on: if you have Release 6, install a newer one by hand once. Running a newer installer yourself also updates the app in place. Without administrator privileges, the default install location is `%LOCALAPPDATA%\Programs\Skink`, separate from the data folder.

If you installed the preview named **Skink Gecko**, uninstall it under **Settings → Apps → Installed apps** first; otherwise you can end up with both copies. Skink opens with a new browser profile. Your browser sign-ins, browser settings and ChatGPT sign-in stay in the old profile on disk. Your chats, memory and downloaded models are kept separately. If you pinned the preview or made it your default browser, do that again for Skink. To delete the data too, remove the two folders named under [where data lives](#where-data-lives-on-windows-and-linux).

To open links from other apps in Skink, make it your default browser: on a Mac, choose Skink under **System Settings → Desktop & Dock → Default web browser**; on Windows, choose it under **Settings → Apps → Default apps**; on Ubuntu, choose it under **Settings → Default Applications → Web**, or run `xdg-settings set default-web-browser skink-gecko.desktop`. In the new window, a link opens beside the list, replacing any previous page opened this way.

The first time you start something, choose **Otari**, **On this Mac** (or this computer) or **ChatGPT**. Running it on your computer downloads [Nemotron 3.5 Bolt E4B](https://huggingface.co/unsloth/NVIDIA-Nemotron-3.5-Bolt-E4B-GGUF/tree/b738967d6da3441a7d1c71fcec15e49e32e16ecd) from Hugging Face (5.1 GB, UD-Q4_K_XL). Memory then downloads by itself, about 360 MB more. It does with Otari and ChatGPT too. We recommend 16 GB of memory or more. You can cancel and restart the download. Skink checks the size and SHA-256 digest before installing it in `~/Library/Application Support/Skink/models` (`%LOCALAPPDATA%\Skink\models` on Windows, `~/.local/share/skink/models` on Linux) and reuses the model on subsequent launches. Saved local selections from earlier builds still work. Before loading the model, the agent compares its estimated footprint with memory that's actually free. If it doesn't fit, Skink says how much it needs and how much is free, at setup or in the chat, instead of loading it into swap. After 10 minutes without a local reply the model is unloaded, and the next message loads it again. In the old window, **Manage providers…** restarts the chat window and returns to setup. **Reset Provider and Model** in Settings does the same. Both keep your chats, sign-ins and downloaded models. On a Mac, **Skink → Settings…** in the menu bar opens the new UI's settings page.

Choose **ChatGPT** (**Continue with ChatGPT** in the old window) and confirm what Skink sends to OpenAI. Your default browser opens [OpenAI’s sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in). In the new UI, if that's Skink, the page opens in Skink's own window, where its AI can't read or use it, and closes when you're done. Closing the last sign-in page in Skink cancels the sign-in, for ChatGPT or Otari. Allow Skink to use your ChatGPT plan and return to Skink. You don't need Codex or an API key. A plan that permits direct access is required. Skink chooses the first listed model. Messages, tool definitions and tool results can include page content. In the new UI, Skink may also send things it remembers that seem related to what you say, learned from you or from sites. An earlier reply in a conversation you share may repeat something Skink remembered. Cancel or decline to return to setup.

Skink encrypts account registrations and rotating credentials in the Firefox profile using Gecko’s secret decoder ring. The native agent gets a temporary key to a loopback adapter. To sign out in the old window, choose **Manage providers…**, select the account and choose **Sign out of ChatGPT**. This clears local tokens and requests revocation. If revocation fails, disconnect Skink in ChatGPT settings too. Skink retains the registration and local history for later sign-in.

In the new window, a bar along the bottom of the box shows how much of the local AI and memory has downloaded. If one fails, the bar turns red, with the reason and **Try again** in it. That includes when the agent reports that the memory service can't read its files. You can keep chatting. Something you tell Skink while it can't read memory may not be saved, even after it recovers. This warning requires an agent and a memory download that report unreadable stores separately from other startup failures.

When you name a site and what to look for, Skink can use that site's own search and open the results. In a task that used memory, it asks first. If a site wrongly marks a newsletter or message box as its search, your search words can go to that box without a question. `skink.ui.siteSearch` turns this off.

Skink can keep notes on where a site's own search is. This is unfinished and off: `skink.ui.siteGuides` turns it on, after a restart. When you or Skink searches a site through its own search box, Skink saves the site, the path and the name of the box (`https://shop.example`, `/search`, `q`), and can open that search directly later. The note doesn't hold the words, though a task keeps its page's full address, as it does without notes. An address or box name that holds one of them is skipped where Skink can tell, but a site can put a very short or disguised piece of them there, and the note then has it. The AI you chose, online ones included, sees a site's note when you name the site or Skink opens it. Private windows, sites on a private network, failed pages and forms that ask for a password, an email address, a card or another personal detail teach nothing. The notes are in the agent's `native/site-guides` folder, one file for each site. Turned off, Skink learns nothing more at once, and stops using what it has after a restart.

When Skink has saved notes about sites, **Settings → Sites Skink knows** lists them even after learning is turned off. **Remove** deletes the notes for that site and any tools Skink made for it, not your chats or Firefox history. Icons come from Firefox’s local history. Opening the list doesn’t visit the sites.

Skink can also learn how a site works from tasks that went well, and read the guide a site publishes for AIs (`/llms.txt`). This is unfinished and off: `skink.ui.siteLearning` turns it on, after a restart. Turning it off counts from the next message. It needs an agent that supports it, works only while memory is on, and never in a private window. When Skink opens a page on a public `https` site, the browser asks that site for `/llms.txt`, and for a page it links to when the AI wants one. That request carries no cookies or sign-in, follows no redirect, stops at 4 seconds or 1 MB, and is never sent to an address on your computer or network. Behind a proxy, only the proxy knows where a name leads. The site can see it. The text is shown to the AI you chose as the site's own words, and is never saved. The browser also gives the agent the words in a page's own menus, so that a word of yours that is also the site's, as in `/events`, can stay in an address it saves. They're compared on this computer, and never saved or shown to the AI. Menus in a page's header are left out. A word you only said can also stay in the first part of an address and in the name of a button or box, on any site. What you typed into a page isn't saved whole, nor is a memory or a long part of one, though an ordinary word they share with the site, such as `events`, can stay. This check still has known gaps, one reason it's off. Clearing a site's data, or the last of its history, removes what Skink learned about it, and clearing everything removes it all. If Skink quits before that's done, it removes everything it learned the next time it starts. A site that clears its own data, as some do when you sign out, doesn't remove it. Nor does clearing only cookies and site data for a stretch of time, or each time Skink closes; clearing history does. Forgetting a memory doesn't change what was already learned. Letting the AI write notes and small tools of its own for a site is a separate setting, also off: `skink.ui.siteAuthoring`, after a restart. It does nothing alone. Skink asks before each run of such a tool, unless it's one that can only read. Turned off, the window runs no more of them at once.

With several tasks running, each learns steps from its own pages. Skink only asks the AI to write a note or tool after a task that ran alone, while the AI is free. Starting another task also cancels permission to run a saved tool that hasn’t started yet.

With both settings on, Skink can use small tools it wrote for a site: JavaScript functions that run in the open page, with the page's own variables, functions and sign-in, and no browser privileges. They're offered only on `https` pages, never in a private window. Skink asks before every run, except of a tool that only reads (below), and shows what the tool does, everything it gets and, under **Show the code**, its code. One yes is one run of exactly that code and input, on that page. A tool starts the way a line typed in the browser's console does, with nothing added to the page, so a site's rule against added code doesn't stop it. That rule still holds for anything the tool adds, and so do the site's limits on where the page may send data.

A tool is stopped when it keeps the page busy for a quarter of a second, after 20 seconds in all, when you press Stop, or when the page is left. After that, and after it has given its answer, its own code doesn't go on, not even in a timer it set. A page that keeps a function from the tool keeps its code in memory, even though it can no longer run. What it already did stays done. One slow built-in operation, such as a search with a bad pattern, can't be cut short, nor can code in a frame the tool adds itself. Skink also can't stop work it gave to the page: the site's own functions, text it passed to a timer, a script it added where the site allows that, or a request it already sent. A tool can do what the page can, which includes reading what's typed there and sending it elsewhere if the site's rules allow. The question before each run is what protects you.

A tool saved as one that only reads runs without a question, because it isn't trusted to keep to that: Skink runs it beside the page, not in it. It can't click, type or change anything there. It gets the page's address, title, text and elements, and can get other pages of the same `https` site, signed in as you are. Trying any other request, to another site or one that sends something, ends the run as failed, and nothing is sent. What's in password and card fields is left out, in the page and in what it gets, and a selector can't ask about it. The same words elsewhere are left out too when they're 6 characters or longer, also as HTML, JSON, a script or an address usually writes them. Not every way is known: Base64 isn't, nor a `+` for a space in an address, nor, in a page's source, `&uuml;` and other named HTML codes beyond the basic ones. One that's mostly backslashes can be missed in JSON, and one with something like `%1a` in it can leave a few characters showing. Only what fields hold is known to be secret: if a page it gets fills its password field by script, and the open page doesn't hold that password, the tool sees it in the script. The choices of a card's expiry lists are left out whole. What the site shows as ordinary text isn't a secret to it, and what it reads goes to the AI you chose. The site sees its requests, and so does anything the site passes them on to. An address can carry what it was given or what's on the page. Skink can't tell a site that changes something when a page is merely opened, as a badly made "delete" link does. A tool marked both as only reading and as able to pay, post, send or delete isn't kept or used.

A read-only tool can use `URL` and `URLSearchParams` to work with addresses; its requests still go through the same checks. For fetched HTML, `response.html()` gives a read-only view: `await view.all(selector)` returns plain element records and `await view.text()` returns the parsed body’s text. `response.text()` still returns the redacted source. The view gives the tool no DOM nodes or page access. A saved tool can return a `show` address to suggest a page beside the chat. Skink follows it only on that tool's exact origin and only while the task can still use the pane. If you take over, the tool's answer is still available without moving the page.

With site learning on and `skink.tasks.several` turned off, `skink.ui.siteEpisodes` lets the new window learn steps you take by hand, such as searching a shop. It is off by default and needs a restart. A step says where to type, not what you typed. Learning pauses while a password field has focus, even if you reveal the password, and resumes when you leave it. If a site later shows the password in a button name or page address, Skink could learn it there.

In the old UI, **Settings → App → Memory** controls memory for this Skink across local clients. If you have memories in this browser profile and the Skink has no store yet, choose **Copy memory from this browser profile** before turning memory on. Skink checks the copy and leaves the original in place. Copying does not turn on memory. A failed copy leaves the profile usable. The browser never combines two existing stores.

With memory on, the agent looks up relevant records before a typed turn and saves the user's message after the turn succeeds. Saving what Skink notices on pages waits until you've been idle for a minute (at most four minutes) and while the system reports high memory pressure. A recall in the meantime may not see it yet. If the local model doesn't fit in free memory, Skink keeps that save and tries again, at most every 30 seconds and with the same wait for you to be idle, until the chat closes or its model changes. **Forget** saves that you asked to forget something, like saying it in chat, and doesn't wait for you to be idle. It goes after a reply that's still running and any saves already waiting. If the local model doesn't fit in free memory then, Settings says it couldn't forget, and you can press it again. A message queued behind that reply is saved after it. Nothing is deleted: older memories stay, and what you said last leads. This leaves chat transcripts and the original profile copy alone. Turning off memory keeps the store for later and drops any waiting saves. Visible answers stay in chat history, including any facts the model mentioned. Hidden recall blocks are excluded from replay.

In the new window, Skink looks for a provider Otari marks as zero retention on its main and EU servers. If none is marked, Skink asks before using an AI that may store what you send. If the check fails during setup, try again later. At startup Skink checks its saved pick in the background. Until Otari answers, the previous pick can still receive messages. For a different server, Skink asks once whether to use it.

**Sign in to Otari** works directly from setup without a model download or CLI. The default server is `https://api.otari.ai`; accounts on Otari’s EU server use `https://eu.api.otari.ai`. Otari’s API used to be at `https://otari.ai`: a sign-in saved there keeps its address and its chats, and Skink sends its requests to the new one. If Otari refuses that key, setup says so and offers sign-in again; the old key stays until the new one is saved. A bare address uses `/api/v1` for sign-in. Include `/v1` explicitly for a server that uses that path. In the old window, after signing in, choose **Use saved Otari** and confirm the destination to start chat. Cancel leaves the sign-in available. Disconnect a chat-only sign-in from setup.

Signing in for chat leaves web search unchanged. In the old window, to use the same account for search, choose **Use chat sign-in for search** in **Settings → App → Web search**.

In the old window, **Use saved Otari** appears only for profiles with encrypted Otari records in `skink.otari.providers`. Signing in under **Settings → App → Web search** saves a record and leaves chat unchanged. To use that account for chat, choose **Manage providers…**, select **Use saved Otari** and confirm the server. Only then does Skink request its model list. If the server offers search alone, return to a local model or ChatGPT. Skink prefers Mistral Large 4 and otherwise uses the first eligible chat model on that server. Messages, tool definitions and tool results can include page content. Disconnecting the active account in Web search ends its chat connection and returns you to setup. Each server has separate plaintext history in `native/gateways/<endpoint hash>/chats.json`.

In local chat, ask “Can you go to Wikipedia?” to open a known site’s homepage, including after a conversation about something else. For a simple site name, Skink checks the proposed HTTPS homepage against the name and leaves earlier topics out of its address. If the address differs from the name, give Skink the URL. With a page open, “open” can refer to a link on that page. Use “go to” for another site.

**Include page text when opening links** starts unchecked in each window. Enabling it lets the agent receive the usual untrusted page read alongside navigation metadata for successful HTTP(S) opens. Disabling it leaves the separate read tool available. Site tools still require permission.

### Where data lives on Windows and Linux

| | Browser profiles | Chats, models and memory (the service directory) |
| --- | --- | --- |
| macOS | `~/Library/Application Support/Skink Gecko` | `~/Library/Application Support/Skink` |
| Windows | `%APPDATA%\Skink Gecko` | `%LOCALAPPDATA%\Skink` |
| Linux | `~/.skink-gecko` | `$XDG_DATA_HOME/skink`, or `~/.local/share/skink` when that isn't set |

The rest of this section gives the macOS folders; read them as your system's. Completed chat text is stored unencrypted in `~/Library/Application Support/Skink/native/chats.json`. ChatGPT history is stored separately in plaintext under `native/gateways/<endpoint hash>/chats.json` per registration. There is no Codex migration. Only one agent can own each store at a time. There is no import of existing Goose history.

The launcher selects a Skink by its private service directory (`SKINK_AGENT_SERVICE_DIR`, default `~/Library/Application Support/Skink`). The native agent keeps consent and memory under `native/`. After closing Gecko, a local client can start `skink-agent acp MODEL.gguf STORE` with that same absolute native directory as `STORE` and `SKINK_MEMORY_RUNTIME` set to the verified `runtimes/<digest>/runtime` directory under the service directory (on Windows, the folder is named with the digest's first 16 characters). Give a different Skink its own service directory. An ACP client cannot enable or import memory. After recall the client must obtain explicit approval for each outbound tool call. An unavailable approval prompt denies the call.

## What's in it

| Path | What it is |
| --- | --- |
| `firefox.txt` | The Firefox release it builds on, by tag and commit |
| `goose.txt` | Goose checkout used to build the React renderer |
| `agent.txt` | Exact skink-agent source commit |
| `macos.txt` | The oldest macOS it runs on. The agent is built for it, `patches/skink.patch` puts it in `Info.plist`, and `scripts/check.sh` fails if they differ or if any program in the app or the memory archive needs a newer one |
| `src/` | Skink's own files, at the paths they take in Firefox's tree |
| `ui/` | Skink's own UI code. `ui/src/` holds Skink's files for the React renderer and the agent services. Only the old renderer uses these files as an overlay on goose's own `src/`. `ui/next/` is the new UI, which opens unless the `skink.ui.next` pref is `false`: its own Vite build (`ui/vite.config.ts`, with its own `package.json` and lockfile) that takes nothing from goose |
| `DESIGN.md`, `mockups/` | How the new UI should look, and pictures of it to open in a browser. The app doesn't match all of it yet |
| `branding/` | Skink's names, icon and default prefs, laid over Firefox's unofficial branding. The icon is `branding/icon.svg`, the same skink as Skink's site; `scripts/make-icon.sh` (needs Xcode) rebuilds from it the app icon (`Assets.car`, and `firefox.icns` where macOS doesn't read that), the icon of files that open in Skink (`document.icns`), the window icons (`default*.png`) and the logo Firefox's own windows and pages show (`content/about-logo*`, in the About window and on the private-browsing page). The "Skink" wordmarks (`content/*-wordmark.svg`) and the About window's colors (`content/aboutDialog.css`) are edited by hand |
| `patches/skink.patch` | The changes to Firefox's own files: registering Skink's page actor and files, opening Skink's window at startup, the data folder name, and the name people see on a Mac |
| `patches/finder-name.patch` | Lets Finder show **Skink** for a file still called `Skink Gecko.app` |
| `patches/windows-installer.patch` | The changes to Firefox's Windows installer: it sends Mozilla no install or uninstall ping, offers no uninstall survey or profile refresh, leaves out the desktop launcher that downloads Firefox, and names Skink as the publisher |
| `mozconfig` | Build options: app name `skink`, bundle ID `io.github.samuelcole.skink-gecko`, no Firefox updater (Skink has [its own](#updates)), no crash reporter, and on Linux and Windows no debug symbols |
| `.github/workflows/linux.yml` | Builds and packages the Linux app and its memory archive |
| `.github/workflows/windows.yml` | Builds the Windows app, its memory archive and its installer, then installs, checks, updates and removes it |
| `scripts/` | Fetch, apply, build, sign and check |

## Build it

```sh
scripts/fetch-goose.sh  # shallow clone of the pinned goose into ./goose
export SKINK_AGENT_SOURCE="$HOME/Code/skink-agent"
git clone https://github.com/samuelcole/skink-agent.git "$SKINK_AGENT_SOURCE"
scripts/build.sh        # build the renderer and Firefox in a shared build slot, package both with skink in dist/
scripts/check.sh "dist/Skink Gecko.app"
```

`cd ui && npm test` type-checks the new UI, runs the client, in-process transport and bridge tests, and runs the drift check. `scripts/check.sh` also fails if the packaged new-UI bundle's module list (`skink/next/bundle/modules.json`) names a file from goose, or if the new UI's source, or anything it imports, uses web storage (`scripts/check-ui-next-storage.py`).

The new UI's right-click menu has its own check, `scripts/test_ui_menu.py`, run the same way as the one below, without a model.

To check the new UI's shell on a packaged app (both pref states, and that its in-process host refuses other callers):

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_ui_next.py "$PWD/dist/Skink Gecko.app" --output "$(mktemp -d)"
```

Add `--model <the pinned Nemotron GGUF>` to also run both ways in with a real agent: a prompt that opens a page and uses its tool, and a link from the command line. Without it those two are skipped. Find in page has its own check, `scripts/test_ui_find.py`, run the same way without a model.

What pages get from that window (what a form field offers, saved passwords, a download whose page closed) has its own file, run the same way and with no model:

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_ui_pages.py "$PWD/dist/Skink Gecko.app" --output "$(mktemp -d)"
```

Results that come late (a page uncovered after the keyboard has gone elsewhere, a page's picture after the page has moved on, an old answer about memory) have `scripts/test_ui_late_results.py`, run the same way and with no model.

What happens when the page in front of a task changes (a pop-up, a crash, a page put away or closed, another task, the window closing) has `scripts/test_ui_page_changes.py`, run the same way and with no model. Each check records what the AI is offered and what became of a question that was open, and keeps the record beside its screenshots.

What Skink keeps about the person's last use of each task's page (it moves with a page that gets its conversation, and goes when the window closes) has `scripts/test_ui_page_uses.py`, run the same way and with no model.

Forgetting has `scripts/test_forget_end_to_end.py`, run the same way on a Mac, with the memory service's archive as `SKINK_MEMORY_ARCHIVE`, or as `SKINK_MEMORY_ARCHIVE_NEXT` if it isn't notarized. It uses the shipped agent, the real memory service and a stand-in online AI that keeps every request. A made-up word is typed, forgotten by asking or in Settings, and asked about in a new task: the word must be in nothing the AI is sent afterwards and in nothing that task shows, memory must still have it, marked as forgotten, and a second fact that wasn't forgotten must still come up with the same question. A third run without the Forget shows that the word does reach the AI. Run it again whenever `agent.txt` or `memory.txt` moves.

Install CMake 3.24+, Ninja and rsync. The build uses the first local checkout that contains the commit in `agent.txt`: `SKINK_AGENT_SOURCE`, `../skink-agent` beside the current checkout, then `../skink-agent` beside the main checkout. If none has that commit, `scripts/build.sh` stops before building Firefox (on Windows, the agent is built separately). Use `scripts/build-agent.sh --resolve-source` to check which checkout it finds, or `scripts/test-agent-source.sh` to test the search and preflight without compiling anything.

The build exports the pinned revision, stages its CMake `Agent` component and checks the version before atomically replacing `Contents/Resources/bin/skink-agent`. To update, write the reviewed commit from `git -C "$SKINK_AGENT_SOURCE" rev-parse HEAD` to `agent.txt`, check the readiness version in SkinkUIParent and both build and check scripts, then rebuild and run the tests below.

Run `scripts/build-agent.sh dist/bin` twice to check incremental compilation. The second run should reuse compiled objects without compiling or linking. Each checkout keeps build trees in `.agent-build/` by pin and configuration, separate from `dist/`. The key includes the generator options, compiler flags, SDK and tool paths. Clear the cache with builds stopped after changing a toolchain in place or to reclaim space. If a build is killed, verify no build is running before removing its leftover lock directory. Run `scripts/test-build-agent.sh` to exercise reuse and changes to the pin, flags and include paths with a small offline project.

`scripts/build.sh --faster` first looks for a finished app that differs from this checkout only in Skink's own files (macOS only). With one on hand, it puts this checkout's files into a copy, in about a minute and without a Firefox tree. `scripts/test-overlay.sh` checks when that's allowed.

Otherwise, `scripts/build.sh` doesn't build in the checkout. It takes one of two shared Firefox trees (build slots) in `~/Code/skink-gecko-builds/slot-<N>`, locks it, sets it to the pinned Firefox release (`firefox.txt`) with this checkout's `src/`, `branding/` and `patches/` applied, and builds there. Syncing rewrites only files that differ, so a build after another checkout used the slot is incremental. However many checkouts or worktrees exist, builds use about 22 GB per slot. Each slot build on a Mac leaves its app in `bases` beside the slots, for `--faster` to use later. `scripts/slot.sh run -- <command>` runs any other command that needs a build in a synced slot. Waiting builds get a slot in the order they asked.

Tests on a packaged app and code signing need Firefox's source tools but no build. `scripts/slot.sh tool -- <command>` runs them in a separate source tree (`~/Code/skink-gecko-builds/tools`, about 6 GB, made on first use) that every checkout shares, up to eight at once, so they never wait for a build. `scripts/slot.sh status` shows the slots, the running tools and who is waiting; `status --size` also measures the slots, which takes several seconds. `SKINK_SLOT_ROOT`, `SKINK_SLOT_COUNT` and `SKINK_TOOL_COUNT` change where the trees live and how many jobs run. A new Firefox release or signing patch gets its own tools tree; delete the old one when no checkout uses it. `scripts/test-slots.sh` checks all this with a small offline stand-in for Firefox.

On a Mac, each launch of the app under test runs from one of a few fixed folders in the temporary folder (`skink-app-01`, `skink-app-02`, …), emptied before and after, instead of a new one. macOS remembers every path an app was opened from, and WindowServer keeps memory for each new one until a restart. `scripts/app_place.py` hands the folders out, never one to two runs at once; `python3 scripts/test-app-place.py` checks it.

A real-model test run also takes a place in `scripts/slot.sh`'s separate model queue (a bare semaphore, no Firefox tree) before it loads a model, up to three at once (`SKINK_MODEL_COUNT`), and frees it once the app and agent have both stopped. `scripts/model_place.py`'s `take()` does this automatically from `e2e.py`, `test_native.py` and `test_ui_next.py`; run a real-model test in the background, since the wait for a place counts toward your own command's time limit.

Building the bundled agent (`scripts/build-agent.sh`, llama.cpp via cmake) takes a place in its own queue the same way, `scripts/slot.sh agent` (up to two at once, `SKINK_AGENT_COUNT`): it's CPU-bound work, unlike the model queue's GPU-bound one, so it gets its own. A skink-agent checkout can queue a compile the same way, from a Skink Gecko checkout's `scripts/slot.sh`: `<gecko checkout>/scripts/slot.sh agent -- cmake --build …`.

To build in the checkout instead, run `scripts/fetch.sh` (a shallow clone of the pinned release into `./firefox`) and `scripts/apply.sh` first; `scripts/build.sh` then uses `./firefox`.

A slot's first build needs about 22 GB of free disk and takes about 25 minutes. Firefox's build downloads its own compilers and macOS SDK on the first run.

### Build for Linux

The **Build Skink Gecko for Linux** workflow builds on a hosted x86-64 Ubuntu 24.04 runner in about two and a half hours. Run it from the Actions tab. It builds Firefox without debug symbols (linking them needs more memory than the runner has), checks the app, builds the memory runtime, makes the `.deb`, installs it in a clean Ubuntu 24.04 container and uploads `skink-gecko-linux`: the package and `Skink-Memory-linux-x86_64.tar.gz`.

To build on your own x86-64 Linux machine, install `build-essential cmake ninja-build rsync libcurl4-openssl-dev dpkg-dev`, then:

```sh
scripts/fetch.sh && scripts/apply.sh && scripts/fetch-goose.sh
scripts/build.sh                 # the app in dist/skink
scripts/check.sh dist/skink
export SKINK_WORK_DIR="$(mktemp -d)" SKINK_BUILD_NUMBER=1
scripts/prepare-memory.sh && scripts/memory-archive.sh   # the memory archive and its manifest
scripts/package-linux.sh         # dist/skink-gecko_<version>+<N>_amd64.deb
```

Build on the oldest Ubuntu you support: the agent is compiled with the system compiler and needs that system's glibc or newer. Firefox itself builds against its own sysroot. The package's version is Firefox's plus `SKINK_BUILD_NUMBER`, so a later build installs as an upgrade. It installs to `/opt/skink-gecko` and lists the agent's libraries (libcurl among them) as dependencies.

### Build for Windows

The **Build Skink for Windows** workflow runs on hosted x86-64 Windows runners. Run it from the Actions tab; it takes a little over two hours. Four jobs build the agent, Firefox and the memory runtime, then make the installer. The last job installs it, checks chat in the installed app, installs it again as an update, removes it and checks that the data stays. It uploads the installer and `Skink-Memory-windows-x86_64.tar.gz` as `skink-gecko-windows` or `skink-gecko-windows-signed`.

To build on your own x86-64 Windows PC, install [MozillaBuild](https://firefox-source-docs.mozilla.org/setup/windows_build.html) in `C:\mozilla-build`, Visual Studio's C++ build tools, CMake, Ninja, Node.js, pnpm, 7-Zip, Python 3.12 and [vcpkg](https://vcpkg.io) with `curl:x64-windows`. Set Git's `core.autocrlf` to `false` before cloning, since CRLF line endings break the patches and scripts, and `core.longpaths` to `true`. In Git Bash:

```sh
export MOZILLABUILD='C:\mozilla-build' SKINK_BUILD_NUMBER=1
scripts/fetch.sh && scripts/apply.sh && scripts/fetch-goose.sh
scripts/build.sh                 # the app in dist/skink, without the agent
```

Then, in Git Bash started from an **x64 Native Tools Command Prompt**, with `CMAKE_TOOLCHAIN_FILE` set to vcpkg's `scripts/buildsystems/vcpkg.cmake`:

```sh
scripts/build-agent.sh dist/skink/bin
python scripts/check-dlls.py dist/skink/bin
export SKINK_WORK_DIR="$(mktemp -d)" SKINK_AGENT_DIR=dist/skink/bin
scripts/prepare-memory.sh && scripts/memory-archive.sh   # the memory archive and its manifest
check_dir=$(mktemp -d)
SKINK_WINDOWS_CHECK_DIR="$check_dir/app" scripts/package-windows.sh   # dist/skink-<version>+<N>-setup.exe
scripts/check.sh "$check_dir/app"
rm -rf "$check_dir"
```

The agent is built apart from Firefox because Visual Studio's environment changes what Firefox's configure finds. The installer wraps Firefox's NSIS setup program in a self-extracting archive. Before signing, packaging replaces the self-extractor's Firefox icon with every size in Skink's `branding/firefox.ico` and checks the assembled installer for missing or extra icons. It copies the agent's Visual C++ runtime DLLs needed by the browser beside the browser executable, so both use the same runtime version even when Windows doesn't have it. `scripts/check-dlls.py` checks the browser and agent folders separately for missing libraries.

## Make a release

A release is built, signed and notarized on a Mac, not in CI: GitHub's standard Mac runners can't compile Firefox within their six-hour limit. Anyone with access to the signing credentials can make one:

```sh
scripts/release.sh            # build, sign, notarize and check; the signed zips are left in dist/
scripts/release.sh --publish  # the same, then publish them as GitHub pre-release build-<N>; every installed Mac app updates to it
```

`--publish` writes a one-line release note. The [release skill](.agents/skills/release/SKILL.md) has the steps for writing full notes and for testing the signed app before publishing it.

It releases the commit that's checked out, which must be clean and already on `origin/main`. Before the build starts, it checks that it has what it needs:

- an Apple silicon Mac (the memory runtime is arm64-only);
- a "Developer ID Application" certificate for Skink's Apple team in the keychain (`SKINK_SIGNING_IDENTITY` picks another);
- an App Store Connect API key for notarization: `SKINK_NOTARY_KEY` is the path to its `.p8` file, and `SKINK_NOTARY_KEY_ID` and `SKINK_NOTARY_ISSUER` are its key ID and issuer ID. Create the key under App Store Connect → Users and Access → Integrations with the Developer role; Apple lets you download the `.p8` once. Keep it outside the repo with `chmod 600`;
- goose (`scripts/fetch-goose.sh`) and the skink-agent checkout above (`SKINK_AGENT_SOURCE`);
- for `--publish`, `gh` signed in with permission to create releases on this repository.

It then builds in a build slot, runs `scripts/check.sh`, builds and notarizes the memory archive, signs, notarizes and staples the app, and runs `scripts/check.sh --signed` on a fresh extraction of `dist/Skink-Gecko.zip`. That last check includes Gatekeeper accepting the app as notarized. The release number is one more than the highest `build-<N>` tag. `scripts/release.sh --build <N>` picks a higher one and never publishes, for testing an update between two builds that aren't published. Each run empties `dist/`, so copy the first build's zips out before making the second. Use such a build only for testing: it can't download its memory archive, which isn't published, and a later release can get the same number.

### Updates

A signed Mac or Windows app asks GitHub once a day for this repository's releases and follows the newest `build-<N>`, pre-releases included. If it can’t get the release list, it tries again every hour while the app stays open, then goes back to daily checks when one succeeds. GitHub sees your IP address and the browser's user agent; Skink adds nothing else. The app downloads a newer build in the background. A Mac installs it after you quit, and the new UI also offers **Restart to update**; on Windows that button is the only way, so the old UI doesn't update there. If Skink is working on a task, the button first says that restarting stops it. Chats, models, memory and the browser profile live outside the app, so an update doesn't touch them.

On a Mac, the app installs a download only if its signature is intact and from the same Developer ID team as the running app, macOS accepts it as notarized, and the build number inside it is the one offered and higher than the running one. The new app replaces the old one in a single step, so a failed or interrupted install leaves the old app in place. (A power cut wasn't tested.) That step needs an APFS disk, the default on a Mac. An app that can't write to its own folder, such as one opened straight from Downloads, can't update; move it to Applications. Development builds aren't signed, so they never update.

To turn updates off, quit the app and add `user_pref("skink.update.enabled", false);` to `user.js` in its profile folder, under `~/Library/Application Support/Skink Gecko/Profiles` (on Windows, `%APPDATA%\Skink Gecko\Profiles`). On a Mac the installer's log is `skink-updates/install.log` in the matching folder under `~/Library/Caches/Skink Gecko/Profiles`.

On Windows, an update is the newer release's own installer. The app runs it only if Windows trusts its signature, the signature is from the same publisher as the running `skink.exe` and leads to the same root certificate, its digest is the one GitHub lists, and the build number in its version details (`ProductVersion`) is the one offered and higher than the running one. It checks again just before running it. Microsoft signs Skink with a new certificate every few days, so the app compares the number that stays the same for a verified publisher (an extended key usage under `1.3.6.1.4.1.311.97`). Windows isn't asked whether the certificate has been revoked. The publisher's number can change if the signing identity or profile is made again, and Microsoft can move to another root. Installed apps would then refuse every update, so first publish a release signed the old way that accepts both.

For Skink in Program Files, Windows asks for permission after you press the button, while Skink is still open. Say no and nothing changes. A copy in your own folder needs no permission. The installer waits up to two minutes for Skink to close, sets the old version aside (`Skink.before-update`, beside it), installs, checks that every file arrived, and opens Skink again. If that fails, it puts the old version back. If the PC loses power partway, the update starts again the next time you sign in, and may ask for permission again. (That was tested by killing the installer, not by cutting the power.) [`skink-update.nsh`](src/browser/installer/windows/nsis/skink-update.nsh) is the installer's side of this.

There's no way to pull back a published build: apps never go to a lower number, so fix a bad one by publishing a higher one.

For a signed Mac release, [`scripts/test_release.py`](scripts/test_release.py) checks that the previous release can install the actual update zip and reopen on the same profile. Keep `Skink.zip`, `Skink-Gecko.zip` and `Skink-Memory.zip` together. The local check compares both app bundles with the candidate and verifies the memory archive’s digest. The two GitHub checks need a published release; see the script for arguments.

`scripts/test_update.py` checks the updater against two published builds, unpacked from their `Skink-Gecko.zip`. It changes only temporary copies. To include the notarization check, set `SKINK_UNNOTARIZED_APP` (with `env`, after `--`) to a build signed by Skink but not notarized; without it that check is skipped:

```sh
scripts/slot.sh tool -- ./mach python "$PWD/scripts/test_update.py" "$PWD/dist/Skink Gecko.app" "<build-1>/Skink Gecko.app" "<build-2>/Skink Gecko.app" --output "$(mktemp -d)"
```

Two checks cover Windows without building Firefox, in the **Check the Windows update mode** workflow, which runs on each PR that touches the updater. `scripts/test-windows-update.ps1` runs the installer's update mode around a stand-in app, with failures, a kill partway and a refused permission. `scripts/test_windows_update.py` runs this branch's updater inside the published Release 6, whose programs carry Skink's real signature. The Windows build then runs the real installer's update mode in both kinds of install (`scripts/check-windows-update.ps1`). None of these covers one signed release updating to another: that needs two signed builds and a Windows PC.

### Rename an older app to Skink

New downloads hold `Skink.app`. An app from before keeps the file name `Skink Gecko.app`, though the Dock, the menu bar and Finder call it Skink, and it goes on updating. There's no need to rename it.

Don't rename it in Finder, or put a new download beside it: the browser profile belongs to the app's place and file name, so sites would ask you to sign in again and settings would start over. (Your tasks and memories stay either way, and the old profile isn't deleted.) To rename it and keep everything, quit Skink, open Terminal and paste this line:

```sh
f=$(mktemp) && curl -fsSL https://raw.githubusercontent.com/samuelcole/skink-gecko/main/scripts/rename-app.sh -o "$f" && bash "$f"
```

It says what it did. If anything isn't as expected, such as another app called `Skink.app` in Applications, it stops without changing anything. To go back to the old name, use the same line with `--undo` added at the end.

`scripts/test-rename-app.sh` checks the script on made-up folders. It never looks at the real app or its data.

### Update or roll back local memory

The signed build packages [skink-memory](https://github.com/samuelcole/skink-memory) from the full commit in `memory.txt`. Goose still supplies the chat UI. The memory build fetches its own source and installs the frozen runtime dependencies without development packages. To use a local clone, set `SKINK_MEMORY_SOURCE` to its absolute path. Only committed files from the pin enter the archive.

To update, run the standalone tests and check the contract, licenses and compatibility with a copy of an existing store. Write the reviewed commit to `memory.txt`. On Apple silicon, run `SKINK_WORK_DIR="$(cd "$(mktemp -d)" && pwd -P)" scripts/prepare-memory.sh` to check the local build. macOS can quarantine an unsigned interpreter when Gecko installs it. For the installation check, use the matching app and notarized archive from `scripts/release.sh` without `--publish`. Put both in `dist/` and set MODEL to an absolute GGUF path.

```sh
scripts/check.sh "dist/Skink Gecko.app" --signed
export SKINK_MEMORY_ARCHIVE="$PWD/dist/Skink-Memory.zip"
scripts/slot.sh tool -- env MOZ_HEADLESS=1 ./mach python "$PWD/scripts/test_native.py" "$PWD/dist/Skink Gecko.app" "$MODEL" "$(mktemp -d)" Native.test_memory_install
```

Run `Native.test_memory_bad_archive` the same way, but on an unsigned app, such as the one `scripts/build.sh` leaves in `dist/`. It rewrites the memory digest inside the app, which breaks a signature, and macOS then won't open the app.

The install test substitutes a local file for the download and checks it against the packaged digest. For development apps without a manifest, the test supplies a temporary digest, which cannot verify release integrity.

To roll back, restore the previous reviewed SHA in `memory.txt` and repeat these checks before rebuilding. For the first extraction, revert the packaging change to restore the previous Goose build path. Keep stores and existing runtime directories intact.

### Verify the memory download separately

In GitHub Actions, choose **Verify offline memory** and run it on `main`. This manual check uses the repository’s Apple signing secrets on a fresh hosted Apple silicon runner. It builds the pinned Python runtime, signs it and submits it for notarization. It skips Firefox and has read-only repository access.

Download the `memory-verification` artifact within seven days. In the extracted directory, run

```sh
digest=$(plutil -extract sha256 raw skink-memory.json)
echo "$digest  Skink-Memory.zip" | shasum -a 256 -c -
```

The manifest uses the workflow run number for testing. The check verifies that the ZIP matches that manifest. Only a signed app binds the digest to the browser. Keep these files out of release builds.

### Release for Linux

A Linux app downloads memory from the same `build-<N>` release as the Mac app, so a Linux release goes with a published Mac release:

1. Publish the Mac release with `scripts/release.sh --publish`, and note its number.
2. Run **Build Skink Gecko for Linux** on that commit with **build** set to the number.
3. Download `skink-gecko-linux` and add both files to the release: `gh release upload build-<N> skink-gecko_*_amd64.deb Skink-Memory-linux-x86_64.tar.gz`.

The package and the memory archive aren't signed. The app checks the archive against the digest in the package, so the package is what users must trust: they should download it from the release page. A signed apt repository would let Ubuntu verify and update it. That needs a GPG key the maintainer holds and somewhere to host the repository; neither exists yet.

### Release for Windows

A Windows release also goes with a published Mac release, because the app downloads memory from the same `build-<N>`:

1. Publish the Mac release with `scripts/release.sh --publish`, and note its number.
2. Run **Build Skink for Windows** with **build** set to the number. For a signed release, select **sign**, dispatch on `main` at the intended release commit, and leave **source_run** empty. Verify the run's commit before using its artifacts.
3. After the installed-app checks pass, download `skink-gecko-windows-signed` (or `skink-gecko-windows` for an unsigned build) and test those exact files on a clean Windows 11 machine. With release approval, add both files to the release: `gh release upload build-<N> skink-*-setup.exe Skink-Memory-windows-x86_64.tar.gz`.

Signing requires a [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) Public Trust profile and the protected `windows-signing` GitHub environment. The signing job uses short-lived Azure credentials through GitHub OIDC, not a stored key. It signs and verifies the app's `.exe` and `.dll` files (keeping valid vendor signatures), the inner `setup.exe`, and finally the installer itself. A signing or verification failure stops the job before upload. The workflow records both asset hashes; the app checks the memory archive against the digest packed in the installer.

Leave **sign** off for an unsigned build. Windows may show an unknown publisher and SmartScreen may warn; don't disable Windows protections to install it. A signed installer shows the verified publisher but may still draw a SmartScreen warning.

## Test the packaged app

To compare the packaged pins with local `origin/main` or check one reviewed agent revision in a disposable Mac build, see [Checking an integration candidate](docs/integration.md). `python3 scripts/integration.py status` prints JSON without fetching or building.

Set MODEL to an absolute path to a local GGUF. The reference model is Nemotron 3.5 Bolt E4B Q4_K_XL. With Python 3.11+ and the Firefox build checkout, run

```sh
app="$PWD/dist/Skink Gecko.app"
python3 "$SKINK_AGENT_SOURCE/tests/integration/compat.py" "$app/Contents/Resources/bin/skink-agent" "$MODEL"
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" "$MODEL" "$PWD"/dist/native-results
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" "$MODEL" "$PWD"/dist/native-results Native.test_allow Native.test_deny
```

### Test on Linux

Test in a throwaway x86-64 Ubuntu machine (an OrbStack or other virtual machine), never on a computer you use. Install the package there, then make a Python environment with Marionette's client instead of a Firefox checkout, and pass the installed folder as the app:

```sh
sudo apt install ./skink-gecko_*_amd64.deb python3-venv
python3 -m venv ~/mn && ~/mn/bin/pip install marionette_driver
MOZ_HEADLESS=1 ~/mn/bin/python scripts/test_native.py /opt/skink-gecko "$MODEL" "$(mktemp -d)" Native.test_first_run Native.test_gateway
```

On a slow machine, such as an x86-64 one emulated on Apple silicon, set `SKINK_TEST_TIMEOUT_SCALE` (for example `4`) to stretch every wait. Marionette lets a session skip waiting for a browser window only on macOS; `patches/marionette-windowless.patch` allows it on Linux and Windows too, since Skink's only window isn't one.

### Test on Windows

Test on a throwaway x86-64 Windows 11 PC or virtual machine: the installer installs for the whole machine. With the installer in `dist/`, in PowerShell as an administrator:

```powershell
scripts/check-windows-install.ps1 install
python -m pip install marionette_driver==3.8.0 psutil==5.9.8
python scripts/test_native.py "C:/Program Files/Skink" unused results Native.test_gateway
scripts/check-windows-install.ps1 update-remove
```

### Check a candidate package

Run this from the Gecko checkout with a new output directory. Set `PACKAGE_REV` and `AGENT_REV` to the full Git commit IDs from the candidate build. For a clean local build these are `git rev-parse HEAD` and the contents of `agent.txt` at build time.

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/parity.py "$app" "$MODEL" "$PWD"/dist/parity-run \
  --package-revision "$PACKAGE_REV" --agent-revision "$AGENT_REV"
```

The command takes a private snapshot of the app, runs the package checker on that copy, then exercises setup, history and provider isolation, page reading, approval, takeover, site access, memory and search. The last journey, `walden`, runs in the new UI (`scripts/test_journeys.py`): with a chapter of Walden open, a question and a follow-up must be answered from that page, with the passage highlighted and no web search. Each check gets its own temporary profile and data directory. Use the existing reference GGUF. The tests use local providers and synthetic sites and memory records. Live accounts, downloads and signing are outside this run.

Inspect `report.json`. Source revisions are supplied by the caller. SHA-256 hashes identify the actual agent and browser archive. Each case directory contains its test result, browser log and screenshots. Review the images before accepting a build, especially the filtered history, approval prompt and form result. Keep the directory private. Reruns require a new directory so prior evidence survives.

An interrupted report stays incomplete. A package failure stops the run. A failed or skipped journey or missing final screenshot makes the command exit nonzero after the remaining cases run. Optional page tools absent from the catalog are listed separately. Use `SKINK_REQUIRE_TOOLS` below to make extra tools mandatory.

### Incoming links and page APIs

Use a disposable macOS package and a local Nemotron model. The gateway fixture runs on loopback.

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" "$MODEL" "$PWD"/dist/links Native.test_external_ready Native.test_external_links Native.test_gateway_external_link Native.test_page_apis Native.test_gateway_page_permissions
```

| Surface | Observed in standalone Gecko |
| --- | --- |
| Incoming HTTP(S) link (old UI) | Skink opens each link in a separate chat as a user navigation, including repeated links. During setup links wait in memory until the provider is ready. Closing the window discards pending links. Opening a link alone sends no chat request. |
| Other launches | Explicit Firefox and private windows keep Firefox routing. Firefox rejects incoming `chrome:` addresses. Skink skips links containing credentials. |
| Links inside a pane | A page's popup and `target="_blank"` use Skink panes. Closing a popup removes its pane. See `Native.test_panes`. |
| Page permissions | A secure top-level page in a chat pane can ask for permission. The Firefox prompt shows the verified origin, requested actions and the site's reason. Decisions last until navigation or close. |
| Page capabilities | Skink exposes no model session, tool calls or server registration through this API. Linked site tools still require separate consent. |
| Linked site tools | A same-origin `<link rel="mcp-server">` still works after a site grant. See `Native.test_site_relay`. This is separate from registering a server through JavaScript. |

To check only link delivery, run `scripts/check-links.py` the same way (`"$app" "$MODEL" <output dir>`); pass `unused` as the model to run just the gateway check. `scripts/check.sh` checks that the Mac app declares http and https and that the Linux package's `.desktop` entry declares `x-scheme-handler/http`, `x-scheme-handler/https` and `text/html`. A link that opens an HTML file (`file:`) keeps Firefox routing.

The warm check uses Firefox's command-line handlers in the isolated process. It keeps `--no-remote` and does not change the default browser or exercise macOS Launch Services. The page fixture runs its own script in a chat-owned pane and checks that closing it detaches the chat. Inspect `external-chats.png`, `page-apis.png`, `page-apis.json` and the rendered Firefox prompt text in `page-permission.txt`.

On HTTPS or trustworthy loopback pages, check for `window.agent` or listen for `skink-permissions-ready` when the chat attaches. Use `await window.agent.requestPermissions({scopes: ["model:prompt"], reason: "Summarize this recipe"})` to ask and `await window.agent.permissions.list()` to check the current decision. The supported permission names are `model:prompt`, `model:tools`, `mcp:tools.list` and `mcp:tools.call`. A yes records consent only for this page. The API has no execution methods.

Only the selected chat pane can ask. Frames receive no API of their own. As with other web APIs, same-origin scripts can share the top page's JavaScript context. Keep untrusted frames on a separate origin.

### Keyboard and appearance

New profiles follow the system appearance. Choosing a theme in Settings overrides it. Tool calls start as compact rows. Press Return on a row to inspect the call, or choose the detailed response style in Settings. Keyboard focus has a blue outline in light and dark themes and uses the system highlight in forced colors. The visible chat sends one accessibility announcement when a reply finishes, including after browser tools run.

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" unused "$PWD"/dist/keyboard Native.test_gateway_focus Native.test_gateway_spoken_reply Native.test_gateway_reply_focus Native.test_gateway_keyboard Native.test_gateway_appearance Native.test_gateway_composer
```

The keyboard check tabs through Otari and Local to ChatGPT from a fresh window and opens the confirmation. It cancels, connects to a loopback provider, checks the composer name in Firefox’s accessibility tree, submits with Return and checks the formatted reply. From New Chat it tabs to Settings and opens it. Inspect `focus-light.png`, `focus-dark.png` and `keyboard.png` for focus. Run `Native.test_composer_focus` with the local model to check the model selector, Send and the toolbar. The Mac tests observe accessibility events. Verify audible speech separately.

For a Mac acceptance pass, use VoiceOver to navigate setup, chat and Settings without a mouse. Check the composer name after typing, Send and Stop during a reply, and whether new answers are announced once. Check native menus, window controls and trackpad scrolling separately.

### Individual checks

To check on a Mac that downloads aren't reported to Google, run

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_download_reports.py "$app"
```

A local page downloads a made-up `.dmg` and `.pdf`. Both must arrive whole, and a local stand-in for Google's address must receive nothing. Nothing leaves the computer. On an older build, `--expect-reports` shows that the stand-in does catch the reports, and `--turn-off` changes the setting in the temporary profile.

The chat composer has one action button. It changes from **Send** to **Stop** during a turn, including while an approval is pending. Type a draft and press Enter to queue it. Stop cancels the current turn, pauses queued messages and leaves an unsent draft in place. The button returns to Send when the queue finishes or pauses.

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" unused "$PWD"/dist/composer Native.test_gateway_composer
```

The loopback gateway holds each reply so the check can inspect the queue between turns. It verifies the button and polite status in Firefox’s accessibility tree, including “Working on it…” and “Done”, and checks cancellation and a failed response. Inspect `queued.png` for the visible queue. Spoken output still needs a screen reader check.

To check first-run selection with an existing model, run

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" "$MODEL" "$PWD"/dist/installed Native.test_installed_model
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" "$MODEL" "$PWD"/dist/consent Native.test_first_run Native.test_provider_switch Native.test_gateway_revoke Native.test_memory_consent Native.test_chatgpt_memory
```

Use the Nemotron build named above. The check links the file into a temporary cache with no saved provider, clicks **Use Nemotron**, verifies the selected path and waits for an assistant reply. A missing or wrong-size file fails before launch. The app checks the digest. The separate `Native.test_choose_local` check starts with a broken saved path to test recovery. Neither check needs Ollama or a download.

The default gateway test uses an encrypted fixture and a loopback server. It opens and reads a local library form in the packaged chat. Inspect `page-form.png` and `page-tools.json` in the output directory for the visible pane and the tool names received by the simulated provider before navigation and after reading. The catalog requires open, read, point, snapshot, act and set_site_level. Separate form tests cover approval, refusal, Stop, takeover, stale references and site limits. An absent optional tool is reported without failing the test.

To require additional tools, pass their exact names separated by commas. This example also requires the saved tool list. The report lists missing requirements. If open or read is unavailable, the partial report includes the last catalog and the number of tool results. A failure before the provider responds leaves no new report. No model download or hosted account is needed.

```sh
scripts/slot.sh tool -- env SKINK_REQUIRE_TOOLS=pages__webpane_tool_list ./mach python "$PWD"/scripts/test_native.py "$app" unused "$PWD"/dist/native-results Native.test_gateway
```

Select `Native.test_gateway_permission` to verify the approval prompt and search result against the public Tale site using the same simulated gateway.

For offline ChatGPT checks with signed synthetic tokens, a real loopback callback and simulated OpenAI responses, run

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" "$MODEL" "$PWD"/dist/native-results Native.test_chatgpt Native.test_chatgpt_refusal Native.test_chatgpt_stop Native.test_chatgpt_tools
```

For live acceptance with a fresh profile, continue with ChatGPT, authorize plan access in the system browser, ask for a flower name, restart, send another message and sign out.

The default tests use temporary profiles, synthetic loopback pages and the reference Nemotron file. To exercise a real 5.1 GB download, cancellation, verification and local chat, select `Native.test_download` in place of the ChatGPT checks above. The explicit `Native.test_allow` and `Native.test_deny` run uses the public Tale site and checks whether the Middlemarch search reaches the browser after Allow Once or Deny, including a fresh decision after restart. The native suite also runs the service and page checks in `scripts/e2e.py`, as `Native.<name>`. Run them that way: `e2e.py` on its own sets no model, so the app stays on its Welcome screen, and a check that needs the chat stops and gives the command to use. `Native.test_gateway_history_folder` checks that a chat reopens only with its own folder.

Local fixtures exercise OAuth with PKCE, provider-specific search, revocation, microphone permissions and the memory sidecar transport. The sidecar fixture installs a local zip with the test interpreter. Run `Native.test_memory_restart` and `Native.test_memory_adoption` with the native test runner to check local client isolation across restart, a failed profile copy, explicit adoption and forgetting. It checks retention, local model sampling, recall across chats and turning memory off. It downloads no model. An offline ChatGPT fixture checks that automatic recall and memory sampling stay out of hosted chat.

After a page lookup, Skink may ask the model to highlight the supporting passage. The chat shows the original answer once. The automatic follow-up can show directions if highlighting fails. Its text stays out of saved history. The highlight marks the quoted words themselves, so it moves with them and stays under the page's own pop-ups. If the page pushes them out of view in the next 10 seconds, Skink scrolls back to them, unless you've scrolled, clicked or typed there.

To check a linked site's MCP App with a loopback provider and a fixture site, run

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" unused "$PWD"/dist/site-app Native.test_gateway_site_app
```

It checks that the frame appears from the site's tool list, calls the site's next tool from inside the frame, stays apart from the chat and the site, can't reach a loopback service through a name that resolves to 127.0.0.1, turns its messages into a draft within the limits, and closes on navigation and revocation. It also sends refused requests straight to the chat's pages server and the sandbox proxy. Inspect `site-app.png` for the rendered frame.

To check page restoration with a loopback provider, run

```sh
scripts/slot.sh tool -- ./mach python "$PWD"/scripts/test_native.py "$app" unused "$PWD"/dist/restore Native.test_gateway_restore
```

The fixture checks five visible page reads, restarts the app and records each page request. It verifies the selected chat, explicit close, missing and temporary responses, and a delayed 404 that arrives after the user opens another page. Inspect `restored.png` for the reopened chat and page.

## Acting on a page

Skink can point to, click, type into and press keys on visible standard HTML controls in the top document. A snapshot identifies controls by role and label. It omits field values. A new snapshot replaces the previous references. The new UI rechecks the whole name before acting, even if it showed a shorter name when it asked. A changed or replaced target needs a fresh snapshot.

In the new UI, Skink can choose an entry in a page's own drop-down list by its name, in one step. It always asks first, and names the entry, its group and the list. It leaves the list to you if two entries or two lists share a name, if a name is unclear or too long to show in full, if several entries can be chosen, or if the list is for a card, password or code. If the list changes while Skink asks, nothing is chosen.

In the new UI, Skink can use a control only while the page it read is in front. If a popup takes its place while Skink is asking to use a control, Skink stops that turn. A background task can ask to use a control on its own page, and acts only once you open it. A background task can find a passage and highlight it when you return.

In the new UI, a page you use is yours. Once you click, type, scroll with the wheel or trackpad, or touch in a task's page while Skink is working on that task, Skink doesn't open another page there, highlight anything, or run the site's own tools, except ones the site marks as only reading. That lasts until you send the task another message, or say yes to one of Skink's permission questions. If you click or type in the page while the question is up, a yes doesn't count: you may have done it yourself, so Skink leaves it to you. Scrolling to look around is fine. It can still read the page and search, and it's told what you did and on which site and path, so it can say why it stopped. What you did before your message doesn't count, and one task's page doesn't hold another's. Dragging the scroll bar isn't noticed yet.

The default asks for approval of the whole batch. Guide mode blocks actions. If you allow autonomous actions, declared effects, uncertain effects, line breaks and structurally sensitive clicks or key presses still require approval. For example, pressing Enter to submit a POST form asks even when the agent reports no effect. Stop or take over in the pane to interrupt remaining actions. This cannot reverse a step that already ran.

If Skink recognizes a button it already pressed in the same task, the next question says so. Skink keeps that check only while it’s running; it asks as usual after a restart or when it can’t tell whether it’s the same button.

## How it works

When Skink asks to use a page’s own tool, the new window shows the site and what Skink would send. The site chooses the tool’s name and description, so Skink leaves both out. A long list says how many values it holds. You can scroll through them or answer without scrolling to the end.

When Skink asks before a web search, the new window shows the full query. It mentions completed tasks only when the agent confirms it looked in them. Otherwise it explains that the search may include something Skink remembers. Allow once applies to that search alone.

- When **Pop out this video** appears over a video, choose it to keep watching in a small window above other apps. The return button brings you back to that video’s task. Closing its source page or completing the task closes the player. The page’s `video.requestPictureInPicture()` API is off; Document Picture-in-Picture is unchanged.
- At startup, Firefox's command-line handler opens Skink's window instead of a tabbed browser window. Pass `--browser` to get a normal window. Setting `skink.ui.next` to `false` opens the old UI (`chrome://browser/content/skink/skink.xhtml`).
- After either Skink window loads, it starts Firefox's certificate, tracker and add-on list services without running all of Firefox's tabbed-window startup tasks. Skink has no Google Safe Browsing key, so it doesn't get Google's phishing and malware lists. It also turns off the report Firefox sends Google about some downloads, such as disk images, installers and PDFs (`browser.safebrowsing.downloads.remote.enabled`).
- The window is the new UI's shell (`chrome://browser/content/skink/next/shell.xhtml`): a chrome document whose bundle reaches Gecko in-process through `SkinkUIHost.sys.mjs`. It opens to your to-do list, and the box to add to it, on the very first frame, focused and typeable; nothing here waits for the local model to load. With nothing open, the list is in the middle, under the box. A task or a page sends it to the left. New task, Cmd-N or Cmd-T (Ctrl-N or Ctrl-T elsewhere) selects any words left in the box. In a narrow window, either shortcut shows the list. Escape, either shortcut again or clicking the task takes you back to the conversation or page. Both boxes keep their drafts. In a wide window over a page, either shortcut opens the full box. Escape shrinks it without losing those words. The address returns when the box is empty. Enter (or **Go**) adds what you typed, starts the agent on it and opens its conversation, even while the model is still loading — the run itself waits for the model, says so ("Starts when Skink’s AI is ready.") on the item and in its conversation, offers Stop, and starts by itself once the model is ready or has given up trying. Stop puts a reply that was never sent back in the box, ahead of anything typed since. Shift-Enter does the same but stays on the list. You can open, rename and complete a task even while the model loads. Edit stays pressed while you change the name. Start and Try again hide, but Stop stays. Press Edit again or Escape to restore the old name; Return or leaving the field saves. A completed item leaves the list after a few seconds, or once you stop pointing at it. Type a few of its words in the box to find it again, by its name or by what was said in it, whichever AI it ran on (the agent searches its own chats). Matches appear after five letters or numbers, a space or other non-alphanumeric character after a letter or number, or three seconds without typing, whichever comes first. One Chinese, Japanese or Korean character is enough. You can open or reopen a match. Only these completed tasks offer Remove, which asks first, then deletes the task and its conversation. A dot marks an item to look at: orange while the agent waits for your answer, dark once there's something new to read. Opening the item clears it. A row also shows progress, and **Ready** once there's something new to read; the answer is in the item's conversation. Each item has its own web pages, which show only with it and close when it leaves the list. A link from another app shows beside the list instead, and an item you start with Enter while it's there takes it over. Up to four tasks can use an online AI at once. This computer’s AI takes one task at a time. The rest wait. A reply you send while it's still busy with that item waits at the end of the conversation and is sent next; another one joins it. **Take back** puts the words in the box again, and so do **Stop**, a run that fails and an agent that closes. Words you haven't sent, and a reply still waiting, are back in their boxes after you close the window or quit; the agent keeps them (`skink/drafts`), and nothing is sent by itself. Words typed before the agent has started are only in the window until it has. **Complete**, under the box in an item's conversation, ticks it off and goes back to the list, stopping the agent first if it's still working; with text in the box it's **Clear**, which only empties the box. If the agent has stopped, the same button is **Close**: it goes back to the list and completes nothing. Cmd-W (Ctrl-W elsewhere) completes the item too, and keeps unsent text in case you untick it; on the list, it closes the window. Ticking off the open item in the list closes its conversation too. A ticked-off item fades and leaves the list after five seconds, or five seconds after you close it if you opened it again; the agent keeps it and its conversation, and the box finds it again. From 900 pixels wide, the list is on the left, an item's own web pages are in the middle (remote `<browser>` panes hosted by the chrome document itself, `src/browser/base/content/skink/next/shell.mjs`), and its conversation has the open space until the item has a page, then a column at the right. **Back** at the left of the address (in the bar below the page in a narrow window) goes back in that page’s history. It dims when there’s nowhere to go back to. Cmd-[ and Cmd-] go back and forward (Ctrl elsewhere). Either move takes the page back from Skink. Opening a different item switches which page and conversation show. A page's own popups (`target="_blank"`, `window.open()`) open as panes there too, never a separate Firefox window. A page's requests (location, camera, microphone, notifications, saving passwords) show Firefox's own prompts at the page's top corner. A page that isn't on show has its prompt held until it is, and a permission prompt goes when its page navigates, closes or crashes. A page that asks to send notifications without a click is refused, with no prompt. A short line over the bottom of an item's page says when a download finishes or fails, or when the page crashed and was reloaded. Not yet wired: nothing in the window says that a page is waiting for an answer or using the camera or microphone; nothing in the list points to an item with an unread notice; and there's still no tab strip. Command-F (Ctrl-F elsewhere) finds words in the page on show, and right-clicking a page opens Skink's own menu. A new list offers three suggestions before any model is chosen: click one to make it an ordinary item and run it, or its x to remove it for good. Above a page, the box shows the page's address while you aren't typing in it; click it to change it or type over it. A web address typed on its own opens at once, without the agent and even before you've chosen where Skink's AI runs: over a page it goes there in the same item, otherwise it's a new item, which Skink starts on only when you write to it. "open" and an address still goes through Skink. In a window under 900 pixels wide, the list, a conversation or a page fills the window, and under a page a bar opens the conversation. Each window runs its own agent with the model chosen in either UI. For the local model (the file named in `skink.agent.model`), nothing here waits on it either: it doesn't have to exist, or be reachable at all, for the window to open, and a missing file or too little memory reaches you only once you actually run something, in plain language, on that item. Otari or ChatGPT starts only if you chose it in this UI; otherwise the to-do list waits until you do, and the window offers the choice. Ask about a fact and the agent looks it up: it searches the web, opens a result beside the conversation, reads it, answers from it and highlights the passage. It does this with the local model, Otari and ChatGPT alike, without asking before each search. Whichever model answers, searches go to the Otari server signed in for web search, if there is one, and otherwise straight from the agent to Keenable's public search service. An Otari used only for chat doesn't count, and a search Otari turns down isn't tried elsewhere. The choice of where Skink's AI runs says where searches go. [skink-agent's README](https://github.com/samuelcole/skink-agent#looking-things-up) says what is sent and when. Opening, reading and pointing don't ask either, and the page is the one you'd see, signed in where you are; what's read goes to the model that's answering. A page that doesn't exist or doesn't load isn't left on show, and one that hasn't answered in 15 seconds is given up on. One that answers with another error stays, since it can be a check only a person can pass. The agent can also use the visible page's own tools, and asks before each of those calls. A link from another app or the command line opens at once, without waiting for the agent; each new link replaces the page before it.
- With no model, the new UI asks where Skink's AI should run only when you start a first item: Otari (its sign-in page opens beside the list), on this computer (a 5.4 GB download, memory included) or ChatGPT (you sign in through your browser). Nothing behind the question moves, and **Not now** takes you back to where you were. The item waits in the list, shows the progress, and starts by itself when that's done. After a no, a failed sign-in or an interrupted download it stays there to start again; a download starts over from the beginning. The model is named inside the box with nothing open, and in the bottom left corner beside a conversation or a page. Pressing the name changes it. The change counts from the moment you choose: what you send during a sign-in or download waits for the new model, and if you cancel or it fails, it isn't sent and your words go back in the box. A message that was already waiting goes to the model that was chosen when you sent it, except that nothing more goes online once you choose the model on this computer. A conversation that ran on another provider asks before it goes to another online one, not before it goes on with the local model, and stays readable and removable after a no.
- With a page open in a wide window, drag either edge to give your tasks or the conversation more room. Drag a side past halfway under its minimum to hide it, or use its corner button to hide or show it. Double-click the edge to go back to automatic sizing. With the keyboard, Tab to the edge, use Left and Right to move it, Home and End for the smallest and largest widths, and Enter to reset it. Skink remembers each side’s share of the window.
- To put a page out of the way, drag the conversation’s edge toward it until the page goes, or press the page icon at the top right. The page stays loaded, with what you typed in it. Press the icon again, click the faint line that’s left, or press a quotation to bring it back. In a narrow window, drag the line above the reply up to the top, and press **Back to page** to return. Each task on your list remembers whether its page is out of the way, until you quit. Skink can still read, click and type on the page you put aside. The same steps still need your permission. When Skink has a passage to show you, the page icon pulses and a button in the conversation names the site. Press it to bring the page back.
- If your Mac reports critically low memory, Skink can put away one background page at a time, starting with the one you haven’t looked at for longest. It leaves at least 30 minutes after you leave a task. It keeps pages in use, including calls, audio, edits it noticed and pages waiting for your answer. When you return, the conversation stays and the address loads again. Skink tries to scroll back to your place, but the site may have changed, need a connection or ask you to sign in again. A draft the site kept without an edit Skink could detect can be lost.

- When Skink highlights an exact quotation, the page’s words and site appear under the answer. Click the quotation to return to the passage, even after a restart. If the page is closed, Skink reopens it when it has a saved address. A page with a query string has no saved address for the quotation. If the page won’t open, or the words are missing or appear more than once, the line under the quotation says so. A highlight can still appear without a quotation if the AI changed the capitalization, punctuation or spacing.
- Choosing Otari or ChatGPT on the new UI's own screen is the yes to use it. A saved choice without that yes, such as one from the old UI, or a changed sign-in, starts no agent and sends nothing: the window says so and offers the choice. Gecko keeps the yes until the provider, server or account changes. A conversation that would go to another online provider asks first, right above the reply: **Share** or **Not now**. Writing something else, stopping, choosing another AI, completing the task or closing Skink is no yes, and your words go back in the box. With `skink.tasks.several` on (the default), the question ends once another AI is chosen, not when you start choosing. Messages already sent finish on the AI they were sent to. No question here is a system dialog. See [the host's own notes](src/browser/actors/SkinkUIActions.md) for how.
- **What Skink remembers** in Settings shows a count. Choose **Show** to read or search the list, newest first. **Show more** gets the next fifty. **Forget** marks one memory so it won't be brought up again.
- With experimental browsing memory on (`skink.ui.siteLearning`, `skink.ui.siteEpisodes` and `skink.ui.browsingMemory`, off by default), staying on a public HTTPS page you opened or used for 30 seconds in front can add a visit even without a search. One row per site keeps the first time on each of the last 30 days you visited. Staying on the front page can add its title to that row, so Skink can tell what the site is about. After a second day, the AI you use can see a relevant visit to help choose where to look. Clearing all history erases browsing memories. Removing just some history for a site leaves them until none of its history remains. Private windows don't add visits. With several tasks on, only the page you're using in front counts. A visit belongs to the task that had the page when you used it. Other tasks can use the visit when they first check memory for a question, even if you asked it before the visit. Skink doesn't send new visits to a task after that check.
- The new UI's settings page (**Skink → Settings…** on a Mac) says where Skink's AI runs and changes it, signs you out of Otari and ChatGPT, and makes Skink the default browser. Signing out ends the sign-in at Otari or OpenAI and then forgets it here. If Otari doesn't answer, you stay signed in and the page says so. ChatGPT is always signed out here, and the page says so if OpenAI didn't confirm it. Signing out of the AI in use stops the agent, and Skink asks where its AI should run, after you close the page if it has something to tell you first. Your tasks and memories stay. The page waits while a sign-in or a download is under way. **Use Skink** asks the system, which may ask you to confirm.
- Three rules about pages hold in both UIs, because the agent enforces them (skink-agent's README, “Rules about pages”): recalled memories don't go to web pages, a page that checks for a person is left for you to pass, and what Skink saves about a site leaves out your personal details. The new UI saves nothing about sites unless `skink.ui.siteGuides` is on, and then only where a site's search is.
- In the new UI, Skink opens an address on this computer or the local network (`localhost`, `192.168.1.1`, `nas.local`, or a name that leads there) only if you wrote that address in the task, or the page on show is already that site. Any other is refused before anything is sent, also when a public page that Skink opened, or was led to, tries to go there by itself, and Skink says so. What you open, click or reload yourself isn't held to this, so a public site you opened can still go there by itself, as in any browser. After you press something on a page, that page can go to a local address for five seconds. Behind a proxy, only number addresses and `localhost` are recognized. `LocalAddresses` in `SkinkAgent.sys.mjs` decides, and the agent says which addresses you wrote (`_meta.skink.typed`).
- The new UI keeps no state of its own; the agent holds tasks, approvals and preferences, so another window or device that connects sees the same thing. `ui/src/agent/` is its thin client:
  - `connection.ts` speaks ACP over a line transport and rejects pending requests when the transport closes.
  - `task.ts` is a pure reducer from the agent's updates (live, or replayed by `session/load`) and its `_skink/task` status to a `TaskView`: turns, tool calls with their permission outcome, and whether it's waiting.
  - `store.ts` gives React a snapshot of one session. It attaches as soon as it's created, so a replay that lands before React subscribes isn't lost.
  - Preferences are read and replaced through `skink/preferences`, by revision. Nothing goes to web storage.
  - The page an item is on is saved with the item, through `skink/items`, by `SkinkUIHost.sys.mjs` itself. After a restart or a crash the page loads again when you open the item, and not before. A page you closed stays closed. A page Skink tried that isn't there never replaces the one before. The address is kept whole, query included, except for a user name or password.
  - Site permissions are read and saved through `skink/permissions`, also by revision, in a separate settings process, so neither the model nor a page can save one. Both UIs share them. Nothing in the new UI sets them yet.
  - `npm test` in `ui/` checks the reducer against recorded agent transcripts (`ui/src/agent/fixtures/`), and `npm run test:live` (with `SKINK_AGENT` and `SKINK_TEST_MODEL`) checks a live turn and its replay against a real agent.
  - The old UI doesn't use this layer yet; it still talks to the agent through goose's own session code.
- `scripts/build-renderer.sh` uses the pinned checkout's Node and pnpm tools, lockfile, ACP client and message catalogs. The Vite plugin in `scripts/renderer` applies Gecko adaptations to temporary copies. Firefox packages the bundle in `omni.ja`. `scripts/services/build.mjs` builds the services and page observation with `ui/`'s locked dependencies. The old window's linked-site apps still need one HTML template from goose. After building, `node scripts/check-module-moves.mjs` checks that shared services build without goose, the old renderer still prefers Skink's files, and each path in `ui/moved-from-goose.txt` is still in use.
- Only the chat browser in the Skink window can use the parent actor. It validates the requesting document, settings, links and allowed ACP operations. The renderer runs without chrome privileges. The parent launches skink-agent, checks its readiness line, then exchanges ACP over private standard streams. Disconnect closes stdin and ends the model worker.
- React positions the web pane and manages its tools and approvals. Gecko loads the site in a separate remote browser. A chat can open and read HTTP(S) pages, highlight text or controls, act on a snapshot under the site’s approval rules and close its pane. The native agent can request Tale’s publisher search with approval. Stop cancels the running call in the document that offered the tool.
- The pages extension uses a per-chat loopback binding. Gecko supplies its credentials to the agent, keeps them out of React and revokes them when the chat or connection closes.
- The build bundles the portable parts of the pinned Otari, search and memory services into a Gecko parent module. The app uses Gecko for OAuth loopback callbacks, encrypted profile storage and subprocesses. Node is only a build dependency.
- In the old window, use **Settings → App → Web search** to sign in to Otari or disconnect. This does not switch chat providers. An Otari saved for search keeps web searches on Otari even if the key is unavailable. Without a search sign-in, search uses Keenable.
- Pages may advertise a same-origin MCP server with a link. Skink waits for a site grant and checks each call against the chat’s approval settings. Navigation ends access to the old document.
- A linked site's tool can name an MCP App in its own tool list (`_meta.ui.resourceUri`, a `ui://` resource). After the agent calls that tool, the chat shows the app in a sandbox ported from goose: a loopback proxy page and, for each site, its own loopback origin for that site's apps, with no cookies, a content policy built from the domains the app declares (by DNS name only: never `localhost` or an IP address), no reach to other loopback services or the local network, even through a name that resolves there (Firefox's local-network access check, with each guest origin marked public and its `loopback-network` and `local-network` permissions denied; this check doesn't apply when Firefox sends the request through a proxy, and Firefox lets local-network requests through while a captive portal is locked), and no camera, microphone, location or clipboard access. The app can call only that site's tools, under the same approvals, and each call gets a receipt. Its messages become an unsent draft, at most 8000 characters and two every five seconds. It can't change what the model sees. It closes when the pane leaves the site or access is revoked, and returns when the site is open again with access. Nothing in a tool's result can open an app. The model reads only a site's text, including embedded text resources, never an app's `ui://` resource.
- In the new UI, a failed start says which thing is wrong. If the agent itself won't start, whichever model is chosen, there's **Try again**, which starts it without quitting and keeps what you typed; only a second failure suggests downloading Skink again. If the saved sign-in is missing or refused, there's **Sign in again**, which opens the choice at that provider. For a custom Otari server, Skink fills in the saved address, including `/v1` or `/api/v1`. Check it before pressing **Connect**. If another copy of Skink is open, it says to quit that one, with **Try again**.
- In the new UI, memory is always on, and there's one for every model: what you tell the model on this computer, Otari can use, and the other way round. The model that answers a message also decides what in it to remember, so an online one is sent that message once more. It also looks for passwords, codes, and card and ID numbers in the message, and those aren't saved. It can miss one. Until a model has looked, nothing you typed is saved, except a request to forget something. What you forgot or corrected doesn't come back when an older message is looked at later: from such a message only a request to forget counts, and it leaves what you said since. When memory couldn't save a message, or gave up on it, a line under your tasks says so until you close the window, without saying which message. Nothing says so about a fact that was saved too late to count, or about a message over 4,000 characters, which is never saved. What's still waiting when Skink closes is lost too, a request to forget included, and nothing on the screen says so. A memory that no model has checked this way, such as any from before, isn't given to an online model, and neither is what's left of a message that had a password. There's no question and no switch. The memory service downloads in the background once you've chosen a model, after the model's own download if you chose the local one (about 360 MB, and it needs 2 GB free), and again after an update that changes it. Tasks work meanwhile, but nothing is remembered. A line under your tasks says when memory is downloading or starting, offers **Try again** if it fails and goes away when it's ready. Memory starts with Skink, which took 10 to 21 seconds on a busy Mac; what you send meanwhile is answered without it, after 2 seconds at most, and remembered once it has started. The on/off setting is one file that both UIs share, so opening the new UI also turns memory on in the old one. Only words typed in that window are looked up and saved: a new item, an edit to that item, or a reply. An item from before the window opened isn't, even if you edit it, though a reply in its conversation is.
- The pinned standalone agent supports web search, pane close, approved linked server tools and saved site tools. Recalled text is supplied for one turn. Memory service requests use the model that answered the message, without chat history or tools.

## Live site tools

Live tools are experimental and off by default. They require both `browser.smartwindow.pageActions.enabled` and `browser.smartwindow.liveSiteTools.enabled`. Enable both before opening React chat. With a site visible beside the chat, ask Skink to save, list or run a tool for its exact origin. Guiding mode blocks runs. The ACP publisher interface remains separate.

A tool runs a synchronous function against the current website window. It can call site functions, change account data and send requests with your signed-in access. Approve only code you trust. Approval applies to the exact origin and code until you remove or replace the tool. Old snapshot approvals do not transfer. Right-click the page and choose **Review tool** to inspect or remove a grant. Private and container tabs are excluded.

The browser counts synchronous JavaScript steps and checks elapsed time in the page and its existing same-origin frames. This cannot stop native operations or later work started by the website. The browser stops waiting after two seconds. Check the site before retrying an interrupted action. The size limits apply to source, JSON input and returned JSON, with no per-tool memory quota.

## Limits

- In the old UI, memory starts off; in the new one it's always on. Signed releases include a digest for a separately signed and notarized Skink-Memory.zip (on Linux and Windows, an unsigned Skink-Memory-<system>-x86_64.tar.gz, whose digest comes from the equally unsigned package, so both are only as trustworthy as the release page they're downloaded from). Skink downloads that release’s archive when memory is first on, checks its SHA-256 before unpacking and uses the included embedding model offline. Unsigned development builds have no published download. Earlier downloaded runtimes stay in the profile after an upgrade.
- Dictation sends recordings to OpenAI, Groq or ElevenLabs. The separate Voice commands control supports local dictation in opt-in builds. Live voice uses the OpenAI dictation key for a separate conversation. Chat history, transcripts and agent tools are unavailable in that conversation. The tests use fake audio, a local WebRTC peer and a failed offer followed by a retry.
- The app updates itself on a Mac and on Windows. On Linux, a new build is a new `.deb`.
- Protected video (Widevine DRM) doesn't play: that needs a license from Google.
- Passkeys work with security keys and phones (QR code), but not iCloud Keychain or Touch ID. Those need an entitlement that Apple grants per app.
- Firefox's own menus can still open a normal Firefox window.
- Builds for Apple silicon Macs, x86-64 Linux and x86-64 Windows 11. The Linux build was tested on Ubuntu 24.04 emulated on an Apple silicon Mac, not on a native PC; there the local model is too slow to answer within the agent's two-minute limit, so local chat on Linux is untested. The Windows build was tested on GitHub's hosted x86-64 Windows Server runners, not on a Windows 11 PC. On their two cores the local model reads about 15 tokens a second, so a longer question or one that recalls a memory can pass that two-minute limit; there, installing memory and saving to it are tested, and answering from it isn't.

### Dictation in the new window (hidden)

Dictation isn't finished, so nobody sees it: an ordinary build has no microphone button, no microphone choice in Settings and no speech files. It needs both of these, on a Mac:

- a build made with `SKINK_VOICE=1`, which adds the English Parakeet model and its runtime
- `skink.voice.enabled` set to `true` in the profile before Skink starts

Speech is then recognized on the Mac, and nothing is recorded. The words go into the writing box, and to the task's AI only when they're sent.

Before building with `SKINK_VOICE=1`, place the two archives named in [`scripts/voice/pins.json`](scripts/voice/pins.json) under `~/Code/skink-gecko-builds/voice-assets/` (or set `SKINK_VOICE_CACHE`): Parakeet in `model/`, and the sherpa-onnx 1.13.8 macOS universal2 shared no-TTS archive in `runtime-1.13.8/`. Keep their upstream filenames and don't unpack them. The build checks both, downloads nothing, and stops if either is missing or wrong. Run `scripts/check.sh` on that app with `SKINK_VOICE=1` too; without it, the check fails if it finds speech files. Such a build can't be signed for release yet.

### Local voice commands in the old window on macOS

Voice commands are off by default in the old window. To test them, build with `SKINK_VOICE=1`, set `skink.voice.legacy` to `true` in a test profile before opening the old window, then use a local GGUF chat. The packaged checks below set the preference for their test profiles.

Start listening to submit completed utterances in order to an idle chat with an empty composer. If the microphone sends only silence at startup, check the selected input device and wait for “Listening on this Mac”. Recognition runs locally after a pause. No audio is written. Chat text and learned shortcuts persist in plaintext. Stop listening to discard the pending queue. A changed document or chat can require repeating the request.

Shortcuts start empty. A single control can run directly after three successful trials that agree with local Ollama nemotron-bolt:latest. Inspect, correct or forget them under Shortcuts. Learning and review run in the background. A cold or unavailable teacher can delay learning without blocking chat. Reviews cannot run a browser tool. The current chat’s Guide setting blocks controls, including shortcuts. Taking over during a click highlight cancels that click. With the agent disconnected, a learned control can still run. Pending receipts for an existing chat are stored in voice-history.json in the profile until that chat reloads or is deleted. A corrupt queue stays on disk for recovery and disables offline recording while normal chat remains available. If speech runs over the command limit, pause and repeat a shorter command. The listener discards the long clip and stays on.

Voice and typed chat use the same browser approval card. Always remembers site access. For routine actions, save an approval for a single tool or choose Just do it as the site default and limit. It applies to future chats. Existing limits alone do not enable automatic actions. Tools with missing safety hints or destructive actions still ask. Remove a saved tool approval or revoke the site to clear its page approvals. Just do it still applies until you change it. The browser checks the live page before acting.

Persistent decisions live under the selected agent store in permissions/grants.json. Older browser-only approvals must be granted again. If another client changes grants, reopen Skink to refresh them. Temporary decisions and offline shortcuts stay local.

Three experimental preferences default to off. Set them before starting Voice commands in a test profile. `skink.voice.quick` skips a second model pass after a verified single control. `skink.voice.adaptive` shortens the pause for short learned phrases. `skink.voice.preview` runs an early local decode and starts planning during silence. No tools run on a draft. A transcript, document, or context change discards it. Test pauses within longer commands before relying on early endpointing.

For packaged queue and cancellation checks, set SKINK_VOICE_WAV to an absolute path to a short spoken WAV and run scripts/test_native.py with Native.test_overlap, Native.test_quiet_start and Native.test_stop_queue. Native.test_voice_preview checks draft reuse and invalidation. Native.test_browser_approvals and Native.test_voice_click_approval cover site settings, click selection and takeover. Native.test_voice_controls checks zoom learning, site restrictions, process exit and history recovery with the installed Ollama teacher. Native.test_named_engine checks the requested search destination without contacting a search engine. Native.test_history checks that local recall makes no browser calls.

### Meeting notes on macOS

In a build made with `SKINK_VOICE=1`, with `skink.voice.legacy` set to `true` in a test profile and a local GGUF selected, the old Mac window shows Meeting beside Voice commands. Choose microphone, Mac audio, or both. Mac audio can include notifications and unrelated apps. Use headphones to avoid recording the same speaker twice. Make sure everyone knows you’re recording. Choose Start recording for each meeting. Wait for Recording before speaking. Stop recording releases the sources and finishes the transcript. If the model is busy, retry the summary once chat is idle.

Parakeet transcribes short chunks separately for each source. The local model summarizes the text without browser tools. Check the notes against the transcript, especially around overlapping speech and chunk boundaries. Skink keeps the meeting in the window only. Clear meeting, starting again, switching providers or closing the window discards it. No Electron settings are imported.

Run Native.test_meeting in scripts/test_native.py with a local GGUF and Parakeet. The test substitutes synthetic speech for both devices in a temporary app. It does not exercise installed macOS permission prompts.

## License

Skink's files are under the [Mozilla Public License 2.0](LICENSE), like the Firefox source they patch.
