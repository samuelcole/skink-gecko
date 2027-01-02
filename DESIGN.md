---
version: alpha
name: Skink
description: The visual design of Skink Gecko's window, in light and dark.
colors:
  light:
    mat: "#e8eae4"
    pressed: "#d8ddd4"
    type: "#fdfefb"
    reply: "#f1f4ee"
    ink: "#1d332b"
    quiet: "#53615a"
    ghost: "#5e6b64"
    needs-you: "#a33808"
    loading: "#125443"
    loading-sheen: "#1f6a55"
    on-loading: "#fdfefb"
    loading-track: "#1d332b14"
    red: "#c8105a"
    on-red: "#ffffff"
    field-line: "#77847c"
    tick: "#66756d"
    button: "#1d4a3a"
    on-button: "#fbfcf8"
    focus: "#1d4a3a"
    page-edge: "#1d332b1f"
    page-shadow: "#1d332b24"
  dark:
    mat: "#1f2724"
    pressed: "#303b36"
    type: "#35413b"
    reply: "#2b3631"
    ink: "#e2e7df"
    quiet: "#a3afa7"
    ghost: "#87948b"
    needs-you: "#f39a63"
    loading: "#d2edb8"
    loading-sheen: "#ecfbdc"
    on-loading: "#18211d"
    loading-track: "#e2e7df1a"
    red: "#ff7fa6"
    on-red: "#18211d"
    field-line: "#84958b"
    tick: "#7f8f86"
    button: "#cfdcd0"
    on-button: "#18211d"
    focus: "#a9cbb5"
    page-edge: "#ffffff26"
    page-shadow: "#00000066"
typography:
  whats-next:
    fontFamily: Georgia, serif
    fontSize: 32px
    fontWeight: 400
    lineHeight: 40px
    letterSpacing: -0.025em
  question:
    fontFamily: Georgia, serif
    fontSize: 36px
    fontWeight: 400
    lineHeight: 44px
    letterSpacing: -0.03em
  your-words:
    fontFamily: Georgia, serif
    fontSize: 17px
    fontWeight: 400
    lineHeight: 23px
    letterSpacing: -0.01em
  your-words-open-space:
    fontFamily: Georgia, serif
    fontSize: 24px
    fontWeight: 400
    lineHeight: 32px
    letterSpacing: -0.02em
  answer-open-space:
    fontFamily: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif
    fontSize: 16px
    fontWeight: 400
    lineHeight: 26px
  answer:
    fontFamily: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif
    fontSize: 14px
    fontWeight: 400
    lineHeight: 21px
  interface:
    fontFamily: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
  small:
    fontFamily: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif
    fontSize: 12px
    fontWeight: 400
    lineHeight: 18px
rounded:
  row: 7px
  control: 8px
  page: 10px
  whats-next: 12px
spacing:
  small: 8px
  medium: 16px
  between-entries: 26px
  between-entries-open-space: 34px
  above-page: 56px
  list-width: 216px
  conversation-width: 288px
  open-space-width: 760px
  reading-width: 620px
motion:
  move:
    duration: 300ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0.7, 0.2, 1)
components:
  window-light:
    backgroundColor: "{colors.light.mat}"
    textColor: "{colors.light.quiet}"
    typography: "{typography.interface}"
  window-dark:
    backgroundColor: "{colors.dark.mat}"
    textColor: "{colors.dark.quiet}"
    typography: "{typography.interface}"
  open-task-light:
    backgroundColor: "{colors.light.pressed}"
    textColor: "{colors.light.ink}"
    rounded: "{rounded.row}"
  open-task-dark:
    backgroundColor: "{colors.dark.pressed}"
    textColor: "{colors.dark.ink}"
    rounded: "{rounded.row}"
  needs-you-light:
    backgroundColor: "{colors.light.mat}"
    textColor: "{colors.light.needs-you}"
  needs-you-dark:
    backgroundColor: "{colors.dark.mat}"
    textColor: "{colors.dark.needs-you}"
  whats-next-light:
    backgroundColor: "{colors.light.type}"
    textColor: "{colors.light.ink}"
    typography: "{typography.whats-next}"
    rounded: "{rounded.whats-next}"
  suggestion-light:
    backgroundColor: "{colors.light.mat}"
    textColor: "{colors.light.ghost}"
  reply-light:
    backgroundColor: "{colors.light.reply}"
    textColor: "{colors.light.ink}"
    typography: "{typography.your-words}"
    rounded: "{rounded.page}"
  whats-next-dark:
    backgroundColor: "{colors.dark.type}"
    textColor: "{colors.dark.ink}"
    typography: "{typography.whats-next}"
    rounded: "{rounded.whats-next}"
  suggestion-dark:
    backgroundColor: "{colors.dark.mat}"
    textColor: "{colors.dark.ghost}"
  reply-dark:
    backgroundColor: "{colors.dark.reply}"
    textColor: "{colors.dark.ink}"
    typography: "{typography.your-words}"
    rounded: "{rounded.page}"
  button-light:
    backgroundColor: "{colors.light.button}"
    textColor: "{colors.light.on-button}"
    rounded: "{rounded.control}"
    height: 32px
  button-dark:
    backgroundColor: "{colors.dark.button}"
    textColor: "{colors.dark.on-button}"
    rounded: "{rounded.control}"
    height: 32px
