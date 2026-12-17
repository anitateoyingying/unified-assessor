"use strict";

// The whole app end to end in headless Chromium: the real page from a local static server, and the REAL
// edge-function handler (supabase/functions/unified-assessor/index.ts) answering the page's API calls in Node.
// Only the AI provider behind the function is a stand-in: it reads the observations out of the prompt the function
// built and replies as a model would. Nothing leaves the machine (Google Fonts is answered with an empty sheet).
//   NODE_PATH=<testenv>/node_modules node --test tests/e2e.test.cjs
// content.ts is generated and gitignored; when it is missing it is made here from the fictional sample
// (node tools/make-content.mjs --sample). The items are picked from whatever content.ts holds, by position.

const { test, before, after } = require("node:test");
const assert = require("node:assert");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const JSZip = require("jszip");
const { DOMParser, onErrorStopParsing } = require("@xmldom/xmldom");

const ROOT = path.join(__dirname, "..");
const FUNCTION_DIR = path.join(ROOT, "supabase/functions/unified-assessor");
const API_URL = "https://hrbhwnscjeokaovoivmn.supabase.co/functions/v1/unified-assessor";
const PROVIDER = /^https:\/\/generativelanguage\.googleapis\.com\//;
const FONTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
const PASSWORD = "e2e-assessor-password";
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LEVEL = "preschool";
const NOT_AN_ID = "NOT-AN-ID";
const QUOTA_TEXT = "quota exceeded for the account e2e-provider-account"; // must reach the function log only

// What is typed in the details and the class boxes: none of it may reach the function or the AI provider.
const TEACHER = { centre: "Sunrise Bay Centre", className: "K1 Honesty", teachers: "Tan Mei Ling, Nur Aisyah", partner: "Lim Wei Jie" };
const LEADER = { centre: "Harbour View Centre", leaders: "Goh Siew Lan", term: "Term 1", year: "2027" };
const ROOMS = ["K2 Kindness", "N2 Joy", "K1 Courage"];
const NOTES = {
  notYet: "Two tall cupboards hide the back corner from the door.",
  inPlace: "Every tray on the bottom two shelves has a picture label.",
  partly: "Three of the five baskets are out, the other two are still in the store room.",
  walk1: "Nothing at the door of this room tells a visitor which class it is.",
  walk2: "Fresh work from this week is on the long wall.",
  walk3: "The sign is up, the photographs are from last year.",
};
const EDITED = {
  teacher: { text: "Move the two tall cupboards to the side wall at nap time on Thursday.", who: "Both class teachers" },
  leader: { text: "Stand at the door of each room for two minutes on the Monday walk.", who: "Vice-principal / senior teacher" },
};

const provider = { busy: false, calls: [] }; // the stand-in AI provider behind the function
const realFetch = globalThis.fetch;
let server, browser, origin, handler, CONTENT, RATING, NO;

// ===== dates =====
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (date) => new Date(`${date}T00:00:00`);
const addDays = (date, days) => { const d = day(date); d.setDate(d.getDate() + days); return iso(d); };
const TODAY = iso(new Date());
const TERM_START = addDays(TODAY, -((day(TODAY).getDay() + 6) % 7) - 14); // a Monday: today is in week 3
const inReport = (date) => `${Number(date.slice(8))} ${MONTHS[date.slice(5, 7) - 1]} ${date.slice(0, 4)}`;

// ===== the stand-in AI model =====
// Reads the "[<item id>] <rating> | … | note: <text>" lines between the BEGIN and END lines of the function's prompt.
function recordIn(prompt) {
  const lines = prompt.split("\n");
  const begin = lines.findIndex((line) => /^----- BEGIN OBSERVATIONS \w+ -----$/.test(line));
  const end = lines.findIndex((line, i) => i > begin && /^----- END OBSERVATIONS \w+ -----$/.test(line));
  return lines.slice(begin + 1, end).map((line) => {
    const [, itemId, rating] = /^\[([^\]]+)\] ([^|]+?)(?: \||$)/.exec(line);
    return { itemId, rating: RATING.get(rating), note: (/ \| note: (.*)$/.exec(line) || [])[1] || "" };
  });
}

