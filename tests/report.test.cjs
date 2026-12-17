"use strict";

// The report builder runs in headless Chromium (vendor/docx.umd.js, js/store.js for the item numbers and
// js/report-docx.js); the .docx comes back as bytes and is opened in Node with jszip + xmldom. The content is the fictional sample only.
//   NODE_PATH=<testenv>/node_modules node --test tests/report.test.cjs

const { test, before, after } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { chromium } = require("playwright");
const JSZip = require("jszip");
const { DOMParser, onErrorStopParsing } = require("@xmldom/xmldom");

const ROOT = path.join(__dirname, "..");
const CONTENT = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/content.sample.json"), "utf8"));
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "ua-report-"));
const LO_PROFILE = path.join(os.tmpdir(), "lo-report");
const TODAY = "2026-12-14";
const PRIORITY_HEADERS = ["Priority and linked items", "What we noticed", "Why it matters", "Actions", "Who", "By when", "Reviewed on"];

let browser;
let page;
const pageErrors = [];

before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => pageErrors.push(`console: ${message.text()}`));
  await page.setContent("<!doctype html><title>report tests</title>");
  await page.addScriptTag({ path: path.join(ROOT, "vendor/docx.umd.js") });
  await page.addScriptTag({ path: path.join(ROOT, "js/store.js") });
  await page.evaluate(() => { window.globalsBefore = Object.keys(window); });
  await page.addScriptTag({ path: path.join(ROOT, "js/report-docx.js") });
});

after(async () => {
  if (browser) await browser.close();
  fs.rmSync(OUT, { recursive: true, force: true });
});

/* ---------- snapshots (State and Plan shapes of the contract, section 3) ---------- */

const emptyTeacher = () => ({
  details: { centre: "", className: "", level: "", teachers: "", date: "", mode: "self", partner: "" },
  lang: "en", ratings: {}, plan: null,
});
const emptyLeader = () => ({ details: { centre: "", term: "", year: "", leaders: "", termStart: "" }, entries: [], plan: null });
const snapshot = (state, lang = "en") => ({ content: CONTENT, state, lang, today: TODAY });

const PLAN = {
  createdOn: "2026-12-14", model: "mock-model",
  summary: "The door and the displays work for the children.\nTwo things need attention this month.",
  strengths: [
    { id: "s1", text: "The class name and photographs sit at the children's eye level.", itemIds: ["P1.1", "SP3"] }, // SP3: an earlier checklist
    { id: "s2", text: "Teachers added this strength themselves.", itemIds: [] },
  ],
  priorities: [
    {
      id: "p1", title: "Clear the walkway by the window", itemIds: ["P2.2"],
      gap: "A trolley is parked across the walkway and hides the mat from the door.",
      why: "Supervision comes first. This is Sample principle 6 in the room.",
      actions: [
        { id: "a1", text: "Move the trolley into the store room.", who: "Both class teachers", byWhen: "2026-12-21" },
        { id: "a2", text: "Stand at the door at arrival and check that the mat is in view.", who: "Level head", byWhen: "2026-12-28" },
      ],
    },
    {
      id: "p2", title: "Bring materials down to the bottom two shelves", itemIds: ["P1.2", "P3.6"], // P3.6 is 3.2 for preschool
      gap: "The top two shelves are above the children's reach.",
      why: "Children choose for themselves only when they can reach. This is Sample teaching principle 5.",
      actions: [{ id: "a3", text: "Swap the top trays with the storage boxes below.", who: "Class teacher", byWhen: "2027-01-11" }],
    },
  ],
};
const PLAN_DATES = ["21 Dec 2026", "28 Dec 2026", "11 Jan 2027"];

const PLAN_ZH = {
  createdOn: "2026-12-14", model: "mock-model",
  summary: "教室入口和展示区对幼儿很友好。",
  strengths: [{ id: "s1", text: "班级名称和照片在幼儿视线高度。", itemIds: ["P1.1"] }],
  priorities: [{
    id: "p1", title: "清理窗边通道", itemIds: ["P2.2"],
    gap: "推车停在通道上，从门口看不到地垫。",
    why: "看护安全最重要。",
    actions: [{ id: "a1", text: "把推车移到储藏室。", who: "两位班级教师", byWhen: "2026-12-21" }],
  }],
};