---

# Skink

## Overview

This is what the new window should look like. The app doesn't match all of it yet; where they differ, build toward this file.

Skink is for people with work to do, who care how it's done. It should be elegant and simple, with clarity and room to breathe, and it should make you want to make things.

**Skink is the frame. The web page is the picture.** People made the web, and their pages are the liveliest thing on the screen. Everything of Skink's is one quiet surface around them, like the mat around a print: the list, the address and the conversation sit directly on it, with no panels, cards or dividing lines. Two things in the conversation have a box, and nothing else: a question Skink asks, and what Skink forgot, with Undo ([Every question](#every-question)). When you're choosing between making Skink more noticeable and making the page more noticeable, choose the page.

From field notes, take the manner: what you wanted, what was found, and where. Take none of the props. No paper, texture, stamps, tape or handwriting. For restraint, look at the app Things.

Skink's site has [its own design](https://github.com/samuelcole/skink-web/blob/main/DESIGN.md), which looks different.

The mockups are in `mockups/window/`, drawn for a window of 1440 by 900. They're pictures of the design, not code to copy. Open `index.html#start`, or any name listed in `screens.js`, and `choice.html#choice`, `#otari`, `#signin`, `#waiting`, `#failed` or `#otarifailed`. Add `-dark` for dark. The people, shops and sites in them are made up, and the sign-in page is a stand-in, not Otari's own. The *Walden* text is in the public domain.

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

[What Skink is, and how to decide](docs/product.md) builds on these. The wording here and there is the same: change both together.

## Colors

- **Mat:** the whole window. There is only one surface.
- **Ink** for what matters now: the open task, the latest answer, and buttons. **Quiet** for the rest, including tasks that aren't open.
- **Places to type** are lighter than the mat, with a thin edge. "What's next?" is the brightest thing in the open space. The reply is softer, because it's always beside the page and would compete with it. The address box has no fill at all.
- **Suggestions on the start screen** have a quiet fill that's always there, so they look pressable before you point at them. In light it's a shade darker than the mat; in dark, a shade lighter. Pointing at one makes the fill stronger.
- **Orange** means a task needs you. It has one other use: the warnings that an AI may store what you send, or that Skink can't tell. Never use it for decoration, errors or emphasis. It always comes with words.
- **The bar's greens** are the icon's two, and only the bar that shows a download has them. **Red** is only that bar, when something in it failed.
- **Green** fills the one main button on a screen: Go, Send, Connect, Allow once. Other actions are plain words, except dismissing a suggestion, which is a small x.

Dark is designed, not inverted: a green-black mat, soft off-white ink and a lighter orange.

**Skink never recolors a page.** It doesn't tint, dim or invert one, in light or in dark. In dark mode, sites are told so, and one that has its own dark version shows it. A site without one stays as bright as its maker drew it.

Text has a contrast of at least 4.5:1, including the hint in "What's next?", which is quiet. The outlines of "What's next?" and the reply, the check circles and the x have at least 3:1. The line around the address box is deliberately fainter; its text identifies it.

## Typography

Your words are in Georgia, wherever they're read as writing: the box, the conversation, the reply. In the narrow reply beside a page, what you type is a step smaller, 15px, so more fits on a line. In a narrow window it's never under 16px. So are "What's next?" and a question that takes the whole window. Skink's answers, and everything you scan, are in the system font.

The list is for scanning, so tasks there use the system font too. The open task looks heavier without real bold, because bold changes where lines break and would move the list.

## Layout

The window has three parts: the list, the page and the conversation. The address box is exactly as wide as the page and sits right above it.

**The page.** If there's more to read, the page runs off the bottom of the window. At its end, or when all of it fits, it rises 10px to show its bottom corners and the mat below. The page itself never changes size. If the window can't tell whether there's more, let it always run off.

**Moving the sides.** With a page open in a wide window, each edge has 10px of the mat to drag. A line shows on hover, keyboard focus or drag. The site keeps its size until release. The tasks take 170–360px, the conversation 220px or more. Its lines never get longer than 680px. Keep 440px for the page by narrowing tasks first, then the conversation. Let go below half a side’s minimum and it snaps shut like a shade; before that it returns to its minimum. The corner buttons ease the sides out and back in at the share of the window you chose. Their outlines use Tick, with a faint fill when open. A hidden side leaves the same faint line as a page put aside. Click it, pull it inward, or use Enter or the inward arrow to bring that side back. The page goes to within 16px of the window edge, but the address leaves room for the buttons. A permission question brings the conversation back.