// One strength per item seen in place and one priority per item rated low, each quoting the note it was given.
// Like a real model it also slips: bold in a title, an id that does not exist, a deadline far past the term.
function fakeAnalysis(prompt) {
  const record = recordIn(prompt);
  const low = [...new Map(record.filter((o) => o.rating < 2).map((o) => [o.itemId, o])).values()];
  return {
    strengths: record.filter((o) => o.rating === 2).map((o) => ({ text: `Stand-in strength for ${o.itemId}.`, itemIds: [o.itemId] })),
    priorities: low.map((o) => ({
      title: `**Stand-in priority** for ${o.itemId}`, itemIds: [o.itemId, NOT_AN_ID],
      gap: `The record says: ${o.note}`, why: "Stand-in reason.",
      actions: [
        { text: `Stand-in action for ${o.itemId}.`, who: "Class teacher", weeks: 3 },
        { text: `Stand-in second action for ${o.itemId}.`, who: "Level head", weeks: 99 },
      ],
    })),
    summary: `Stand-in summary of ${record.length} observations.`,
  };
}

function fakeProvider(url, init) {
  const prompt = JSON.parse(init.body).contents[0].parts[0].text;
  provider.calls.push({ url: String(url), sent: init.body });
  if (provider.busy) return Promise.resolve(Response.json({ error: { message: QUOTA_TEXT } }, { status: 429 }));
  return Promise.resolve(Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(fakeAnalysis(prompt)) }] } }] }));
}

// Imports the function with this environment → the handler it gave to Deno.serve.
async function loadFunction(env) {
  let served;
  globalThis.Deno = { env: { get: (name) => env[name] }, serve: (fn) => { served = fn; } };
  await import(`${pathToFileURL(path.join(FUNCTION_DIR, "index.ts")).href}?e2e=1`);
  return served;
}

before(async () => {
  if (!fs.existsSync(path.join(FUNCTION_DIR, "content.ts"))) {
    execFileSync(process.execPath, [path.join(ROOT, "tools/make-content.mjs"), "--sample"], { stdio: "pipe" });
  }
  ({ CONTENT } = await import(pathToFileURL(path.join(FUNCTION_DIR, "content.ts")).href));
  // the numbers teachers see for the items of LEVEL, by item id: what the page shows and the model is given
  const { edaNumbers } = await import(pathToFileURL(path.join(FUNCTION_DIR, "logic.ts")).href);
  NO = Object.fromEntries(edaNumbers(CONTENT, LEVEL));
  RATING = new Map([CONTENT.eda, CONTENT.walkthrough].flatMap((tool) => tool.meta.scale)
    .map((point) => [typeof point.label === "string" ? point.label : point.label.en, point.value]));
  globalThis.fetch = fakeProvider;
  handler = await loadFunction({ UNIFIED_ASSESSOR_PASSWORD: PASSWORD, GEMINI_API_KEY: "not-a-real-key" });
  server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    return res.end(fs.readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});

after(async () => {
  globalThis.fetch = realFetch;
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

// ===== the page and its network =====
async function answerApi(route, net) {
  const request = route.request();
  const response = await handler(new Request(API_URL, { method: request.method(), body: request.postData() || undefined }));
  const text = await response.text();
  if (request.method() === "POST") {
    net.api.push({
      raw: request.postData(), body: JSON.parse(request.postData()), status: response.status,
      cors: response.headers.get("Access-Control-Allow-Origin"), reply: JSON.parse(text),
    });
  }
  return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: text });
}

async function openApp() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const net = { api: [], fonts: 0, elsewhere: [] };
  const seen = { console: [], errors: [], dialogs: [] };
  page.on("console", (msg) => { if (["error", "warning"].includes(msg.type())) seen.console.push(`${msg.type()}: ${msg.text()}`); });
  page.on("pageerror", (err) => seen.errors.push(err.message));
  page.on("dialog", (dialog) => { seen.dialogs.push(dialog.message()); return dialog.accept(); });
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(`${origin}/`)) return route.continue();
    if (url === API_URL) return answerApi(route, net);
    if (!FONTS.test(url)) { net.elsewhere.push(url); return route.abort(); }
    net.fonts += 1;
    return route.fulfill({ status: 200, contentType: "text/css", body: "" });
  });
  await page.goto(`${origin}/index.html`);
  return { page, context, net, seen };
}

