"use strict";

// UI tests for the app shell, the teacher view and the plan editor, in headless Chromium against a local static
// server of this repo. The edge function is never called: it is intercepted and answered with the fictional
// sample content and contract-shaped replies. Web fonts are blocked, so nothing leaves this machine.
//   NODE_PATH=<testenv>/node_modules node --test tests/ui-teacher.test.cjs
// UA_SHOTS = folder to save screenshots into (optional).
// While js/report-docx.js is not written yet, a stand-in UAReport (same interface, built with the docx library
// the page already loads) is put in the page so that the download path can still be tested.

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
const HAS_REPORT = fs.existsSync(path.join(ROOT, "js/report-docx.js"));
const API_GLOB = "**/functions/v1/unified-assessor";
const PASSWORD = "open-sesame";
const STATE_KEY = "ua_state_v1";
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" };
const BUSY = "All AI providers are busy right now. Please try again in a minute.";
const NAMES = { centre: "Sunrise Centre", className: "K1 Honesty", teachers: "Tan Mei Ling", partner: "Lim Ah Kow" };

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
const TODAY = iso(new Date());
const inWeeks = (weeks) => { const d = new Date(); d.setDate(d.getDate() + 7 * weeks); return iso(d); };
const fid = (id) => `[data-fid="${id}"]`;

const json = (status, body) => ({
  status, contentType: "application/json", body: JSON.stringify(body),
  headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
});

// One priority per item rated Not yet or Partly, as the server would send it.
function analyseReply(body) {
  const low = body.observations.filter((o) => o.rating < 2);
  return {
    summary: `Mock summary in ${body.lang}.`, model: "mock-model", fallbacksUsed: [],
    strengths: body.observations.filter((o) => o.rating === 2).slice(0, 4).map((o) => ({ text: `Mock strength for ${o.itemId}.`, itemIds: [o.itemId] })),
    priorities: low.slice(0, 3).map((o, i) => ({
      title: `Mock priority ${o.itemId}`, itemIds: [o.itemId], gap: `Mock gap for ${o.itemId}.`, why: "Mock reason.",
      actions: [{ text: `Mock action for ${o.itemId}.`, who: "Class teacher", weeks: i + 1 }],
    })),
  };
}

// The stand-in report lists what the snapshot holds, so the test can find the edited action in the .docx.
function standInReport() {
  window.UAReport = {
    async build(kind, snapshot) {
      const D = window.docx;
      const plan = snapshot.state.plan;
      const lines = [`${kind} ${snapshot.lang} ${snapshot.today}`, ...(plan ? plan.priorities.flatMap((p) => p.actions.map((a) => a.text)) : [])];
      return D.Packer.toBlob(new D.Document({ sections: [{ children: lines.map((text) => new D.Paragraph({ children: [new D.TextRun(text)] })) }] }));
    },
  };
}

/** opts.analyse(body, attempt) → [status, body] overrides the analyse answer; opts.delayMs slows it down. */
async function newPage(opts = {}) {
  const context = await browser.newContext({
    viewport: { width: opts.width || 1100, height: 900 }, acceptDownloads: true, reducedMotion: opts.reducedMotion || "no-preference",
  });
  const page = await context.newPage();
  const errors = [], dialogs = [], calls = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("dialog", (dialog) => { dialogs.push(dialog.message()); return dialog.accept(); });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  for (const file of opts.missing || []) await page.route(`**/js/${file}`, (route) => route.fulfill({ status: 404, body: "" }));
  if (!HAS_REPORT && !opts.noReport) await page.addInitScript(standInReport);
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

const saved = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STATE_KEY);
const step = (page, name) => page.click(fid(`step-${name}`));
const texts = (page, selector) => page.locator(selector).allTextContents();
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };

/** Unlocks, opens the teacher view, fills the details and starts the assessment. */
async function startAssessment(page, level = "preschool", details = { className: NAMES.className }) {
  await unlock(page);
  await page.click('.home-card[data-route="teacher"]');
  for (const [key, value] of Object.entries(details)) {
    if (key === "partner") await page.check(fid("d-mode-peer"));
    await page.fill(fid(`d-${key}`), value);
  }
  await page.selectOption(fid("d-level"), level);
  await page.click(fid("start"));
  await page.waitForSelector(".item-card");
}

async function rate(page, itemId, value, note) {
  const section = itemId.split(".")[0];
  if (!(await page.locator(`.item-card[data-item="${itemId}"]`).count())) await page.click(fid(`sec-${section}`));
  await page.check(fid(`rate-${itemId}-${value}`));
  if (note) await page.fill(fid(`note-${itemId}`), note);
}