**Putting the page aside.** There's nothing to close. Make the conversation bigger until the page has its 440px, and the edge gives less and less. When the hand leaves the page less than 220px, the page goes and the conversation has the room. Let go before that and the edge goes back to the page's 440px. The tasks don't move. The page stays loaded, with what you typed in it, and each task has its own choice, until you quit. A faint line is left where the page went. Click it, pull it to the right, or press the page icon beside the conversation's, and the page is back as wide as it was. A quotation or a link you press in an answer brings it back too. The page never comes back by itself: when Skink opens another one, it's there when you look. A sign-in page shows all the same. The page and the conversation are never both away: hiding the conversation brings the page back, and putting the page aside brings the conversation back. Escape calls off a drag, and so does anything that interrupts it, like a question from Skink. A question about the page waits until you let go.

Putting a page aside doesn't stop Skink working there or answer a question. When there's a passage to see, a check only a person can pass or a field only they can fill in, the page icon pulses. In a narrow window, Back to page pulses instead. With Reduce Motion, the control gets a still outline. A plain button below the answer has the site's icon and “See gutenberg.org”, with the name from the page's address. It wraps rather than cutting off the end of the name. A screen reader hears why the page needs attention. When the page is already in front, there's no button.

With the keyboard, one more press of the arrow at the edge's limit goes past it. A key held down stops at the limit. With the page away, the right arrow or Enter brings it back.

**The open space.** With nothing open, everything is in one column in the middle: "What's next?", your tasks under it and as wide as it is, then the suggestions. It's the same with no tasks, one or thirty. The box stays where it is, and the list scrolls under it. With a task open, the list is on the left, and the rest holds the page, or a conversation that has no page.

**The whole window.** Only a question that has to be settled first, or Settings, which you opened yourself, takes over everything: no list, address or page, just that and the window's own three buttons. Settings always has a way out. It's the same mat, not a box over a dimmed window.

**Sites Skink knows.** When Skink has saved notes about a site, Settings offers the list even if learning is now off. Each row has the site’s saved icon or a globe, its name, and one “Remove” button. A short line below the name describes a saved search only when Skink knows there is one. “Show more” follows the first fifty. “‹ Settings” goes back.

**What Skink remembers.** It takes the place of the settings, with "‹ Settings" to go back. Search above the list, newest first, with “Show more” after fifty. Each memory wraps in full with one quiet line underneath: where it's from, or “Not brought up with an online AI” when the online AI in use isn't given it. Forget sits on that line. It asks in the row before marking just that memory. “Why forget this?” is optional. The box says “Just forget it” until you type. Name the online AI that checks the reason for passwords, and leave the box out when it can’t be given this memory. Below the box, align the word Forget with the memory text. Return or Forget works with the box empty. Keep or Escape leaves the memory alone. Only once Skink confirms does “Marked as forgotten” take the memory’s place.

**A conversation with no page** leaves the list a third of the window. "What's next?", the conversation and the reply are one column in the middle of the rest, up to 800 px wide, with 48 px or more on each side. Their edges line up, and so do their words. The type is larger, and no wider than is comfortable to read. It's all one surface, with no line or tint between the parts. When a page opens, the list, the address box and the conversation go to their places around it, and when the page closes they come back.

**The page's place stays open while Skink goes from page to page.** It opens once, when the first page is on its way, and closes only if the answer ends with no page. The page from before stays in view, under its own address, until the next one has been drawn. If a page fails and there's nothing from before to show, the place is empty, in the window's own color, with the address of the page that's coming above it. There's no spinner and no error page. Close the page or complete the task, and the place goes at once. Use the page from before while the next one is on its way, and it stays: you have the page.

**A page with no conversation** keeps the conversation's place empty, with the reply at the bottom. The page doesn't take the room, because it would have to give it back, and move, just as you ask about it.

**Controls never move,** with the exceptions under Motion. Go has a place of its own, held open while it's hidden. The reply's button keeps its right end and its spiral where they are, and opens to the left for a word. A status, or a row's buttons on hover, fits in a second line every row already has. The name of the AI is in the box with nothing open, and in the window's corner beside a task.

### Narrow windows

Under 900px there's one thing at a time, and everything Skink has works here too, down to a phone's width. Things to press are at least 44px.

- **The list** has the whole window. "What's next?" is at the bottom, by your thumb. From a conversation or page, Command-N or Command-T shows the list and selects any words left in the box. Escape, either shortcut again or pressing the task takes you back to what you were looking at. Both boxes keep their words. Skink keeps working.
- **A conversation with no page** has the whole window, with "‹ List" above it. A dot there means another task wants you.
- **A page** has the whole window except a bar under it. Nothing of Skink's lies on the page. The bar shows the site, with `http://` before it when that's how it came, what Skink is doing, and the reply's button at its end. Press the bar and the reply box opens around that button, which stays where it is, with the latest question and answer above it. The button's end never opens the conversation, even when there's nothing to press, so the same place never means two things. A page Skink brought to answer you comes with Skink open, because the answer is there. A page you opened yourself, by its address or from a link, has the window, and Skink stays in the bar until you press it. Back to page, Escape or a press on the page puts Skink away: that press does nothing else, and what you've typed stays. Skink keeps working. The open reply has a short line at its top edge. On a touch screen it can be taken from 38px above, over the page. Pull it up or down to set the reply's height, which leaves 200px of the page, or less in a very short window. Pull it on, until less than 100px is left, and the page is aside: the reply has the window, and Back to page brings the page back. Pull it down and the reply folds into the bar.
- **What the bar says.** The step under way while Skink works. "Needs your answer", in orange, for a question. A dot is an answer you haven't seen.

