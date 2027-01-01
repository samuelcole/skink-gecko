# What Skink is, and how to decide

The maintainer's standing decisions about the product, for anyone choosing words, scope or behavior. [`DESIGN.md`](../DESIGN.md) says how it looks, and the [README](../README.md) says what it does today. The app doesn't follow all of this yet. Where they differ, build toward this file.

These save you from asking the same question twice. They don't replace asking: a change to what pages can reach, to memory or to permissions is still [the maintainer's](agent-workflow.md#what-the-maintainer-decides).

## Design principles

1. **Skink is not a human.** People can speak naturally to Skink. Skink never pretends to be a person or to have thoughts, feelings or tastes of its own.
2. **The value is in what humans have made.** The humanity is in the source material. Keep the original work and the people who made it visible.
3. **Skink’s job is to bring you to the source.** Show, don’t tell. Take people straight to the passage, recording, page or tool they came for. Avoid substituting Skink’s own commentary for the original. When someone asks for an explanation, keep the source alongside it.

The order matters. The first two principles explain why the third defines Skink’s job. Using fewer words in the interface is one consequence of that idea.

A website’s interface is itself human-made source material. Whenever possible, bring people to the original experience and help them use it. A library’s hold form, a restaurant’s menu and a bookstore’s checkout are things people made, too.

**What this looks like.** In *Walden*, a reader can select a passage and press the spiral without typing a question. Skink can bring the relevant passage into view and highlight it. The highlight is Skink’s contribution. The words are Thoreau’s.

Use selection, layout, motion and visible changes on the page to show what changed and whose turn it is. Keep clear labels, explicit consent, warnings, errors and uncertainty. For a purchase, show the actual order and say plainly what the person is agreeing to. Provide equivalent cues for screen readers and reduced motion.

**When you review** a design, or an answer Skink gives, ask:

- Can the person get straight to the original work and tell who made it?
- If we took away the explanatory copy, could someone still tell what just happened and what they can do next?
- If Skink could accomplish the entire task without generating a single sentence, would we consider that a successful interaction?

[`DESIGN.md`](../DESIGN.md#design-principles) has the same words: change both together.

## What it is

- **A user agent, not a browser with an agent in it.** The agent is the product, and the web page is where it acts. It should also be a good plain browser.
- **Not a chatbot.** Skink goes along with someone and solves their problem. Talking is sometimes the fastest way, but keeping people talking is never the goal.
- **It opens on what you want to do,** like a to-do list, not on an empty prompt or a list of old chats.
- **For everyone.** People who use Skink aren't GitHub users. Developer tools are fine as inspiration, but "people know this from GitHub" is no reason for a design.
- **For any errand, on any site.** Books, shops and recipes are examples. Build the general ability, and prove it on something unrelated to the example that prompted it. Words like "chapter" belong in tests, not in the agent's rules or code.

## How it behaves

- **The list is how Skink reaches you.** Something proactive may suggest a task, update one or mark that one needs you. If it changes nothing there, Skink stays quiet. It doesn't send messages.
- **The page is the answer.** This is the third principle at work. When the page answers the question, showing the answer can be the entire response. Say something only when it adds something the page cannot show. Silence is never a way to hide something: consent, warnings, errors and uncertainty are still said plainly, and screen readers get an equivalent cue. Leaving something out is acceptable when the page is there to read; making something up is the worse mistake, so report invented claims first.
- **Every question is a cost.** The aim is that Skink can finish an errand without making you stop. A question holds up only its own task. Make acting safer with checks that stop risky actions, not with more questions.
- **Trust grows, site by site.** How far Skink may act is one line you move along, from "You drive" to "Do it for me". It isn't a warning or a hidden setting. You can hand over in the middle of an errand and take back at any time, and the page stays where it was. Only the person turns it up.
- **For now, Skink doesn't type into password or card fields.** Signing in, identity and paying are still to be designed. Don't settle them in passing.
- **The model judges what things mean.** What a button does, or whether words are sensitive, isn't decided by a fixed list of words: lists depend on English and miss things. Facts the browser knows are different, such as which site this is, or that a form is being sent.
- **Good defaults, few settings.** When you wonder whether something should be configurable, pick the good choice and add no switch.

## Models and privacy

- **You own Skink; the model is a utility.** People will change models and providers often. Never split tasks, memory, guides or settings by model or provider, and lose nothing on a switch.
- **The model you choose reads along with you.** Choosing it is the choice that matters for privacy, so say plainly there what it can read. Don't ask again on each page. This covers the chosen model only, not other services, and it covers reading, not acting.
- **Private by default.** The model on your own computer is private. Online, Skink prefers models that keep nothing. Where a provider's terms differ, say so in that provider's own terms, without softening it.
- **When you suggest an online model, name Otari first.**
- **A server someone set up themselves** gets one plain question at most, not a set of special cases.
- **The small local model is the floor, not the typical experience.** Prefer fixes that hold up with a weak model, such as clear steps and checks in the agent. Check that they work with stronger ones too.

## Memory

- **Always on, and one memory for each Skink,** whichever model is chosen. There's no opt-in question.
- **The word is "forget", for memories.** Tasks are deleted, and deleting one forgets nothing.
- **Forgetting isn't oblivion.** A forgotten fact is kept and marked, not erased, so it can be restored. Skink doesn't bring it up, and leaves it out of what it sends the model automatically. The newest thing said wins: saying it again after forgetting it brings it back, so a change of mind needs no special feature.
- **Never show a list of forgotten things.** Some may be secret.
- **Notes about how sites work are kept apart from memories.** Write them so that a stranger could use them, with nothing personal in them. Treat one written by someone else as untrusted, like any web page.

## Where things are kept

The agent holds everything about the person: tasks, permissions, memories and preferences. An interface is one view of it, so closing and reopening the window rebuilds the same picture. The UI keeps no web storage. Only what belongs to one device stays there: window size, how to reach the agent, downloaded models and keychain secrets. What the agent keeps should be possible to export and to bring into another agent.

## Words

- **Nothing in the words or pictures makes Skink a person.** No human face or voice, backstory, feelings, favorites or friendship. Text we write never says "I", "me" or "my" for Skink: "That page didn't open." A model's own answer may still say "I opened the page", but never "I missed you".
- **Credit people by name** when the source does: who wrote it, and who reads it aloud.
- **Keep it light.** Avoid job-like words such as "working" and "processing". Say what happened, and name the site: "Skink left fellside.example to you."
- **Show before you tell.** Try the line, the position or the weight before adding a label. If a control needs a sentence to explain it, look at the control again.
- **Say what happens, not which service does it.** "Web searches still go online." Names people choose or sign in to are fine. Whatever you write has to be true.
- **Tasks are Complete and Completed.** Never Finish, Finished or Done.

## Working on it

- **Agree on a feeling and a reference first,** then draw one or two screens, before a whole system of parts. Look at your own pictures before you show them.
- **A drawing isn't agreement.** Check that the maintainer answered that particular question. Their direct answer beats a drawing, and beats another session's account of it.
- **Look for finished work before designing.** Many features existed in Skink's earlier version, built on goose, with decisions and tests. Say what you're bringing over as it was, what changes and why, and what's new.
- **Design for phone widths and touch,** as `DESIGN.md` describes. A minimum window width isn't a way out, and nothing may be reachable only by hovering or by a shortcut.
- **Treat first run and the published app as critical.** The download is public, and installed copies update themselves.
- **Find leaks; don't restart to hide them.** Tests, model runs and builds should leave memory as they found it.
- **Each repo stands alone.** Copy skills and workflow files in and adapt them. Don't load them from another repo.
