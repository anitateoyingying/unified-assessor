// Turns the private checklist data into the edge function's content.ts (gitignored, deployed, never published).
// Usage: node tools/make-content.mjs <dir> [output.ts]     reads eda2027.json, walkthrough2027.json and labels.json
//        node tools/make-content.mjs --sample [output.ts]  uses the fictional tests/fixtures/content.sample.json
// Every "source" field is removed, and the shape is checked before anything is written.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_OUT = fileURLToPath(new URL("../supabase/functions/unified-assessor/content.ts", import.meta.url));
const SAMPLE = fileURLToPath(new URL("../tests/fixtures/content.sample.json", import.meta.url));
const FILES = { eda: "eda2027.json", walkthrough: "walkthrough2027.json", labels: "labels.json" };
const LEVELS = ["infant", "early", "preschool"];
const TAG_GROUPS = ["beeCurious", "agape", "quality", "design", "leg"];
const MAX_ITEMS_PER_LEVEL = 9; // of one principle: the AI may return the number "3.4" as 3.4, and 3.10 would read as 3.1
const WORKFLOW = ["beforeTerm", "daily", "weekly", "midTerm", "endOfTerm"];

function fail(message) {
  throw new Error(message);
}
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "";
const need = (ok, where, what) => ok || fail(`${where} must be ${what}.`);

// Checkers take the value and where it sits ("eda2027.json: sections[0].items[2].text") for the error message.
const plain = (v, where) => need(isText(v), where, "text");
const both = (v, where) => need(isObject(v) && isText(v.en) && isText(v.zh), where, "{en, zh} text");
const object = (v, where) => need(isObject(v), where, "an object");
const oneOf = (options) => (v, where) => need(options.includes(v), where, `one of ${options.join(", ")}`);
function each(v, where, check, min = 0) {
  need(Array.isArray(v) && v.length >= min, where, min ? `a list of at least ${min}` : "a list");
  v.forEach((entry, i) => check(entry, `${where}[${i}]`));
}
const levels = (v, where) => each(v, where, oneOf(LEVELS), 1);

function unique(ids, where) {
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated) fail(`${where}: the id ${JSON.stringify(repeated)} is used more than once.`);
  return ids;
}

function checkScale(scale, where, text) {
  need(Array.isArray(scale) && scale.length === 3 && scale.every((s, i) => isObject(s) && s.value === i), where, "the three points with value 0, 1 and 2, in that order");
  scale.forEach((point, i) => {
    text(point.label, `${where}[${i}].label`);
    text(point.desc, `${where}[${i}].desc`);
  });
}

function checkItem(item, where, text, labels) {
  object(item, where);
  plain(item.id, `${where}.id`);
  text(item.text, `${where}.text`);
  each(item.lookFor, `${where}.lookFor`, text);
  if (item.checklist !== undefined) each(item.checklist, `${where}.checklist`, text, 1);
  levels(item.levels, `${where}.levels`);
  object(item.tags, `${where}.tags`);
  for (const group of TAG_GROUPS) {
    const known = Object.keys(labels[group]).filter((id) => id !== "_");
    each(item.tags[group], `${where}.tags.${group}`, (id, at) => need(known.includes(id), at, `a ${group} tag id from ${FILES.labels} (got ${JSON.stringify(id)})`));
  }
  each(item.national, `${where}.national`, plain);
}

// A section or a focus area: the shared fields, then its items. Returns nothing; throws on the first problem.
function checkGroup(group, where, text, labels) {
  object(group, where);
  plain(group.id, `${where}.id`);
  text(group.title, `${where}.title`);
  each(group.items, `${where}.items`, (item, at) => checkItem(item, at, text, labels), 1);
}

function checkLabels(labels, file) {
  object(labels, file);
  for (const group of TAG_GROUPS) {
    object(labels[group], `${file}: ${group}`);
    object(labels[group]._, `${file}: ${group}._`);
    for (const [id, entry] of Object.entries(labels[group])) need(isObject(entry) && isText(entry.en), `${file}: ${group}.${id}`, "{en, zh?} text");
  }
  object(labels.levels, `${file}: levels`);
  for (const level of LEVELS) both(labels.levels[level], `${file}: levels.${level}`);
}