async function analyse(page) {
  await step(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(fid("plan-teacher-summary"));
}

async function closing({ context, errors }) {
  await context.close();
  assert.deepStrictEqual(errors, [], "no script errors on the page");
}

// ===== tests =====
test("gate: a wrong password is refused, the right one opens home, the content is kept in memory only", async () => {
  const ctx = await newPage();
  const { page, calls } = ctx;
  await page.waitForSelector("#gate:not(.hidden)");
  assert.strictEqual(await page.locator("#nav-links").isVisible(), false);
  assert.strictEqual(await page.title(), "AGAPE Environment and Walkthrough 2027");
  assert.match(await page.locator(".topbar-brand").textContent(), /AGAPE Environment and Walkthrough 2027/);

  await page.fill("#gate-input", "wrong");
  await page.click("#gate-btn");
  await page.waitForSelector("#gate-error:not(.hidden)");
  assert.strictEqual(await page.locator("#gate-error").textContent(), "Incorrect password. Please try again.");
  assert.strictEqual(await page.evaluate(() => sessionStorage.getItem("ua_password")), null);

  await unlock(page);
  assert.deepStrictEqual(calls[1], { password: PASSWORD, action: "unlock" });
  assert.deepStrictEqual(await texts(page, ".home-card h2"), ["Assess a classroom (teachers)", "Centre walkthrough (leaders)"]);
  assert.strictEqual(await page.locator(".home-card .note", { hasText: "Work is saved on this device only." }).count(), 2);
  assert.strictEqual(await page.locator(".saved-line").count(), 0);
  assert.strictEqual(await page.evaluate(() => sessionStorage.getItem("ua_password")), PASSWORD);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  assert.ok(!stored.includes("look-for") && !stored.includes("Sample"), "the checklist content is not written to browser storage");
  await shot(page, "home");
  await closing(ctx);
});

test("the level chooses the items; ratings and notes save at once and survive a reload", async () => {
  const ctx = await newPage();
  const { page } = ctx;
  await unlock(page);
  await page.click('.home-card[data-route="teacher"]');
  assert.match(page.url(), /#teacher$/);
  assert.match(await page.locator(".tv h1").textContent(), /Environment Design Assessment 2027/);

  // no level yet: the assessment asks for it
  await step(page, "assess");
  assert.match(await page.locator(".callout").textContent(), /Choose the level first/);
  await page.click(fid("go-details"));
  await page.click(fid("start"));
  assert.match(await page.locator(".field-error").textContent(), /Choose the level first/);
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "d-level");
  assert.strictEqual(await page.locator(fid("d-date")).inputValue(), TODAY);
  assert.strictEqual(await page.locator(".steps-list li").count(), CONTENT.eda.meta.howToUse.self.length);

  await page.fill(fid("d-className"), NAMES.className);
  await page.selectOption(fid("d-level"), "infant");
  await page.click(fid("start"));
  assert.deepStrictEqual(await texts(page, ".section-chips .tab-pill > span:first-child"), ["1", "2", "3", "4", "5", "6", "7"]);
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["1.1", "1.2", "1.3"]);
  assert.strictEqual(await page.locator(".item-card").first().locator(".look-for li").count(), 2);
  // the principles and what each means, before the first of them; then the section's own overview
  assert.strictEqual(await page.locator(".principles h2").textContent(), CONTENT.eda.meta.principlesTitle.en);
  assert.strictEqual(await page.locator(".principles li").count(), 7);
  assert.strictEqual(await page.locator(".principles li").nth(2).textContent(), "Learning spaces: Sample overview for principle 3.");
  assert.ok(await page.locator(".principles").evaluate((n) => Boolean(n.compareDocumentPosition(document.querySelector(".section-intro")) & Node.DOCUMENT_POSITION_FOLLOWING)));
  assert.deepStrictEqual(await texts(page, ".section-intro h2"), ["1A welcoming room"]);
  assert.strictEqual(await page.locator(".section-intro .note").first().textContent(), "Sample overview for principle 1.");
  assert.deepStrictEqual(await texts(page, '.item-card[data-item="P1.1"] .rate-face'), ["Not yet", "Partly", "Consistently", "N.A."]);

  await rate(page, "P1.1", 0, "Photographs are above the children's eye level.");
  assert.strictEqual(await page.locator(`${fid("sec-P1")} .tab-count`).textContent(), "1 / 3");
  assert.deepStrictEqual((await saved(page)).teacher.ratings, { "P1.1": { rating: 0, note: "Photographs are above the children's eye level." } });
  assert.strictEqual(await page.locator(fid("clear-P1.1")).isVisible(), true);

  // the tags are a tap away, not behind hover
  const links = page.locator('.item-card[data-item="P1.1"] details.links');
  assert.strictEqual(await links.locator("summary").textContent(), CONTENT.eda.meta.linksLabel.en);
  await links.locator("summary").click();
  assert.match(await links.locator("dl").textContent(), /BEE Curious.*Sample principle 5.*Agape Teaching Principles.*Sample teaching principle 5.*Sample quality markers.*Sample marker 1 \(Sample dimension A\).*National frameworks.*NEL 2022 sample reference/s);
  assert.deepStrictEqual(await texts(page, '.item-card[data-item="P1.1"] details.links dt'), ["BEE Curious", "Agape Teaching Principles", "Sample quality markers", "National frameworks"]);

  await page.click(fid("next-section"));
  await page.click(fid("next-section"));
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["3.1", "3.2"]);
  assert.strictEqual(await page.locator(".principles").count(), 0, "the principles are listed once, before the first section");
  await rate(page, "P3.2", "na");
  // a tick-list is a plain list under the indicator, which is rated once; no look-for block when there is none
  await page.click(fid("sec-P4"));
  const baskets = page.locator('.item-card[data-item="P4.1"]');
  assert.deepStrictEqual(await baskets.locator(".covers li").allTextContents(), CONTENT.eda.sections[3].items[0].checklist.map((line) => line.en));
  assert.deepStrictEqual([await baskets.locator(".look-for").count(), await baskets.locator("input").count(), await baskets.locator("textarea").count()], [0, 4, 1]);
  await page.click(fid("sec-P7"));
  assert.strictEqual(await page.locator(".item-card .look-for, .item-card .covers").count(), 0);
  assert.strictEqual(await page.locator(fid("to-plan")).count(), 1, "the last section leads on to the analysis");

  await page.reload();
  await page.waitForSelector(".item-card"); // the session password unlocks again; the level is known, so straight to the items
  assert.strictEqual(await page.locator(fid("rate-P1.1-0")).isChecked(), true);
  assert.strictEqual(await page.locator(fid("note-P1.1")).inputValue(), "Photographs are above the children's eye level.");
  assert.strictEqual(await page.locator(`${fid("sec-P3")} .tab-count`).textContent(), "1 / 2");

  await page.click(fid("clear-P1.1"));
  assert.strictEqual(await page.locator(fid("rate-P1.1-0")).isChecked(), false);
  assert.strictEqual(await page.locator(`${fid("sec-P1")} .tab-count`).textContent(), "0 / 3");
  assert.strictEqual((await saved(page)).teacher.ratings["P1.1"].rating, null);
  await page.check(fid("rate-P1.1-1"));

  await step(page, "details");
  await page.focus(fid("d-level"));
  await page.selectOption(fid("d-level"), "preschool");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "d-level", "focus stays on the control after a re-render");
  await step(page, "assess");
  // another level, other items: each is numbered by its place among that level's items, whatever its id
  await page.click(fid("sec-P3"));
  assert.deepStrictEqual(await page.locator(".item-card").evaluateAll((cards) => cards.map((card) => [card.dataset.item, card.querySelector(".strand-code").textContent])), [["P3.5", "3.1"], ["P3.6", "3.2"]]);
  await page.click(fid("sec-P6"));
  assert.deepStrictEqual(await page.locator(".item-card").evaluateAll((cards) => cards.map((card) => [card.dataset.item, card.querySelector(".strand-code").textContent])), [["P6.2", "6.1"]]);
  assert.doesNotMatch(await page.locator(".tv").textContent(), /P\d/, "no id is shown");

  await page.click('.topbar-link[data-route="home"]');
  assert.strictEqual(await page.locator('.home-card[data-route="teacher"] .saved-line').textContent(), "K1 Honesty: 1 of 11 items rated");
  await closing(ctx);
});

