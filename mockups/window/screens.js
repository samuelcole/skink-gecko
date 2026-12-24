// The address after # names a screen, then any of dark, end, bar, working, hover and keys (moving by keyboard): index.html#permission-dark. See SCREENS at the end.
const $ = s => document.querySelector(s), caret = '<i class="caret"></i>';
const acts = (...names) => `<div class="acts">${names.map((n, i) => `<button class="${i ? "" : "strong"}">${n}</button>`).join("")}</div>`;
const X = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9"/></svg>';
const offer = text => `<div class="pick"><button class="start">${text}</button><button class="no" aria-label="Dismiss: ${text}">${X}</button></div>`;
const row = (name, status = "", {on, done, dot, kind = "", actions} = {}) => `<div class="row${on ? " on" : ""}${done ? " done" : ""}"><i class="tick"></i><p>${name}</p>${dot && !on ? '<i class="dot"></i>' : ""}<div class="second ${kind}">${actions ? acts(...actions) : status}</div></div>`;
const entry = (q, a, quote, site, last) => `<div class="entry${last ? " new" : ""}"><p class="q">${q}</p>${a ? `<p class="a">${a}</p>` : ""}${quote ? `<button class="note">“${quote}”<span>${site}</span></button>` : ""}</div>`;

const PASTA = "Find a simple weeknight pasta recipe and open it.", NEWS = "Open today’s top news story and sum it up in three lines.", BOOK = "Find a well-reviewed book to read this weekend.";
const MARROW = "What does “suck out all the marrow of life” mean?", POTTERY = "Hold two places in Saturday’s pottery class", pots = "oldriverpots.example", asks = {kind: "ask", dot: true};
const list = (open, working) => row(MARROW, "", {on: open == 1}) + row("Find a pasta recipe", working ? "Waiting for its turn…" : "Working…") + row(POTTERY, working ? "Working…" : "Needs your answer", working ? {on: open == 3} : {...asks, on: open == 3}) + row("Renew passport") + row("Fold the laundry") + offer(NEWS);
const first = entry(POTTERY, "The next Saturday class is on 9 January, 10 to 1. It’s for beginners. Is that the one?");
const held = entry("yes, that one", "Two places are left, at $48 each. Holding them needs a phone number. Which one should I give?", "Two places left", pots, true);
const one = (title, answer, quote, site) => ({side: row(title, "", {on: true}) + row("Find a pasta recipe", "Working…") + row(POTTERY, "Needs your answer", asks) + row("Renew passport") + row("Fold the laundry"), address: site, said: entry(title, answer, quote, site, true)});

