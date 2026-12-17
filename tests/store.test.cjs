"use strict";

// Unit tests for js/store.js (window.UAStore), run in a bare sandbox with a fake localStorage.
//   NODE_PATH=<testenv>/node_modules node --test tests/store.test.cjs

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "../js/store.js"), "utf8");
const CONTENT = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/content.sample.json"), "utf8"));
const TODAY = "2027-01-06"; // a Wednesday

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    data,
  };
}

function loadStore(localStorage = fakeStorage()) {
  const sandbox = { window: {}, localStorage };
  vm.runInNewContext(SOURCE, sandbox);
  return sandbox.window.UAStore;
}

const S = loadStore();
// Objects made inside the sandbox have another realm's prototypes: compare them as plain JSON.
const plain = (value) => JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.deepStrictEqual(plain(actual), plain(expected), message);
const frozen = (value) => {
  if (value && typeof value === "object") { Object.values(value).forEach(frozen); Object.freeze(value); }
  return value;
};
const fresh = () => frozen(S.empty(TODAY));

const REPLY = {
  summary: " The room is welcoming. ", model: "mock-model", fallbacksUsed: [],
  strengths: [{ text: "Shelves are low and open.", itemIds: ["P1.2"] }],
  priorities: [
    { title: "Entrance display", itemIds: ["P1.1", "bad id!"], gap: "No photographs at the door.", why: "Sample principle 5.",
      actions: [{ text: "Put the photographs up.", who: "Class teacher", weeks: 1 }, { text: "Collect family photographs.", who: "Both class teachers", weeks: 4 }] },
    { title: "Walkways", itemIds: ["P2.2"], gap: "A shelf blocks the view.", why: "Safety.", actions: [{ text: "Move the shelf.", who: "Class teacher", weeks: 99 }] },
  ],
};

