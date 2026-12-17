"use strict";

// Client state (window.UAStore): pure functions that return new objects, plus thin localStorage persistence.
// Shapes are in the build contract, section 3. Data read from storage or from a progress file is checked and
// rebuilt key by key (unknown keys are dropped); setters throw on a value of the wrong kind.
(function () {
  const KEY = "ua_state_v1";
  const APP_ID = "agape-assessor";
  const WHO = ["teacher", "leader"];
  const LEVELS = ["infant", "early", "preschool"];
  const WEEKS = 10;
  const DAY_MS = 86400000;
  const LOW = [0, 1]; // Not yet, Partly
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,15}$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const MAX_DAY = "2099-12-31"; // `max` of every date box: keeps the year of a typed date to four digits
  const MAX = {
    name: 80, term: 40, year: 10, note: 800, summary: 1200, text: 600, title: 160, who: 80, model: 80,
    ratings: 400, entries: 4000, strengths: 6, priorities: 3, actions: 5, itemIds: 60, checklist: 40,
  };
  // A progress file that cannot be opened: the message is fit to show; `code` lets a view word it in its language.
  const fileError = (code, message) => Object.assign(new Error(message), { code });
  const notOurs = () => fileError("notOurs", "This is not a progress file from this app.");
  const damaged = () => fileError("damaged", "This progress file is damaged or has been changed and cannot be opened.");

  // ===== dates (YYYY-MM-DD strings, arithmetic in UTC) =====
  const toMs = (date) => Date.parse(`${date}T00:00:00Z`);
  const fromMs = (ms) => new Date(ms).toISOString().slice(0, 10);
  const isDate = (v) => typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(toMs(v)) && fromMs(toMs(v)) === v;
  const addDays = (date, days) => fromMs(toMs(date) + days * DAY_MS);
  const pad = (n) => String(n).padStart(2, "0");
  /** Today's date on this device. */
  const today = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

  /**
   * Term week (1..10) of a date; week 1 is the calendar week (Monday to Sunday) that holds the first day of term.
   * A term that starts on a Saturday or Sunday has that weekend and the week after it as week 1.
   */
  function weekOf(termStart, date) {
    if (!isDate(termStart) || !isDate(date)) return null;
    const start = toMs(termStart);
    const day = (new Date(start).getUTCDay() + 6) % 7; // Monday is 0
    const weekend = day >= 5;
    const monday = start - day * DAY_MS + (weekend ? 7 * DAY_MS : 0);
    if (toMs(date) < (weekend ? start : monday)) return null;
    const week = Math.max(1, Math.floor((toMs(date) - monday) / (7 * DAY_MS)) + 1);
    return week <= WEEKS ? week : null;
  }

  // ===== checks: each returns the clean value or throws =====
  const bad = (what) => { throw new Error(`Invalid ${what}`); };
  const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const obj = (v) => (isObj(v) ? v : bad("object"));
  const text = (max) => (v) => (v === undefined ? "" : typeof v === "string" ? v.slice(0, max) : bad("text"));
  const oneOf = (allowed, fallback) => (v) => (v === undefined ? fallback : allowed.includes(v) ? v : bad("choice"));
  const dateOrBlank = (v) => (v === undefined || v === "" ? "" : isDate(v) ? v : bad("date"));
  const dateElseBlank = (v) => (isDate(v) ? v : ""); // for a plan: one bad date must not cost the rest of the saved work
  const list = (v, max) => (v === undefined ? [] : Array.isArray(v) ? v.slice(0, max) : bad("list"));
  const itemId = (v) => (typeof v === "string" && ID_RE.test(v) ? v : bad("item id"));
  const itemIds = (v) => list(v, MAX.itemIds).filter((id) => typeof id === "string" && ID_RE.test(id));
  const shaped = (rules, raw) => Object.fromEntries(Object.entries(rules).map(([key, rule]) => [key, rule(raw[key])]));

  const TEACHER_DETAILS = {
    centre: text(MAX.name), className: text(MAX.name), level: oneOf(["", ...LEVELS], ""), teachers: text(MAX.name),
    date: dateOrBlank, mode: oneOf(["self", "peer"], "self"), partner: text(MAX.name),
  };
  const LEADER_DETAILS = {
    centre: text(MAX.name), term: text(MAX.term), year: text(MAX.year), leaders: text(MAX.name), termStart: dateOrBlank,
  };
  const RATING = { rating: oneOf([0, 1, 2, "na", null], null), note: text(MAX.note) };
  const ENTRY = {
    itemId, date: dateOrBlank, className: text(MAX.name), level: oneOf(["", ...LEVELS], ""),
    rating: (v) => ([0, 1, 2].includes(v) ? v : bad("rating")), note: text(MAX.note),
  };

  // Ids inside a plan are positional when it is read in; the editor gives later additions the next free number.
  // A date in a plan that is not a real day is read as blank.
  function cleanPlan(raw) {
    if (raw == null) return null;
    const plan = obj(raw);
    return {
      createdOn: dateElseBlank(plan.createdOn), model: text(MAX.model)(plan.model), summary: text(MAX.summary)(plan.summary),
      strengths: list(plan.strengths, MAX.strengths).map(obj)
        .map((s, i) => ({ id: `s${i + 1}`, text: text(MAX.text)(s.text), itemIds: itemIds(s.itemIds) })),
      priorities: list(plan.priorities, MAX.priorities).map(obj).map((p, i) => ({
        id: `p${i + 1}`, title: text(MAX.title)(p.title), itemIds: itemIds(p.itemIds),
        gap: text(MAX.text)(p.gap), why: text(MAX.text)(p.why),
        actions: list(p.actions, MAX.actions).map(obj).map((a, j) => ({
          id: `p${i + 1}a${j + 1}`, text: text(MAX.text)(a.text), who: text(MAX.who)(a.who), byWhen: dateElseBlank(a.byWhen),
        })),
      })),
    };
  }

  function cleanTeacher(raw) {
    const ratings = Object.entries(obj(raw.ratings === undefined ? {} : raw.ratings))
      .filter(([id]) => ID_RE.test(id)).slice(0, MAX.ratings)
      .map(([id, rating]) => [id, shaped(RATING, obj(rating))]);
    return {
      details: shaped(TEACHER_DETAILS, obj(raw.details === undefined ? {} : raw.details)),
      lang: oneOf(["en", "zh"], "en")(raw.lang),
      ratings: Object.fromEntries(ratings),
      plan: cleanPlan(raw.plan),
    };
  }

  // `checklist` is the version of the leaders' checklist the entries and the plan were recorded against ("" until
  // the first checklist is seen, and in work saved before versions were recorded): see retireLeader.
  function cleanLeader(raw) {
    return {
      checklist: text(MAX.checklist)(raw.checklist),
      details: shaped(LEADER_DETAILS, obj(raw.details === undefined ? {} : raw.details)),
      entries: list(raw.entries, MAX.entries).map(obj).map((entry, i) => ({ id: `e${i + 1}`, ...shaped(ENTRY, entry) })),
      plan: cleanPlan(raw.plan),
    };
  }
  const CLEAN = { teacher: cleanTeacher, leader: cleanLeader };

  // ===== state =====
  const emptyTeacher = (date) => ({ ...cleanTeacher({}), details: { ...shaped(TEACHER_DETAILS, {}), date } });
  const empty = (date = today()) => ({ v: 1, teacher: emptyTeacher(date), leader: cleanLeader({}) });
  const emptyPlan = (date) => ({ createdOn: date, model: "", summary: "", strengths: [], priorities: [] });
  const withPart = (state, who, patch) => ({ ...state, [who]: { ...state[who], ...patch } });
  // An assessment with nothing typed, rated or planned takes the date it is loaded on, not the day it was first saved.
  const STARTED_BY = ["centre", "className", "level", "teachers", "partner"];
  const untouched = (teacher) => !Object.keys(teacher.ratings).length && !teacher.plan && !STARTED_BY.some((key) => teacher.details[key]);
  const datedToday = (teacher) => (untouched(teacher) ? { ...teacher, details: { ...teacher.details, date: today() } } : teacher);

  /** Next free id for a list of {id}, e.g. newId(plan.priorities, "p") → "p3". */
  function newId(items, prefix) {
    const used = items.map((item) => Number(String(item.id).slice(prefix.length))).filter(Number.isInteger);
    return `${prefix}${Math.max(0, ...used) + 1}`;
  }

  function setDetail(state, who, rules, key, value) {
    if (!rules[key]) bad(`detail "${key}"`);
    return withPart(state, who, { details: { ...state[who].details, [key]: rules[key](value) } });
  }
  const setTeacherDetail = (state, key, value) => setDetail(state, "teacher", TEACHER_DETAILS, key, value);
  const setLeaderDetail = (state, key, value) => setDetail(state, "leader", LEADER_DETAILS, key, value);
  const setLang = (state, lang) => withPart(state, "teacher", { lang: oneOf(["en", "zh"], "en")(lang) });

  /** patch = {rating?, note?}; an item left with no rating and no note is removed from the record. */
  function setRating(state, id, patch) {
    const { [itemId(id)]: current, ...others } = state.teacher.ratings;
    const next = shaped(RATING, { ...current, ...patch });
    const kept = next.rating === null && !next.note ? others : { ...others, [id]: next };
    return withPart(state, "teacher", { ratings: kept });
  }

  const setEntries = (state, entries) => withPart(state, "leader", { entries });
  const addEntry = (state, entry) => setEntries(state, [
    ...state.leader.entries, { id: newId(state.leader.entries, "e"), ...shaped(ENTRY, obj(entry)) },
  ]);
  const updateEntry = (state, id, patch) => setEntries(state, state.leader.entries
    .map((entry) => (entry.id === id ? { id, ...shaped(ENTRY, { ...entry, ...patch }) } : entry)));
  const removeEntry = (state, id) => setEntries(state, state.leader.entries.filter((entry) => entry.id !== id));

  /** The plan is stored as given: the editor and planFromReply build well-formed plans. */
  const setPlan = (state, who, plan) => (WHO.includes(who) ? withPart(state, who, { plan }) : bad("part"));
  const updatePlan = (state, who, fn) => setPlan(state, who, fn(state[who].plan));
  const resetTeacher = (state, date = today()) => ({ ...state, teacher: { ...emptyTeacher(date), lang: state.teacher.lang } });
  const resetLeader = (state) => ({ ...state, leader: cleanLeader({}) });

  /** The API reply as an editable plan: ids added, `weeks` turned into a date (today + 7 × weeks). */
  function planFromReply(reply, date) {
    const r = isObj(reply) ? reply : {};
    const str = (v) => (typeof v === "string" ? v.trim() : "");
    const rows = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
    const byWhen = (weeks) => (Number.isInteger(weeks) ? addDays(date, 7 * Math.min(WEEKS, Math.max(1, weeks))) : "");
    return cleanPlan({
      createdOn: date, model: str(r.model), summary: str(r.summary),
      strengths: rows(r.strengths).map((s) => ({ text: str(s.text), itemIds: Array.isArray(s.itemIds) ? s.itemIds : [] })),
      priorities: rows(r.priorities).map((p) => ({
        title: str(p.title), itemIds: Array.isArray(p.itemIds) ? p.itemIds : [], gap: str(p.gap), why: str(p.why),
        actions: rows(p.actions).map((a) => ({ text: str(a.text), who: str(a.who), byWhen: byWhen(a.weeks) })),
      })),
    });
  }

  // ===== persistence =====
  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY));
      if (!isObj(raw) || raw.v !== 1) return empty();
      return { v: 1, teacher: datedToday(cleanTeacher(obj(raw.teacher))), leader: cleanLeader(obj(raw.leader)) };
    } catch { // nothing saved, storage blocked, or not our shape: start afresh
      return empty();
    }
  }

  /** @returns {boolean} false when the browser refused to store the state (storage full or blocked) */
  function save(state) {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  const exportFile = (state, who) => JSON.stringify({ app: APP_ID, v: 1, who, data: state[who] });

  /**
   * @param {string} [expect] "teacher" | "leader": refuse a file of the other kind
   * @throws Error with a message to show and a `code`: "notOurs" | "version" | "damaged" | "otherKind"
   */
  function importFile(state, fileText, expect) {
    let file;
    try { file = JSON.parse(fileText); } catch { throw notOurs(); }
    if (!isObj(file) || file.app !== APP_ID) throw notOurs();
    if (file.v !== 1) throw fileError("version", "This progress file was made by a different version of the app and cannot be opened here.");
    if (!WHO.includes(file.who) || !isObj(file.data)) throw damaged();
    if (expect && file.who !== expect) {
      throw fileError("otherKind", file.who === "leader"
        ? "This is a centre walkthrough progress file. Open it from the centre walkthrough page."
        : "This is a classroom assessment progress file. Open it from the classroom assessment page.");
    }
    try {
      return { ...state, [file.who]: CLEAN[file.who](file.data) };
    } catch {
      throw damaged();
    }
  }

  // ===== what the views and the API need =====
  /**
   * The numbers teachers see for the items of a level, by item id: "<principle number>.<position among the level's
   * items of that principle>", as in the printed tool (the id P3.6 can be "3.4"). The ids stay the keys of what is
   * saved and sent. Before a level is chosen every item of a principle is counted.
   */
  function itemNumbers(content, level) {
    const applies = (item) => !LEVELS.includes(level) || item.levels.includes(level);
    return Object.fromEntries(content.eda.sections.flatMap((section, s) =>
      section.items.filter(applies).map((item, i) => [item.id, `${s + 1}.${i + 1}`])));
  }

  /**
   * EDA sections for a level, each with only the items that apply to it; [] until a level is chosen.
   * Each section and item carries `no`, the number to show for it (see itemNumbers).
   */
  function sectionsFor(content, level) {
    if (!LEVELS.includes(level)) return [];
    const numbers = itemNumbers(content, level);
    return content.eda.sections
      .map((section, s) => ({
        ...section, no: String(s + 1),
        items: section.items.filter((item) => item.levels.includes(level)).map((item) => ({ ...item, no: numbers[item.id] })),
      }))
      .filter((section) => section.items.length);
  }

  const RETIRED_MAX = 16; // the longest id ID_RE allows
  // "2027 v2" → "v2-"; work saved before versions were recorded is from the first checklist.
  function retiredPrefix(checklist) {
    const version = /v(\d{1,3})\s*$/i.exec(checklist);
    return version ? `v${version[1]}-` : checklist ? "old-" : "v1-";
  }

  /**
   * The leader part made safe for the checklist in `content`. The leaders' checklist keeps its item ids from one
   * version to the next while the items behind them change, so work recorded against another version must not
   * show under today's items. When the part's `checklist` stamp is not this content's version, every entry and
   * plan link whose id is an item of this checklist is moved to a key that is not ("F1.1" → "v1-F1.1"): it is
   * then listed, reported and left out of the AI request as an item no longer in the checklist. The part then
   * takes the stamp. Returns the same state when the stamp already matches.
   */
  function retireLeader(state, content) {
    const version = text(MAX.checklist)(content.walkthrough.meta.version);
    const { leader } = state;
    if (leader.checklist === version) return state;
    const known = new Set(content.walkthrough.focusAreas.flatMap((area) => area.items.map((item) => item.id)));
    const prefix = retiredPrefix(leader.checklist);
    const moved = (id) => {
      if (!known.has(id)) return id;
      const key = `${prefix}${id}`.slice(0, RETIRED_MAX);
      return known.has(key) ? `x-${id}`.slice(0, RETIRED_MAX) : key;
    };
    const links = (row) => ({ ...row, itemIds: row.itemIds.map(moved) });
    const plan = leader.plan && { ...leader.plan, strengths: leader.plan.strengths.map(links), priorities: leader.plan.priorities.map(links) };
    return withPart(state, "leader", {
      checklist: version, entries: leader.entries.map((entry) => ({ ...entry, itemId: moved(entry.itemId) })), plan,
    });
  }

  /** Ids of saved teacher ratings whose item is not in the checklist: work from an earlier version of it. */
  function staleRatings(state, content) {
    const known = new Set(content.eda.sections.flatMap((section) => section.items.map((item) => item.id)));
    return Object.keys(state.teacher.ratings).filter((id) => !known.has(id));
  }

  const observation = (id, rating, note, extra) => ({ itemId: id, rating, ...(note.trim() ? { note: note.trim() } : {}), ...extra });

  /** One observation per rated item of the chosen level; N.A. and unrated items are left out. */
  function teacherObservations(state, content) {
    const { ratings, details } = state.teacher;
    return sectionsFor(content, details.level).flatMap((section) => section.items)
      .filter((item) => ratings[item.id] && [0, 1, 2].includes(ratings[item.id].rating))
      .map((item) => observation(item.id, ratings[item.id].rating, ratings[item.id].note));
  }

  /** @param {{from?: string, to?: string}} [range] dates, both inclusive; entries without a date fall outside any range */
  function leaderObservations(state, content, range) {
    const known = new Set(content.walkthrough.focusAreas.flatMap((area) => area.items.map((item) => item.id)));
    const { from = "", to = "" } = range || {};
    return state.leader.entries
      .filter((entry) => known.has(entry.itemId) && (!from || entry.date >= from) && (!to || (entry.date && entry.date <= to)))
      .map((entry) => {
        const week = weekOf(state.leader.details.termStart, entry.date);
        return observation(entry.itemId, entry.rating, entry.note, { ...(entry.level ? { level: entry.level } : {}), ...(week ? { week } : {}) });
      });
  }

  /**
   * Counts for the UI.
   * teacher: {total, rated (N.A. counts as rated), low (Not yet or Partly), sections: [{id, total, rated}]}
   * leader (inside the optional range): {total, notYet, partly, consistently, low, byWeek: {week: count}}
   */
  function progress(state, content, range) {
    const { ratings, details } = state.teacher;
    const isRated = (item) => Boolean(ratings[item.id]) && ratings[item.id].rating !== null;
    const sections = sectionsFor(content, details.level)
      .map((section) => ({ id: section.id, total: section.items.length, rated: section.items.filter(isRated).length }));
    const sum = (key) => sections.reduce((n, section) => n + section[key], 0);
    const seen = leaderObservations(state, content, range);
    const rated = (value) => seen.filter((o) => o.rating === value).length;
    const byWeek = seen.filter((o) => o.week).reduce((weeks, o) => ({ ...weeks, [o.week]: (weeks[o.week] || 0) + 1 }), {});
    return {
      teacher: {
        total: sum("total"), rated: sum("rated"), sections,
        low: teacherObservations(state, content).filter((o) => LOW.includes(o.rating)).length,
      },
      leader: { total: seen.length, notYet: rated(0), partly: rated(1), consistently: rated(2), low: rated(0) + rated(1), byWeek },
    };
  }

  window.UAStore = {
    KEY, MAX, MAX_DAY, LEVELS, empty, emptyPlan, load, save, today, addDays, weekOf, newId,
    setTeacherDetail, setLeaderDetail, setLang, setRating, addEntry, updateEntry, removeEntry,
    setPlan, updatePlan, planFromReply, resetTeacher, resetLeader, exportFile, importFile,
    itemNumbers, sectionsFor, staleRatings, retireLeader, teacherObservations, leaderObservations, progress,
  };
})();