test("the analysis fills an editable plan, sends no names, and edits persist", async () => {
  const ctx = await newPage();
  const { page, calls, dialogs } = ctx;
  await startAssessment(page, "preschool", NAMES);
  await rate(page, "P1.1", 0, "No photographs at the door yet.");
  await rate(page, "P1.2", 2);
  await rate(page, "P1.3", "na", "Shared room.");
  await rate(page, "P2.2", 1);
  await step(page, "plan");
  assert.strictEqual(await page.locator(".counts").textContent(), "You rated 4 of 11 items. 2 are rated “Not yet” or “Partly”.");
  assert.match(await page.locator(".ask-row .privacy").textContent(), /sent to an AI service, which may keep them.*names you typed in the details are not sent.*Do not name children or staff/s);
  assert.match(await page.locator(".plan-empty").textContent(), /No next steps yet/);

  await page.click(fid("ask"));
  await page.waitForSelector(fid("plan-teacher-summary"));
  const request = calls.find((c) => c.action === "analyse");
  assert.deepStrictEqual(Object.keys(request).sort(), ["action", "lang", "level", "mode", "observations", "password", "tool"]);
  assert.deepStrictEqual({ ...request, password: "", observations: [] }, { password: "", action: "analyse", tool: "eda", lang: "en", level: "preschool", mode: "peer", observations: [] });
  assert.deepStrictEqual(request.observations, [
    { itemId: "P1.1", rating: 0, note: "No photographs at the door yet." }, { itemId: "P1.2", rating: 2 }, { itemId: "P2.2", rating: 1 },
  ]);
  for (const name of Object.values(NAMES)) assert.ok(!JSON.stringify(request).includes(name), `"${name}" is not in the request`);

  assert.strictEqual(await page.locator(fid("plan-teacher-summary")).inputValue(), "Mock summary in en.");
  assert.strictEqual(await page.locator(fid("plan-teacher-s1-text")).inputValue(), "Mock strength for P1.2.");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1-title")).inputValue(), "Mock priority P1.1");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-when")).inputValue(), inWeeks(1));
  assert.strictEqual(await page.locator(fid("plan-teacher-p2a1-when")).inputValue(), inWeeks(2));
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-who")).inputValue(), "Class teacher");
  const linked = page.locator(".priority").first().locator("details.linked");
  await linked.locator("summary").click();
  assert.match(await linked.locator("li").textContent(), /^1\.1 The entrance shows the class name/);
  await shot(page, "plan");

  // edits in several fields one after another all stick (none is written from a stale copy)
  await page.fill(fid("plan-teacher-p1a1-text"), "Move the photographs to the bottom two shelves by Friday.");
  await page.fill(fid("plan-teacher-p1a1-who"), "Both class teachers");
  await page.fill(fid("plan-teacher-p1a1-when"), "2027-03-05");
  await page.fill(fid("plan-teacher-p1-gap"), "Edited gap.");
  await page.fill(fid("plan-teacher-summary"), "Edited summary.");
  await page.click(fid("plan-teacher-p1-add-action"));
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "plan-teacher-p1a2-text", "focus lands in the new action");
  await page.keyboard.type("Second action.");
  await page.click('[aria-label="Remove strength 1"]');
  await page.click(fid("plan-teacher-add-priority"));
  await page.fill(fid("plan-teacher-p3-title"), "Our own priority");
  assert.match(await page.locator(fid("plan-teacher-add-priority")).textContent(), /at most 3 priorities/);

  await page.reload();
  await page.waitForSelector(".item-card");
  await step(page, "plan");
  assert.strictEqual(await page.locator(fid("plan-teacher-summary")).inputValue(), "Edited summary.");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1-gap")).inputValue(), "Edited gap.");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-text")).inputValue(), "Move the photographs to the bottom two shelves by Friday.");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-who")).inputValue(), "Both class teachers");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-when")).inputValue(), "2027-03-05");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a2-text")).inputValue(), "Second action.");
  assert.strictEqual(await page.locator(fid("plan-teacher-p3-title")).inputValue(), "Our own priority");
  assert.strictEqual(await page.locator(".plan-row").count(), 0);

  await page.click(fid("plan-teacher-p3-remove"));
  assert.match(dialogs.at(-1), /Remove this priority and its actions/);
  assert.strictEqual(await page.locator(".priority").count(), 2);

  // asking again warns first, then replaces the edited plan
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Analyse again");
  await page.click(fid("ask"));
  await page.waitForFunction(() => document.querySelector('[data-fid="plan-teacher-summary"]')?.value === "Mock summary in en.");
  assert.match(dialogs.at(-1), /replaces the plan below, including your edits/);
  assert.strictEqual(calls.filter((c) => c.action === "analyse").length, 2);
  await closing(ctx);
});