async function unlock(page) {
  await page.fill("#gate-input", PASSWORD);
  await page.click("#gate-btn");
  await page.waitForSelector("#app:not(.hidden)");
}

const fid = (id) => `[data-fid="${id}"]`;
const value = (page, id) => page.inputValue(fid(id));
const analyses = (net) => net.api.filter((call) => call.body.action === "analyse");
const savedPart = (page, who) => page.evaluate((part) => JSON.parse(JSON.stringify(window.UAApp.state()[part])), who);
const isSafety = (item) => item.urgent === true || item.tags.leg.includes("safety");
const english = (text) => (typeof text === "string" ? text : text.en);

async function fillAll(page, prefix, values) {
  for (const [key, text] of Object.entries(values)) await page.fill(fid(`${prefix}${key}`), text);
}

async function rate(page, item, rating, note) {
  await page.check(fid(`rate-${item.id}-${rating}`));
  if (note) await page.fill(fid(`note-${item.id}`), note);
}

async function observe(page, item, entry) {
  await page.click(fid(`add-${item.id}`));
  await fillAll(page, "obs-", { date: entry.date, class: entry.className, note: entry.note });
  await page.selectOption(fid("obs-level"), entry.level);
  await page.check(fid(`obs-rate-${entry.rating}`));
  await page.click(fid("obs-save"));
  await page.waitForSelector(fid(`add-${item.id}`));
}

/** Clicks "Download report" → { name, rows: the text of each table row, text: the text of the whole document }. */
async function downloadReport(page) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.click(fid("download"))]);
  const name = file.suggestedFilename();
  const zip = await JSZip.loadAsync(fs.readFileSync(await file.path()));
  const parts = {};
  for (const part of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) {
    try {
      parts[part] = new DOMParser({ onError: onErrorStopParsing }).parseFromString(await zip.file(part).async("string"), "text/xml");
    } catch (error) {
      assert.fail(`${name}: ${part} is not well-formed XML: ${error.message}`);
    }
  }
  const textOf = (el) => Array.from(el.getElementsByTagNameNS(W, "t")).map((t) => t.textContent).join("");
  const body = parts["word/document.xml"];
  return { name, rows: Array.from(body.getElementsByTagNameNS(W, "tr")).map(textOf), text: textOf(body) };
}

// What the function must never be sent, checked on the raw request the page made and on what the function sent on.
function assertNoNames(net, names) {
  const sent = [...analyses(net).map((call) => call.raw), ...provider.calls.map((call) => call.sent)];
  assert.ok(sent.length >= 2, "there is a request to the function and one to the provider to check");
  for (const name of names) {
    for (const text of sent) assert.ok(!text.includes(name), `"${name}" is not sent`);
  }
}

// The reply as the contract promises it, whatever the model slipped in: no markdown, known ids, weeks 1 to 10.
function assertClean(reply) {
  assert.ok(reply.priorities.length >= 1 && reply.priorities.length <= 3);
  assert.ok(!JSON.stringify(reply).includes("**") && !JSON.stringify(reply).includes(NOT_AN_ID));
  const weeks = reply.priorities.flatMap((priority) => priority.actions.map((action) => action.weeks));
  assert.ok(weeks.every((n) => Number.isInteger(n) && n >= 1 && n <= 10), `weeks ${weeks}`);
  assert.equal(reply.model, "gemini-3.5-flash");
}

// The page turns "weeks" into a date counted from today.
function assertDated(plan, reply) {
  assert.deepEqual(plan.priorities.map((priority) => priority.actions.map((action) => action.byWhen)),
    reply.priorities.map((priority) => priority.actions.map((action) => addDays(TODAY, 7 * action.weeks))));
}