Back to page only puts Skink away here. A task is completed in the list, or from its conversation when it has no page.

## Shapes

Corners are gently rounded: 7px for rows, 8px for controls, 10px for the page, the reply and the chat's own box, 12px for "What's next?". Check circles are round. Only the page, what's on top of it and the chat's own box cast a shadow: notices, and the box while you type a new task there.

## Motion

Everything that moves uses the same easing: a spring with stiffness 400 and damping 40, about 0.3 seconds. Use the curve above where a spring isn't available. Under Reduce Motion, changes are instant. A side follows your hand during a drag. Past the point where it will close, the edge trails your hand a little so there is still room for a short snap. Once you let go, or press a corner button, the edge eases to its place. After release or a button press, the site gets a wider viewport at the start of the movement or a narrower one at the end. That keeps the page filled without laying it out on every frame. The page button eases the conversation and address into the space when the page goes aside, and reveals the page from its edge when it returns.

**The line.** Skink has one drawing: a small spiral, a single line. There's only ever one, it is Skink, and where it is tells you where Skink is.

- **In the reply's button, still:** Skink is at rest.
- **Round the button:** Skink is thinking in the conversation. The spiral has let itself out, and a square stands for Stop.
- **Around the page:** Skink has the page.

It's never decoration: not around a box, not beside a name. While it moves it's one line shared between two places: what has left one is what's now at the other. It unwinds in the button, outer end first, turning toward the page, while the line starts at the nearest point of the page's edge and wraps both ways. Nothing is drawn between the two. Taking the page back is the reverse. This one move takes half a second, with the same easing, because at 0.3 seconds you can't see the two halves as one.

In a wide window the line runs in the gap beside the page, 4px from its edge, over the top and down both sides, and off the bottom as the page does. Nothing moves. In a narrow window the page is edge to edge while it's yours. While Skink has it, a mat covers its outer 6px, like the mat around a print, and the line runs in the mat. The page itself doesn't move and isn't laid out again, so what you touch is still under your finger.

Under Reduce Motion the line is simply in the other place, and holds still.

Two controls travel.

"What's next?": when you press Go, your words stay in the box until the task is saved. Then they go to the conversation and become its first line, while the box, now empty, goes up and becomes the address box. The words are drawn once, at full strength, all the way: never twice, and never gone. Each word goes to its own place, so nothing changes on the way when the lines break at other words. The new task's row fades in where it will stay. The conversation and the reply fade in around it.

The columns: when a page opens beside a conversation that had none, or closes, the address box and the reply ease to their new places. The page and the conversation's words fade in. In the list, each row gets narrower or wider. Words that sit in the same place stay as they are, and only the ones that wrap to another line fade. What you've typed, and the cursor, stay as they were.

The list goes between the middle and the left column when a task opens or closes. Each row goes from the place it had to the one it gets, its old look fading into the new. The rows are in their new place at once, so a click or a key never waits. When a task closes, the list waits for its page to go. In a narrow window the list is out of sight by then, so nothing travels.

## Components

**What's next?** is a real text box, with the question as its hint. The box keeps a real label for screen readers, "What's next?", which doesn't depend on the hint. Long tasks grow upward, so the last line, Go and the suggestions stay still; past four lines, the box scrolls. Go has a place inside the box, appears with the first letter and comes next in the Tab order. Enter also works. The name of the AI is at the bottom left, inside the box, and a press on it changes the AI.

**Back** is a left arrow at the start of the address box, or at the start of the bar below the page in a narrow window. Its hover shade and keyboard focus ring sit inside the button, clear of the box’s outline. It stays there, dimmed, when there’s nowhere to go back to. Back goes one step through the page’s history, not to another task. On a Mac, Command-[ goes back and Command-] goes forward. Either move takes the page back from Skink.

**Stop loading and Reload** share the spot right after Back. At the far end of the address the button would sit right beside Skink’s own Stop in a narrow window. While the page loads there’s an × and a thin line inside the address or the bar under the page; the line holds still with Reduce Motion. Neither is Skink’s own line. The same button becomes Reload when the load ends and keeps keyboard focus. A press that began on one action never does the other. Screen readers hear “Page loading” and the button’s current name, “Stop loading page” or “Reload page”. Either Stop ends both the load and Skink’s turn in this task, without touching the other tasks. Reload stops Skink first and leaves your reply draft alone; the browser can still warn you about changes on the site.