test("everything consistent: no AI call, an empty plan to fill in", async () => {
  const ctx = await newPage();
  const { page, calls } = ctx;
  await startAssessment(page);
  await rate(page, "P1.1", 2);
  await rate(page, "P1.2", "na");
  await step(page, "plan");
  assert.match(await page.locator(".callout.good").textContent(), /Everything you rated is consistently in place\. Add your own next steps below\./);
  assert.strictEqual(await page.locator(fid("ask")).count(), 0);
  await page.fill(fid("plan-teacher-summary"), "Keep the entrance display current.");
  await page.click(fid("plan-teacher-add-priority"));
  await page.click(fid("plan-teacher-p1-add-action"));
  await page.fill(fid("plan-teacher-p1a1-text"), "Change the photographs each term.");
  const plan = (await saved(page)).teacher.plan;
  assert.strictEqual(plan.summary, "Keep the entrance display current.");
  assert.strictEqual(plan.createdOn, TODAY);
  assert.strictEqual(plan.priorities[0].actions[0].text, "Change the photographs each term.");
  assert.strictEqual(calls.filter((c) => c.action === "analyse").length, 0);

  // nothing rated at all: the page says so and offers the way back
  await step(page, "files");
  await page.click(fid("start-new"));
  await page.selectOption(fid("d-level"), "early");
  await step(page, "plan");
  assert.match(await page.locator(".card").first().textContent(), /Nothing is rated yet/);
  await page.click(fid("go-assess"));
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["1.1", "1.2", "1.3"]);
  await closing(ctx);
});

test("busy providers: a spinner while waiting, the work is kept, and Try again works", async () => {
  const ctx = await newPage({ delayMs: 400, analyse: (body, attempt) => (attempt === 1 ? [502, { error: BUSY }] : [200, analyseReply(body)]) });
  const { page } = ctx;
  await startAssessment(page);
  await rate(page, "P1.1", 1, "Half the labels are up.");
  await step(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(".busy-line .spinner");
  assert.match(await page.locator(".busy-line").textContent(), /up to a minute/);
  assert.strictEqual(await page.locator(fid("ask")).count(), 0, "no second request while one is running");
  await page.waitForSelector(".error-banner");
  assert.match(await page.locator(".error-banner").textContent(), /AI providers are busy right now\. Your ratings and notes are kept/);
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Try again");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "ask", "focus returns to the button");
  assert.deepStrictEqual((await saved(page)).teacher.ratings, { "P1.1": { rating: 1, note: "Half the labels are up." } });
  await page.click(fid("plan-teacher-start")); // the teacher can also write the plan without the AI
  await page.fill(fid("plan-teacher-summary"), "Own words.");
  await page.click(fid("ask"));
  await page.waitForFunction(() => document.querySelector('[data-fid="plan-teacher-summary"]')?.value === "Mock summary in en.");
  assert.strictEqual(await page.locator(".error-banner").count(), 0);
  await closing(ctx);
});

test("other server errors show the server's message; a refused password returns to the gate and keeps the work", async () => {
  const ctx = await newPage({ analyse: (body, attempt) => (attempt === 1 ? [400, { error: "A note is longer than 800 characters." }] : [401, { error: "Incorrect password" }]) });
  const { page } = ctx;
  await startAssessment(page);
  await rate(page, "P2.1", 0);
  await step(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(".error-banner");
  assert.strictEqual(await page.locator(".error-banner").textContent(), "A note is longer than 800 characters.");
  await page.click(fid("ask"));
  await page.waitForSelector("#gate:not(.hidden)");
  assert.strictEqual(await page.locator("#gate-error").textContent(), "Session expired. Please enter the password again.");
  assert.strictEqual(await page.locator("#view").textContent(), "");
  assert.deepStrictEqual((await saved(page)).teacher.ratings, { "P2.1": { rating: 0, note: "" } });
  await unlock(page);
  await page.waitForSelector(".tv");
  assert.strictEqual(await page.locator(".busy-line").count(), 0);
  assert.strictEqual(await page.locator(".tv .error-banner").count(), 0, "no error is left over once the password is accepted");
  assert.strictEqual(await page.locator(fid("ask")).textContent(), "Analyse my assessment");
  await closing(ctx);
});

test("only N.A. ratings are nothing to analyse; one low item is counted in the singular", async () => {
  const ctx = await newPage();
  const { page, calls } = ctx;
  await startAssessment(page);
  await rate(page, "P1.1", "na");
  await rate(page, "P1.2", "na");
  await step(page, "plan");
  assert.strictEqual(await page.locator(".callout.good").count(), 0, "nothing was rated Consistently, so the page does not say so");
  assert.match(await page.locator(".card").first().textContent(), /Nothing is rated yet/);
  assert.strictEqual(await page.locator(fid("ask")).count(), 0);
  assert.match(await page.locator(".plan-empty").textContent(), /No next steps yet/);
  await page.click(fid("go-assess"));
  await rate(page, "P1.2", 2);
  await rate(page, "P1.3", 0);
  await step(page, "plan");
  assert.strictEqual(await page.locator(".counts").textContent(), "You rated 3 of 11 items. 1 is rated “Not yet” or “Partly”.");
  assert.strictEqual(calls.filter((c) => c.action === "analyse").length, 0);
  await closing(ctx);
});

test("dates: a slip in the year is not saved and costs no work; the details say what is sent to the AI", async () => {
  const ctx = await newPage();
  const { page } = ctx;
  await startAssessment(page);
  await rate(page, "P1.1", 0, "No photographs yet.");
  await step(page, "details");
  assert.match(await page.locator(".tv .card").first().textContent(), /The names and the date appear in the Word report only and are not sent to the AI service\. The level and the type of assessment are sent with your ratings\./);
  assert.strictEqual(await page.locator(fid("d-date")).getAttribute("max"), "2099-12-31");
  await page.focus(fid("d-date"));
  await page.keyboard.type("010120275"); // one digit too many: the year stays at four digits
  const date = (await saved(page)).teacher.details.date;
  assert.match(date, /^(\d{4}-\d{2}-\d{2})?$/);
  assert.strictEqual(await page.locator(fid("d-date")).inputValue(), date, "the box and the saved date agree");

  await analyse(page);
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-when")).getAttribute("max"), "2099-12-31");
  await page.focus(fid("plan-teacher-p1a1-when"));
  await page.keyboard.type("010120275");
  assert.match((await saved(page)).teacher.plan.priorities[0].actions[0].byWhen, /^(\d{4}-\d{2}-\d{2})?$/);
  // a date that got past the box all the same (an older save) is blanked on the next load, and nothing else is lost
  await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key));
    state.teacher.plan.priorities[0].actions[0].byWhen = "20275-01-01";
    localStorage.setItem(key, JSON.stringify(state));
  }, STATE_KEY);
  await page.reload();
  await page.waitForSelector(".item-card");
  assert.strictEqual(await page.locator(fid("rate-P1.1-0")).isChecked(), true);
  await step(page, "plan");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1a1-when")).inputValue(), "");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1-title")).inputValue(), "Mock priority P1.1");
  await closing(ctx);
});