const others = row("Find a pasta recipe", "Working…") + row("Renew passport") + row("Fold the laundry") + offer(NEWS) + offer("Find a well-reviewed book to read this weekend.");
const visited = row("Old River Pots", "", {on: true}) + others, asked = row("should i ask my boss for a promotion", "", {on: true}) + others;
const BOSS = entry("should i ask my boss for a promotion", "Yes. Your boss may not know you want one until you say so, and asking gives you both something to work toward even if the answer is “not yet”.</p><p class=\"a\">What have you done this year that you’d most want them to remember?", "", "", true);
const LATER = entry("i ran the move to the new office, and i’ve been training the two new people", "Lead with the training. The move shows you can run something big, but it’s over. Teaching people is work you’re still doing, and it’s closer to the job you want.") + entry("what if she says there’s no money", "Then ask for two things that don’t cost any today: what she’d need to see from you, and a date to talk about it again. Write both down and send them to her afterwards, so it doesn’t rest on memory.</p><p class=\"a\">When do you next have time with her alone?", "", "", true);
const potsPage = {page: "pots", side: list(3), address: pots, said: first + held};
const start = {open: true, under: offer(PASTA) + offer(NEWS) + offer(BOOK), ai: ["Skink’s AI: not set up yet", "Set up"]};
const SCREENS = {
  // First start, a new task, and what happens between
  start,
  typing: {...start, words: "Plan dinner for six on Friday"},
  long: {...start, words: "Find a cabin within two hours of here for the second weekend in January, with a wood stove and room for the dog"},
  // Pressing Go: no page yet, so nothing but the box is in the middle. The page arrives later, by itself.
  glide: {task: true, side: row(POTTERY, "Working…", {on: true}) + offer(PASTA) + offer(NEWS) + offer(BOOK), under: start.under, words: POTTERY, glide: .5, said: entry(POTTERY, "", "", "", true), busy: true},
  newtask: {open: true, side: list()},
  // Once On this Mac is chosen, the list is back with the download in it. The choice itself is in choice.html.
  download: {open: true, side: row(PASTA, "Downloading 50%. Starts when done.") + offer(NEWS) + offer(BOOK), tall: true, ai: ["Downloading 50%", "Cancel"]},
  // A task with its page
  pots: potsPage,
  reply: {...potsPage, reply: "use 555 0142"},
  permission: {...potsPage, said: first + entry("yes, that one", "Two places are left, at $48 each. Holding them needs a phone number. Which one should I give?") + entry("use 555 0142", "", "", "", true),
    permission: {tool: "book_class", site: pots, input: {date: "9 January", places: 2, phone: "555 0142"}}},
  notice: {...potsPage, notices: [["glaze-chart.pdf", "didn’t download.", true], ["class-notes.pdf", "downloaded to Downloads."]]},
  states: {...potsPage, side: row("Plan a birthday walk", "Ready", {kind: "ready", dot: true}) + row("Find a pasta recipe", "", {actions: ["Stop", "Edit", "Remove"]}) + row(POTTERY, "Needs your answer", {...asks, on: true}) + row("Compare train times to the coast", "Waiting for its turn…") + row("Translate Oma’s letter", "This didn’t work.") + row("Look up seed swaps", "Stopped.") + row("Renew passport") + row("Return library books", "", {done: true}) + offer(NEWS)},
  // A page opened from its address, with nothing said yet. Its row says the address until the page's title arrives.
  page: {page: "pots", side: visited, address: pots, said: ""},
  // A conversation with no page, in the open space
  chat: {task: true, side: asked, address: "", said: BOSS, layout: "openchat", opens: true},
  chatlong: {task: true, side: asked, address: "", said: BOSS.replace(" new", "") + LATER, layout: "openchat"},
  walden: {page: "walden", side: list(1), address: "gutenberg.org/files/205/205-h/205-h.htm", said: entry(MARROW, "To get everything out of life that it has to give. Thoreau’s fear was reaching the end and finding he had missed it.", "discover that I had not lived", "gutenberg.org") + entry("why the woods though?", "To clear away everything he didn’t need, and see what was left.", "to front only the essential facts of life", "gutenberg.org", true)},
  night: {page: "night", ...one("When is the next moonless walk?", "Friday 8 January. Meet at the lower gate at 7. It’s free.", "Friday 8 January, no moon", "lanternhill.example")},
  pale: {page: "pale", ...one("Does the sea grey linen come wider?", "Yes, up to 280 cm. It’s $26 a metre.", "140 or 280 cm wide", "flaxandtide.example")},
  mail: {page: "mail", ...one("What should I wear on Saturday?", "Something you don’t mind getting muddy, and an apron if you have one.", "bring an apron if you have one", "mail.example")},
};

const [name, ...flags] = (location.hash.slice(1) || "start").split("-"); const s = SCREENS[name] ?? SCREENS.start, working = flags.includes("working") || !!s.busy, sheet = $(".sheet"), box = $(".box");
if (flags.includes("dark")) document.body.classList.add("dark");
$(".side").innerHTML = working && !s.busy ? list(3, true) : (s.side ?? "");
if (s.tall) document.querySelectorAll(".row .second").forEach(e => { if (e.textContent.length > 26) e.style.height = "auto"; });
const [ai, change] = s.ai ?? ["On this Mac", "Change"];
$(".ai").innerHTML = `${ai}<button class="strong" aria-label="${change}: where Skink’s AI runs">${change}</button>`;
$(".under").innerHTML = s.under ?? "";