**The address.** Above a page, the same box shows where you are, read from the browser. The site is in ink and the rest is quiet. If it doesn't fit, the path is cut first, then the start of the site's name: its end says whose site it is. Click anywhere on it and all of it is selected, where it stands and at the same size, so you can change it or type over it. An address goes there in the same task. Words start a new one. Escape, or leaving the box, puts back where the page really is. Words you've half typed always stay. There's no room above the box, so here it grows down over the page while you type, and is one line again when you leave it.

**A new task (New task on the list, Command-N or Command-T)** in a wide window with a page open brings the box back to its full size, on top of the page. The list stays on the left. Escape, either shortcut again, or going to the page shrinks the box to one line and keeps the words you typed. When it's empty the address comes back. With no page open, it puts the keyboard in the box. Either way, any words left there are selected, ready to type over. New task is a quiet row above the list, level with the address and in the tasks' own columns, and doesn't scroll away. It's there whenever the list is at the side. With nothing open, and in a narrow window, "What's next?" is right there instead.

**Suggestions** are tasks that haven't happened yet, so they're in the same list and the same columns, after your own, with no heading and no fill. They look not quite there: the words are as faint as words may be (4.5:1), and the circle is barely drawn. Your own tasks' names are in ink. Point at one, or reach it with the keyboard, and it comes up to ink. A click anywhere on the row starts it, and it stays where it is until its task is there. If there's a reason it's offered, that's on a second line, always.

The x is always in sight, as strong as the words, so it's plain that you can send one away. It has its own target, at least 32px wide and 44px on a phone, and its own name: "Dismiss:" and the suggestion. A dismissed one fades and the rows below ease up. A new one fades in, never while the pointer is over the list. A screen reader hears "Suggestion:" first, because the look can't tell it. With Increase Contrast they're in ink too.

**The list.** Each task has a circle, its name, and a line for its status. A dot marks a task to look at, and clears when you open it: orange if it needs you, ink if it's ready. The open task has a fill. Beside its page the fill goes on under the page's edge, square on that side, so the two read as one. The page, its edge and Skink's line stay on top. While the open task still waits for you, "Needs your answer" stays in orange. In the middle, your tasks are the strongest thing under the box: larger, in ink, with the status at the row's right end. Under them, a quiet line without a circle says if memory lost a message. A task that comes or goes moves the ones around it with the same easing.

Edit lets you change a task's name in its row. It stays pressed, with a quiet fill and a thick underline. Start and Try again disappear while you edit, but Stop stays. Press Edit again or Escape to put the old name back. Return or leaving the field saves the new one.

The open task's status is also over its reply, and takes the lines it needs: it's never cut. A task left with no AI says "Not started. Skink's AI isn't set up." Once one is being set up it says that instead, "Not started. Downloading 37%.", and still waits for you to press Start.

**Complete, reopen, delete.** The words for a task are Complete and Completed everywhere, never Finish, Finished or Done. Completing one goes back to the list at once. Its circle is filled in and its name struck through, and it says "Completed" with Undo beside it, on show without pointing at it. After five seconds it leaves the list, but not while you're pointing at it or it has the keyboard. Only completed tasks found in the box offer Remove. It asks first, in the same line: Delete, or Keep. Keep is exactly where Remove was, so a second press changes nothing. A row is as tall when it asks as before.

**Finding a completed task.** The box looks after five letters or numbers, after the first space, punctuation mark or symbol following a letter or number, or after three seconds without typing, whichever comes first. One Chinese, Japanese or Korean character is enough. Tasks with those words in their name or in what was said come up under your tasks, below a quiet "Completed". Each has the day, and the words that matched if its name doesn't have them: Completed 2 Dec · Skink said "…marrow of life…". The row has no fill and its name no line through it: they're here to be read. Pointing at one offers Reopen and Remove. Clicking it opens the conversation, and Close leaves it completed. Return still starts a new task. The drawing is `mockups/window/find-completed.html`.

**The conversation** is written like notes: your words, then the answer, then a short quote from the page and the site it came from. When showing the passage was the whole answer, there's only the quote and the site. No bubbles, names or avatars.

The quoted words are underlined even at rest, like a link. Press them to return to the highlighted passage. The site on the next line isn't underlined. If the passage can't be shown, that line says why.

Under the answer is what Skink did, in small quiet type. The line that opens the steps has the same underline and a small arrow that turns when the list opens. Steps that worked fold into one line, "Searched the web and opened 3 pages", which opens to show each one. A failed try folds with them once a later one did the same thing. What stays on its own line is a failure nothing made up for, or that isn't clearly made up for, a step you said no to, one that got no answer, one left to you, and the one under way. When Skink does several things on a page in one go, each is a step of its own.

**The reply** is one field, with the same room on every side of your words and clear of its button. It grows upward as you type, eased, to six lines, and then scrolls. Beside a page its words are 15 px, and 17 px with no page or on a phone. Under the box, outside it and in line with your words, is Complete, which completes the task: it's about the task, not the reply. What you'd typed comes back if you undo. If the agent has stopped, it's Close, which goes back to the list and completes nothing. It's Close on a completed task too. In a narrow window over a page it isn't shown; the list has it.