const RATINGS = {
  "P1.1": { rating: 2, note: "" },
  "P1.2": { rating: 0, note: "Top two shelves are above the children's reach." },
  "P1.3": { rating: 1, note: "Half of the wall is teacher-made." },
  "P2.1": { rating: "na", note: "The new concept starts next week." },
  "P2.2": { rating: 0, note: "Trolley parked across the walkway.\nMat hidden from the door." },
  "P3.1": { rating: 2, note: "Rated before the level was changed." }, // an infant item: not part of a preschool report
  "P3.5": { rating: null, note: "" },
};

const teacherState = (lang = "en", plan = PLAN) => ({
  details: {
    centre: "Sample Centre", className: "K1 Honesty", level: "preschool", teachers: "Teacher One, Teacher Two",
    date: "2026-12-03", mode: "peer", partner: "Teacher Three",
  },
  lang, ratings: RATINGS, plan,
});

const ENTRIES = [
  { id: "e1", itemId: "F1.1", date: "2027-01-12", className: "N2 Joy", level: "preschool", rating: 0, note: "No photographs at the door." },
  { id: "e2", itemId: "F1.1", date: "2027-01-06", className: "Infant Bay", level: "infant", rating: 2, note: "" },
  { id: "e3", itemId: "F1.2", date: "2027-01-07", className: "PG Hope", level: "early", rating: 1, note: "Two shelves are too high." },
  { id: "e4", itemId: "F3.3", date: "2027-02-02", className: "K2 Grace", level: "", rating: 0, note: "Reading corner is out of sight\nfrom the art table." },
  { id: "e5", itemId: "F9.9", date: "2027-02-03", className: "Nowhere", level: "preschool", rating: 0, note: "An id that is not in the content." },
];

const leaderState = () => ({
  details: { centre: "Sample Centre", term: "2", year: "2027", leaders: "Leader One", termStart: "2027-01-04" },
  entries: ENTRIES,
  plan: { ...PLAN, priorities: [{ ...PLAN.priorities[0], itemIds: ["F1.1", "F3.3"] }] },
});

/* ---------- building in the page, reading in Node ---------- */

async function build(kind, snap) {
  const base64 = await page.evaluate(async ([k, s]) => {
    const blob = await window.UAReport.build(k, s);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }, [kind, snap]);
  return Buffer.from(base64, "base64");
}

const parseXml = (xml) => new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, "text/xml");
const elements = (node, name) => Array.from(node.getElementsByTagNameNS(W, name));
const paragraphText = (p) => elements(p, "t").map((t) => t.textContent).join("");
const cellText = (tc) => elements(tc, "p").map(paragraphText).join("\n");

// → { bytes, zip, xml, styles, footer, paragraphs: string[], text, tables: string[][][] }
async function open(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const part = (name) => zip.file(name).async("string");
  const xml = await part("word/document.xml");
  const doc = parseXml(xml);
  const paragraphs = elements(doc, "p").map(paragraphText);
  const tables = elements(doc, "tbl").map((tbl) => elements(tbl, "tr").map((tr) => elements(tr, "tc").map(cellText)));
  const footerName = Object.keys(zip.files).find((name) => /^word\/footer\d*\.xml$/.test(name));
  return {
    bytes, zip, xml, doc, paragraphs, tables, text: paragraphs.join("\n"),
    styles: await part("word/styles.xml"), footer: footerName ? await part(footerName) : "",
  };
}

const report = async (kind, snap) => open(await build(kind, snap));
const tableWith = (opened, firstHeader) => opened.tables.find((rows) => rows[0][0] === firstHeader);
const tablesWith = (opened, firstHeader) => opened.tables.filter((rows) => rows[0][0] === firstHeader);
const rowOf = (rows, firstCell) => rows.find((cells) => cells[0] === firstCell);

/* ---------- tests ---------- */

