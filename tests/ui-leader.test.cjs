"use strict";

// UI tests for the leader view (centre walkthrough), in headless Chromium against a local static server of this
// repo. Same harness as tests/ui-teacher.test.cjs: the edge function is never called (it is intercepted and
// answered with the fictional sample content and contract-shaped replies) and web fonts are blocked.
//   NODE_PATH=<testenv>/node_modules node --test tests/ui-leader.test.cjs
// UA_SHOTS = folder to save screenshots into (optional).

const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const JSZip = require("jszip");

const ROOT = path.join(__dirname, "..");
const SHOTS = process.env.UA_SHOTS || "";
const CONTENT = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/content.sample.json"), "utf8"));
const API_GLOB = "**/functions/v1/unified-assessor";
const PASSWORD = "open-sesame";
const STATE_KEY = "ua_state_v1";
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" };
const BUSY = "All AI providers are busy right now. Please try again in a minute.";
const NAMES = { centre: "Sunrise Centre", leaders: "Tan Mei Ling", k1: "K1 Honesty", n2: "N2 Joy", infants: "Infant Care Room" };

let server, browser, baseUrl;

before(async () => {
  server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/index.html`;
  browser = await chromium.launch();
});

after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

// ===== helpers =====
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (date) => new Date(`${date}T00:00:00`);
const addDays = (date, days) => { const d = day(date); d.setDate(d.getDate() + days); return iso(d); };
const TODAY = iso(new Date());
const TERM_START = addDays(TODAY, -((day(TODAY).getDay() + 6) % 7) - 14); // a Monday: today is in week 3
const inWeeks = (weeks) => addDays(TODAY, 7 * weeks);
const shown = (date) => day(date).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" });
const fid = (id) => `[data-fid="${id}"]`;

const json = (status, body) => ({
  status, contentType: "application/json", body: JSON.stringify(body),
  headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
});

// One priority per observation rated Not yet or Partly, as the server would send it.
function analyseReply(body) {
  const low = body.observations.filter((o) => o.rating < 2);
  return {
    summary: `Mock summary of ${body.observations.length} observations.`, model: "mock-model", fallbacksUsed: [],
    strengths: body.observations.filter((o) => o.rating === 2).slice(0, 4).map((o) => ({ text: `Mock strength for ${o.itemId}.`, itemIds: [o.itemId] })),
    priorities: low.slice(0, 3).map((o, i) => ({
      title: `Mock priority ${o.itemId}`, itemIds: [o.itemId], gap: `Mock gap for ${o.itemId}.`, why: "Mock reason.",
      actions: [{ text: `Mock action for ${o.itemId}.`, who: "Centre leader", weeks: i + 1 }],
    })),
  };
}

const DETAILS = { centre: NAMES.centre, term: "Term 1", year: "2027", leaders: NAMES.leaders, termStart: TERM_START };
const entry = (itemId, rating, more = {}) => ({ itemId, date: TODAY, className: "", level: "", rating, note: "", ...more });
const ENTRIES = [
  entry("F1.1", 0, { date: TERM_START, className: NAMES.k1, level: "preschool", note: "No photographs at the door." }),
  entry("F1.1", 1, { className: NAMES.n2, level: "preschool" }),
  entry("F3.3", 2, { className: NAMES.infants, level: "infant" }),
  entry("F2.1", 1, { date: "", note: "Display is from last term." }),
];
/** A saved state as the app would have left it in this browser. */
const VERSION = CONTENT.walkthrough.meta.version;
const savedState = (entries = [], details = DETAILS) => ({ v: 1, teacher: {}, leader: { checklist: VERSION, details, entries, plan: null } });

/**
 * opts.state: put in the browser's storage before the app starts (first load only, so reloads keep later work);
 * opts.analyse(body, attempt) → [status, body] overrides the analyse answer; opts.delayMs slows it down.
 */
async function newPage(opts = {}) {
  const context = await browser.newContext({
    viewport: { width: opts.width || 1100, height: 900 }, acceptDownloads: true, reducedMotion: opts.reducedMotion || "no-preference",
  });
  const page = await context.newPage();
  const errors = [], dialogs = [], calls = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); return dialog.accept(); });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  if (opts.state) {
    await page.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, [STATE_KEY, JSON.stringify(opts.state)]);
  }
  await page.route(API_GLOB, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill(json(204, {}));
    const body = JSON.parse(route.request().postData());
    calls.push(body);
    if (body.password !== PASSWORD) return route.fulfill(json(401, { error: "Incorrect password" }));
    if (body.action === "unlock") return route.fulfill(json(200, { ok: true, content: CONTENT }));
    if (opts.delayMs) await new Promise((resolve) => setTimeout(resolve, opts.delayMs));
    const attempt = calls.filter((c) => c.action === "analyse").length;
    const [status, reply] = opts.analyse ? opts.analyse(body, attempt) : [200, analyseReply(body)];
    return route.fulfill(json(status, reply));
  });
  await page.goto(baseUrl);
  return { page, context, calls, errors, dialogs };
}

async function unlock(page) {
  await page.fill("#gate-input", PASSWORD);
  await page.click("#gate-btn");
  await page.waitForSelector("#app:not(.hidden)");
}

/** Unlocks and opens the leader view, on the given step if any. */
async function openLeader(page, stepName) {
  await unlock(page);
  await page.click('.home-card[data-route="leader"]');
  await page.waitForSelector(".lv");
  if (stepName) await step(page, stepName);
}

const saved = async (page) => (await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STATE_KEY)).leader;
const step = (page, name) => page.click(fid(`step-${name}`));
const texts = (page, selector) => page.locator(selector).allTextContents();
const focused = (page) => page.evaluate(() => document.activeElement.dataset.fid);
const analyses = (calls) => calls.filter((c) => c.action === "analyse");
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };

/** Fills the open observation form; `values` = {date?, className?, level?, rating?, note?}. */
async function fillObservation(page, values) {
  if ("date" in values) await page.fill(fid("obs-date"), values.date);
  if ("className" in values) await page.fill(fid("obs-class"), values.className);
  if ("level" in values) await page.selectOption(fid("obs-level"), values.level);
  if ("rating" in values) await page.check(fid(`obs-rate-${values.rating}`));
  if ("note" in values) await page.fill(fid("obs-note"), values.note);
}

async function closing({ context, errors }) {
  await context.close();
  assert.deepStrictEqual(errors, [], "no script errors on the page");
}

// ===== tests =====
test("details save at once; the first day of term sets the week; the term plan shows ten weeks with the current one open", async () => {
  const ctx = await newPage();
  const { page } = ctx;
  await openLeader(page);
  assert.match(page.url(), /#leader$/);
  assert.strictEqual(await page.locator(".lv h1").textContent(), CONTENT.walkthrough.meta.title);
  assert.deepStrictEqual(await texts(page, ".lv-steps .tab-pill"), ["1 Details", "2 Term plan", "3 Observe", "4 Strategies", "5 Report"]);
  assert.strictEqual(await page.locator(`${fid("step-details")}[aria-current="step"]`).count(), 1, "a new walkthrough starts at the details");
  assert.match(await page.locator(".week-line").textContent(), /Add the first day of term/);

  for (const key of ["centre", "term", "year", "leaders", "termStart"]) await page.fill(fid(`ld-${key}`), DETAILS[key]);
  assert.strictEqual(await page.locator(".week-line").textContent(), "This is week 3 of the term.");
  assert.strictEqual(await focused(page), "ld-termStart", "the page is not redrawn under the date being typed");
  assert.deepStrictEqual((await saved(page)).details, DETAILS);
  await page.fill(fid("ld-termStart"), addDays(TODAY, 30));
  assert.match(await page.locator(".week-line").textContent(), /outside the ten weeks/);
  await page.focus(fid("ld-termStart"));
  await page.keyboard.type("030520270"); // a slip of the finger: the year stays at four digits, so the saved date stays readable
  assert.match((await saved(page)).details.termStart, /^\d{4}-\d{2}-\d{2}$/);
  await page.fill(fid("ld-termStart"), TERM_START);

  await page.click(fid("ld-start"));
  assert.strictEqual(await page.locator("details.week").count(), 10);
  assert.deepStrictEqual(await page.locator("details.week[open]").evaluateAll((nodes) => nodes.map((n) => n.dataset.week)), ["3"]);
  const current = page.locator("details.week.is-current");
  assert.strictEqual(await current.getAttribute("data-week"), "3");
  assert.match(await current.locator("summary").textContent(), /Week 3.*Materials and displays.*This week.*0 observations/s);
  assert.strictEqual(await current.locator(".note").textContent(), "Sample note for week 3.");
  assert.match(await page.locator('details.week[data-week="2"] summary').textContent(), /Classroom identity and layout, Materials and displays/);

  const flow = page.locator("details.flow");
  assert.strictEqual(await flow.evaluate((n) => n.open), false);
  await flow.locator("summary", { hasText: "How the walkthrough runs across the term" }).click();
  assert.deepStrictEqual(await texts(page, "details.flow h3"), ["Before the term", "Every day", "Every week", "Mid-term", "End of term"]);
  assert.match(await flow.textContent(), /Sample daily step two\./);
  assert.ok((await texts(page, ".lv .card > .note")).includes(CONTENT.walkthrough.meta.note), "the content's own note on how to record");
  await shot(page, "leader-term");

  await page.click(fid("week-3-F2"));
  assert.strictEqual(await page.locator(`${fid("area-F2")}[aria-pressed="true"]`).count(), 1);
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["F2.1", "F2.2"]);

  await page.reload();
  await page.waitForSelector("details.week"); // the first day of term is known, so straight to the term plan
  await step(page, "details");
  assert.strictEqual(await page.locator(fid("ld-centre")).inputValue(), NAMES.centre);
  assert.strictEqual(await page.locator(fid("ld-termStart")).inputValue(), TERM_START);
  await closing(ctx);
});

test("a focus area: add, list, edit and remove observations on an item; they survive a reload", async () => {
  const ctx = await newPage({ state: savedState() });
  const { page, dialogs } = ctx;
  await openLeader(page, "observe");
  assert.strictEqual(await page.locator(`${fid("area-F2")}[aria-pressed="true"]`).count(), 1, "opens on this week's focus area");
  await page.click(fid("area-F1"));
  assert.match(await page.locator(".section-intro").textContent(), /F1Classroom identity and layout.*Sample intent for F1\..*Structural.*Weeks 1-2, then spot checks/s);
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["F1.1", "F1.2"]);
  const card = page.locator('.item-card[data-item="F1.1"]');
  assert.strictEqual(await card.locator(".look-for li").count(), 2);
  // the headings are the content's; the link to the teachers' tool names its principle, not an item id
  assert.strictEqual(await card.locator(".look-label").textContent(), CONTENT.walkthrough.meta.lookForLabel);
  assert.strictEqual(await card.locator("details.links summary").textContent(), CONTENT.walkthrough.meta.linksLabel);
  await card.locator("details.links summary").click();
  assert.match(await card.locator("details.links dl").textContent(), /BEE Curious.*Sample principle 5.*Teachers' EDAPrinciple 1 \(A welcoming room\)$/s);
  await page.click(fid("area-F2"));
  assert.match(await page.locator('.item-card[data-item="F2.2"] details.links dl').textContent(), /Teachers' EDAPrinciple 2 \(A room that teaches\), Principle 3 \(Learning spaces\)$/);
  await page.click(fid("area-F3"));
  assert.deepStrictEqual(await page.locator(".item-card").evaluateAll((cards) => cards.map((c) => c.querySelectorAll(".look-for").length)), [1, 0, 1], "no look-for block on an item without one");
  assert.doesNotMatch(await page.locator('.item-card[data-item="F3.1"] details.links dl').textContent(), /Teachers' EDA/);
  assert.doesNotMatch(await page.locator(".lv").textContent(), /P\d\.\d/);
  await page.click(fid("area-F1"));

  // nothing but the rating is asked for
  await page.click(fid("add-F1.1"));
  assert.strictEqual(await focused(page), "obs-form");
  assert.strictEqual(await page.locator(fid("obs-date")).inputValue(), TODAY);
  assert.deepStrictEqual(await texts(page, ".obs-form .rate-face"), ["Not yet", "Partly", "Consistently"]);
  assert.deepStrictEqual(await page.locator(`${fid("obs-level")} option`).evaluateAll((nodes) => nodes.map((n) => n.value)), ["", "infant", "early", "preschool"]);
  await page.click(fid("obs-save"));
  assert.match(await page.locator(".obs-form .field-error").textContent(), /Choose a rating/);
  assert.deepStrictEqual((await saved(page)).entries, []);

  await fillObservation(page, { className: NAMES.k1, level: "preschool", rating: 1, note: "Class name is up, photographs are not." });
  await shot(page, "leader-form");
  await page.click(fid("obs-save"));
  const first = { id: "e1", itemId: "F1.1", date: TODAY, className: NAMES.k1, level: "preschool", rating: 1, note: "Class name is up, photographs are not." };
  assert.deepStrictEqual((await saved(page)).entries, [first]);
  assert.strictEqual(await page.locator(".obs-form").count(), 0);
  assert.strictEqual(await focused(page), "add-F1.1", "focus returns to the item's button");
  const row = card.locator('.obs[data-entry="e1"]');
  assert.strictEqual(await row.locator(".chip.rt-1").textContent(), "Partly");
  assert.strictEqual(await row.locator(".obs-where").textContent(), `${shown(TODAY)} · Week 3 · K1 Honesty · Preschool level (sample)`);
  assert.strictEqual(await row.locator(".obs-note").textContent(), first.note);

  // a second observation of the same item in another class; the class and level last used are offered; Enter saves
  await page.click(fid("add-F1.1"));
  assert.strictEqual(await page.locator(fid("obs-class")).inputValue(), NAMES.k1);
  assert.strictEqual(await page.locator(fid("obs-level")).inputValue(), "preschool");
  await fillObservation(page, { date: TERM_START, className: NAMES.n2, rating: 0 });
  await page.press(fid("obs-class"), "Enter");
  const second = { id: "e2", itemId: "F1.1", date: TERM_START, className: NAMES.n2, level: "preschool", rating: 0, note: "" };
  assert.deepStrictEqual((await saved(page)).entries, [first, second]);
  assert.match(await card.locator('.obs[data-entry="e2"]').textContent(), /Not yet.*Week 1 · N2 Joy/s);
  assert.strictEqual(await page.locator(`${fid("area-F1")} .tab-count`).textContent(), "2");
  await shot(page, "leader-observe");

  await page.click(fid("edit-e1"));
  assert.strictEqual(await page.locator(fid("obs-note")).inputValue(), first.note);
  assert.strictEqual(await page.locator(fid("obs-rate-1")).isChecked(), true);
  await fillObservation(page, { rating: 2, note: "Photographs are up now." });
  await page.click(fid("obs-save"));
  assert.deepStrictEqual((await saved(page)).entries, [{ ...first, rating: 2, note: "Photographs are up now." }, second]);
  await page.click(fid("edit-e2"));
  await page.click(fid("obs-cancel"));
  assert.strictEqual(await card.locator(".obs").count(), 2);

  await page.click(fid("remove-e2"));
  assert.strictEqual(dialogs.at(-1), "Remove this observation?");
  assert.deepStrictEqual((await saved(page)).entries.map((e) => e.id), ["e1"]);

  // an observation being written is not thrown away without asking
  await page.click(fid("add-F1.2"));
  await page.fill(fid("obs-note"), "Half-written.");
  await page.click(fid("add-F1.1"));
  assert.match(dialogs.at(-1), /not saved yet/);
  assert.strictEqual(await card.locator(".obs-form").count(), 1);
  await page.click(fid("obs-cancel"));

  await page.reload();
  await page.waitForSelector("details.week");
  assert.match(await page.locator("details.week.is-current summary").textContent(), /1 observation$/);
  await step(page, "observe");
  await page.click(fid("area-F1"));
  assert.match(await page.locator('.item-card[data-item="F1.1"] .obs').textContent(), /Consistently.*Photographs are up now\./s);
  await page.click(fid("next-area"));
  await page.click(fid("next-area"));
  assert.strictEqual(await page.locator(fid("to-plan")).count(), 1, "the last focus area leads on to the strategies");
  await page.click('.topbar-link[data-route="home"]');
  assert.strictEqual(await page.locator('.home-card[data-route="leader"] .saved-line').textContent(), "Sunrise Centre, Term 1: 1 observation recorded");
  await closing(ctx);
});

test("strategies: the request carries level and week and no names; the plan is editable and edits persist; a date range narrows it", async () => {
  const ctx = await newPage({ state: savedState(ENTRIES) });
  const { page, calls, dialogs } = ctx;
  await openLeader(page, "plan");
  assert.strictEqual(await page.locator(".counts").textContent(), "4 observations. 1 rated “Not yet”, 2 rated “Partly”.");
  assert.match(await page.locator(".ask-row .privacy").textContent(), /sent to an AI service, which may keep them.*names you typed are not sent.*Do not name children or staff/s);
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Suggest leadership strategies");

  await page.click(fid("ask"));
  await page.waitForSelector(fid("plan-leader-summary"));
  const [request] = analyses(calls);
  assert.deepStrictEqual(Object.keys(request).sort(), ["action", "lang", "observations", "password", "tool"]);
  assert.deepStrictEqual([request.tool, request.lang], ["walkthrough", "en"]);
  assert.deepStrictEqual(request.observations, [
    { itemId: "F1.1", rating: 0, note: "No photographs at the door.", level: "preschool", week: 1 },
    { itemId: "F1.1", rating: 1, level: "preschool", week: 3 },
    { itemId: "F3.3", rating: 2, level: "infant", week: 3 },
    { itemId: "F2.1", rating: 1, note: "Display is from last term." },
  ]);
  for (const name of [...Object.values(NAMES), "Term 1"]) assert.ok(!JSON.stringify(request).includes(name), `"${name}" is not in the request`);

  assert.strictEqual(await page.locator(fid("plan-leader-summary")).inputValue(), "Mock summary of 4 observations.");
  assert.strictEqual(await page.locator(fid("plan-leader-s1-text")).inputValue(), "Mock strength for F3.3.");
  assert.strictEqual(await page.locator(fid("plan-leader-p1-title")).inputValue(), "Mock priority F1.1");
  assert.strictEqual(await page.locator(fid("plan-leader-p1a1-who")).inputValue(), "Centre leader");
  assert.strictEqual(await page.locator(fid("plan-leader-p1a1-when")).inputValue(), inWeeks(1));
  const linked = page.locator(".priority").first().locator("details.linked");
  await linked.locator("summary").click();
  assert.match(await linked.locator("li").textContent(), /F1\.1 Each classroom entrance shows the class name/);
  await shot(page, "leader-plan");

  await page.fill(fid("plan-leader-p1a1-text"), "Look at the three entrances again on Monday's walk.");
  await page.fill(fid("plan-leader-p1a1-who"), "Level head");
  await page.fill(fid("plan-leader-summary"), "Edited summary.");
  await page.reload();
  await page.waitForSelector("details.week");
  await step(page, "plan");
  assert.strictEqual(await page.locator(fid("plan-leader-summary")).inputValue(), "Edited summary.");
  assert.strictEqual(await page.locator(fid("plan-leader-p1a1-text")).inputValue(), "Look at the three entrances again on Monday's walk.");
  assert.strictEqual(await page.locator(fid("plan-leader-p1a1-who")).inputValue(), "Level head");

  // between two dates: the counts follow at once and only those observations are sent (undated ones are left out)
  assert.strictEqual(await page.locator(".range-dates").isVisible(), false);
  await page.check(fid("range-dates"));
  await page.fill(fid("range-from"), TODAY);
  assert.strictEqual(await focused(page), "range-from");
  assert.strictEqual(await page.locator(".counts").textContent(), "2 observations between these dates. 0 rated “Not yet”, 1 rated “Partly”.");
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Suggest again");
  await page.click(fid("ask"));
  await page.waitForFunction(() => document.querySelector('[data-fid="plan-leader-summary"]')?.value === "Mock summary of 2 observations.");
  assert.match(dialogs.at(-1), /replaces the strategies below, including your edits/);
  assert.deepStrictEqual(analyses(calls)[1].observations.map((o) => o.itemId), ["F1.1", "F3.3"]);
  assert.strictEqual(await page.locator(fid("range-from")).inputValue(), TODAY, "the range is kept after the answer");

  await page.fill(fid("range-to"), addDays(TODAY, -1));
  assert.match(await page.locator(".lv .card").first().textContent(), /No observations fall between these dates/);
  assert.strictEqual(await page.locator(fid("ask")).count(), 0);
  await page.check(fid("range-all"));
  assert.match(await page.locator(".counts").textContent(), /^4 observations\./);
  await closing(ctx);
});

test("nothing recorded, everything consistent, or more than the AI takes: no request is made and the page says what to do", async () => {
  const many = [
    ...Array.from({ length: 150 }, () => entry("F1.2", 0, { date: TERM_START })),
    ...Array.from({ length: 51 }, () => entry("F2.2", 1)),
  ];
  const none = await newPage({ state: savedState() });
  await openLeader(none.page, "plan");
  assert.match(await none.page.locator(".lv .card").first().textContent(), /No observations are recorded yet/);
  await none.page.click(fid("go-observe"));
  assert.strictEqual(await none.page.locator(".item-card").count() > 0, true);
  await closing(none);

  const good = await newPage({ state: savedState([entry("F1.1", 2), entry("F3.1", 2)]) });
  await openLeader(good.page, "plan");
  assert.match(await good.page.locator(".callout.good").textContent(), /Everything you recorded is consistently in place\. Write your own strategies below\./);
  assert.strictEqual(await good.page.locator(fid("ask")).count(), 0);
  assert.strictEqual(await good.page.locator(".plan-empty .note").textContent(), "No strategies yet.");
  assert.strictEqual(await good.page.locator(fid("plan-leader-start")).textContent(), "Write the strategies myself");
  await good.page.click(fid("plan-leader-start"));
  await good.page.fill(fid("plan-leader-summary"), "Keep the entrances current.");
  assert.strictEqual((await saved(good.page)).plan.summary, "Keep the entrances current.");
  assert.strictEqual(analyses(good.calls).length, 0);
  await closing(good);

  const full = await newPage({ state: savedState(many) });
  await openLeader(full.page, "plan");
  assert.match(await full.page.locator(".counts").textContent(), /^201 observations\. 150 rated “Not yet”, 51 rated “Partly”\.$/);
  assert.match(await full.page.locator(".callout").textContent(), /up to 200 observations at a time\. Choose two dates/);
  assert.strictEqual(await full.page.locator(fid("ask")).count(), 0);
  await full.page.check(fid("range-dates"));
  await full.page.fill(fid("range-from"), TODAY);
  await full.page.click(fid("ask"));
  await full.page.waitForSelector(fid("plan-leader-summary"));
  assert.strictEqual(analyses(full.calls)[0].observations.length, 51);
  await step(full.page, "term");
  assert.match(await full.page.locator('details.week[data-week="1"] summary').textContent(), /150 observations$/);
  await closing(full);

  // 51 notes of 800 characters are more than the server reads in one request (40,000 characters)
  const wordy = [...Array.from({ length: 50 }, () => entry("F1.2", 1, { date: TERM_START, note: "n".repeat(800) })), entry("F2.2", 0, { note: "n".repeat(800) })];
  const long = await newPage({ state: savedState(wordy) });
  await openLeader(long.page, "plan");
  assert.match(await long.page.locator(".callout").textContent(), /The notes in these observations are too long to analyse in one go\. Choose two dates with fewer observations between them\./);
  assert.strictEqual(await long.page.locator(fid("ask")).count(), 0);
  await long.page.check(fid("range-dates"));
  await long.page.fill(fid("range-to"), addDays(TODAY, -1));
  await long.page.click(fid("ask"));
  await long.page.waitForSelector(fid("plan-leader-summary"));
  assert.strictEqual(analyses(long.calls).length, 1);
  assert.strictEqual(analyses(long.calls)[0].observations.length, 50);
  await closing(long);
});

test("busy providers: a spinner while waiting, the observations are kept, Try again works; a refused password returns to the gate", async () => {
  const answers = { 1: [502, { error: BUSY }], 3: [401, { error: "Incorrect password" }] };
  const ctx = await newPage({ state: savedState(ENTRIES), delayMs: 400, analyse: (body, attempt) => answers[attempt] || [200, analyseReply(body)] });
  const { page } = ctx;
  await openLeader(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(".busy-line .spinner");
  assert.match(await page.locator(".busy-line").textContent(), /up to a minute/);
  assert.strictEqual(await page.locator(fid("ask")).count(), 0, "no second request while one is running");
  await page.waitForSelector(".error-banner");
  assert.match(await page.locator(".error-banner").textContent(), /AI providers are busy right now\. Your observations are kept/);
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Try again");
  assert.strictEqual(await focused(page), "ask", "focus returns to the button");
  assert.strictEqual((await saved(page)).entries.length, ENTRIES.length);
  await page.click(fid("ask"));
  await page.waitForSelector(fid("plan-leader-summary"));
  assert.strictEqual(await page.locator(".error-banner").count(), 0);

  await page.click(fid("ask"));
  await page.waitForSelector("#gate:not(.hidden)");
  assert.strictEqual(await page.locator("#view").textContent(), "");
  assert.strictEqual((await saved(page)).plan.summary, "Mock summary of 4 observations.");
  await unlock(page);
  await page.waitForSelector(".lv");
  assert.strictEqual(await page.locator(".busy-line").count(), 0);
  await step(page, "plan");
  assert.strictEqual(await page.locator(".lv .error-banner").count(), 0, "no error is left over once the password is accepted");
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Suggest again");
  await closing(ctx);
});

test("Start a new term: a reply still on its way is dropped, and the date range goes back to all observations", async () => {
  const ctx = await newPage({ state: savedState(ENTRIES), delayMs: 700 });
  const { page } = ctx;
  await openLeader(page, "plan");
  await page.check(fid("range-dates"));
  await page.fill(fid("range-from"), TERM_START);
  await page.fill(fid("range-to"), TODAY);
  assert.match(await page.locator(".counts").textContent(), /^3 observations between these dates/);
  await page.click(fid("ask"));
  await page.waitForSelector(".busy-line");
  await step(page, "files");
  await page.click(fid("start-new"));
  await step(page, "plan");
  assert.strictEqual(await page.locator(".busy-line").count(), 0, "the new term is not shown as being analysed");
  assert.strictEqual(await page.locator(fid("range-all")).isChecked(), true);
  assert.strictEqual(await page.locator(fid("range-from")).inputValue(), "");
  await page.waitForTimeout(1200); // the old reply lands
  const { entries, plan } = await saved(page);
  assert.deepStrictEqual([entries, plan], [[], null]);
  assert.strictEqual(await page.locator(".lv .error-banner").count(), 0);
  assert.strictEqual(await page.locator(fid("plan-leader-summary")).count(), 0);
  await closing(ctx);
});

test("observations of items that are no longer in the checklist are listed and can be removed; Next focus area moves focus to the top", async () => {
  const gone = [entry("F1.1", 1, { note: "Kept note." }), entry("F9.9", 0, { className: NAMES.k1, note: "Orphan note." }), entry("F1.3", 2)];
  const ctx = await newPage({ state: savedState(gone) });
  const { page, dialogs } = ctx;
  await openLeader(page, "observe");
  const retired = page.locator("details.retired");
  assert.strictEqual(await retired.locator("summary").textContent(), "2 observations of items no longer in the checklist");
  await retired.locator("summary").click();
  assert.match(await retired.locator('.obs[data-entry="e2"]').textContent(), /F9\.9.*Not yet.*K1 Honesty.*Orphan note\./s);
  assert.strictEqual(await retired.locator(fid("edit-e2")).count(), 0, "there is no item to edit them against");
  await page.click(fid("remove-e3"));
  assert.strictEqual(dialogs.at(-1), "Remove this observation?");
  assert.deepStrictEqual((await saved(page)).entries.map((e) => e.id), ["e1", "e2"]);
  assert.strictEqual(await page.locator("details.retired summary").textContent(), "1 observation of items no longer in the checklist");
  assert.strictEqual(await focused(page), "retired", "the list stays open, with focus on its heading");
  await page.click(fid("remove-e2"));
  assert.strictEqual(await page.locator("details.retired").count(), 0);
  assert.deepStrictEqual((await saved(page)).entries.map((e) => e.itemId), ["F1.1"]);

  await page.click(fid("area-F1"));
  await page.focus(fid("next-area"));
  await page.keyboard.press("Enter");
  assert.strictEqual(await focused(page), "area-F2");
  const chipTop = await page.locator(fid("area-F2")).evaluate((n) => n.getBoundingClientRect().top);
  assert.ok(chipTop >= 0 && chipTop < 900, `the focused chip is in view (top ${chipTop})`);
  await page.keyboard.press("Enter");
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["F2.1", "F2.2"], "a second Enter does not skip the focus area");
  await closing(ctx);
});

test("work saved against an earlier checklist is set apart: not under today's items, not counted, not sent, and still in the report", async () => {
  // as an earlier version of the app left it: no checklist stamp, entries on ids that today's checklist also uses
  const old = [entry("F1.1", 0, { className: NAMES.k1, note: "Old checklist note." }), entry("F2.1", 1), entry("F9.9", 2)];
  const state = savedState(old);
  delete state.leader.checklist;
  state.leader.plan = {
    createdOn: TODAY, model: "", summary: "Old summary.", strengths: [],
    priorities: [{ title: "Old priority", itemIds: ["F1.1"], gap: "G.", why: "W.", actions: [{ text: "Do it.", who: "Centre leader", byWhen: "" }] }],
  };
  const ctx = await newPage({ state });
  const { page, calls } = ctx;
  await openLeader(page, "term");
  const kept = await saved(page);
  assert.strictEqual(kept.checklist, VERSION);
  assert.deepStrictEqual(kept.entries.map((e) => e.itemId), ["v1-F1.1", "v1-F2.1", "F9.9"]);
  assert.deepStrictEqual(kept.plan.priorities[0].itemIds, ["v1-F1.1"]);
  assert.deepStrictEqual([...new Set(await texts(page, ".week .tab-count"))], ["0 observations"], "nothing is counted in the term plan");

  await step(page, "observe");
  await page.click(fid("area-F1"));
  assert.deepStrictEqual(await texts(page, ".section-chips .tab-count"), ["0", "0", "0"]);
  assert.strictEqual(await page.locator('.item-card[data-item="F1.1"]').count(), 1);
  assert.strictEqual(await page.locator('.item-card[data-item="F1.1"] .obs').count(), 0, "the old note is not under today's F1.1");
  const retired = page.locator("details.retired");
  assert.strictEqual(await retired.locator("summary").textContent(), "3 observations of items no longer in the checklist");
  assert.match(await retired.textContent(), /earlier version/);
  await retired.locator("summary").click();
  assert.match(await retired.locator('.obs[data-entry="e1"]').textContent(), /v1-F1\.1.*Not yet.*K1 Honesty.*Old checklist note\./s);

  await step(page, "plan");
  assert.match(await page.locator(".lv").textContent(), /No observations are recorded yet/);
  assert.strictEqual(await page.locator(fid("ask")).count(), 0);
  assert.strictEqual(analyses(calls).length, 0);
  const planText = await page.locator(".lv").textContent();
  assert.ok(planText.includes("v1-F1.1"), "the old plan links to the retired key");
  assert.ok(!planText.includes(CONTENT.walkthrough.focusAreas[0].items[0].text), "and does not show today's statement for it");

  // a new observation is recorded against today's checklist and stays there after a reload
  await step(page, "observe");
  await page.click(fid("area-F1"));
  await page.click(fid("add-F1.1"));
  await fillObservation(page, { rating: 0 });
  await page.click(fid("obs-save"));
  await page.reload();
  await page.waitForSelector("details.week");
  await step(page, "observe");
  assert.deepStrictEqual((await saved(page)).entries.map((e) => e.itemId), ["v1-F1.1", "v1-F2.1", "F9.9", "F1.1"]);
  assert.deepStrictEqual(await texts(page, ".section-chips .tab-count"), ["1", "0", "0"]);

  // a progress file from the earlier checklist is set apart when it is opened; Start a new term leaves a stamped, empty part
  await step(page, "files");
  const file = { app: "agape-assessor", v: 1, who: "leader", data: { details: DETAILS, entries: [entry("F3.3", 0)], plan: null } };
  await page.setInputFiles("#lv-file", { name: "old.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  await page.waitForSelector(".callout.good");
  assert.deepStrictEqual((await saved(page)).entries.map((e) => e.itemId), ["v1-F3.3"]);
  await page.click(fid("start-new"));
  const cleared = await saved(page);
  assert.deepStrictEqual([cleared.checklist, cleared.entries.length], [VERSION, 0]);
  assert.deepStrictEqual(ctx.errors, []);
  await closing(ctx);
});

test("progress file: save, start a new term, open again; a wrong file is refused", async () => {
  const ctx = await newPage({ state: savedState(ENTRIES) });
  const { page, dialogs } = ctx;
  await openLeader(page, "files");
  assert.match(await page.locator(".lv").textContent(), /saved in this browser on this device only/);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(fid("save-file"))]);
  assert.strictEqual(download.suggestedFilename(), `Centre Walkthrough 2027 progress - Sunrise Centre - ${TODAY}.json`);
  const filePath = await download.path();
  const file = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.deepStrictEqual([file.app, file.v, file.who, file.data.entries.length], ["agape-assessor", 1, "leader", 4]);

  await page.click(fid("start-new"));
  assert.match(dialogs.at(-1), /Save a progress file first.*Start a new term\?$/s);
  const cleared = await saved(page);
  assert.deepStrictEqual([cleared.entries, cleared.plan, cleared.details.centre, cleared.details.termStart], [[], null, "", ""]);
  assert.strictEqual(await page.locator(fid("ld-centre")).inputValue(), "", "back at empty details");

  await step(page, "files");
  await page.setInputFiles("#lv-file", { name: "progress.json", mimeType: "application/json", buffer: fs.readFileSync(filePath) });
  await page.waitForSelector(".callout.good");
  assert.match(await page.locator(".callout.good").textContent(), /Progress file opened/);
  assert.deepStrictEqual(await saved(page), file.data);

  const wrong = [
    [JSON.stringify({ app: "something-else" }), /could not be opened\. This is not a progress file from this app/],
    [JSON.stringify({ app: "agape-assessor", v: 1, who: "teacher", data: {} }), /could not be opened\. This is a classroom assessment progress file/],
    [JSON.stringify({ app: "agape-assessor", v: 1, who: "leader", data: { entries: [{ itemId: "F1.1", rating: 7 }] } }), /could not be opened\. This progress file is damaged/],
  ];
  for (const [text, message] of wrong) {
    await page.setInputFiles("#lv-file", { name: "other.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await page.waitForSelector(".lv .error-banner");
    assert.match(await page.locator(".lv .error-banner").textContent(), message);
    await step(page, "files"); // clears the message
  }
  assert.match(dialogs.at(-1), /Opening a progress file replaces the walkthrough/);
  assert.deepStrictEqual(await saved(page), file.data);
  await closing(ctx);
});

test("the report downloads as a .docx that holds the observations and the edited strategy", async () => {
  const ctx = await newPage({ state: savedState(ENTRIES) });
  const { page } = ctx;
  await openLeader(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(fid("plan-leader-summary"));
  await page.fill(fid("plan-leader-p1a1-text"), "Pair the two nursery rooms for ten minutes on Thursday.");
  await page.click(fid("to-files"));
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(fid("download"))]);
  assert.strictEqual(download.suggestedFilename(), `Centre Walkthrough 2027 - Sunrise Centre - Term 1 - ${TODAY}.docx`);
  const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()));
  const xml = await zip.file("word/document.xml").async("string");
  assert.ok(xml.includes("Pair the two nursery rooms for ten minutes on Thursday."), "the edited action is in the document");
  assert.ok(xml.includes("No photographs at the door."), "the observation notes are in the document");
  await page.waitForFunction(() => document.querySelector('[data-fid="download"]')?.textContent === "Download report (.docx)");
  assert.strictEqual(await page.locator(".lv .error-banner").count(), 0);
  await closing(ctx);
});

test("phone at 380 px: nothing overflows and the ratings are large targets; keyboard and reduced motion work", async () => {
  const ctx = await newPage({ width: 380, reducedMotion: "reduce", state: savedState(ENTRIES) });
  const { page } = ctx;
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await openLeader(page);
  assert.ok(await overflow() <= 0, "term plan fits");
  await shot(page, "leader-term-380");
  await step(page, "details");
  assert.ok(await overflow() <= 0, "details fit");
  await step(page, "observe");
  await page.click(fid("area-F1"));
  assert.ok(await overflow() <= 0, "focus area fits");

  // the whole observation from the keyboard: open, rate with the arrow keys, save with Enter
  await page.focus(fid("add-F1.2"));
  await page.keyboard.press("Enter");
  assert.strictEqual(await focused(page), "obs-form");
  assert.strictEqual(await page.locator(".obs-form fieldset legend").textContent(), "Rating for F1.2");
  const faces = await page.locator(".obs-form .rate-face").evaluateAll((nodes) => nodes.map((n) => { const r = n.getBoundingClientRect(); return [r.width, r.height]; }));
  for (const [width, height] of faces) assert.ok(width >= 120 && height >= 48, `rating target ${width} x ${height}`);
  assert.ok(await overflow() <= 0, "observation form fits");
  await page.focus(fid("obs-rate-0"));
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  assert.strictEqual(await focused(page), "obs-rate-1");
  const outline = await page.locator(`${fid("obs-rate-1")} + .rate-face`).evaluate((n) => getComputedStyle(n).outlineStyle);
  assert.strictEqual(outline, "solid", "the focused rating shows a focus ring");
  await shot(page, "leader-form-380");
  await page.focus(fid("obs-class"));
  await page.keyboard.press("Enter");
  assert.deepStrictEqual((await saved(page)).entries.at(-1), { id: "e5", itemId: "F1.2", date: TODAY, className: "", level: "", rating: 1, note: "" });
  assert.strictEqual(await focused(page), "add-F1.2");
  assert.ok(await overflow() <= 0, "recorded observations fit");
  await shot(page, "leader-observe-380");

  await step(page, "plan");
  await page.check(fid("range-dates"));
  assert.ok(await overflow() <= 0, "strategies fit");
  await page.check(fid("range-all"));
  await page.click(fid("ask"));
  await page.waitForSelector(fid("plan-leader-summary"));
  assert.ok(await overflow() <= 0, "plan fits");
  await shot(page, "leader-plan-380");
  await step(page, "files");
  assert.ok(await overflow() <= 0, "files fit");
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);
  assert.strictEqual(running, 0, "no animation runs with reduced motion");
  await closing(ctx);
});