**The reply's button** does one thing at a time, and Skink's line starts there: a spiral at rest.

- **Words in the box:** filled, "Send" beside the spiral. While Skink works too: the words wait, as with Return, and the line goes on. While the line is away, "Send" is alone.
- **Skink thinking, and an empty box:** filled, "Stop" and a square. The spiral has let itself out and goes round the button.
- **Skink has the page, and an empty box:** "Stop" and a square on a quiet ground. The line is around the page.
- **Skink waiting for your answer, and an empty box:** nothing to press, because nothing is under way: the question has its own buttons. The spiral rests, or, if the line is around the page, that rests and there's no button at all. Stop is back as soon as Skink goes on.
- **An empty box, after you took the page from Skink:** the spiral alone on a quiet ground. A press hands the page back.
- **An empty box, with any other page open:** the same. A press has Skink look at the page, or at the part you've selected, and show you what matters most to you there. When a highlight answers it, the highlight is the whole response, and Skink writes nothing. It writes only what the page can't show, and says so plainly if it found nothing or isn't sure. It only reads: it clicks nothing and opens nothing. On a phone you stay on the passage when the highlight is the response. The conversation opens only when there's something to read, and an explanation you asked for keeps the passage alongside it. Screen readers hear that a passage is highlighted, and its words.
- **Otherwise,** with no page: the spiral alone with no ground, and nothing to press.

**The line never closes.** It goes round after its own tail with 9% of the way open, slowly around the page (20 seconds) and in 5.2 seconds round the button, which feels the same at that size. The tail thins out, and round the button it fades too. It rests while Skink waits for you. It's one line: as it leaves one place it comes at the other, in half a second, by the side nearest it, and nothing crosses the reply box. With Reduce Motion it stands still with its gap at the top. The ring for the keyboard is inside the button, closed and still, so the two can't be taken for each other.

**Stopping with words in the box.** Escape stops Skink and keeps your words, also while it waits for your answer. Without a keyboard, press Send and then Stop: what was waiting comes back to the box. While it waits, Deny and then Stop. In a narrow window with the conversation closed, the button is Stop whatever is in the box, and Back to page closes the conversation and keeps the question.

The button never changes under your finger. If it means something else by the time you let go, the press does nothing. Nor does one in the half second after it starts or ends being Stop: it was meant for the button before. Screen readers hear "Send", "Stop", "Hand back the page" or "Look at this page".

**Who has the page.** Use the page while Skink works and it's yours: the line comes back to the button. No sentence says so; screen readers hear "You have the page" and "Skink has the page". When it's handed back, Skink goes on with what it left. On a phone the conversation closes, so you see the page.

**What Skink is doing** is said in the words of its step, "Opening oakhill.example", in the task's row and in the bar of a narrow window. Before the first step it's "Starting…". Never "Working".

**Return while Skink works** doesn't wait for you to notice it's done. Your words go to the end of the conversation in quiet ink, with "Skink answers this next" and Take back under them. They turn to ink when Skink gets to them. A task still waiting for its model takes a reply the same way, and it's sent right after the task. Nothing you wrote is lost: words that can't be sent go back in the box.

**Words you haven't sent** are still in their box when you close the window or quit, and come back. So does a reply that was waiting for Skink: it goes back in the box, before anything you typed after it. Skink never sends them for you. Emptying the box or deleting the task is the end of them. Completing the task isn't.

**The chat has five parts:**

1. **Your words.**
2. **The answer.** Only the AI's words.
3. **The page's words,** quoted, with the site under them.
4. **The small line.** Everything else Skink says. It's quiet, or ink if something went wrong, with at most one button right after the words.
5. **The question.**

Anything new in the chat uses one of them as it is. A new part, size, color or kind of button needs the maintainer's yes first, with a drawing.

<a id="every-question"></a>
**Every question** Skink asks in the chat is the same card, `Question` in `ui/next/Question.tsx`. It's on the lightest ground, with a thin edge and a soft shadow, and lines up with the reply right under it. The same box, `Card`, holds what Skink forgot, with Undo. That one sits in the conversation under its message, because it isn't waiting for an answer. Nothing else in the chat gets a box without the maintainer's yes. What it says is always in this order, and what a question doesn't have takes no room:

1. **Warning:** bold ink. When an AI may store what's sent, the question itself is the warning, in orange.
2. **Question:** ink, not bold, except a site's or tool's name. What's still empty on the page comes right under it, in bold.
3. **The thing itself:** the steps, the text or the values. A long one scrolls here.
4. **What to know:** quiet, the same size as the question.
5. **Buttons:** yes is filled and first, and no is plain words. With the orange warning it's the other way around: the safe answer is filled.