// Returns the EDA item ids, which the walkthrough's edaLink fields point at.
function checkEda(eda, labels, file) {
  object(eda, file);
  object(eda.meta, `${file}: meta`);
  const { meta } = eda;
  both(meta.title, `${file}: meta.title`);
  plain(meta.version, `${file}: meta.version`);
  both(meta.purpose, `${file}: meta.purpose`);
  checkScale(meta.scale, `${file}: meta.scale`, both);
  object(meta.howToUse, `${file}: meta.howToUse`);
  for (const mode of ["self", "peer", "after"]) each(meta.howToUse[mode], `${file}: meta.howToUse.${mode}`, both, 1);
  both(meta.principlesTitle, `${file}: meta.principlesTitle`);
  both(meta.linksLabel, `${file}: meta.linksLabel`);
  const principles = Object.keys(labels.design).filter((id) => id !== "_");
  each(eda.sections, `${file}: sections`, (section, at) => {
    checkGroup(section, at, both, labels);
    oneOf(principles)(section.design, `${at}.design`);
    both(section.overview, `${at}.overview`);
    levels(section.levels, `${at}.levels`);
    for (const level of LEVELS) {
      need(section.items.filter((item) => item.levels.includes(level)).length <= MAX_ITEMS_PER_LEVEL, `${at}.items`, `at most ${MAX_ITEMS_PER_LEVEL} items for the ${level} level`);
    }
  }, 1);
  unique(eda.sections.map((section) => section.id), `${file}: sections`);
  return unique(eda.sections.flatMap((section) => section.items.map((item) => item.id)), `${file}: items`);
}

function checkWalkthrough(walkthrough, labels, edaIds, file) {
  object(walkthrough, file);
  object(walkthrough.meta, `${file}: meta`);
  const { meta } = walkthrough;
  for (const key of ["title", "version", "purpose", "note", "lookForLabel", "linksLabel", "evidenceLabel", "summaryTitle"]) plain(meta[key], `${file}: meta.${key}`);
  for (const key of ["summaryColumns", "signOff"]) each(meta[key], `${file}: meta.${key}`, plain, 1);
  checkScale(meta.scale, `${file}: meta.scale`, plain);
  object(meta.workflow, `${file}: meta.workflow`);
  for (const stage of WORKFLOW) each(meta.workflow[stage], `${file}: meta.workflow.${stage}`, plain, 1);
  each(walkthrough.focusAreas, `${file}: focusAreas`, (area, at) => {
    checkGroup(area, at, plain, labels);
    plain(area.intent, `${at}.intent`);
    oneOf(["structural", "process"])(area.kind, `${at}.kind`);
    plain(area.when, `${at}.when`);
    area.items.forEach((item, i) => each(item.edaLink, `${at}.items[${i}].edaLink`, oneOf(edaIds)));
  }, 1);
  const areaIds = unique(walkthrough.focusAreas.map((area) => area.id), `${file}: focusAreas`);
  unique(walkthrough.focusAreas.flatMap((area) => area.items.map((item) => item.id)), `${file}: items`);
  need(Array.isArray(meta.termPlan) && meta.termPlan.length === 10, `${file}: meta.termPlan`, "a list of the ten weeks");
  meta.termPlan.forEach((entry, i) => {
    const at = `${file}: meta.termPlan[${i}]`;
    need(isObject(entry) && entry.week === i + 1, `${at}.week`, `${i + 1}`);
    each(entry.focus, `${at}.focus`, oneOf(areaIds));
    need(typeof entry.note === "string", `${at}.note`, "text");
  });
}

function readJson(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    return fail(`Cannot read ${path} (${e.code ?? e.message}).`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    return fail(`${path} is not valid JSON: ${e.message}`);
  }
}

function load(source) {
  if (source === "--sample") {
    const sample = readJson(SAMPLE);
    object(sample, SAMPLE);
    return sample;
  }
  return Object.fromEntries(Object.entries(FILES).map(([key, file]) => [key, readJson(join(source, file))]));
}

const count = (groups) => `${groups.reduce((n, group) => n + group.items.length, 0)} items in ${groups.length}`;

function main([source, out = DEFAULT_OUT]) {
  if (!source) fail("Usage: node tools/make-content.mjs <dir with the three data files> [output.ts], or --sample [output.ts]");
  const sample = source === "--sample";
  const raw = load(source);
  const name = (key) => (sample ? `sample ${key}` : FILES[key]);
  checkLabels(raw.labels, name("labels"));
  const edaIds = checkEda(raw.eda, raw.labels, name("eda"));
  checkWalkthrough(raw.walkthrough, raw.labels, edaIds, name("walkthrough"));
  const picked = { eda: raw.eda, walkthrough: raw.walkthrough, labels: raw.labels };
  const content = JSON.parse(JSON.stringify(picked, (key, value) => (key === "source" ? undefined : value)));
  const origin = sample ? "the fictional sample (for tests only; never deploy this file)" : "the private data files";
  writeFileSync(
    out,
    `// Generated by tools/make-content.mjs from ${origin}. Do not edit by hand; do not commit.\n` +
      `export const CONTENT = ${JSON.stringify(content, null, 1)} as const;\n`,
  );
  process.stderr.write(`Wrote ${out}: ${count(content.eda.sections)} sections, ${count(content.walkthrough.focusAreas)} focus areas.\n`);
}

try {
  main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`make-content: ${e instanceof Error ? e.message : e}\n`);
  process.exit(1);
}