async function assertQuiet({ net, seen }, refused) {
  // the browser itself reports a refused request (wrong password, providers busy) in the console; nothing else may
  const refusal = (line) => /Failed to load resource/.test(line);
  assert.deepEqual(seen.console.filter((line) => !refusal(line)), []);
  assert.equal(seen.console.filter(refusal).length, refused);
  assert.deepEqual(seen.errors, []);
  assert.deepEqual(net.elsewhere, [], "only this site, Google Fonts and the function are contacted");
  assert.ok(net.fonts > 0);
  // a fulfilled route is not held to CORS by the browser, so the function's headers are checked here
  assert.ok(net.api.every((call) => call.cors === "*"));
  const preflight = await handler(new Request(API_URL, { method: "OPTIONS" }));
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /content-type/i);
  assert.ok(provider.calls.every((call) => PROVIDER.test(call.url)), "the function only calls the AI provider");
}

// ===== the flows =====
test("teacher: unlock, details, ratings and notes in two sections, analysis, an edited action, the Word report", async (t) => {
  const app = await openApp();
  const { page, context, net } = app;
  const sections = CONTENT.eda.sections
    .map((section) => ({ ...section, items: section.items.filter((item) => item.levels.includes(LEVEL)) }))
    .filter((section) => section.items.length);
  const [first, second] = sections;
  const [notYet, inPlace, notApplicable] = first.items;
  const partly = second.items[0];
  const total = sections.reduce((n, section) => n + section.items.length, 0);
  const labels = CONTENT.eda.meta.scale.map((point) => english(point.label));
  const editedDate = addDays(TODAY, 10);
  provider.calls.length = 0;
  let reply;

  await t.test("the password is checked by the function, which hands over the checklist", async () => {
    await page.fill("#gate-input", "not-the-password");
    await page.click("#gate-btn");
    await page.waitForSelector("#gate-error:not(.hidden)");
    assert.match(await page.textContent("#gate-error"), /Incorrect password/);
    assert.equal(await page.evaluate(() => window.UAApp.content()), null);
    await unlock(page);
    assert.deepEqual(net.api.map((call) => [call.body.action, call.status]), [["unlock", 401], ["unlock", 200]]);
    assert.deepEqual(await page.evaluate(() => window.UAApp.content()), JSON.parse(JSON.stringify(CONTENT)), "the page shows what the function holds");
    assert.ok(!net.api[1].raw.includes('"source"') && !JSON.stringify(net.api[1].reply).includes('"source"'), "the source references stay private");
    assert.equal(await page.locator(".home-card").count(), 2);
  });

  await t.test("details, then three ratings with notes in two sections and one N.A.", async () => {
    await page.click('.home-card[data-route="teacher"]');
    await fillAll(page, "d-", { centre: TEACHER.centre, className: TEACHER.className, teachers: TEACHER.teachers });
    await page.selectOption(fid("d-level"), LEVEL);
    await page.check(fid("d-mode-peer"));
    await page.fill(fid("d-partner"), TEACHER.partner);
    await page.click(fid("start"));
    assert.deepEqual(await page.locator(".item-card").evaluateAll((cards) => cards.map((card) => card.dataset.item)), first.items.map((item) => item.id));
    await rate(page, notYet, 0, NOTES.notYet);
    await rate(page, inPlace, 2, NOTES.inPlace);
    await rate(page, notApplicable, "na");
    await page.click(fid(`sec-${second.id}`));
    await rate(page, partly, 1, `  ${NOTES.partly}\n`);
    assert.equal(await page.textContent(`${fid(`sec-${first.id}`)} .tab-count`), `3 / ${first.items.length}`);
    assert.equal(await page.textContent(`${fid(`sec-${second.id}`)} .tab-count`), `1 / ${second.items.length}`);
    assert.equal(net.api.length, 2, "nothing is sent while rating");
  });

  await t.test("busy providers end as a message with Try again; the work is kept and the reason stays in the function log", async (st) => {
    await page.click(fid("step-plan"));
    assert.equal(await page.textContent(".tv .counts"), `You rated 4 of ${total} items. 2 are rated “${labels[0]}” or “${labels[1]}”.`);
    assert.match(await page.textContent(".tv .privacy"), /sent to an AI service, which may keep them.*names you typed in the details are not sent/);
    provider.busy = true; // every model answers 429, so the function itself gives up with its 502
    const log = st.mock.method(console, "error", () => {});
    await page.click(fid("ask"));
    await page.waitForSelector(".tv .error-banner");
    provider.busy = false;
    assert.match(await page.textContent(".tv .error-banner"), /AI providers are busy right now\. Your ratings and notes are kept/);
    assert.equal(await page.textContent(fid("ask")), "Try again");
    const [busy] = analyses(net);
    assert.deepEqual([busy.status, busy.reply.error], [502, "All AI providers are busy right now. Please try again in a minute."]);
    assert.ok(!JSON.stringify(busy.reply).includes("e2e-provider-account"), "the provider's own words are not passed on");
    assert.equal(log.mock.calls.length, 1);
    assert.ok(log.mock.calls[0].arguments[0].includes(QUOTA_TEXT));
    assert.equal(Object.keys((await savedPart(page, "teacher")).ratings).length, 4);
  });

  await t.test("the analysis comes back through the function and fills the plan", async () => {
    await page.click(fid("ask"));
    await page.waitForSelector(fid("plan-teacher-summary"));
    const call = analyses(net)[1];
    reply = call.reply;
    assert.equal(call.status, 200);
    assert.deepEqual(call.body, {
      password: PASSWORD, action: "analyse", tool: "eda", lang: "en", level: LEVEL, mode: "peer",
      observations: [
        { itemId: notYet.id, rating: 0, note: NOTES.notYet }, { itemId: inPlace.id, rating: 2, note: NOTES.inPlace },
        { itemId: partly.id, rating: 1, note: NOTES.partly },
      ],
    }, "ratings and notes only: the N.A. item and every detail stay on the device");
    assertClean(reply);
    assert.deepEqual(reply.priorities.map((p) => [p.title, p.itemIds, p.gap]), [
      [`Stand-in priority for ${NO[notYet.id]}`, [notYet.id], `The record says: ${NOTES.notYet}`],
      [`Stand-in priority for ${NO[partly.id]}`, [partly.id], `The record says: ${NOTES.partly}`],
    ], "the model was given the notes and the numbers the teacher sees; its item ids were read back and its slips cleaned up");
    assert.ok(provider.calls.at(-1).sent.includes(`[${NO[notYet.id]}] `) && !provider.calls.at(-1).sent.includes(`[${notYet.id}]`), "no item id goes to the model");
    assert.equal(reply.priorities[0].actions[1].weeks, isSafety(notYet) ? 1 : 10);
    assert.deepEqual(reply.strengths, [{ text: `Stand-in strength for ${NO[inPlace.id]}.`, itemIds: [inPlace.id] }]);
    assert.deepEqual(await page.locator(".plan .priority .id-chip").allTextContents(), [NO[notYet.id], NO[partly.id]]);

    const { plan } = await savedPart(page, "teacher");
    assert.equal(await value(page, "plan-teacher-summary"), "Stand-in summary of 3 observations.");
    assert.equal(await value(page, "plan-teacher-p1-gap"), `The record says: ${NOTES.notYet}`);
    assert.equal(await page.locator(".plan .priority").count(), 2);
    assert.equal(plan.createdOn, TODAY);
    assertDated(plan, reply);
  });

  await t.test("no centre, class, teacher or partner name is sent to the function or the AI provider", () => {
    assertNoNames(net, Object.values(TEACHER));
    assert.ok(provider.calls.at(-1).sent.includes(NOTES.notYet), "the notes are what the provider is given");
  });

  await t.test("an action and its date are edited, and the Word report holds them", async () => {
    await fillAll(page, "plan-teacher-p1a1-", { text: EDITED.teacher.text, who: EDITED.teacher.who, when: editedDate });
    assert.deepEqual((await savedPart(page, "teacher")).plan.priorities[0].actions[0], { id: "p1a1", ...EDITED.teacher, byWhen: editedDate });
    await page.click(fid("to-files"));
    const report = await downloadReport(page);
    assert.equal(report.name, `EDA 2027 - ${TEACHER.className} - ${TODAY}.docx`);
    const wanted = [
      ...Object.values(TEACHER), english(CONTENT.eda.meta.title), NOTES.notYet, NOTES.inPlace, NOTES.partly,
      english(notYet.text), english(partly.text), "Stand-in summary of 3 observations.", `Stand-in priority for ${NO[partly.id]}`,
    ];
    for (const text of wanted) assert.ok(report.text.includes(text), `the report holds "${text}"`);
    const row = report.rows.find((text) => text.includes(EDITED.teacher.text));
    assert.ok(row && row.includes(EDITED.teacher.who) && row.includes(inReport(editedDate)), `the edited action sits with its role and date: ${row}`);
    assert.ok(!report.text.includes(`Stand-in action for ${NO[notYet.id]}.`), "the wording that was replaced is gone");
    const untouched = report.rows.find((text) => text.includes(`Stand-in second action for ${NO[notYet.id]}.`));
    const itsDate = inReport(addDays(TODAY, 7 * reply.priorities[0].actions[1].weeks));
    assert.ok(untouched.includes("Level head") && untouched.includes(itsDate), "an action left alone keeps the date worked out from its weeks");
    const record = [NO[notYet.id], labels[0], NOTES.notYet];
    assert.ok(report.rows.some((text) => record.every((part) => text.includes(part))), "the record shows the rating beside the note");
    for (const item of [notYet, inPlace, partly]) assert.ok(!report.text.includes(item.id), `the report shows the number of ${item.id}, not the id`);
  });

  await t.test("nothing unexpected: no console errors, no request to anywhere else", async () => {
    assert.equal(net.api.length, 4, "two password checks and two analyse requests");
    await assertQuiet(app, 2);
  });

  await context.close();
});