**Permission.** It comes at the end of the conversation, right above the reply: what Skink wants to use, on which site, and exactly what it will send. The question speaks for itself, so no status is repeated above the reply. It takes the conversation's room before it scrolls. Whenever some of it is still below, "More below" says so, right above the buttons and outside everything that scrolls, in small windows and with larger text too. A long text or list gives up its room first, so what's asked stays in view. Nothing covers the page, so you can check one against the other. Allow once works only after it has been on screen for a second. In a task that used memory, a site's own search is asked about in one sentence: "Skink wants to search shop.example for “oak shelves”."

**A site’s own tool.** Ask “Let Skink send this to **oldriverpots.example**?” Then, in quiet ink under what it sends, “The site decides what happens next.” With nothing to send, ask “Let Skink use a tool on **oldriverpots.example**?” instead. The site chooses the tool’s name and description, so neither appears. Show its labels in quiet ink beside the full values in ink. Count a long list in the question: “Let Skink send all 14 of these values to **rivercamp.example**?” The person needn’t scroll to the end to allow it.

**Sharing a conversation** with an AI that hasn't had it is asked in the same place and form: the question in ink, what that AI gets in quiet ink under it, then Share and Not now. What you wrote stays on show as the conversation's last line while it asks. Writing something else is Not now, and your words go back in the box. Skink never asks anything in a system dialog.

**Sharing old tasks** has the same form. It comes when an online AI wants to look in completed tasks that a different AI did: "Share old tasks with ChatGPT?", then "A different AI did them. ChatGPT gets what’s written in the ones that fit." When Skink can't tell who did them, it says a different AI "may have done them". A yes is for that one answer. The step, "Looked in your completed tasks", is one line however often it looks.

**How far Skink may go** is one choice for each site, on a line with three steps. It covers that site in every task.

- **You drive:** "You click and type. Skink points things out, and never touches the page."
- **Ask me first**, where every site starts: "Skink shows you what it wants to do on the page, and waits for your OK."
- **Do it for me:** "Skink clicks and types without asking. It still asks before paying, posting, sending or deleting, when it can tell. It can miss one."

With a page open, a quiet line sits right above the reply: "On fellside.example · Ask me first". Pressing it opens the slider above it, so the line, the reply and Stop never move. A long site name loses its start, not its end, because the end says whose site it is. When Skink asks something, the slider opens with the question and stays open until it's answered, so Allow and Deny don't move either. With the conversation hidden, the step is at the right end of the address, and Stop is beside the icon that brings the conversation back. With no page there's no line. In settings, "Every site you haven't set" comes first, and it can only be You drive or Ask me first; under it are the sites that differ.

**Writing back instead of answering** closes any question. Nothing it asked for is done, and Skink reads your words next. They're never a yes, even "yes, go ahead": Skink asks again before it does anything. They aren't a no that lasts either.