test("two tabs: an edit in one tab does not overwrite what the other tab saved", async () => {
  const ctx = await newPage();
  const { page, context } = ctx;
  const other = await context.newPage(); // opened before the work below, so its copy of the state is older
  await other.route(API_GLOB, (route) => route.fulfill(json(200, { ok: true, content: CONTENT })));
  await other.goto(baseUrl);
  await unlock(other);
  await startAssessment(page);
  await rate(page, "P1.1", 0, "No photographs yet.");
  await other.click('.home-card[data-route="leader"]');
  await other.fill(fid("ld-centre"), "S");
  let state = await saved(page);
  assert.deepStrictEqual([state.teacher.details.className, state.teacher.ratings, state.leader.details.centre], [NAMES.className, { "P1.1": { rating: 0, note: "No photographs yet." } }, "S"]);
  await rate(page, "P1.2", 2);
  state = await saved(page);
  assert.deepStrictEqual([Object.keys(state.teacher.ratings), state.leader.details.centre], [["P1.1", "P1.2"], "S"]);
  await other.click('.topbar-link[data-route="home"]');
  assert.strictEqual(await other.locator('.home-card[data-route="teacher"] .saved-line').textContent(), "K1 Honesty: 2 of 11 items rated");
  await closing(ctx);
});

test("a reply that arrives after Start a new assessment is not attached to the new one", async () => {
  const ctx = await newPage({ delayMs: 700 });
  const { page } = ctx;
  await startAssessment(page);
  await rate(page, "P1.1", 0);
  await step(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(".busy-line");
  await step(page, "files");
  await page.click(fid("start-new"));
  await page.selectOption(fid("d-level"), "preschool");
  await step(page, "plan");
  assert.strictEqual(await page.locator(".busy-line").count(), 0, "the new assessment is not shown as being analysed");
  await page.waitForTimeout(1200); // the old reply lands
  const { ratings, plan } = (await saved(page)).teacher;
  assert.deepStrictEqual([ratings, plan], [{}, null]);
  assert.strictEqual(await page.locator(".tv .error-banner").count(), 0);
  assert.strictEqual(await page.locator(fid("plan-teacher-summary")).count(), 0);
  await closing(ctx);
});

test("中文: failures are worded in Chinese", async () => {
  const ctx = await newPage({ analyse: () => [400, { error: "A note is longer than 800 characters." }] });
  const { page } = ctx;
  await startAssessment(page);
  await page.click(fid("lang-zh"));
  await rate(page, "P1.1", 0);
  await step(page, "plan");
  await page.click(fid("ask"));
  await page.waitForSelector(".error-banner");
  assert.strictEqual(await page.locator(".error-banner").textContent(), "分析没有完成。你的评分和记录都已保留，请再试一次。");
  await page.route(API_GLOB, (route) => route.abort()); // the network is down
  await page.click(fid("ask"));
  await page.waitForFunction(() => document.querySelector(".error-banner")?.textContent === "无法连接服务器。请检查网络连接后再试一次。");

  await step(page, "files");
  const wrong = [
    [JSON.stringify({ app: "something-else" }), "无法打开进度文件。这不是本应用的进度文件。"],
    [JSON.stringify({ app: "agape-assessor", v: 2, who: "teacher", data: {} }), "无法打开进度文件。这个进度文件由另一个版本的应用生成，无法在这里打开。"],
    [JSON.stringify({ app: "agape-assessor", v: 1, who: "leader", data: {} }), "无法打开进度文件。这是中心巡视的进度文件，请到中心巡视页面打开。"],
    [JSON.stringify({ app: "agape-assessor", v: 1, who: "teacher", data: { ratings: { "P1.1": { rating: 5 } } } }), "无法打开进度文件。这个进度文件已损坏或被更改，无法打开。"],
  ];
  for (const [text, message] of wrong) {
    await page.setInputFiles("#tv-file", { name: "other.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await page.waitForSelector(".tv .error-banner");
    assert.strictEqual(await page.locator(".tv .error-banner").textContent(), message);
    await step(page, "files"); // clears the message
  }
  await page.setInputFiles("#tv-file", { name: "big.json", mimeType: "application/json", buffer: Buffer.alloc(2 * 1024 * 1024 + 1, 32) });
  await page.waitForSelector(".tv .error-banner");
  assert.strictEqual(await page.locator(".tv .error-banner").textContent(), "无法打开进度文件。这个文件太大，不是本应用的进度文件。");
  await closing(ctx);
});

test("progress file: save, start anew, open again; a wrong file is refused", async () => {
  const ctx = await newPage();
  const { page, dialogs } = ctx;
  await startAssessment(page, "early", { centre: NAMES.centre, className: NAMES.className });
  await rate(page, "P1.1", 1, "Class name is up, photographs are not.");
  await rate(page, "P3.4", 0);
  await analyse(page);
  await page.fill(fid("plan-teacher-summary"), "Summary to carry over.");
  await step(page, "files");
  assert.match(await page.locator(".tv").textContent(), /saved in this browser on this device only/);

  const [download] = await Promise.all([page.waitForEvent("download"), page.click(fid("save-file"))]);
  assert.strictEqual(download.suggestedFilename(), `EDA 2027 progress - K1 Honesty - ${TODAY}.json`);
  const filePath = await download.path();
  const file = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.deepStrictEqual([file.app, file.v, file.who], ["agape-assessor", 1, "teacher"]);

  await page.click(fid("start-new"));
  assert.match(dialogs.at(-1), /Start a new assessment\?$/);
  const cleared = (await saved(page)).teacher;
  assert.deepStrictEqual([cleared.ratings, cleared.plan, cleared.details.className, cleared.details.level], [{}, null, "", ""]);
  assert.strictEqual(await page.locator(fid("d-className")).inputValue(), "");

  await step(page, "files");
  await page.setInputFiles("#tv-file", { name: "progress.json", mimeType: "application/json", buffer: fs.readFileSync(filePath) });
  await page.waitForSelector(".callout.good");
  assert.match(await page.locator(".callout.good").textContent(), /Progress file opened/);
  assert.deepStrictEqual((await saved(page)).teacher, file.data);
  await step(page, "assess");
  assert.strictEqual(await page.locator(fid("rate-P1.1-1")).isChecked(), true);
  assert.strictEqual(await page.locator(fid("note-P1.1")).inputValue(), "Class name is up, photographs are not.");
  await step(page, "plan");
  assert.strictEqual(await page.locator(fid("plan-teacher-summary")).inputValue(), "Summary to carry over.");

  // files that are not ours leave the work as it is
  await step(page, "files");
  const wrong = [
    [JSON.stringify({ app: "something-else" }), /could not be opened\. This is not a progress file from this app/],
    [JSON.stringify({ app: "agape-assessor", v: 1, who: "leader", data: {} }), /could not be opened\. This is a centre walkthrough progress file/],
    [JSON.stringify({ app: "agape-assessor", v: 1, who: "teacher", data: { ratings: { "P1.1": { rating: 5 } } } }), /could not be opened\. This progress file is damaged/],
  ];
  for (const [text, message] of wrong) {
    await page.setInputFiles("#tv-file", { name: "other.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await page.waitForSelector(".error-banner");
    assert.match(await page.locator(".tv .error-banner").textContent(), message);
    await step(page, "files"); // clears the message
  }
  assert.match(dialogs.at(-1), /Opening a progress file replaces the assessment/);
  assert.deepStrictEqual((await saved(page)).teacher, file.data);
  await closing(ctx);
});

test(`the report downloads as a .docx that holds the edited action (${HAS_REPORT ? "js/report-docx.js" : "stand-in UAReport"})`, async () => {
  const ctx = await newPage();
  const { page } = ctx;
  await startAssessment(page, "preschool", { className: "K1/Honesty: AM?" });
  await rate(page, "P3.5", 0, "One level of difficulty only.");
  await analyse(page);
  assert.deepStrictEqual(await texts(page, ".priority .id-chip"), ["3.1"], "the linked item by the number the teacher sees");
  await page.fill(fid("plan-teacher-p1a1-text"), "Add two easier trays to the maths centre by Friday.");
  await step(page, "files");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click(fid("download"))]);
  assert.strictEqual(download.suggestedFilename(), `EDA 2027 - K1 Honesty AM - ${TODAY}.docx`);
  const zip = await JSZip.loadAsync(fs.readFileSync(await download.path()));
  const xml = await zip.file("word/document.xml").async("string");
  assert.ok(xml.includes("Add two easier trays to the maths centre by Friday."), "the edited action is in the document");
  assert.ok(xml.includes("Linked items: 3.1") && !xml.includes("Linked items: P"), "the same number in the report");
  await page.waitForFunction(() => document.querySelector('[data-fid="download"]')?.textContent === "Download report (.docx)");
  assert.strictEqual(await page.locator(".tv .error-banner").count(), 0);
  await closing(ctx);
});

test("work saved with the earlier checklist: said once, left out of the assessment and the report, and kept", async () => {
  const ctx = await newPage();
  const { page, calls } = ctx;
  const old = {
    details: { centre: "", className: "K2 Care", level: "preschool", teachers: "", date: "2026-12-15", mode: "self", partner: "" }, lang: "en",
    ratings: { A1: { rating: 0, note: "Old note about the door." }, SP3: { rating: 1, note: "" }, "P1.1": { rating: 2, note: "" } },
    plan: {
      createdOn: "2026-12-15", model: "mock-model", summary: "Old summary.", strengths: [{ id: "s1", text: "Old strength.", itemIds: ["SP3", "P1.1"] }],
      priorities: [{ id: "p1", title: "Old priority", itemIds: ["A1"], gap: "", why: "", actions: [] }],
    },
  };
  await page.evaluate(([key, teacher]) => {
    localStorage.setItem(key, JSON.stringify({ v: 1, teacher, leader: { details: {}, entries: [], plan: null } }));
  }, [STATE_KEY, old]);
  await page.reload();
  await unlock(page);
  assert.strictEqual(await page.locator('.home-card[data-route="teacher"] .saved-line').textContent(), "K2 Care: 1 of 11 items rated");
  await page.click('.home-card[data-route="teacher"]');
  await page.waitForSelector(".item-card");
  assert.match(await page.locator(fid("stale")).textContent(), /^2 saved ratings are from the earlier checklist\. They are kept .* left out of the assessment, the analysis and the report\./);
  assert.strictEqual(await page.locator(fid("rate-P1.1-2")).isChecked(), true);

  // the old next steps are still there to check; the items they point at are not shown, by id or otherwise
  await rate(page, "P1.2", 0, "New note.");
  await step(page, "plan");
  assert.strictEqual(await page.locator(fid("stale")).count(), 1, "said once on the page");
  assert.strictEqual(await page.locator(".counts").textContent(), "You rated 2 of 11 items. 1 is rated “Not yet” or “Partly”.");
  assert.strictEqual(await page.locator(fid("plan-teacher-p1-title")).inputValue(), "Old priority");
  assert.deepStrictEqual([await texts(page, ".plan .id-chip"), await page.locator(".priority details.linked").count()], [["1.1"], 0]);

  await step(page, "files");
  const [report] = await Promise.all([page.waitForEvent("download"), page.click(fid("download"))]);
  const xml = await (await JSZip.loadAsync(fs.readFileSync(await report.path()))).file("word/document.xml").async("string");
  assert.ok(xml.includes("New note.") && xml.includes("Old strength. (1.1)") && !xml.includes("Old note about the door.") && !xml.includes("SP3"));
  // the progress file keeps the earlier work as it was
  const [progress] = await Promise.all([page.waitForEvent("download"), page.click(fid("save-file"))]);
  const kept = JSON.parse(fs.readFileSync(await progress.path(), "utf8")).data;
  assert.deepStrictEqual([kept.ratings.A1, kept.ratings.SP3, kept.plan.priorities[0].itemIds], [old.ratings.A1, old.ratings.SP3, ["A1"]]);
  assert.deepStrictEqual((await saved(page)).teacher.ratings.A1, old.ratings.A1, "and so does this device");

  // only the items of the checklist are sent for analysis
  await step(page, "plan");
  await page.click(fid("ask"));
  await page.waitForFunction(() => document.querySelector('[data-fid="plan-teacher-summary"]')?.value === "Mock summary in en.");
  assert.deepStrictEqual(calls.find((c) => c.action === "analyse").observations, [{ itemId: "P1.1", rating: 2 }, { itemId: "P1.2", rating: 0, note: "New note." }]);

  // a new assessment starts clean
  await step(page, "files");
  await page.click(fid("start-new"));
  assert.strictEqual(await page.locator(fid("stale")).count(), 0);
  await closing(ctx);
});

test("the app copes while the report writer and the leader view are not there", async () => {
  const ctx = await newPage({ missing: ["report-docx.js", "leader-view.js"], noReport: true });
  const { page } = ctx;
  await startAssessment(page);
  await step(page, "files");
  await page.click(fid("download"));
  await page.waitForSelector(".tv .error-banner");
  assert.strictEqual(await page.locator(".tv .error-banner").textContent(), "The report could not be made. The Word writer did not load. Refresh the page and try again.");
  assert.strictEqual(await page.locator(fid("download")).isEnabled(), true);

  await page.click('.topbar-link[data-route="leader"]');
  await page.locator("#view h2", { hasText: "This part of the app did not load" }).waitFor();
  assert.strictEqual(await page.locator('.topbar-link[aria-current="page"]').textContent(), "Leaders");
  await page.goBack();
  await page.waitForSelector(".tv");
  await closing(ctx);
});

test("中文: interface, content and the request are in Chinese, and the choice is remembered", async () => {
  const ctx = await newPage();
  const { page, calls } = ctx;
  await startAssessment(page, "infant");
  await page.click(fid("lang-zh"));
  assert.strictEqual(await page.locator(".tv").getAttribute("lang"), "zh-Hans");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "lang-zh");
  assert.deepStrictEqual(await texts(page, ".tv-steps .tab-pill"), ["1 基本资料", "2 评估", "3 跟进事项", "4 报告"]);
  assert.strictEqual(await page.locator(fid("next-section")).textContent(), "下一部分：2", "a full-width colon in Chinese");
  assert.strictEqual(await page.locator(fid("sec-P1")).getAttribute("aria-label"), `第 1 部分，已评 0 / 3 项：${CONTENT.eda.sections[0].title.zh}`);
  assert.strictEqual(await page.locator(".principles h2").textContent(), CONTENT.eda.meta.principlesTitle.zh);
  assert.strictEqual(await page.locator(".principles li").first().textContent(), "温馨的教室：原则一的示例概述。");
  assert.strictEqual(await page.locator('.item-card[data-item="P1.1"] details.links summary').textContent(), CONTENT.eda.meta.linksLabel.zh);
  assert.match(await page.locator(".tv h1").textContent(), /环境设计评估 2027/);
  assert.strictEqual(await page.locator('.item-card[data-item="P1.1"] .item-text').textContent(), CONTENT.eda.sections[0].items[0].text.zh);
  assert.deepStrictEqual(await texts(page, '.item-card[data-item="P1.1"] .rate-face'), ["尚未", "部分做到", "持续做到", "不适用"]);
  assert.strictEqual(await page.locator('.item-card[data-item="P1.1"] .field-label').textContent(), "你看到了什么？");
  await rate(page, "P3.1", 0, "地垫太薄。");
  await shot(page, "assess-zh");
  await step(page, "details");
  assert.match(await page.locator(`${fid("d-level")} option:checked`).textContent(), /婴儿级别（示例）/);
  await analyse(page);
  const request = calls.find((c) => c.action === "analyse");
  assert.strictEqual(request.lang, "zh");
  assert.deepStrictEqual(request.observations, [{ itemId: "P3.1", rating: 0, note: "地垫太薄。" }]);
  assert.match(await page.locator(".priority h4").first().textContent(), /优先事项 1/);
  await page.reload();
  await page.waitForSelector(".item-card");
  assert.strictEqual(await page.locator(fid("lang-zh")).getAttribute("aria-pressed"), "true");

  const missing = await page.evaluate(() => window.UAI18n.keys().filter((key) => !window.UAI18n.has(key, "zh")));
  assert.deepStrictEqual(missing, [], "every interface string has a Chinese version");
  const t = (key, lang, vars) => page.evaluate(([k, l, v]) => window.UAI18n.t(k, l, v), [key, lang, vars]);
  assert.strictEqual(await t("sectionCountTitle", "en", { id: "1", rated: 1, total: 3, title: "A welcoming room" }), "Section 1, 1 of 3 rated: A welcoming room");
  assert.strictEqual(await t("nextSectionTo", "en", { id: "2" }), "Next section: 2");
  assert.strictEqual(await t("partner", "zh"), "评估伙伴（负责评估的同事）", "the same name for the partner as in the report");
  assert.strictEqual(await t("national", "zh"), "国家框架");
  await closing(ctx);
});

test("phone at 380 px: nothing overflows, ratings are large targets with the note below, nothing needs hover", async () => {
  const ctx = await newPage({ width: 380 });
  const { page } = ctx;
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.waitForSelector("#gate:not(.hidden)");
  assert.ok(await overflow() <= 0, "gate fits");
  await unlock(page);
  assert.ok(await overflow() <= 0, "home fits");
  await page.click('.home-card[data-route="teacher"]');
  assert.ok(await overflow() <= 0, "details fit");
  await page.selectOption(fid("d-level"), "preschool");
  await page.click(fid("start"));
  assert.ok(await overflow() <= 0, "assessment fits");

  const card = page.locator('.item-card[data-item="P1.1"]');
  const faces = await card.locator(".rate-face").evaluateAll((nodes) => nodes.map((n) => { const r = n.getBoundingClientRect(); return [r.width, r.height, r.top]; }));
  for (const [width, height] of faces) assert.ok(width >= 120 && height >= 48, `rating target ${width} x ${height}`);
  const noteTop = await card.locator("textarea").evaluate((n) => n.getBoundingClientRect().top);
  assert.ok(faces.every(([, , top]) => top < noteTop), "the note box sits below the ratings");
  assert.strictEqual(await page.locator(".topbar").evaluate((n) => getComputedStyle(n).position), "static", "the top bar scrolls away on a phone");
  await page.locator(fid("rate-P1.1-1")).check();
  await shot(page, "assess-380");

  await rate(page, "P2.2", 0, "A shelf blocks the view of the reading corner.");
  const y = await page.evaluate(() => window.scrollY);
  await rate(page, "P2.1", 2);
  assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - y) < 200, "rating does not throw the page back to the top");
  await analyse(page);
  assert.ok(await overflow() <= 0, "plan fits");
  await shot(page, "plan-380");
  await step(page, "files");
  assert.ok(await overflow() <= 0, "files fit");
  await closing(ctx);
});