test("leader: details with a term start, observations in two focus areas, strategies for a date range, the Word report", async (t) => {
  const app = await openApp();
  const { page, context, net } = app;
  const [areaOne, areaTwo] = CONTENT.walkthrough.focusAreas;
  const [itemOne, itemTwo] = [areaOne.items[0], areaTwo.items[0]];
  const labels = CONTENT.walkthrough.meta.scale.map((point) => point.label);
  const level = (item) => (item.levels.includes(LEVEL) ? LEVEL : item.levels[0]);
  // week 1 and week 3 in the first focus area, week 2 in the second; the strategies are asked for weeks 1 and 2
  const entries = [
    { itemId: itemOne.id, date: TERM_START, className: ROOMS[0], level: level(itemOne), rating: 0, note: NOTES.walk1 },
    { itemId: itemOne.id, date: TODAY, className: ROOMS[1], level: level(itemOne), rating: 1, note: NOTES.walk3 },
    { itemId: itemTwo.id, date: addDays(TERM_START, 8), className: ROOMS[2], level: level(itemTwo), rating: 2, note: NOTES.walk2 },
  ];
  const range = { from: TERM_START, to: addDays(TERM_START, 13) };
  const editedDate = addDays(TODAY, 4);
  provider.calls.length = 0;

  await t.test("details: the first day of term sets the week", async () => {
    await unlock(page);
    await page.click('.home-card[data-route="leader"]');
    await fillAll(page, "ld-", { ...LEADER, termStart: TERM_START });
    assert.equal(await page.textContent(".week-line"), "This is week 3 of the term.");
    await page.click(fid("ld-start"));
    assert.equal(await page.locator("details.week").count(), 10);
    assert.equal(await page.getAttribute("details.week.is-current", "data-week"), "3");
  });

  await t.test("observations are recorded in two focus areas on different dates", async () => {
    await page.click(fid("step-observe"));
    await page.click(fid(`area-${areaOne.id}`));
    await observe(page, itemOne, entries[0]);
    await observe(page, itemOne, entries[1]);
    await page.click(fid(`area-${areaTwo.id}`));
    await observe(page, itemTwo, entries[2]);
    assert.deepEqual((await savedPart(page, "leader")).entries, entries.map((entry, i) => ({ id: `e${i + 1}`, ...entry })));
    assert.equal(await page.locator(`.item-card[data-item="${itemTwo.id}"] .obs`).count(), 1);
    await page.click(fid("step-term"));
    for (const week of [1, 2, 3]) assert.equal(await page.textContent(`details.week[data-week="${week}"] .tab-count`), "1 observation");
    assert.equal(net.api.length, 1, "nothing is sent while recording");
  });

  await t.test("strategies for the first two weeks come back through the function", async () => {
    await page.click(fid("step-plan"));
    assert.equal(await page.textContent(".lv .counts"), `3 observations. 1 rated “${labels[0]}”, 1 rated “${labels[1]}”.`);
    await page.check(fid("range-dates"));
    await fillAll(page, "range-", range);
    assert.equal(await page.textContent(".lv .counts"), `2 observations between these dates. 1 rated “${labels[0]}”, 0 rated “${labels[1]}”.`);
    assert.match(await page.textContent(".lv .privacy"), /centre, class and leader names you typed are not sent/);
    await page.click(fid("ask"));
    await page.waitForSelector(fid("plan-leader-summary"));
    const [call] = analyses(net);
    assert.equal(call.status, 200);
    assert.deepEqual(call.body, {
      password: PASSWORD, action: "analyse", tool: "walkthrough", lang: "en",
      observations: [
        { itemId: itemOne.id, rating: 0, note: NOTES.walk1, level: entries[0].level, week: 1 },
        { itemId: itemTwo.id, rating: 2, note: NOTES.walk2, level: entries[2].level, week: 2 },
      ],
    }, "only the observations between the two dates, without their dates and classes");
    assertClean(call.reply);
    assert.deepEqual(call.reply.priorities.map((p) => [p.title, p.itemIds, p.gap]),
      [[`Stand-in priority for ${itemOne.id}`, [itemOne.id], `The record says: ${NOTES.walk1}`]]);
    const { plan } = await savedPart(page, "leader");
    assert.equal(await value(page, "plan-leader-summary"), "Stand-in summary of 2 observations.");
    assert.equal(await value(page, "plan-leader-s1-text"), `Stand-in strength for ${itemTwo.id}.`);
    assertDated(plan, call.reply);
  });

  await t.test("no centre, leader or class name is sent to the function or the AI provider", () => {
    assertNoNames(net, [LEADER.centre, LEADER.leaders, ...ROOMS]);
    assert.ok(!provider.calls.some((call) => call.sent.includes(NOTES.walk3)), "an observation outside the dates is not sent on");
  });

  await t.test("a strategy and its date are edited, and the Word report holds them with every observation", async () => {
    await fillAll(page, "plan-leader-p1a1-", { text: EDITED.leader.text, who: EDITED.leader.who, when: editedDate });
    await page.click(fid("to-files"));
    const report = await downloadReport(page);
    assert.equal(report.name, `Centre Walkthrough 2027 - ${LEADER.centre} - ${LEADER.term} - ${TODAY}.docx`);
    const wanted = [LEADER.centre, LEADER.leaders, CONTENT.walkthrough.meta.title, areaOne.title, areaTwo.title, "Stand-in summary of 2 observations."];
    for (const text of wanted) assert.ok(report.text.includes(text), `the report holds "${text}"`);
    const row = report.rows.find((text) => text.includes(EDITED.leader.text));
    assert.ok(row && row.includes(EDITED.leader.who) && row.includes(inReport(editedDate)), `the edited strategy sits with its role and date: ${row}`);
    assert.ok(!report.text.includes(`Stand-in action for ${itemOne.id}.`), "the wording that was replaced is gone");
    for (const entry of entries) { // the week 3 observation was not analysed, but it is part of the record
      const parts = [entry.itemId, inReport(entry.date), entry.className, labels[entry.rating], entry.note];
      assert.ok(report.rows.some((text) => parts.every((part) => text.includes(part))), `the record has a row with ${parts.join(", ")}`);
    }
  });

  await t.test("nothing unexpected: no console errors, no request to anywhere else", async () => {
    assert.equal(net.api.length, 2, "one password check and one analyse request");
    await assertQuiet(app, 0);
  });

  await context.close();
});