**Asking to act on a page.** Small steps can share one question: a numbered list, how many there are in both the heading and the button ("Allow all 3"), and Deny. A long list scrolls and says how many more are below; typed text is never cut. Words from the page are in quotes. Each step says what it's under on the page, when there's something to say. What the AI says a step is for, or would do, is never shown: nothing checks it, and it can be wrong. (Asking to go further on a site does have Skink's own reason, labeled as its own.) If this task already pressed the same button, the question says so: “Skink already pressed ‘Remove’ for Blue tent. Press it again?” In a list, name the repeat on its own line. When Skink can't tell, the question doesn't change.

Anything big gets a question of its own, with Allow once and Deny, and one line in bold. It comes first, above what Skink wants to do, and is whole even in a small window with large text:

- "This pays for something."
- "This posts something."
- "This sends something."
- "This sends a form." When Skink calls a step harmless but it sends a form.
- "This deletes something."
- "Typing this may send it." For typed text with a new line in it.
- "Skink can't tell what this does." Also when it sends a form and Skink isn't sure what for.
- "Skink couldn't check what this does." When Skink calls a step harmless but the page couldn't be checked.

If more than one is true, only the biggest shows: pays, deletes, posts, then sends. "This is next to a password or card field." is always added when it's true. Skink doesn't type into those fields itself.

**Where Skink's AI runs** takes the whole window. Each choice says first where your questions go or where the AI runs, then what it needs. A small, quiet note beside the name says “Using now” for the default AI or “Signed in” for another online AI you’re signed in to. The choice being set up is marked by its fill alone, like the open task in the list. Until there is one, nothing is filled: the first only has the focus ring, for the keyboard. The heading stays in the same place from step to step.

Not now and Escape both leave, and everything comes back as it was, the page included. The keyboard stays inside while it's up, and screen readers hear a dialog. It fades in and out.

Otari's sign-in is a web page, so it's framed like one, still with nothing else around it. Its real address is above it the whole time, with Back on one side and Not now on the other. ChatGPT's sign-in happens in the person's own browser, so the question stays up and says it's waiting. The other choices go quiet and can't be pressed; Not now stops it.

Both sign-ins send you back to the same page on the mat: “Return to Skink” in the middle in Georgia, with “to finish signing in.” below in quiet system type. It says where to go, not whether the sign-in worked.

If a sign-in fails, the question stays, or comes back, at the step where it can be tried again, with the address as it was typed. Both messages take the place of a line that was already there, so nothing moves. They're in ink, not orange: neither is a warning about what an AI stores.

**An AI that may store what you send** is a warning in orange, here, at the top of the list as soon as a saved choice loses its mark, and above a message that's waiting: "This AI may store your questions, the pages it reads and what Skink remembers about you." Choose another AI is the main button, and Use it anyway is beside it. For someone else's Otari server, Skink asks once, also in orange: "Skink can’t tell whether the AI at [address] stores your questions and pages. Use it anyway?" Not now is the main button there, in the chat and here, and Use it is beside it. ChatGPT's own line on the choice says what OpenAI says it does. It's in ink, like the other two.

Once a choice is made the list is back, and the box shows any download.

Afterwards the AI’s name is in “What’s next?” or, with a task open, in the corner of the list. For an online AI the current choice follows the name: “Otari · Quick” or “ChatGPT · Everyday”. Only those quiet words show until pressed. The box or corner then eases open without moving the words being typed or the page beside them, and the list can still scroll to its last row. With Reduce Motion it opens and closes at once. The site’s permission slider stays separate.

A rising wedge joins just the available stops, with a short upright mark at the one in use. ChatGPT starts at Everyday and can offer Quick and Deep; Otari starts at Quick and can offer Deep. There is no wedge with one choice or for the AI on this computer. Press a name, or press or drag on the wedge and let go. The keyboard moves the mark with the arrows and chooses with Enter; a screen reader hears the stop name. The picker eases shut when a choice succeeds, on pressing away or with Escape. A refused choice puts the mark back and says why it did not change. “Change AI” opens the choice of service, where the current provider’s card shows the exact model ID if known. Changing the stop keeps the task and page; it applies to subsequent messages, including after a restart.

**What's on its way** is a bar across the bottom of the box: the reply if a task is open, otherwise "What's next?". It goes from edge to edge and follows the box's corners. A bar that belongs to the box's edge is Skink speaking, apart from your own words. That's why it isn't a shape of its own inside the box.

Its words are at the left, where yours start, and the percent is at the right. It's 28px tall, 32px on a phone, and taller when larger text needs two lines. The fill is one solid green. Over it the same words are in the fill's own color, cut exactly where it ends, so they can be read at any percent.

Skink's AI and its memory share one bar. When an AI for this computer downloads first, the percent is of both together: "Downloading Skink’s AI", then "Downloading memory engine" for the last part. It only goes forward.

- **Downloading:** it fills, and a soft light goes along the fill. There's no percent while the size isn't known.
- **Starting:** it's full, with the light and no percent: "Starting memory engine".
- **Working:** it fades, and then the box takes its room back.
- **Failed:** the whole bar is red, with a few words and Try again in it. Color is never the only sign.

The box makes room with the one easing. In the open space it grows down, so the words you're typing stay where they are. Over a page with no task, the page makes room. With Reduce Motion nothing moves but the fill, in steps. In high contrast the words are plain, with a line under them for how much is here. A small window with a page open has no bar. Only messages that memory lost have a row in the list, under the tasks.

**When Skink's AI can't start,** a line above the list, or above the box with nothing open, says so, with one button after it. If Skink's own program is the problem, that's Try again, and only a second failure suggests downloading Skink again. If it's the sign-in, it's Sign in again, which opens the choice at that provider. If another copy of Skink is open, it says to quit that one, with Try again. It never blames a sign-in that works, and what was typed stays.

**When an answer stops early,** what was written stays, and the chat says why. One that ran out of room says "This answer was cut short." with Go on by the message box, which sends those words. When an online AI's service says no, the line by the box names the AI: "Otari needs you to sign in again." with Sign in again, "Otari turned this down." with Choose another AI, or "Otari turned this down because of a request limit. Try again later, or choose another AI." with the same button. ChatGPT gets the same words and buttons. Only when Otari explicitly reports insufficient credit, the line says "Otari says there isn't enough credit for this request." with Choose another AI. After another choice, Try again sends what was turned down. The service's own words never show.

**Notices** are short lines over the bottom of the page, for something that happened there. They leave after 8 seconds. One about a failure stays until you dismiss it. Of the three lines, at most two show failures, leaving room for a new notice. The second failure in a task counts any more that follow.

**The picture while Skink opens** is the only illustration, and it shows only while Skink is really loading. It's never held on screen for effect.

## Do's and Don'ts

- Do leave room empty.
- Do write short and plain, about what you wanted.
- Don't add a panel, card, divider, badge or second accent color. In the conversation, only a question and what Skink forgot have a box.
- Don't use sparkles, robots or glowing effects to mean AI.
- Don't make it look like a website. It's an app, and the website is inside it.
- Don't put color on Skink's part of the window to make it livelier. That's the page's job.