test("the script adds one global and returns a .docx blob", async () => {
  const added = await page.evaluate(() => Object.keys(window).filter((key) => !window.globalsBefore.includes(key) && key !== "globalsBefore"));
  assert.deepEqual(added, ["UAReport"]);
  const type = await page.evaluate(async (snap) => (await window.UAReport.build("teacher", snap)).type, snapshot(emptyTeacher()));
  assert.equal(type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
});

test("an empty state builds both reports, with a dash where there is nothing", async (t) => {
  for (const lang of ["en", "zh"]) {
    await t.test(`teacher, ${lang}`, async () => {
      const opened = await report("teacher", snapshot({ ...emptyTeacher(), lang }, lang));
      const items = CONTENT.eda.sections.flatMap((section) => section.items);
      for (const section of CONTENT.eda.sections) assert.ok(opened.text.includes(section.title[lang]), `section ${section.id} is listed`);
      const recordRows = tablesWith(opened, lang === "zh" ? "Item 项目" : "Item").flatMap((rows) => rows.slice(1, -1));
      assert.equal(recordRows.length, items.length, "with no level chosen every item is listed");
      for (const cells of recordRows) assert.deepEqual(cells.slice(2), ["–", "–"], `${cells[0]} shows a dash for rating and note`);
      const priorities = tableWith(opened, lang === "zh" ? "Priority and linked items 优先事项及相关项目" : PRIORITY_HEADERS[0]);
      assert.deepEqual(priorities[1], ["–", "–", "–", "–", "–", "–", ""]);
      assert.ok(opened.paragraphs.filter((p) => p === "–").length >= 2, "summary and strengths show a dash");
    });
  }
  await t.test("leader", async () => {
    const opened = await report("leader", snapshot(emptyLeader()));
    for (const area of CONTENT.walkthrough.focusAreas) assert.ok(opened.text.includes(`${area.id}  ${area.title}`));
    assert.equal(opened.paragraphs.filter((p) => p === "– No observations recorded").length, CONTENT.walkthrough.focusAreas.length);
    const overview = tableWith(opened, "Focus area");
    assert.deepEqual(overview[overview.length - 1], ["Total", "0", "0", "0", "0"]);
    assert.deepEqual(tableWith(opened, PRIORITY_HEADERS[0])[1], ["–", "–", "–", "–", "–", "–", ""]);
  });
  assert.deepEqual(pageErrors, []);
});

test("teacher report in English: details, plan, full record, tallies, sign-off", async (t) => {
  const opened = await report("teacher", snapshot(teacherState()));

  await t.test("title in both languages and the details", () => {
    assert.equal(opened.paragraphs[0], CONTENT.eda.meta.title.en);
    assert.equal(opened.paragraphs[1], CONTENT.eda.meta.title.zh);
    const details = opened.tables[0].flat();
    const pairs = Object.fromEntries(details.map((cell, i) => [cell, details[i + 1]]).filter((_, i) => i % 2 === 0));
    assert.deepEqual(pairs, {
      Centre: "Sample Centre", Class: "K1 Honesty", Level: CONTENT.labels.levels.preschool.en,
      "Teacher(s)": "Teacher One, Teacher Two", "Date of assessment": "3 Dec 2026",
      "Type of assessment": "Peer assessment", "Assessed with": "Teacher Three", "Report date": "14 Dec 2026",
    });
  });

  await t.test("every priority, action, who and by-when date", () => {
    assert.ok(opened.paragraphs.includes("Analysis and next steps"));
    for (const line of PLAN.summary.split("\n")) assert.ok(opened.paragraphs.includes(line), line);
    assert.ok(opened.paragraphs.includes(`${PLAN.strengths[0].text} (1.1)`));
    assert.ok(opened.paragraphs.includes(PLAN.strengths[1].text));
    const rows = tableWith(opened, PRIORITY_HEADERS[0]);
    assert.deepEqual(rows[0], PRIORITY_HEADERS);
    const [p1, p2] = PLAN.priorities;
    assert.deepEqual(rows.slice(1), [
      [`1. ${p1.title}\nLinked items: 2.2`, p1.gap, p1.why, p1.actions[0].text, p1.actions[0].who, PLAN_DATES[0], ""],
      ["", "", "", p1.actions[1].text, p1.actions[1].who, PLAN_DATES[1], ""],
      [`2. ${p2.title}\nLinked items: 1.2, 3.2`, p2.gap, p2.why, p2.actions[0].text, p2.actions[0].who, PLAN_DATES[2], ""],
    ]);
    for (const merge of ["restart", "continue"]) { // priority, noticed and why span the two actions of the first priority
      assert.equal(opened.xml.split(`<w:vMerge w:val="${merge}"/>`).length - 1, 3, merge);
    }
  });

  await t.test("every rated item and note, unrated items with a dash, other levels left out", () => {
    const [a, b, e, d, , f] = tablesWith(opened, "Item");
    assert.equal(tablesWith(opened, "Item").length, 7, "the seven principles");
    for (const title of ["1  A welcoming room", "3  Learning spaces", "7  A place to gather"]) assert.ok(opened.paragraphs.includes(title), title);
    assert.deepEqual(a[0], ["Item", "Statement", "Rating", "What we saw"]);
    const text = (id) => CONTENT.eda.sections.flatMap((s) => s.items).find((item) => item.id === id).text.en;
    assert.deepEqual(a.slice(1, -1), [
      ["1.1", text("P1.1"), "Consistently", "–"],
      ["1.2", text("P1.2"), "Not yet", RATINGS["P1.2"].note],
      ["1.3", text("P1.3"), "Partly", RATINGS["P1.3"].note],
    ]);
    assert.deepEqual(b.slice(1, -1), [
      ["2.1", text("P2.1"), "N.A.", RATINGS["P2.1"].note],
      ["2.2", text("P2.2"), "Not yet", RATINGS["P2.2"].note],
    ]);
    // the numbers are the ones the teacher sees for the level: the data ids P3.5, P3.6 and P6.2
    assert.deepEqual(e.slice(1, -1), [["3.1", text("P3.5"), "–", "–"], ["3.2", text("P3.6"), "–", "–"]]);
    assert.deepEqual(f.slice(1, -1), [["6.1", text("P6.2"), "–", "–"]]);
    assert.doesNotMatch(opened.text, /\bS?P\d/, "no item or principle id is printed");
    // an item's tick-list is printed under its statement
    const ticks = CONTENT.eda.sections[3].items[0].checklist.map((line) => line.en);
    assert.deepEqual(d.slice(1, -1), [["4.1", [text("P4.1"), ...ticks].join("\n"), "–", "–"]]);
    assert.ok(!opened.text.includes(RATINGS["P3.1"].note) && !opened.text.includes(text("P3.1")) && !opened.text.includes(text("P3.3")));
    assert.deepEqual(a[a.length - 1], ["Tally: Not yet 1 · Partly 1 · Consistently 1 · N.A. 0"]);
    assert.deepEqual(b[b.length - 1], ["Tally: Not yet 1 · Partly 0 · Consistently 0 · N.A. 1"]);
    assert.deepEqual(e[e.length - 1], ["Tally: Not yet 0 · Partly 0 · Consistently 0 · N.A. 0"]);
  });

  await t.test("sign-off lines, and no Chinese labels in an English report", () => {
    assert.deepEqual(opened.tables[opened.tables.length - 1], [["Teacher\n\n", "Peer or leader\n\n", "Date discussed\n\n"]]);
    assert.ok(!/重要原因|负责人|完成日期|不适用|尚未/.test(opened.text));
  });
  assert.deepEqual(pageErrors, []);
});

test("teacher report in Chinese: Chinese item texts and labels in both languages", async () => {
  const opened = await report("teacher", snapshot(teacherState("zh", PLAN_ZH), "zh"));
  const items = CONTENT.eda.sections.flatMap((section) => section.items);
  const zh = (id) => items.find((item) => item.id === id).text.zh;
  const [a, b] = tablesWith(opened, "Item 项目");
  assert.deepEqual(a[0], ["Item 项目", "Statement 评估内容", "Rating 评分", "What we saw 观察记录"]);
  assert.deepEqual(a[1], ["1.1", zh("P1.1"), "Consistently 持续做到", "–"]);
  assert.deepEqual(a[2], ["1.2", zh("P1.2"), "Not yet 尚未", RATINGS["P1.2"].note]);
  assert.deepEqual(b[1].slice(0, 3), ["2.1", zh("P2.1"), "N.A. 不适用"]);
  assert.ok(opened.text.includes(CONTENT.eda.sections[3].items[0].checklist[0].zh) && !opened.text.includes(CONTENT.eda.sections[3].items[0].checklist[0].en));
  assert.deepEqual(a[a.length - 1], ["Tally 小计: Not yet 尚未 1 · Partly 部分做到 1 · Consistently 持续做到 1 · N.A. 不适用 0"]);
  assert.ok(!opened.text.includes(items[0].text.en), "statements are in the report language only");
  for (const section of CONTENT.eda.sections.filter((s) => s.levels.includes("preschool"))) assert.ok(opened.text.includes(section.title.zh));

  const priorities = tableWith(opened, "Priority and linked items 优先事项及相关项目");
  assert.deepEqual(priorities[0].slice(1), ["What we noticed 我们观察到的情况", "Why it matters 重要原因", "Actions 行动", "Who 负责人", "By when 完成日期", "Reviewed on 检讨日期"]);
  const [p1] = PLAN_ZH.priorities;
  assert.deepEqual(priorities[1], [`1. ${p1.title}\nLinked items 相关项目: 2.2`, p1.gap, p1.why, p1.actions[0].text, p1.actions[0].who, "21 Dec 2026", ""]);
  assert.ok(opened.paragraphs.includes(PLAN_ZH.summary) && opened.paragraphs.includes(`${PLAN_ZH.strengths[0].text} (1.1)`));
  for (const label of ["Analysis and next steps 分析与跟进事项", "Summary 总结", "What is strong 做得好的方面", "Full record 完整记录", "Sign-off 签署"]) {
    assert.ok(opened.paragraphs.includes(label), label);
  }
  const details = opened.tables[0].flat();
  assert.ok(details.includes("Class 班级") && details.includes("Peer assessment 同伴评估"));
  assert.ok(details.includes(`${CONTENT.labels.levels.preschool.en} ${CONTENT.labels.levels.preschool.zh}`));
  assert.deepEqual(opened.tables[opened.tables.length - 1][0].map((cell) => cell.trim()), ["Teacher 教师", "Peer or leader 同伴或主管", "Date discussed 讨论日期"]);
  assert.ok(opened.footer.includes(CONTENT.eda.meta.title.zh) && opened.footer.includes("Page 页"));
  assert.deepEqual(pageErrors, []);
});

test("leader report: strategies, observations by focus area, summary table", async () => {
  const opened = await report("leader", snapshot(leaderState(), "zh")); // the leaders' tool is English whatever the language
  assert.equal(opened.paragraphs[0], CONTENT.walkthrough.meta.title);
  assert.deepEqual(opened.tables[0], [
    ["Centre", "Sample Centre", "Term", "Term 2"],
    ["Year", "2027", "Leader(s)", "Leader One"],
    ["First day of term", "4 Jan 2027", "Report date", "14 Dec 2026"],
  ]);

  assert.ok(opened.paragraphs.includes("Leadership strategies") && !opened.paragraphs.includes("Analysis and next steps"));
  const priorities = tableWith(opened, PRIORITY_HEADERS[0]);
  const [p1] = PLAN.priorities;
  assert.deepEqual(priorities[0], PRIORITY_HEADERS);
  assert.deepEqual(priorities[1], [`1. ${p1.title}\nLinked items: F1.1, F3.3`, p1.gap, p1.why, p1.actions[0].text, p1.actions[0].who, PLAN_DATES[0], ""]);
  assert.deepEqual(priorities[2].slice(3), [p1.actions[1].text, p1.actions[1].who, PLAN_DATES[1], ""]);

  const [f1, f2, f3] = CONTENT.walkthrough.focusAreas;
  const [first, third, retired] = tablesWith(opened, "Item");
  assert.equal(tablesWith(opened, "Item").length, 3, "only focus areas with observations get a table");
  assert.deepEqual(first, [
    ["Item", "Date", "Class", "Level", "Rating", "Note"],
    [`F1.1  ${f1.items[0].text}`, "6 Jan 2027", "Infant Bay", CONTENT.labels.levels.infant.en, "Consistently", "–"],
    [`F1.1  ${f1.items[0].text}`, "12 Jan 2027", "N2 Joy", CONTENT.labels.levels.preschool.en, "Not yet", ENTRIES[0].note],
    [`F1.2  ${f1.items[1].text}`, "7 Jan 2027", "PG Hope", CONTENT.labels.levels.early.en, "Partly", ENTRIES[2].note],
  ]);
  assert.deepEqual(third[1], [`F3.3  ${f3.items[2].text}`, "2 Feb 2027", "K2 Grace", "–", "Not yet", ENTRIES[3].note]);
  const emptyArea = opened.paragraphs.indexOf(`F2  ${f2.title}`);
  assert.equal(opened.paragraphs[emptyArea + 1], "– No observations recorded");
  assert.ok(!opened.text.includes(f2.items[0].text), "only items that were observed are listed");
  // an observation whose item is not in the checklist any more is not left out: it comes last, under its own heading
  const RETIRED = "Items no longer in the checklist";
  assert.ok(opened.paragraphs.indexOf(RETIRED) > opened.paragraphs.indexOf(`F3  ${f3.title}`));
  assert.deepEqual(retired[1], ["F9.9", "3 Feb 2027", "Nowhere", CONTENT.labels.levels.preschool.en, "Not yet", ENTRIES[4].note]);
  const current = await report("leader", snapshot({ ...leaderState(), entries: ENTRIES.slice(0, 4) }));
  assert.ok(!current.text.includes(RETIRED), "no such heading when every observation has its item");

  assert.deepEqual(tableWith(opened, "Focus area"), [
    ["Focus area", "Observations", "Not yet", "Partly", "Consistently"],
    [`F1  ${f1.title}`, "3", "1", "1", "1"],
    [`F2  ${f2.title}`, "0", "0", "0", "0"],
    [`F3  ${f3.title}`, "1", "1", "0", "0"],
    [RETIRED, "1", "1", "0", "0"],
    ["Total", "5", "3", "1", "1"],
  ]);
  // the sign-off lines are the content's; without any, the report has its own
  assert.deepEqual(opened.tables[opened.tables.length - 1][0].map((cell) => cell.trim()), CONTENT.walkthrough.meta.signOff);
  const plain = structuredClone(CONTENT);
  delete plain.walkthrough.meta.signOff;
  const own = await report("leader", { ...snapshot(leaderState()), content: plain });
  assert.deepEqual(own.tables[own.tables.length - 1][0].map((cell) => cell.trim()), ["Centre leader", "Discussed with", "Date discussed"]);
  assert.ok(!/[一-鿿]/.test(opened.text), "no Chinese in the leaders' report");
  assert.deepEqual(pageErrors, []);
});

test("page and type: A4 landscape, fonts, colours, footer, no images", async () => {
  for (const [kind, snap] of [["teacher", snapshot(teacherState("zh", PLAN_ZH), "zh")], ["leader", snapshot(leaderState())]]) {
    const opened = await report(kind, snap);
    const size = elements(opened.doc, "pgSz")[0];
    assert.deepEqual(["w", "h", "orient"].map((name) => size.getAttributeNS(W, name)), ["16838", "11906", "landscape"], kind);
    const fonts = [opened.styles, opened.xml, opened.footer].flatMap((xml) => xml.match(/<w:rFonts[^>]*>/g) || []);
    assert.ok(fonts.length > 0);
    for (const font of fonts) {
      assert.ok(font.includes('w:ascii="Century Gothic"') && font.includes('w:eastAsia="Microsoft YaHei"'), font);
    }
    const defaults = opened.styles.slice(opened.styles.indexOf("<w:docDefaults>"), opened.styles.indexOf("</w:docDefaults>"));
    assert.ok(defaults.includes('w:eastAsia="Microsoft YaHei"'), "the document default font covers Chinese text");
    const bodySize = Number(/<w:sz w:val="(\d+)"\/>/.exec(defaults)[1]);
    assert.ok(bodySize >= 18 && bodySize <= 20, `body ${bodySize / 2} pt`);
    assert.ok(opened.xml.includes('w:fill="005182"') && opened.xml.includes('w:color w:val="FFFFFF"'), "navy header fill, white text");
    assert.ok(/<w:color w:val="005182"\/>/.test(opened.styles), "navy headings");
    assert.ok(opened.xml.includes("EE4054"), "accent colour");
    assert.ok(opened.footer.includes("PAGE") && opened.footer.includes("Page"), "footer has the page number");
    const title = kind === "leader" ? CONTENT.walkthrough.meta.title : CONTENT.eda.meta.title.en;
    assert.ok(parseXml(opened.footer).documentElement.textContent.includes(title), "footer has the document title");
    assert.ok(!Object.keys(opened.zip.files).some((name) => name.startsWith("word/media/")) && !opened.xml.includes("<w:drawing"), "no images");
    assert.ok(elements(opened.doc, "tr").filter((tr) => elements(tr, "tblHeader").length).length >= 3, "table header rows repeat");
  }
});

test("typed text is written as text: markup, control characters, blank fields", async () => {
  const hostile = "Shelf <b>A</b> & \"B\"\u0001\u000b ]]> </w:t>";
  const state = {
    ...teacherState(),
    details: { ...teacherState().details, centre: hostile },
    ratings: { "P1.1": { rating: 1, note: hostile } },
    plan: {
      createdOn: "", model: "", summary: hostile, strengths: [{ id: "s", text: "", itemIds: [] }],
      priorities: [{ id: "p", title: "", itemIds: [], gap: "", why: "", actions: [] },
        { id: "q", title: hostile, itemIds: ["P1.1"], gap: hostile, why: hostile, actions: [{ id: "a", text: hostile, who: "", byWhen: "not a date" }] }],
    },
  };
  const opened = await report("teacher", snapshot(state));
  const shown = "Shelf <b>A</b> & \"B\" ]]> </w:t>";
  assert.equal(rowOf(tableWith(opened, "Item"), "1.1")[3], shown);
  assert.equal(opened.tables[0][0][1], shown);
  const rows = tableWith(opened, PRIORITY_HEADERS[0]);
  assert.deepEqual(rows[1], ["1. –", "–", "–", "–", "–", "–", ""], "a priority with nothing filled in still has its row");
  assert.deepEqual(rows[2], [`2. ${shown}\nLinked items: 1.1`, shown, shown, shown, "–", "not a date", ""]);
  assert.deepEqual(pageErrors, []);
});

test("file names", async () => {
  const names = await page.evaluate(([teacher, leader, emptyT, emptyL]) => {
    const name = window.UAReport.fileName;
    const odd = { ...teacher, state: { ...teacher.state, details: { ...teacher.state.details, className: ' K1/Honesty: "A" <am>?* | \\ ' } } };
    return [name("teacher", teacher), name("leader", leader), name("teacher", emptyT), name("leader", emptyL), name("teacher", odd)];
  }, [snapshot(teacherState()), snapshot(leaderState()), snapshot(emptyTeacher()), snapshot(emptyLeader())]);
  assert.deepEqual(names, [
    "EDA 2027 - K1 Honesty - 2026-12-03.docx",
    "Centre Walkthrough 2027 - Sample Centre - Term 2 - 2026-12-14.docx",
    "EDA 2027 - classroom - 2026-12-14.docx",
    "Centre Walkthrough 2027 - centre - 2026-12-14.docx",
    "EDA 2027 - K1 Honesty A am - 2026-12-03.docx",
  ]);
});

test("the reports open in other software", async (t) => {
  const files = {};
  for (const [name, kind, snap] of [
    ["teacher-zh", "teacher", snapshot(teacherState("zh", PLAN_ZH), "zh")],
    ["teacher-empty", "teacher", snapshot(emptyTeacher())],
    ["leader", "leader", snapshot(leaderState())],
  ]) {
    files[name] = path.join(OUT, `${name}.docx`);
    fs.writeFileSync(files[name], await build(kind, snap));
  }

  await t.test("python-docx reads the text", (st) => {
    const script = "import sys, docx\nfor f in sys.argv[1:]:\n d = docx.Document(f)\n print('\\n'.join(p.text for p in d.paragraphs))\n"
      + " print('\\n'.join(c.text for t in d.tables for r in t.rows for c in r.cells))\n";
    const python = spawnSync("python3", ["-c", script, ...Object.values(files)], { cwd: OUT, encoding: "utf8" });
    if (python.error || /No module named 'docx'/.test(python.stderr)) return st.skip("python-docx is not installed");
    assert.equal(python.status, 0, python.stderr);
    for (const expected of [PLAN_ZH.priorities[0].actions[0].text, "Leadership strategies", PLAN.priorities[0].actions[1].text, ENTRIES[0].note]) {
      assert.ok(python.stdout.includes(expected), expected);
    }
    return undefined;
  });

  await t.test("LibreOffice converts them to PDF", { skip: spawnSync("soffice", ["--version"]).error ? "soffice is not installed" : false }, () => {
    execFileSync("soffice", ["--headless", `-env:UserInstallation=file://${LO_PROFILE}`, "--convert-to", "pdf", "--outdir", OUT, ...Object.values(files)],
      { timeout: 240000, stdio: "pipe" });
    for (const file of Object.values(files)) {
      const pdf = fs.readFileSync(file.replace(/\.docx$/, ".pdf"));
      assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      assert.ok(pdf.length > 5000, `PDF size ${pdf.length}`);
    }
  });
});
