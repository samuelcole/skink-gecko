# The Skink UI wire

`SkinkUIChild`/`SkinkUIParent` (this directory) answer the Skink UI
document's `SkinkRequest` events (detail JSON `{id, action, args}`,
dispatched on `document`) with a `SkinkResponse` event (detail JSON,
dispatched on `window`): `{id, result}` or `{id, error}` for a request,
`{pane, args}` for a pushed event, or `{channel, type, text}` for an agent
socket. `ui/src/wire/client.ts` is the one typed implementation of this
wire; `scripts/renderer/bridge.js` is a thin layer over it that preserves
`window.electron`'s existing shape for goose's renderer.

This document and the client must each name every action
`SkinkUIParent.sys.mjs` handles and every event it pushes.
`scripts/check-ui-actions.mjs` extracts both from the source and fails if
either this document or the client is missing one, or names one the
source doesn't handle. That is exact for every action besides the
`memory.` and `otari.` ones below: those two route by prefix
(`action.startsWith("memory.")`/`"otari."`) to a handler this file can't
see directly, most of whose individual names never appear as a literal
`case` label in `SkinkUIParent.sys.mjs` itself (unlike `pane.`, `pages.`
and `relay.`, where every name does, so the exact check already covers
them). For those two, the check instead confirms each one named here or
in the client is real — checked against `scripts/services/memory.js` and
`otari.js`'s own `action === "…"` checks, and, when this worktree has run
`scripts/fetch-goose.sh`, against where goose actually registers the
rest (`memoryHost.ts`'s `ipcMain.handle("skink-memory:…")`,
`otariMain.ts`'s `OTARI_IPC`) — not that this document or the client
names every handler goose happens to have; goose's memory host, in
particular, has channels (`retain-conversation`) this wire has never
used. `memory.modelResult` is a known exception to "real": see the note
below the pushed-events table.

### The new UI's in-process host (behind `skink.ui.next`)

`SkinkUIHost.sys.mjs`'s `connect(window)` is a second way to reach this
wire, in-process, for the new UI's shell
(`src/browser/base/content/skink/next/shell.xhtml`). The shell is a
system-principal chrome document and imports the host with
`ChromeUtils.importESModule`. `ui/src/wire/inProcessTransport.ts` gives the
same typed client the same request and response shapes as the DOM transport.

`connect` refuses unless `skink.ui.next` is on and the window it's given is
a top-level chrome window showing the shell document with the system
principal. That keeps out other documents and the shell loaded in a frame.
It checks its argument, so it guards against mistakes, not against other
chrome code; content can't import the module.

It serves `config`, `open`, `send`, `close`, `selectChatModel`, `nextLink`, `link`,
`pane.place`, `pane.close`, `pane.point`, `chooseProvider`, `cancelModel`, `chatModel`,
`otari.chatServers`, `permissions.load` and `permissions.save`; every other action
still rejects with `"<action>" is not available in the new UI yet`.
Here `pane.point` is a click on a passage under an answer, and its `target` is
`{text, url?, site?}`. The agent supplies `_meta.skink.passage` for an exact
match to the words it asked to mark. It drops fragments and omits the entire
URL when there's a query. A pop-up in front prevents the click from navigating
the page behind it. If the task's page is the passage's (the same address
without "?" and "#", or the same site when it has no `url`), the words are marked
there. Otherwise `url` is opened in the task's own pane first. It answers
`"notFound"` if the words aren't all there, `"many"` if they're there more than
once, and `"cantOpen"` if there's no `url` to open, the page doesn't open or it
leads to another site. Then nothing new is marked, and the last mark stays.
A later quotation click in the task, or leaving the task, ends one
that's still loading with `"stale"`. The person asked for it, so it needs no
agent and no question, and the page is theirs afterwards, as after any click in it.
`permissions.load`/`permissions.save` reach the same agent-side policy store
as `SkinkUIParent`'s own cases below, through `permissionRequest`'s
short-lived `--setup` process — never through this host's own, much smaller
agent socket (`open`/`send`/`close`), which only ever talks to the live chat
agent.
`scripts/check-ui-actions.mjs` checks that each action the host serves (by
an `action === "x"` literal, the only form it allows) is one `SkinkUIParent`
handles, apart from these, which are for the new UI's settings page and which
the old UI doesn't have:

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `settings.accounts` | — | `{provider, id, name, inUse, search}[]` | Every Otari server and ChatGPT account signed in to. An Otari `id` is the saved address in full, which signing out needs: its origin alone misses a sign-in from before Otari's API moved. |
| `settings.signOut` | `provider`, `id` | `{outcome, lost}` | `outcome` is `"revoked"`, `"unrevoked"` (signed out here, but the key may still work), `"gone"` (signed out already, as in another window), `"failed"` or `"locked"` (both: still signed in). When Skink's AI ran with it, `lost` is true, the saved choice is cleared and the agent is closed (with several tasks it goes on: see "Leaving an account"). Memory, tasks and guides aren't touched. Refused while a choice of AI is under way, and a choice made meanwhile waits for it. |
| `settings.sites` | `after` (last origin, or `null`) | `{sites, more} \| null` | Sites with saved notes, even if learning is off. Each row has only the HTTPS origin and whether a search is known. `null` while the agent is starting. |
| `settings.removeSite` | `origin` | nothing | Remove the agent’s saved notes for that exact origin. Already absent counts as success. Neither action is available to a page or model. |
| `settings.forgetMemory` | `id` of the selected memory, optional `reason` (up to 300 characters) with the displayed AI’s `revision` | `{forgotten, reason_kept?}` | Only the person's window calls `memory_forget`. The host supplies the selected route. A changed or unavailable AI means mark only, with no reason or route sent. Only `forgotten: true` confirms the mark. Only `reason_kept: true` confirms a note. A lost reply is uncertain; never retry automatically. |
| `settings.memories` | `query`, `after` (an `id`, or `null` for the start) | `{memories, total, more, reasonAI?} \| null` | The host adds only the current provider name and choice revision for the reason box. What Skink remembers, newest first, as skink-memory's `memory_list` gives it. `null` while starting, rejected if unreadable. Only the person's window asks; this isn't an AI tool. |
| `settings.isDefaultBrowser` | — | `boolean` | |
| `settings.makeDefaultBrowser` | — | — | The system may ask the person first, so read it again when the window gets the focus back. |

`config` is computed by `computeSkinkConfig()`, the function
`SkinkUIParent`'s `"config"` case below also calls. The shell has no memory
settings, so it reports `localMemory: false`.

`open`/`send`/`close` run the host's own, much smaller agent socket: one
skink-agent process per shell window, started (and read) with
`SkinkUIParent`'s own `startAgent`/`readAgent`, with `browserApprovals`
off, so the agent itself asks before every site-tool call. Every model gets
the one memory service, and the host turns memory on before the agent starts. The bundle says
which prompts were typed in this window (`typed` on `session/prompt`, passed on
as `_meta.skinkTyped`), and only those are looked up and saved. Try again adds
`retry` (passed on as `_meta.skinkRetry`), so the agent can check its own
record before opening a page again. On retries only, the host adds
`_meta.skinkHasPage`: whether this task has a page, even a hidden one, not
its address or contents. Neither flag grants sharing or page permission.

Only when the agent confirms a retry of an unanswered attempt with no action
can it mark the echoed `user_message_chunk` with `_meta.skink.retry: true`,
live and on replay. The conversation replaces the previous attempt, including
any replayed failure note. Without the mark, even identical words are separate.

With `skink.tasks.several` on (the default), the window asks for
`_meta.skink.severalTasks` at `initialize`. The list runs a line per task only when the agent confirms it.
A reply closing a question sets `_meta.skinkReply` so it goes ahead of waiting
turns. The agent marks a page step the person said yes to with
`_meta.skink.finishAfterSwitch`. Only that step can finish after switching tasks,
on the same document and target. This does not set `approved`: a step needing a
question of its own still needs one. A popup covering the page stops the step.
Putting the task's own front page aside permits work there after the drag ends.
That choice neither grants permission nor makes a site's own tools available.

An `agent_message_chunk` can mark its fallback text with
`_meta.skink.needsEyes.reason` (`bot_check` or `sign_in`). This is a cue, not a
request or a yes. The window must match the source document in this turn.
Without a match, including on replay, the words stay. A successful point can
also ask the person to look, without a message from the agent.
A message that had to wait for an online AI is checked again as it's about to go:
the agent asks `_skink/may_send`, and the host answers it itself, from the sign-in,
and whether that AI may store what it's sent. The yes it was sent with still
counts after another AI is chosen. If the answer is no, the message ends as
`"not_sent"`. A question about a step on a page also stays while Skink's own
sign-in page covers that page.

For queued, running and waiting turns the host adds `task.provider` to
`_skink/task` from the turn's own route (`Local`, `ChatGPT` or `Otari`).
The window compares it with the AI for new messages. A change in that choice
never changes the name on a turn already under way.

While `skink.ui.siteLearning` is on, the host also says on every prompt whether
its window is private (`_meta.privateBrowsing`). The bundle can't set it, and
anything but `false` keeps the agent from using or learning a site's guide.
The result of opening, reading or outlining an `https` page then also carries the
words in that page's own menus, at most 8,000 characters
(`_meta.skink.navigation`, beside the result and never in its text). Menus in
the page's header are left out, and all of them in a private window. The agent
only compares them with the words in an address.
With `skink.ui.siteAuthoring` on as well, `tools/list` says `_meta.skink.savedTools: true`
in a non-private window that can run saved tools, when the task has no web page
or has an HTTPS page. With an HTTP page, Skink does not offer saved tools: the
agent gets the page's host without the scheme. From an empty pane it can offer
its index and open the chosen tool's site through normal navigation. The tool
still runs only beside an HTTPS document at its exact
origin. Each comes with its code, in `_meta.skink.savedTool` on
`session/request_permission` and again on `tools/call`. The host passes the
question on as `_meta.skink.saved` (`{site, does, code}`) and runs a tool only
if the last yes was for the same tool and input on the same document. One that
is `readsOnly` and not `destructive` needs no yes: `runTool` gets `reads`, and
runs it beside the page with only what `giveReading()` allows. The page
actor's `runTool` does the running and needs no AI turn. A failure that was the
tool's own is marked `structuredContent.skink: "saved_tool_failed"`.
With `skink.tasks.several` on, each task reads guides and learns steps from
its own pages. The agent can ask for a note only after a task that ran alone,
while no other task needs the AI. The host offers saved tools only to a task
running alone. Starting another task invalidates both the offer and any yes,
even if that task has finished by the time the page asks for the code.

With browsing memory on as well, one listener follows the foreground page.
`skink/site-episode` starts a visit for that document and task. A switch or
transfer ends the episode; replies and input for the old one are ignored.
Only `observe` sends visits to memory. The host doesn't send `learn` for
hand input with several tasks on.

`handBack` on
`session/prompt` (passed on as `_meta.skinkHandBack`) says the person handed the
page back by pressing a button, so that the agent goes on with what it left.
`look` (passed on as `_meta.skinkLook`) is the same button with nothing left to go
on with: the host reads the page itself and sends its text in place of the
prompt's, for the model alone, and the agent only says something about it. What's
selected on the page goes along as the text's last part, marked with
`_meta.skinkSelection`, and the answer is about that. Who
has the page on show is `skinkPaneHost.holder()`, `{who: "skink" | "you", since}`
or null, and a `skink-holder` event whenever that changes. As it ends an answer
the agent asks the page server `skink/page_used`: whether the person has used
the page since their message. If so, the page can be handed back. The host answers
the agent's `_skink/recalled` itself. `memory.getState(again?)` answers
with `{enabled, asking?, install, memorySaveFailed?}`, and downloads this release's service once a model
is chosen (after the local model's own download) if the service isn't there; the shell asks every second during a download.
`again` re-checks a service that has failed, instead of waiting for the next message to try it;
`asking` is true while that re-check, or the original start, is still under way.
`install.state` is `installing`, `checking` (the agent is starting the
service; messages go ahead meanwhile), `installed`, `failed` (with `reason: "room"` when
the disk is too full, `"unreadable"` when the memories are there but can't be read, or `"start"` for any other failure to run), or `waiting` for an agent that started without memory,
which the shell replaces once no task is running.
The agent's notification `_skink/memory` with `memorySaveFailed: true` says that
a message was lost to memory. It holds no words, task or account. The flag stays
set until the window closes, also if the list wasn't open yet.
`memory.retryInstall` tries again. `backgroundLoad` is on for a local model only
(an online one sends no model state at all, which already reads as ready), so
`startAgent` sets `SKINK_BACKGROUND_LOAD=1`: the agent answers `initialize`
at once instead of waiting for the local model to load, and reports the
model's own state (`_meta.skink.model` on `initialize`'s result, then at
most one `_skink/model` push when the background load ends) rather than
delaying its ready line or refusing to start over it. The old UI's own
`startAgent` call never sets this option, so its startup and memory notice
are unchanged. `skink.agent.model` names the local model (an absolute path
passed exactly as given, existing or not — empty or relative falls back to
the same default download location `installModel()` uses, same as
"chooseProvider"'s own default) or a saved online provider (`--gateway` for
Otari, `--chatgpt`); for the local model there is no check here that its
file exists at all — a missing or oversized one is the agent's own
background load to report, through the model state above and, if something
is run before it's loaded, a `session/prompt` that fails in-band with
`error.data.reason` `"memory"`, `"model_missing"` or `"turn_failed"` (an online
AI's service that says no gives `"model_refused"`, `"key_refused"` when it's
the key it doesn't take, or `"limit_reached"` when the plan itself won't take
more requests right now). On those refusals the host adds the turn's
`error.data.provider`, since the default can change before the reply.
For an Otari `key_refused`, the host also gives the window
`error.data.otariOrigin` from that turn’s route, not from the error message.
Despite its name, this includes the origin and any recognized API path
(`/v1` or `/api/v1`), without credentials, query or fragment. An unreadable
or unsupported address gives `null` to leave the sign-in field blank.
Only on an Otari turn, the host translates `"model_refused"` with
`error.data.refusal` `"otari_credit"` to reason `"otari_credit"`. Older hosts
ignore the extra field and still offer another AI.
`"context_too_long"` means even the newest turn would not fit. The window
asks the person to ask for less. The ChatGPT bridge signals an explicit
`context_length_exceeded` with that fixed code and status 400 in its error
frame, not OpenAI's message. The agent can retry with fewer earlier turns
before it shows an error; the saved conversation stays complete.
The host rewrites a `"memory"` or `"model_missing"` failure's `error.message`
into plain language the same way, and in the same place, as the forwarding
note below already did for `"memory"` alone. An online model starts, and a
conversation moves to one, only after a yes (see "Online models" below); `open`
refuses before anything is spawned if that provider isn't signed in, and
there is no setup or sign-in flow here either way. From the bundle, only
`initialize`, `session/new`, `session/load`, `session/prompt`,
`session/cancel`, `skink/items` (the to-do list), `skink/suggestions`,
`skink/drafts` (words typed and not sent) and `skink/preferences` (the two
sides of a page) reach the agent, each rebuilt from only the fields that
method needs rather than whatever else the bundle sent. For preferences,
the host returns just the revision and `layout.tasks` and `layout.conversation`.
Each side has a `hidden` boolean and a `width` (a fraction between zero and
one, or null for automatic). On a write the host merges those choices into
the matching revision it read. Other clients’ settings never go to the window.
A stale write requires a fresh read. This is not a page or model tool. `skink/items` stays out of `SkinkUIParent`'s own
`METHODS`: the old UI's renderer has no use for the list. For `session/new`
and `session/load`, `cwd` must be the configured working directory. Any
other method is refused with a `-32601` JSON-RPC error on the `message`
channel, never forwarded. A reply the bundle sends back is forwarded only if
its `id` matches a request skink-agent itself sent and that is still open,
and only once. `mcpServers` is always the host's own one-entry array,
pointing at this window's pages registry (below); the bearer token in it is
scrubbed from everything the host forwards back, by its exact value and by
the shape the agent is known to echo it in. `open` and `close`, and the
window's own `unload`, stop skink-agent (stdin closed, then killed after a
short grace period) and never leave a process that finishes starting after
it's no longer wanted, tracked by a token of its own rather than by channel
id (which a later `open` can reuse); they revoke the pages registry but
leave the pane open, so a later session adopts whatever page is already
showing. Only `open`, `close` and `unload` start or stop the agent, and a
removed or replaced Otari sign-in stops one that was using it. A
`session/request_permission` for a page tool gains
`toolCall._meta.skink.page` (`{site, tool}`), the page's real address: the
agent's own name for the tool can't tell `a-b.com` from `a.b.com`. The
answer counts only for that document.

`session/request_permission` for `tasks__search` is the agent asking before an
online model sees completed tasks done with another one. It gains
`toolCall._meta.skink.share` (`{to, known}`): the provider this turn really uses,
and whether all of those tasks are known to be another model's.

**Online models.** Nothing goes to one without a yes. The host checks it; the
window only shows the question, and never as a system dialog. There are two:

- `chooseProvider` needs no question: the person has just chosen that provider
  in Skink's window. It records the yes itself (`saveYes`) once the choice is
  complete, not if it was stopped. If the saved sign-in is for another address
  than the one on the screen (http, say), it fails and names that address.
  The latest yes is kept in `skink.next.onlineYes` with its provider, server
  and account, so any change needs the choice again. Without it `open` pushes
  `signInNeeded` with a third argument, `true`, and fails: no agent starts and
  no request is made. `startAgent` refuses an online provider without the
  grant that the yes gives. A yes in the old UI doesn't count.
- Before sending to an online AI, the host asks the agent privately for
  `_skink/chat_provenance`, naming the previous route's account and, when
  available, the target pair and its retention. It uses only the agent's
  classifications, not raw records. A verified online conversation may follow
  a different default online AI the person chose without asking again, but not
  across a retention boundary. The latter can apply even within one Otari
  account. Unknown history, local first sends, older agents and another sign-in
  still take the ordinary asking path where required. After a send explicitly
  approved in that window is refused by the AI, the host can reuse that yes
  once for an exact retry on the same AI. It holds only a prompt fingerprint
  and route/page bindings in memory, not another transcript record. A new
  message or changed choice cannot use it. Storage warnings and the checks
  before sending still apply. Browser chrome, not bundle callers, adds
  `_meta.skinkAI` to the prompt. It is recorded by the agent at send time, not
  saved as another window preference. Private windows don't add these facts.
  An optional `priorOtariNoTraining: true` alongside `fromZero` affects only
  the wording. If the agent can't verify the serving provider and hosted use
  for earlier requests, or doesn't know this flag, the question doesn't make
  a claim about training.
- When sharing needs an answer, the host pushes
  `shareQuestion` with every open question (`{id, session, provider}`,
  at most one per conversation) and waits. The window shows it
  above the reply and sends `answerShare` (`id`, `true` or `false`). Only
  `true` with the open question's own `id` is a yes. `session/cancel`,
  `chooseProvider` and `settings.signOut` (as soon as they're asked for, even if
  they then fail), `close`, another question and the window closing are all a no. For a reply written instead, the window sends
  the no. The host pushes the list again once it's over. With
  `skink.tasks.several` on, `session/cancel` and another question end only the
  one in their own conversation, `chooseProvider` ends them once the choice is
  complete, and `settings.signOut` ends only those about the account it names.
  After the
  yes, the sign-in is checked again, and so is the provider's own yes if it
  had one when the question came. A choice made after
  that counts from the next message. A message that never reached the agent is
  answered with `error.data.reason` `"not_sent"`, or, if it was stopped, with
  `_meta.skink.notSent`, so that the window gives the words back.
- `selectChatModel` (`session`, `{provider, destination?, model?}`; the old
  UI passes a choice from its own menu instead) asks that question before a
  conversation moves to another provider, and returns `null` after a no. Moving to the local model never asks. Another model from
  the same provider and account doesn't either, as long as there's a record of
  which model had the conversation, or none has had it yet.

The chosen model is kept per conversation in the old UI's own record
(`skink.chatRoute.<session>`), so a conversation moved to the local model in
one UI doesn't go online in the other. `agreed` in it is the new UI's yes; the
old UI writes the record without it. `byDefault` means the conversation wasn't
moved: it went to the model for everything, and goes with that one when it
changes. The record says where the conversation was directed, not whether
anything reached that AI. `session/prompt` reads the record every time and
asks first if it names an online provider without that yes, or if the
sign-in was replaced since. Without a record it asks before going online,
unless no model has had the conversation yet. With ChatGPT as the default, a change of its active
account is noticed at the next prompt, which is refused until Skink is reopened
and asks about the new one. After a no, the prompt gets a JSON-RPC error and
nothing is sent. The bundle can't name a route: the host rebuilds the prompt,
and it alone sends skink-agent's private `_skink/prompt`. One prompt is
prepared or answered at a time; another is refused with an error.

`nextLink` opens the next queued open-with link into this window's one
pane as soon as the load starts, then pushes `incomingLink` as below,
whether or not an agent is running. One link is delivered per call; a link still queued from
launch isn't lost before the first call.

`relay.gate` and `relay.withdraw` are pushed from `scripts/services/relay.js`
(built into `SkinkServices.sys.mjs`, which `SkinkUIParent` loads), through
the same `owner.sendAsyncMessage("Event", …)` call every other pushed event
uses. The drift check reads that file too.

### The new UI's pages registry (in-process, per window)

Behind the same agent socket, `SkinkUIHost` binds one `SkinkPagesServer`
registry per session (`session/new`/`session/load` above), offering only
`webpane_open` (http(s), no credentials, a null triggering principal, into
this window's one pane via `skinkPaneHost.createPane`; a net error or an
HTTP 4xx/5xx response is an error, not a success, and so is a local address
the agent didn't mark `_meta.skink.typed`; with `search`, see below) and the visible pane's own
WebMCP tools (`SkinkAgent.page()`), exposed as `<host_port>_page__<tool>` so
skink-agent's `siteTool()` regex finds them and asks before every call.
Deleting a task revokes its registry when the agent confirms the removal.
With several tasks on, a session's registry otherwise lasts until it is
replaced by a reload or the agent disconnects. With several tasks off,
starting another session retires the previous registry.

Tools are offered only while the pane is the shown one, and republished
whenever it reports, navigates, or is shown or hidden. Every dispatch
re-checks, immediately before running it, that the pane is connected and
shown, that the document is the one the tool was listed from, and that the
tool is still offered. The last question about that name must also have been
for this document and this offer (`version`), and the page's side checks the
offer again. So a navigation, or another tool put behind the same name while
a permission prompt is open, can't use the approval. A change to the page's
other tools doesn't matter. While a web page is on show beside the chat, each
`tools/list` reply also names it, as `_meta.skink.openPage`
(`{host, path, title}`, the site's own words, without the address's sign-in
part, query or fragment). The agent tells the model the person chose: the local
one, or an online one that can search and read pages. The rest are
`baseTools()`: reading the page (`webpane_read`, `webpane_snapshot`), pointing
at words, acting on it (`webpane_targets`, `webpane_act`) and setting a site's
level. Skink can read and act on a page the person put aside, and prepare a
passage to highlight when it comes back. Its own site tools still need it on show.

## Actions

Unless noted, `session` is a chat's session id and must be a non-empty
string up to 256 characters; an action under `pane.`, `pages.` or `relay.`
(other than `relay.active`) is routed to that session's own pane state and
returns `null`/throws if no pane is attached.

#### `webpane_open` with `search`

Only with `skink.ui.siteSearch` on, as it ships. Off, the model isn't offered `search`. Switched during a task, the offer changes at once.
A results page that fails but stays on show comes back as any failed page does, with its address, title and status, so the
agent can leave a bot check to the person.

The site opens first, unless that page is on show already. Then `searchAddress()` in `SkinkPageChild` looks for one
form marked as a search (`type=search`, `role=search` or `searchbox`, `<search>`,
`enterkeyhint=search`), and the address it would lead to opens as any other page
does. Nothing is typed on the page, no form is sent, and the page isn't told. So
it needs no more permission than opening an address does. A `POST` form, a box
with no form, and a page with two searches are left for `webpane_act`.

The mark is the page's claim. A form that asks for more than the words, or leads
to another site, isn't used. Known limit: a site can mark a newsletter or message
box as its search, and Skink can't always tell. The search words then go to that
form on the same site, as an address, and the site could treat them as a sign-up
or a message. Hidden fields go along, to that site only. If the
results fail to open, or lead to another site or a local address, the site's page
comes back and the model is told to go on without `search`.

skink-agent asks first in a chat that recalled a memory, and refuses more than
200 bytes.

### Providers and setup

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `hasOtari` | — | `boolean` | Only while choosing a provider. |
| `chooseProvider` | `provider` (`"local"\|"chatgpt"\|"otari"`), `account?` | provider-defined | `account` is only read for `"chatgpt"`. In the new UI the second argument is Otari's server address, and the choice applies from the next message, with no restart. Closing the last sign-in page in the new UI returns `"cancelled"`, so the shell stops waiting without asking again. A third argument is the shell's own number for the choice. `session/prompt` carries the number that was chosen when the message was sent (`choice`), and goes to that model; one the host doesn't know isn't sent. |
| `resetProvider` | — | — | Clears the saved provider choice and reloads into setup, as **Manage providers…** does. |
| `chatGPTAccounts` | — | `unknown[]` | |
| `cancelChatGPT` | — | — | |
| `signOutChatGPT` | `id` | provider-defined | |
| `modelCached` | — | `boolean` | Nemotron already downloaded and verified. |
| `unsureServer` | `address` | `string \| null` | What to ask about the Otari server at this address, if Skink can't tell what it stores and has yet to ask. `chooseProvider` refuses that server until its fourth argument, `anyway`, says yes, which is remembered. New UI only. |
| `cancelModel` | — | provider-defined | Cancels a running Nemotron download or, in the new UI, a sign-in. |
| `setupError` | — | `string \| {error, signInAgain}` | Last provider-start failure, or `""`. `signInAgain` is the saved Otari address whose key was refused, as in `chooseProvider`'s result. |
| `chatLocalMemory` | `session` | `boolean` | |
| `answerShare` | `id`, `yes` | nothing | The answer to an open `shareQuestion`. Anything but `true`, or another `id`, is no yes. New UI only. |
| `chatModel` | `session`, optional `exact` | `string` or `{provider, model} \| null` | `"<provider> · <name>"`. In the new window the name is the selected stop when available. With `exact: true`, read the exact current online route’s model ID when known, without refreshing or changing the choice. |
| `answerChoices` | `provider`, optional `stop` | `{provider, options, selected?, missing?, detail?}` | New window only. List the current account’s supported stops or choose one for subsequent messages. The host resolves model and effort; this cannot switch accounts or services. ChatGPT’s Deep uses the strongest listed effort at or below high, falling back to the lowest listed effort above high, or omitting effort if none is listed. |
| `chatModels` | `session`, `choice?` | `{current, providers, models, unavailable?}` | Lists reachable providers, then that provider's models. |
| `selectChatModel` | `session`, `choice` | `string \| null` | `null` if the user declined to share. |

### Settings and the app

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `config` | — | `{GOOSE_VERSION, GOOSE_WORKING_DIR, isNemotron, localMemory, liveTools}` | Read once at startup. |
| `get` | `key` | the setting's value, or `undefined` | `key` must be one of the known setting names. |
| `set` | `key`, `value` | the stored value | Type-checked against the setting's declared type. |
| `notice` | `text` (≤500 chars) | — | Shows a system notice. |
| `fullscreen` | — | `boolean` | |
| `focused` | — | `boolean` | |
| `machine` | — | `{platform, arch, totalMemoryBytes, freeDiskBytes}` | |
| `ollama` | — | `string[]` | Model names from a local Ollama, or `[]`. |
| `appProxy` | `site` (≤2048 chars) | `{url, secret}` | The sandbox proxy for a linked site's MCP App frames. |

### Links

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `link` | `url` (http(s), no credentials) | `{ok:true}` | Opens `url` in the system browser. |
| `nextLink` | — | — | Delivers the next queued open-with link as `incomingLink`. |

### Permissions

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `permissions.load` | — | `{revision, access, acting, tools, …} \| null` | |
| `permissions.save` | `field` (`"access"\|"acting"\|"tools"`), `value` | — | Loads and saves run one at a time, in the order they were asked for. A save needs an earlier load; after a failed save, load again first. |

### Panes (the visible webpane a chat is linked to)

All but `relay.active` (see below) take `session` as their first argument.

| Action | Further args | Result | Notes |
| --- | --- | --- | --- |
| `pane.live` | `id` | `{text, isError}` | Runs a pending live-site tool call. |
| `pane.place` | `rect \| null` | — | `rect` is `{left, top, width, height}`. |
| `pane.close` | — | — | |
| `pane.cancelTool` | `id` | — | |
| `pane.open` | `value` = goose's `guestId` (sent, but unread here), `url`, `name?` (`{restoring?}`) | `PageInfo` | `name.restoring` skips re-showing a page whose saved copy now 404s. `guestId` still occupies its wire slot ahead of `url`: drop it (or hardcode it) and `url` lands in the wrong slot. |
| `pane.go` | `value` = goose's `guestId` (sent, but unread here), `url` | `PageInfo` | Records a user navigation (unlike `pane.open`, which can restore one). Same `guestId`-before-`url` ordering as `pane.open`. |
| `pane.navigate` | `direction` (`"back"\|"forward"\|"reload"`) | — | |
| `pane.read` | — | actor-defined | Raw `Skink:Read` query result. |
| `pane.snapshot` | — | `{url, title, outline, truncated}` | |
| `pane.targets` | `refs` (≤50), `batchId` | `(PaneTarget \| null)[]` | One entry per ref; `null` if the snapshot moved on. |
| `pane.prepare` | `origin`, `ref`, `batchId` | `boolean` | Highlights the next queued action's target. |
| `pane.act` | `origin`, `step`, `batchId` | `{ok:true} \| {ok:false, reason}` | `step` must match the prepared action exactly. |
| `pane.navigation` | — | `{url, text}` | |
| `pane.point` | `target` (`{ref} \| {text}`; the new UI's is above), `origin` | `{ok:true} \| {ok:false, reason}` | |
| `pane.callTool` | `binding`, `id`, `name`, `input` | `{text, isError?}` | Requires a current permissions check; `binding` must match the page's current tool binding. |

`PageInfo` is `{url, title, canGoBack, status?, shown?}`.

### Pages (the agent's page tools for the open pane)

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `pages.attach` | `session` | `{url, token}` | Creates the session's pane state on first use. |
| `pages.tools` | `session`, `tools` (≤128) | — | Replaces the offered tool list. |
| `pages.result` | `session`, `id`, `result` (`{text, isError?}`) | — | Answers a pushed `pages.call`. |

### Relay (a linked site's own MCP App, through skink-agent)

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `relay.open` | `session`, `url`, `tools` (must be `null`/absent) | relay-defined | `url` must match the pane's current MCP server offer. The parent refuses the request outright if `tools` is anything but `null`/absent; goose always sends it (`undefined` when it has none), so the wire always carries this third argument even though nothing may use it yet. |
| `relay.close` | `session` | — | |
| `relay.info` | `session`, `name` | relay-defined | |
| `relay.answer` | `session`, `requestId`, `answer` | relay-defined | Answers a pushed `relay.gate`. |
| `relay.active` | `url` | `boolean` | Not session-scoped: true if any chat is linked to `url` right now. |

### Memory

All but `modelResult` take only their own arguments (no implicit session);
each is a no-op or a fixed default when the chat isn't running the local
model. Results beyond the fields below are the memory host's own and are
treated as `unknown`.

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `memory.getState` | `again?` | `{enabled, server, install, asking?, canAdopt?}` (off: `{enabled:false, server:"off", install:null}`; the new UI also gets `follows`, true if memory is still to be downloaded after the local AI). While it downloads, `install` has `percent`, if the server gave the file's size | |
| `memory.getSettings` | — | `{backend, mode}` (off: `{backend:"off", mode:"turn"}`) | |
| `memory.retryInstall` | — | memory host's own | |
| `memory.forget` | `query` (non-empty, ≤900 chars) | a sentence to show the user | Requires memory to be on. Saves the request as a memory; deletes nothing. |
| `memory.adopt` | — | — | Copies an older profile's memory files in. |
| `memory.recallForTurn` | memory host's own | memory host's own (off: `[]`) | |
| `memory.retainUserTurn` | memory host's own | memory host's own (off: no-op) | |
| `memory.retainObserved` | memory host's own | memory host's own (off: no-op) | |
| `memory.retainInferred` | memory host's own | memory host's own (off: no-op) | |
| `memory.containsRecalled` | memory host's own | memory host's own (off: `false`) | |
| `memory.noteTyped` | memory host's own | memory host's own (off: no-op) | |
| `memory.listMaps` | memory host's own | memory host's own (off: `null`) | |
| `memory.putMap` | memory host's own | memory host's own (off: `false`) | |
| `memory.deleteMap` | memory host's own | memory host's own (off: `false`) | |
| `memory.getSiteTool` | memory host's own | memory host's own (off: `null`) | |
| `memory.putSiteTool` | memory host's own | memory host's own (off: `false`) | |
| `memory.deleteSiteTool` | memory host's own | memory host's own (off: `false`) | |
| `memory.modelResult` | `id`, `text \| null` | throws today, `"Memory requires local chat"` while off or `"Invalid memory request"` while on | The reply to a pushed `memory.model` (see below); see the note below the pushed-events table. |

### Otari and search

Every argument passes straight through to the Otari/search service; none is
session-prefixed.

| Action | Notes |
| --- | --- |
| `otari.searchServers`, `otari.connectSearch`, `otari.connectChat`, `otari.chatServers`, `otari.useChatForSearch`, `otari.check`, `otari.connect`, `otari.cancelConnect`, `otari.listModels`, `otari.probeTools`, `otari.saved`, `otari.keyInfo`, `otari.openManage`, `otari.disconnect` | `otari.connectChat` additionally requires that no other provider choice is in progress. |
| `search.web` | `query` → search-service result. |

### The agent socket

| Action | Args | Result | Notes |
| --- | --- | --- | --- |
| `open` | `channel` (a safe integer, unique per socket) | — | Starts (or reuses) skink-agent; pushes `{channel, type:"open", text}` once ready. |
| `send` | `channel`, `text` (one ACP JSON-RPC request, as a JSON string) | — | |
| `close` | `channel` | — | Only if `channel` is the currently open one. |

## Leaving an account

With `skink.tasks.several` on, signing out of an account, or its sign-in being
replaced or refused, ends only what uses it (`endAccount`): its running tasks,
which say why, and the open questions about it. The agent is sent
`_skink/leave` (`{api, account}`, no key), which also drops what that account's
AI hadn't been asked to save yet. Other tasks and the agent go on. A sign-out does
this only once it has worked: one that fails ends no task and drops nothing.
Until then no new request is sent with a ChatGPT account, so a task that needs
one meanwhile fails. If the agent
can't do it, it's closed. If the account was the AI for new messages, those stay
on this computer and the window asks where Skink's AI should run. With the
setting off, the agent is closed as before.

What was typed to an account before Skink was last closed can still wait in the
agent for that account to be used again. So every sign-out of ChatGPT also sends
`_skink/leave` with an empty `api`, with the setting on or off: the account may
not have been used since, and then its address isn't known here. The agent gives
up what waits, and says so as for any message it couldn't save. An older agent
does nothing. An Otari account has a new id each time it's signed in, so what
waits for the old one is never sent.

With several tasks on, the host names the `provider` in the online agent's
startup settings. When `initialize` returns `_meta.skink.stopReason: true`,
it also names the provider on each online route and adds `reason` to
`_skink/leave`: `signed_out`, `key_refused` or `sign_in_changed`. Older agents
reject extra fields on leave. A failed item in `skink/items` can then carry
`stopReason: {provider, reason}`. No account or server address is in that
field. The window restores the sign-in action for the first two reasons and
names the destination of a retry for a changed sign-in.

## Pushed events

Each is `{pane, args}` on `SkinkResponse`, except the agent socket, which
is `{channel, type, text}`.

| Pane | Args | Notes |
| --- | --- | --- |
| `incomingLink` | a bare URL string (not wrapped in an array) | A queued open-with link; request another with `nextLink`. |
| `set-view` | `[view]` | The menu bar's Settings item asks for `"settings"`. The new UI opens its settings page. |
| `modelProgress` | `[text, percent?]` | Nemotron download progress. The percent comes only while it downloads. |
| `signInNeeded` | `[place, server]` | `place` is `"otari"` or `"chatgpt"`; `server` is Otari's origin and supported API prefix (no credentials, query or fragment), an empty string for an unsupported address, or null if unknown. Connect matches an explicit prefix by full API address; a bare server still matches by host. Just before `open` is refused because the saved sign-in is missing or no longer works. A third argument, `true`, says that only the choice of that provider in this UI is missing. New UI only. |
| `shareQuestion` | `[[{id, session, provider}, …]]` | The messages that wait for a yes to share their conversation with `provider`, sent again when one is answered or over; optional `instead` gives a storage warning in its place (`custom` for a custom server). New UI only. |
| `alreadyOpen` | `[]` | Just before `open` is refused because another copy of Skink is using the same list. New UI only. |
| `aiLeft` | `[missing, at]` | With several tasks, the AI for new messages was signed out of. They stay on this computer; `missing` says it has no AI. `at` (`{place, server}`) is where to ask the person to sign in again, or null if Settings asks (new UI only). |
| `modelRenewed` | `[warning, choice?]` | The pick or its storage warning changed. With several tasks a stop selection gives subsequent messages a new `choice` number. Sent and waiting messages keep their old one. `warning` is the notice for the list, or null. It never answers the question at send time (new UI only). |
| `chat.route` | `[session, label]` | A chat's route reverted after a failed first request on a newly selected model. |
| `memorySaveFailed` | `[]` | A message was lost to memory. New UI only. |
| `memory.receipt` | `[messageId, receipts]` | So a typed claim can be checked against what was actually recalled. |
| `pane.event` | `[{sessionId, type, ...fields}]` | The open pane's lifecycle. `type` is one of `document`, `navigated`, `documentGone`, `loaded`, `tools`, `mcpServer`, `closed`, `userActed`, `liveDispatch`; fields vary by `type`. |
| `pages.call` | `[session, id, name, args, binding]` | A page-tool call to run; answer with `pages.result`. |
| `pages.cancel` | `[session, id]` | A running page-tool call must stop. |
| `relay.gate` | `[gate]` (`{sessionId, requestId, ...}`) | The agent needs the user's answer to use a linked site's tool; answer with `relay.answer`. Pushed from `scripts/services/relay.js`. |
| `relay.withdraw` | `[requestId]` | A pending gate is no longer answerable. Pushed from `scripts/services/relay.js`. |

### `memory.model`: a client-side subscription with no current sender

`scripts/renderer/bridge.js`'s `window.electron.memory.onModelRequest`
subscribes to a `memory.model` push (expecting `[id, input]`, answered with
`memory.modelResult`). Nothing in `SkinkUIParent.sys.mjs` or
`scripts/services/` pushes it today — `memoryServices` wires `agent` and
`runtime.onStatus` but nothing calls `owner.sendAsyncMessage` for a model
request. `ui/src/wire/client.ts` deliberately has no typed `onModelRequest`
subscription for it: inventing one would assert a contract this repo's
Gecko side doesn't have, and the drift check would (rightly) fail on an
event the parent doesn't push. `bridge.js` keeps `onModelRequest` working,
unchanged, through the client's untyped escape hatch
(`client.on("memory.model", handler)`) instead. This looks like unfinished
wiring on the goose side (the memory host's on-device model sampling), not
a Gecko bug; flagged here rather than fixed, since adding the push would be
new behavior outside this change.

The other side of that same gap: `memory.modelResult` (the reply
`onModelRequest` would send back) has no handler either, and throws
either of two ways depending on state. While local chat is off,
`SkinkUIParent.sys.mjs`'s own "disabled" fallback switch (~line 1443)
never reaches `scripts/services/memory.js` at all: `memory.modelResult`
isn't one of its `case`s, so the `default` throws `"Memory requires
local chat"`. While it's on, the request does reach `memory.js`, but
goose's `registerMemoryIpc` (`goose/ui/desktop/src/skink/memory/
memoryHost.ts`) registers `ipcMain.handle('skink-memory:<channel>', …)`
for every memory channel `memory.js` forwards to by name
(`action.slice(7)`, kebab-cased), but never for
`'skink-memory:model-result'` — `memory.js:213-215`'s generic lookup
then throws `"Invalid memory request"` for it. Also pre-existing and on
the goose side; not fixed here.

### The agent socket

| `type` | `text` | Notes |
| --- | --- | --- |
| `open` | `{slug, name} \| false \| undefined` | `false`/`undefined` unless connected through ChatGPT. |
| `message` | one raw ACP JSON-RPC line (a JSON string) | Forwarded as-is; the client does not parse it. |
| `close` | — | The agent process exited. |
| `error` | — | The agent could not be reached. |