test("empty state has the contract shape and today's date", () => {
  same(S.empty(TODAY), {
    v: 1,
    teacher: { details: { centre: "", className: "", level: "", teachers: "", date: TODAY, mode: "self", partner: "" }, lang: "en", ratings: {}, plan: null },
    leader: { checklist: "", details: { centre: "", term: "", year: "", leaders: "", termStart: "" }, entries: [], plan: null },
  });
  assert.match(S.empty().teacher.details.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.strictEqual(S.today(new Date(2027, 0, 6, 23, 30)), "2027-01-06");
});

test("details and language are set without changing the old state", () => {
  const before = fresh();
  const after = S.setLang(S.setTeacherDetail(S.setTeacherDetail(before, "className", "K1 Honesty"), "level", "preschool"), "zh");
  assert.strictEqual(after.teacher.details.className, "K1 Honesty");
  assert.strictEqual(after.teacher.details.level, "preschool");
  assert.strictEqual(after.teacher.lang, "zh");
  assert.strictEqual(before.teacher.details.className, "");
  assert.strictEqual(after.leader, before.leader);
  assert.strictEqual(S.setLeaderDetail(before, "termStart", "2027-01-04").leader.details.termStart, "2027-01-04");
  assert.strictEqual(S.setTeacherDetail(before, "centre", "x".repeat(500)).teacher.details.centre.length, S.MAX.name);
});

test("setters refuse unknown keys and values of the wrong kind", () => {
  const state = fresh();
  assert.throws(() => S.setTeacherDetail(state, "nickname", "x"));
  assert.throws(() => S.setTeacherDetail(state, "level", "primary"));
  assert.throws(() => S.setTeacherDetail(state, "date", "2027-02-31"));
  assert.throws(() => S.setTeacherDetail(state, "centre", 5));
  assert.throws(() => S.setLang(state, "fr"));
  assert.throws(() => S.setRating(state, "P1.1", { rating: 3 }));
  assert.throws(() => S.setRating(state, "__proto__", { rating: 1 }));
  assert.throws(() => S.addEntry(state, { itemId: "F1.1", rating: "na" }));
  assert.throws(() => S.setPlan(state, "parent", null));
});

test("setRating merges rating and note, and forgets an item left blank", () => {
  let state = S.setRating(fresh(), "P1.1", { rating: 1 });
  state = S.setRating(state, "P1.1", { note: "Photographs are above eye level." });
  same(state.teacher.ratings, { "P1.1": { rating: 1, note: "Photographs are above eye level." } });
  state = S.setRating(state, "P1.2", { rating: "na" });
  state = S.setRating(state, "P1.1", { rating: null });
  same(state.teacher.ratings["P1.1"], { rating: null, note: "Photographs are above eye level." });
  state = S.setRating(state, "P1.1", { note: "" });
  same(state.teacher.ratings, { "P1.2": { rating: "na", note: "" } });
});

test("entries get ids, can be changed and removed", () => {
  let state = S.addEntry(fresh(), { itemId: "F1.1", date: "2027-01-05", className: "N2 Joy", level: "preschool", rating: 0, note: "No photographs.", extra: "dropped" });
  state = S.addEntry(state, { itemId: "F1.2", rating: 2 });
  same(state.leader.entries, [
    { id: "e1", itemId: "F1.1", date: "2027-01-05", className: "N2 Joy", level: "preschool", rating: 0, note: "No photographs." },
    { id: "e2", itemId: "F1.2", date: "", className: "", level: "", rating: 2, note: "" },
  ]);
  state = S.updateEntry(state, "e1", { rating: 1, note: "Photographs are up." });
  assert.strictEqual(state.leader.entries[0].rating, 1);
  assert.strictEqual(state.leader.entries[0].className, "N2 Joy");
  state = S.removeEntry(state, "e1");
  state = S.addEntry(state, { itemId: "F3.1", rating: 1 });
  same(state.leader.entries.map((e) => e.id), ["e2", "e3"]);
});

test("planFromReply adds ids and turns weeks into dates", () => {
  const plan = S.planFromReply(REPLY, "2027-12-20");
  assert.strictEqual(plan.createdOn, "2027-12-20");
  assert.strictEqual(plan.model, "mock-model");
  assert.strictEqual(plan.summary, "The room is welcoming.");
  same(plan.strengths, [{ id: "s1", text: "Shelves are low and open.", itemIds: ["P1.2"] }]);
  same(plan.priorities.map((p) => p.id), ["p1", "p2"]);
  same(plan.priorities[0].itemIds, ["P1.1"]);
  same(plan.priorities[0].actions, [
    { id: "p1a1", text: "Put the photographs up.", who: "Class teacher", byWhen: "2027-12-27" },
    { id: "p1a2", text: "Collect family photographs.", who: "Both class teachers", byWhen: "2028-01-17" },
  ]);
  assert.strictEqual(plan.priorities[1].actions[0].byWhen, "2028-02-28", "weeks are clamped to 10");
});

test("planFromReply survives a reply of the wrong shape", () => {
  same(S.planFromReply(null, TODAY), { createdOn: TODAY, model: "", summary: "", strengths: [], priorities: [] });
  const plan = S.planFromReply({ summary: 7, strengths: "x", priorities: [null, { title: 3, actions: [{ text: "Do it.", weeks: "soon" }] }, {}, {}, {}] }, TODAY);
  assert.strictEqual(plan.priorities.length, 3);
  same(plan.priorities[0], { id: "p1", title: "", itemIds: [], gap: "", why: "", actions: [{ id: "p1a1", text: "Do it.", who: "", byWhen: "" }] });
  same(S.emptyPlan(TODAY), S.planFromReply({}, TODAY));
});

test("setPlan and updatePlan store a plan for one part only", () => {
  const plan = S.planFromReply(REPLY, TODAY);
  const state = S.setPlan(fresh(), "leader", plan);
  assert.strictEqual(state.teacher.plan, null);
  const edited = S.updatePlan(state, "leader", (p) => ({ ...p, summary: "Edited." }));
  assert.strictEqual(edited.leader.plan.summary, "Edited.");
  assert.strictEqual(state.leader.plan.summary, "The room is welcoming.");
  assert.strictEqual(S.newId(plan.priorities, "p"), "p3");
  assert.strictEqual(S.newId(plan.priorities[0].actions, "p1a"), "p1a3");
  assert.strictEqual(S.newId([], "s"), "s1");
});

test("reset clears one part and keeps the other", () => {
  let state = S.setLang(S.setRating(S.setTeacherDetail(fresh(), "className", "K1"), "P1.1", { rating: 0 }), "zh");
  state = S.addEntry(state, { itemId: "F1.1", rating: 0 });
  const noTeacher = S.resetTeacher(state, "2027-03-01");
  same(noTeacher.teacher, { ...plain(S.empty("2027-03-01").teacher), lang: "zh" });
  assert.strictEqual(noTeacher.leader.entries.length, 1);
  const noLeader = S.resetLeader(state);
  same(noLeader.leader, plain(S.empty(TODAY).leader));
  assert.strictEqual(noLeader.teacher.details.className, "K1");
});

test("a progress file round-trips and replaces only its own part", () => {
  let state = S.setRating(S.setTeacherDetail(fresh(), "level", "infant"), "P3.1", { rating: 1, note: "Mat is thin." });
  state = S.setPlan(state, "teacher", S.planFromReply(REPLY, TODAY));
  state = S.addEntry(state, { itemId: "F1.1", rating: 0 });
  const file = S.exportFile(state, "teacher");
  const parsed = JSON.parse(file);
  same([parsed.app, parsed.v, parsed.who], ["agape-assessor", 1, "teacher"]);
  assert.strictEqual(parsed.data.entries, undefined, "the leader's entries are not in a teacher file");

  const other = S.addEntry(S.empty("2027-02-02"), { itemId: "F2.1", rating: 2 });
  const opened = S.importFile(other, file, "teacher");
  same(opened.teacher, plain(state.teacher));
  same(opened.leader, plain(other.leader));
  same(S.importFile(S.empty(TODAY), S.exportFile(state, "leader")).leader, plain(state.leader));
});

test("importFile drops unknown keys and trims over-long text", () => {
  const data = {
    details: { centre: "c".repeat(300), className: "K2", level: "preschool", hacked: true },
    lang: "zh", junk: 1,
    ratings: { "P1.1": { rating: 2, note: "n".repeat(2000), by: "x" }, "bad key!": { rating: 1 }, "P2.1": { rating: null } },
    plan: { summary: "S", extra: 1, strengths: [{ id: "zz", text: "T", itemIds: ["P1.1", 7] }], priorities: [1, 2, 3, 4].map(() => ({ title: "P", actions: [1, 2, 3, 4, 5, 6, 7].map(() => ({ text: "A", by: "x" })) })) },
  };
  const teacher = S.importFile(S.empty(TODAY), JSON.stringify({ app: "agape-assessor", v: 1, who: "teacher", data })).teacher;
  same(Object.keys(teacher), ["details", "lang", "ratings", "plan"]);
  assert.strictEqual(teacher.details.centre.length, S.MAX.name);
  assert.strictEqual(teacher.details.hacked, undefined);
  assert.strictEqual(teacher.details.date, "");
  same(Object.keys(teacher.ratings), ["P1.1", "P2.1"]);
  same(teacher.ratings["P1.1"], { rating: 2, note: "n".repeat(S.MAX.note) });
  same(teacher.plan.strengths, [{ id: "s1", text: "T", itemIds: ["P1.1"] }]);
  assert.strictEqual(teacher.plan.priorities.length, 3);
  assert.strictEqual(teacher.plan.priorities[2].actions.length, 5);
  same(teacher.plan.priorities[2].actions[4], { id: "p3a5", text: "A", who: "", byWhen: "" });
});

test("importFile refuses wrong files with a message fit to show", () => {
  const state = fresh();
  const file = (over) => JSON.stringify({ app: "agape-assessor", v: 1, who: "teacher", data: {}, ...over });
  assert.throws(() => S.importFile(state, "not json"), /not a progress file from this app/);
  assert.throws(() => S.importFile(state, "[1,2]"), /not a progress file from this app/);
  assert.throws(() => S.importFile(state, file({ app: "other" })), /not a progress file from this app/);
  assert.throws(() => S.importFile(state, file({ v: 2 })), /different version/);
  assert.throws(() => S.importFile(state, file({ who: "parent" })), /damaged/);
  assert.throws(() => S.importFile(state, file({ data: [] })), /damaged/);
  assert.throws(() => S.importFile(state, file({ data: { ratings: { "P1.1": { rating: 7 } } } })), /damaged/);
  assert.throws(() => S.importFile(state, file({ data: { details: { centre: 5 } } })), /damaged/);
  assert.throws(() => S.importFile(state, file({ data: { plan: "x" } })), /damaged/);
  assert.throws(() => S.importFile(state, file({ who: "leader", data: { entries: [{ itemId: "F1.1", rating: "na" }] } })), /damaged/);
  assert.throws(() => S.importFile(state, file({ who: "leader" }), "teacher"), /centre walkthrough progress file/);
  assert.throws(() => S.importFile(state, file(), "leader"), /classroom assessment progress file/);
  // each refusal carries a code, so a view can word it in its own language
  const codeOf = (...args) => { try { S.importFile(state, ...args); } catch (err) { return err.code; } return "opened"; };
  same([codeOf("not json"), codeOf(file({ app: "other" })), codeOf(file({ v: 2 })), codeOf(file({ data: [] })), codeOf(file({ data: { plan: "x" } })), codeOf(file(), "leader")],
    ["notOurs", "notOurs", "version", "damaged", "damaged", "otherKind"]);
});

test("teacherObservations keeps rated items of the chosen level only", () => {
  let state = S.setTeacherDetail(fresh(), "level", "infant");
  state = S.setRating(state, "P1.1", { rating: 0, note: "  No photographs.  " });
  state = S.setRating(state, "P1.2", { rating: 2 });
  state = S.setRating(state, "P1.3", { rating: "na", note: "Shared room." });
  state = S.setRating(state, "P2.1", { note: "Only a note." });
  state = S.setRating(state, "P3.1", { rating: 1, note: "   " });
  state = S.setRating(state, "P3.5", { rating: 0 }); // preschool item
  state = S.setRating(state, "Z9", { rating: 0 }); // not in the content
  same(S.teacherObservations(state, CONTENT), [
    { itemId: "P1.1", rating: 0, note: "No photographs." },
    { itemId: "P1.2", rating: 2 },
    { itemId: "P3.1", rating: 1 },
  ]);
  same(S.teacherObservations(S.setTeacherDetail(state, "level", ""), CONTENT), []);
  same(S.sectionsFor(CONTENT, "preschool").map((s) => s.id), ["P1", "P2", "P3", "P4", "P5", "P6", "P7"]);
  same(S.sectionsFor(CONTENT, "early")[2].items.map((item) => item.id), ["P3.3", "P3.4"]);
  same(S.staleRatings(state, CONTENT), ["Z9"], "ratings of items that are not in the checklist: kept, and told apart");
  same(S.staleRatings(fresh(), CONTENT), []);
});

test("itemNumbers: the number shown is the principle number and the position among the level's items", () => {
  same(S.itemNumbers(CONTENT, "preschool"), {
    "P1.1": "1.1", "P1.2": "1.2", "P1.3": "1.3", "P2.1": "2.1", "P2.2": "2.2", "P3.5": "3.1", "P3.6": "3.2",
    "P4.1": "4.1", "P5.1": "5.1", "P6.2": "6.1", "P7.1": "7.1",
  });
  same(S.itemNumbers(CONTENT, "early")["P3.4"], "3.2");
  same(S.itemNumbers(CONTENT, "infant")["P6.1"], "6.1");
  // before a level is chosen every item is counted
  same([S.itemNumbers(CONTENT, "")["P3.6"], S.itemNumbers(CONTENT, "")["P6.2"]], ["3.6", "6.2"]);
  // sectionsFor carries the same numbers, and the principle's own
  const sections = S.sectionsFor(CONTENT, "preschool");
  same(sections.map((section) => section.no), ["1", "2", "3", "4", "5", "6", "7"]);
  same(sections[2].items.map((item) => [item.id, item.no]), [["P3.5", "3.1"], ["P3.6", "3.2"]]);
  same(sections[5].items.map((item) => [item.id, item.no]), [["P6.2", "6.1"]]);
  assert.strictEqual("no" in CONTENT.eda.sections[2].items[4], false, "the content is not changed");
});

test("retireLeader stamps the checklist version and sets apart work recorded against another version", () => {
  const VERSION = CONTENT.walkthrough.meta.version;
  // nothing recorded: only the stamp changes, and a stamped part comes back as it is
  const stamped = S.retireLeader(fresh(), CONTENT);
  same(stamped.leader, { ...plain(S.empty(TODAY).leader), checklist: VERSION });
  assert.strictEqual(S.retireLeader(stamped, CONTENT), stamped);
  const current = S.addEntry(stamped, { itemId: "F1.1", rating: 0 });
  assert.strictEqual(S.retireLeader(frozen(current), CONTENT), current);
  assert.strictEqual(S.leaderObservations(current, CONTENT).length, 1);

  // work saved before versions were recorded: the ids are this checklist's, the items behind them are not
  let old = S.setLeaderDetail(fresh(), "termStart", "2027-01-04");
  old = S.addEntry(old, { itemId: "F1.1", date: "2027-01-05", rating: 0, note: "Old note." });
  old = S.addEntry(old, { itemId: "F9.9", date: "2027-01-05", rating: 1 });
  old = S.setPlan(old, "leader", S.planFromReply({
    strengths: [{ text: "Fine.", itemIds: ["F2.1"] }],
    priorities: [{ title: "Old", itemIds: ["F1.1", "F9.9"], gap: "G.", why: "W.", actions: [{ text: "Do it.", who: "Centre leader", weeks: 1 }] }],
  }, TODAY));
  const retired = S.retireLeader(frozen(old), CONTENT);
  assert.strictEqual(retired.leader.checklist, VERSION);
  same(retired.leader.entries.map((e) => [e.id, e.itemId, e.note]), [["e1", "v1-F1.1", "Old note."], ["e2", "F9.9", ""]]);
  same(retired.leader.plan.strengths[0].itemIds, ["v1-F2.1"]);
  same(retired.leader.plan.priorities[0].itemIds, ["v1-F1.1", "F9.9"]);
  assert.strictEqual(retired.leader.plan.priorities[0].title, "Old");
  same(retired.leader.details, plain(old.leader.details));
  assert.strictEqual(retired.teacher, old.teacher);
  same(S.leaderObservations(retired, CONTENT), [], "nothing of the old checklist is sent");
  assert.strictEqual(S.progress(retired, CONTENT).leader.total, 0);
  assert.strictEqual(S.retireLeader(retired, CONTENT), retired, "it happens once");

  // the stamp and the moved ids survive a progress file; a file without a stamp is retired when it is opened
  same(S.importFile(S.empty(TODAY), S.exportFile(retired, "leader"), "leader").leader, plain(retired.leader));
  const opened = S.retireLeader(S.importFile(stamped, S.exportFile(old, "leader"), "leader"), CONTENT);
  same(opened.leader.entries.map((e) => e.itemId), ["v1-F1.1", "F9.9"]);
  assert.throws(() => S.importFile(stamped, JSON.stringify({ app: "agape-assessor", v: 1, who: "leader", data: { checklist: 2 } })), /damaged/);

  // a later checklist: the prefix names the version the work came from
  const next = { ...CONTENT, walkthrough: { ...CONTENT.walkthrough, meta: { ...CONTENT.walkthrough.meta, version: "2027 v3" } } };
  const from = (checklist) => S.retireLeader({ ...current, leader: { ...current.leader, checklist } }, next).leader;
  same([from("2027 v2"), from("pilot")].map((l) => [l.checklist, l.entries[0].itemId]), [["2027 v3", "v2-F1.1"], ["2027 v3", "old-F1.1"]]);
});

test("leaderObservations adds level and week, and honours the date range", () => {
  let state = S.setLeaderDetail(fresh(), "termStart", "2027-01-04");
  state = S.addEntry(state, { itemId: "F1.1", date: "2027-01-05", className: "N2 Joy", level: "preschool", rating: 0, note: "No photographs." });
  state = S.addEntry(state, { itemId: "F1.1", date: "2027-01-12", className: "K1 Hope", level: "preschool", rating: 1 });
  state = S.addEntry(state, { itemId: "F3.3", date: "2027-06-01", rating: 2 });
  state = S.addEntry(state, { itemId: "F9.9", date: "2027-01-05", rating: 0 });
  state = S.addEntry(state, { itemId: "F2.1", rating: 1 });
  same(S.leaderObservations(state, CONTENT), [
    { itemId: "F1.1", rating: 0, note: "No photographs.", level: "preschool", week: 1 },
    { itemId: "F1.1", rating: 1, level: "preschool", week: 2 },
    { itemId: "F3.3", rating: 2 },
    { itemId: "F2.1", rating: 1 },
  ]);
  assert.strictEqual(JSON.stringify(S.leaderObservations(state, CONTENT)).includes("N2 Joy"), false, "class names are not sent");
  same(S.leaderObservations(state, CONTENT, { from: "2027-01-06", to: "2027-01-31" }).map((o) => o.week), [2]);
  assert.strictEqual(S.leaderObservations(state, CONTENT, { to: "2027-01-05" }).length, 1);
  assert.strictEqual(S.leaderObservations(state, CONTENT, { from: "2027-01-12" }).length, 2);
});

test("weekOf counts calendar weeks from the week that holds the first day of term", () => {
  assert.strictEqual(S.weekOf("2027-01-04", "2027-01-04"), 1); // Monday
  assert.strictEqual(S.weekOf("2027-01-04", "2027-01-10"), 1);
  assert.strictEqual(S.weekOf("2027-01-04", "2027-01-11"), 2);
  assert.strictEqual(S.weekOf("2027-01-06", "2027-01-04"), 1, "term starting on a Wednesday: that Monday is week 1");
  assert.strictEqual(S.weekOf("2027-01-06", "2027-01-11"), 2);
  assert.strictEqual(S.weekOf("2027-01-04", "2027-03-14"), 10);
  assert.strictEqual(S.weekOf("2027-01-04", "2027-03-15"), null);
  assert.strictEqual(S.weekOf("2027-01-04", "2027-01-03"), null);
  // a term that starts on a Saturday or Sunday: week 1 is that weekend and the week after it
  for (const weekend of ["2027-01-02", "2027-01-03"]) {
    assert.strictEqual(S.weekOf(weekend, weekend), 1, weekend);
    assert.strictEqual(S.weekOf(weekend, "2027-01-04"), 1, "the first Monday is still week 1");
    assert.strictEqual(S.weekOf(weekend, "2027-01-10"), 1);
    assert.strictEqual(S.weekOf(weekend, "2027-01-11"), 2);
    assert.strictEqual(S.weekOf(weekend, "2027-03-14"), 10, "the tenth teaching week is inside the term");
    assert.strictEqual(S.weekOf(weekend, "2027-03-15"), null);
    assert.strictEqual(S.weekOf(weekend, "2027-01-01"), null, "the Friday before is not in the term");
  }
  assert.strictEqual(S.weekOf("2027-01-03", "2027-01-02"), null, "the day before a Sunday start");
  assert.strictEqual(S.weekOf("", "2027-01-04"), null);
  assert.strictEqual(S.weekOf("2027-01-04", "soon"), null);
  assert.strictEqual(S.addDays("2028-02-28", 2), "2028-03-01");
});

test("progress counts for both parts", () => {
  let state = S.setTeacherDetail(fresh(), "level", "preschool");
  state = S.setRating(state, "P1.1", { rating: 0 });
  state = S.setRating(state, "P1.2", { rating: "na" });
  state = S.setRating(state, "P3.5", { rating: 1 });
  state = S.setRating(state, "P3.6", { rating: 2 });
  state = S.setRating(state, "P3.1", { rating: 0 }); // infant item: not counted
  state = S.setRating(state, "P2.1", { note: "note only" });
  state = S.setLeaderDetail(state, "termStart", "2027-01-04");
  state = S.addEntry(state, { itemId: "F1.1", date: "2027-01-05", rating: 0 });
  state = S.addEntry(state, { itemId: "F1.2", date: "2027-01-06", rating: 1 });
  state = S.addEntry(state, { itemId: "F1.2", date: "2027-01-13", rating: 2 });
  const p = S.progress(state, CONTENT);
  same(p.teacher, {
    total: 11, rated: 4, low: 2,
    sections: [{ id: "P1", total: 3, rated: 2 }, { id: "P2", total: 2, rated: 0 }, { id: "P3", total: 2, rated: 2 },
      ...["P4", "P5", "P6", "P7"].map((id) => ({ id, total: 1, rated: 0 }))],
  });
  same(p.leader, { total: 3, notYet: 1, partly: 1, consistently: 1, low: 2, byWeek: { 1: 2, 2: 1 } });
  assert.strictEqual(S.progress(state, CONTENT, { from: "2027-01-10" }).leader.total, 1);
  same(S.progress(S.empty(TODAY), CONTENT).teacher, { total: 0, rated: 0, sections: [], low: 0 });
});

test("save and load round-trip; unreadable or wrong-shaped data gives the empty state", () => {
  const storage = fakeStorage();
  const store = loadStore(storage);
  const state = store.setPlan(store.setRating(store.setTeacherDetail(store.empty(TODAY), "level", "early"), "P3.3", { rating: 1, note: "Two trays." }), "teacher", store.planFromReply(REPLY, TODAY));
  assert.strictEqual(store.save(state), true);
  assert.ok(storage.data.has("ua_state_v1"));
  same(store.load(), plain(state));

  const emptyOf = (raw) => plain(loadStore(fakeStorage(raw === undefined ? {} : { ua_state_v1: raw })).load());
  const blank = { ...plain(S.empty(TODAY)), teacher: { ...plain(S.empty(TODAY).teacher), details: { ...plain(S.empty(TODAY).teacher.details), date: S.today() } } };
  for (const raw of [undefined, "not json", "null", "[]", '{"v":2}', '{"v":1}', '{"v":1,"teacher":{"ratings":{"P1.1":{"rating":9}}},"leader":{}}', '{"v":1,"teacher":{},"leader":{"entries":"x"}}']) {
    same(emptyOf(raw), blank, `load of ${raw}`);
  }
});

test("a plan date that is not a real day is blanked: the saved work and the progress file stay readable", () => {
  const storage = fakeStorage();
  const store = loadStore(storage);
  const good = store.setPlan(store.setRating(store.setTeacherDetail(store.empty(TODAY), "level", "early"), "P3.3", { rating: 1, note: "Two trays." }), "teacher", store.planFromReply(REPLY, TODAY));
  // a year typed with five digits, as a date box without a limit lets through
  const slip = (plan) => ({ ...plan, createdOn: "soon", priorities: plan.priorities.map((p, i) => (i ? p : { ...p, actions: p.actions.map((a, j) => (j ? a : { ...a, byWhen: "20275-01-01" })) })) });
  const bad = store.updatePlan(store.updatePlan(store.addEntry(good, { itemId: "F1.1", rating: 0 }), "teacher", slip), "leader", () => slip(good.teacher.plan));
  store.save(bad);
  const expected = plain(slip(good.teacher.plan));
  expected.createdOn = "";
  expected.priorities[0].actions[0].byWhen = "";
  const loaded = store.load();
  same(loaded.teacher.ratings, { "P3.3": { rating: 1, note: "Two trays." } });
  same(loaded.teacher.plan, expected);
  assert.strictEqual(loaded.teacher.plan.priorities[0].actions[1].byWhen, "2027-02-03", "the other dates are kept");
  assert.strictEqual(loaded.leader.entries.length, 1);
  same(loaded.leader.plan, expected);
  same(store.importFile(store.empty(TODAY), store.exportFile(bad, "teacher")).teacher.plan, expected);
  assert.strictEqual(S.MAX_DAY, "2099-12-31");
});

test("an assessment that has not been started takes today's date when it is loaded", () => {
  const storage = fakeStorage();
  const store = loadStore(storage);
  const early = "2020-02-03";
  // saved on an earlier day with nothing typed or rated (only the language and the type of assessment chosen)
  store.save(store.setTeacherDetail(store.setLang(store.empty(early), "zh"), "mode", "peer"));
  const untouched = store.load().teacher;
  same([untouched.details.date, untouched.details.mode, untouched.lang], [store.today(), "peer", "zh"]);
  // once anything is typed, rated or planned, the date is the user's
  for (const started of [
    store.setTeacherDetail(store.empty(early), "className", "K1"), store.setTeacherDetail(store.empty(early), "level", "infant"),
    store.setRating(store.empty(early), "P1.1", { note: "A note." }), store.setPlan(store.empty(early), "teacher", store.emptyPlan(early)),
  ]) {
    store.save(started);
    assert.strictEqual(store.load().teacher.details.date, early);
  }
});

test("a browser that blocks storage does not make load or save throw", () => {
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); } };
  const store = loadStore(blocked);
  same(store.load().leader, plain(S.empty(TODAY).leader));
  assert.strictEqual(store.save(store.empty(TODAY)), false);
});