test("keyboard: ratings are radio buttons reached and changed from the keyboard; reduced motion is respected", async () => {
  const ctx = await newPage({ reducedMotion: "reduce" });
  const { page } = ctx;
  await startAssessment(page);
  assert.strictEqual(await page.locator('.item-card[data-item="P1.1"] fieldset legend').textContent(), "Rating for 1.1");
  await page.focus(fid("rate-P1.1-0"));
  await page.keyboard.press("Space");
  assert.strictEqual(await page.locator(fid("rate-P1.1-0")).isChecked(), true);
  await page.keyboard.press("ArrowRight");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "rate-P1.1-1");
  assert.strictEqual((await saved(page)).teacher.ratings["P1.1"].rating, 1);
  const outline = await page.locator(`${fid("rate-P1.1-1")} + .rate-face`).evaluate((n) => getComputedStyle(n).outlineStyle);
  assert.strictEqual(outline, "solid", "the focused rating shows a focus ring");
  await page.keyboard.press("Tab");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "clear-P1.1");
  await page.keyboard.press("Enter");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "rate-P1.1-0", "focus moves to the ratings when the Clear button goes");
  assert.strictEqual(await page.locator(`.item-card[data-item="P1.1"] input:checked`).count(), 0);

  // Next section: focus goes to the new section's chip at the top, not to the same button at the bottom of it
  await page.focus(fid("next-section"));
  await page.keyboard.press("Enter");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "sec-P2");
  const chipTop = await page.locator(fid("sec-P2")).evaluate((n) => n.getBoundingClientRect().top);
  assert.ok(chipTop >= 0 && chipTop < 900, `the focused chip is in view (top ${chipTop})`);
  await page.keyboard.press("Enter");
  assert.deepStrictEqual(await texts(page, ".item-card .strand-code"), ["2.1", "2.2"], "a second Enter does not skip the section");
  await page.focus(fid("prev-section"));
  await page.keyboard.press("Enter");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "sec-P1");

  await page.focus(fid("step-plan"));
  await page.keyboard.press("Enter");
  assert.strictEqual(await page.evaluate(() => document.activeElement.dataset.fid), "step-plan");
  assert.strictEqual(await page.locator(`${fid("step-plan")}[aria-current="step"]`).count(), 1);
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").length);
  assert.strictEqual(running, 0, "no animation runs with reduced motion");
  await closing(ctx);
});

test("lock clears the session and the checklist text, not the saved work", async () => {
  const ctx = await newPage();
  const { page } = ctx;
  await startAssessment(page);
  await rate(page, "P1.2", 1, "Top shelf is out of reach.");
  await page.click("#lock-btn");
  await page.waitForSelector("#gate:not(.hidden)");
  assert.strictEqual(await page.evaluate(() => sessionStorage.getItem("ua_password")), null);
  assert.strictEqual(await page.locator("#view").textContent(), "");
  assert.strictEqual(await page.evaluate(() => window.UAApp.content()), null);
  assert.ok(!(await page.locator("body").textContent()).includes("Shelves are low"), "no checklist text is left in the page");
  assert.deepStrictEqual((await saved(page)).teacher.ratings, { "P1.2": { rating: 1, note: "Top shelf is out of reach." } });
  await page.reload();
  await page.waitForSelector("#gate:not(.hidden)");
  assert.strictEqual(await page.locator("#app").isVisible(), false);
  await closing(ctx);
});