function show(p) { // where the box is, and what is fading in or out around it
  box.style.setProperty("--p", p);
  const moving = p > 0 && p < 1;
  box.classList.toggle("gliding", moving); box.classList.toggle("at-top", p === 1);
  $(".under").style.opacity = Math.max(0, 1 - 2 * p); $(".under").inert = p > 0;
  if (s.glide || moving) { for (const e of [$(".side"), sheet, $(".talk")]) e.style.opacity = Math.max(0, 2 * p - .6); $(".words").style.opacity = p === 1 ? 1 : Math.max(0, 1 - 1.4 * p); }
}
function type(text) {
  box.classList.toggle("empty", !text); box.classList.toggle("typed", !!text); box.classList.remove("address");
  $(".words").innerHTML = text ? text + caret : caret + "What’s next?";
}
function address(text) { box.classList.remove("empty", "typed"); box.classList.add("address"); $(".words").textContent = text; }
if (s.open || s.glide) type(s.words); else if (s.address !== undefined) address(s.address);
if (s.layout) document.body.classList.add(s.layout);
if (s.glide) { show(0); box.style.setProperty("--h0", box.offsetHeight + "px"); }
show(s.glide ?? (s.open ? 0 : 1));

if (flags.includes("hover") || flags.includes("keys")) $(".under .pick:nth-child(2)")?.classList.add(flags.includes("keys") ? "keys" : "hover");
if (s.page || s.task) {
  $(".talk").hidden = false; sheet.hidden = !s.page;
  const text = s.reply ?? "", ask = s.permission;
  $(".talk").innerHTML = `<div class="said">${s.said}</div>` + (ask ? `<div class="ask-first" role="group"><p>The agent wants to use <b>${ask.tool}</b> on <b>${ask.site}</b>.</p><dl>${Object.entries(ask.input).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl><div><button class="main">Allow once</button><button class="plain">Deny</button></div></div>` : "")
    + `<div class="status">${working ? "Working…" : ""}</div><div class="composer"><div class="field">${text ? text + caret : ""}</div><div class="btns"><button>${text ? "Clear" : "Complete"}</button><button class="${working ? "" : "off"}">Stop</button><button class="send${text ? "" : " off"}">Send</button></div></div>`;
  $(".notices").innerHTML = (s.notices ?? []).map(([n, t, failed]) => `<div class="notice"><span><bdi>${n}</bdi> ${t}</span>${failed ? '<button class="strong">Dismiss</button>' : ""}</div>`).join("");
  if (s.page) $("iframe").src = s.page + ".html#" + flags.join("-");
}
addEventListener("message", e => { sheet.classList.toggle("whole", !e.data.more); setTimeout(() => document.body.classList.add("ready"), 100); });
addEventListener("hashchange", () => location.reload());

// Live: open #chat and press Enter to see a page open beside the conversation. Instant under Reduce Motion.
if (s.opens) addEventListener("keydown", function settle(e) {
  if (e.key !== "Enter") return;
  removeEventListener("keydown", settle);
  const composer = $(".composer"), a = composer.getBoundingClientRect();
  document.body.classList.remove(s.layout);
  sheet.hidden = false; $("iframe").src = "pots.html"; address(pots);
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) return;
  // The page fades in, the words fade across, and only the reply travels.
  const b = composer.getBoundingClientRect(), ease = {duration: 300, easing: "cubic-bezier(.3,.7,.2,1)"}, box = r => ({position: "fixed", margin: 0, left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px"});
  sheet.animate({opacity: [0, 1]}, ease); $(".said").animate({opacity: [0, 1]}, {duration: 200, delay: 100, fill: "backwards"}); composer.animate([box(a), box(b)], ease);
});
// Live: open #glide and press Enter to see the box travel. Stiffness 400, damping 40; instant under Reduce Motion.
if (s.glide) addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  const end = () => { address(""); show(1); $(".words").style.opacity = 1; };
  if (matchMedia("(prefers-reduced-motion:reduce)").matches) return end();
  type(s.words); const from = performance.now();
  requestAnimationFrame(function step(now) { const t = Math.max(0, now - from) / 1000, p = 1 - (1 + 20 * t) * Math.exp(-20 * t); if (p > .998) return end(); show(p); requestAnimationFrame(step); });
});
