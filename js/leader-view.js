"use strict";

// Leader view (#leader): details, the ten-week term plan, one focus area at a time with the observations recorded
// against its items, leadership strategies from those observations (the shared plan editor), then the report and
// the progress files. English only. Typing saves without a re-render, so a phone keeps its place and its keyboard.
(function () {
  const UA = window.UAApp;
  const Store = window.UAStore;
  const { el, h } = UA;
  const t = (key) => window.UAI18n.t(key, "en"); // only for wording shared with the teacher view
  const STEPS = [["details", "1 Details"], ["term", "2 Term plan"], ["observe", "3 Observe"], ["plan", "4 Strategies"], ["files", "5 Report"]];
  const PHASES = [["beforeTerm", "Before the term"], ["daily", "Every day"], ["weekly", "Every week"], ["midTerm", "Mid-term"], ["endOfTerm", "End of term"]];
  const KINDS = { structural: "Structural", process: "Process" };
  const RANGES = [["all", "All observations so far"], ["dates", "Observations between two dates"]];
  const MAX_OBSERVATIONS = 200; // the most the server takes in one request
  const MAX_NOTE_CHARS = 40000; // and the most characters of notes, all observations together
  const MAX_DAY = Store.MAX_DAY;
  const ALL = { mode: "all", from: "", to: "" };
  const ERRORS = {
    502: "The AI providers are busy right now. Your observations are kept. Please try again in a minute.",
    504: "The request took too long. Your observations are kept. Please try again.",
  };
  const PRIVACY = "Your ratings and notes are sent to an AI service, which may keep them (free-tier terms). The centre, class and leader names you typed are not sent. Do not name children or staff in your notes.";
  const CONFIRM = {
    discard: "The observation you were writing is not saved yet.\n\nDiscard it?",
    remove: "Remove this observation?",
    replace: "Suggesting again replaces the strategies below, including your edits.\n\nSuggest again?",
    open: "Opening a progress file replaces the walkthrough that is on this device.\n\nOpen the file?",
    startNew: "Starting a new term clears the details, observations and strategies from this device. Save a progress file first if you may need them again.\n\nStart a new term?",
  };

  // What is on screen (not saved): the step, the open focus area, the observation being written (form; dirty once
  // it is touched), the class and level last used, the range for the strategies, the request in flight, whether
  // the list of observations without an item is open.
  let ui = {
    step: "", areaId: "", form: null, dirty: false, last: { className: "", level: "" },
    range: ALL, busy: false, error: null, fileMsg: null, retiredOpen: false,
  };
  const setUi = (patch) => { ui = { ...ui, ...patch }; };
  // Goes up when the walkthrough on screen is replaced (a new term, a progress file): a reply still on its way
  // belongs to the old one and is dropped. What was on screen for the old one (form, range, error) goes too.
  let walkthroughNo = 0;
  function replaced() {
    walkthroughNo += 1;
    setUi({ areaId: "", form: null, dirty: false, range: ALL, busy: false, error: null });
  }

  const leader = () => UA.state().leader;
  const save = (next, opts) => UA.setState(next, opts);
  const byFid = (fid) => document.querySelector(`[data-fid="${fid}"]`);
  const button = (label, cls, fid, onclick) => h("button", { type: "button", className: cls, "data-fid": fid, onclick }, label);
  const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const longDate = (date) => new Date(`${date}T00:00:00`).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric" });
  const ratingLabel = (content, value) => (content.walkthrough.meta.scale.find((point) => point.value === value) || {}).label || "";
  const entriesOf = (itemId) => leader().entries.filter((entry) => entry.itemId === itemId);
  const callout = (icon, cls, text) => h("p", { className: cls }, UA.icon(icon), el("span", null, text));

  // Re-renders; when the control that had focus is gone, focus goes to `fid` instead of the top of the page.
  function refresh(fid, opts) {
    UA.refresh(opts);
    const next = document.activeElement === document.body ? byFid(fid) : null;
    if (next) next.focus({ preventScroll: true });
  }

  function goStep(step) {
    setUi({ step, fileMsg: null });
    refresh(`step-${step}`, { scrollTo: ".lv-steps" });
  }

  // Focus goes to the area's chip: "Next focus area" would otherwise keep it on the same button, now out of view
  // at the bottom of the new area.
  function goArea(areaId) {
    setUi({ step: "observe", areaId });
    UA.refresh({ scrollTo: ".section-chips" });
    const chip = byFid(`area-${areaId}`);
    if (chip) chip.focus({ preventScroll: true });
  }

  function stepTabs() {
    return h("nav", { className: "lv-steps", "aria-label": "Steps" }, STEPS.map(([step, label]) => h("button", {
      type: "button", className: "tab-pill", "aria-current": ui.step === step ? "step" : null, "data-fid": `step-${step}`,
      onclick: () => goStep(step),
    }, label)));
  }

  // ===== 1 details =====
  function weekLine(termStart) {
    if (!termStart) return "Add the first day of term to see which week it is.";
    const week = Store.weekOf(termStart, UA.today());
    return week ? `This is week ${week} of the term.` : "Today is outside the ten weeks of this term.";
  }

  function detailsStep() {
    const d = leader().details;
    const line = el("p", "week-line", weekLine(d.termStart));
    const set = (key) => (e) => {
      if (!e.target.validity.valid) return; // a date that is not a real day yet
      save(Store.setLeaderDetail(UA.state(), key, e.target.value), { quiet: true });
      line.textContent = weekLine(leader().details.termStart);
    };
    const textField = (key, label, max, placeholder) => UA.field(label, h("input", {
      type: "text", value: d[key], maxLength: max, placeholder, autocomplete: "off", "data-fid": `ld-${key}`, oninput: set(key),
    }));
    return h("section", { className: "card" },
      el("h2", null, "About this walkthrough"),
      h("div", { className: "form-grid" },
        textField("centre", "Centre", Store.MAX.name),
        textField("leaders", "Leader(s)", Store.MAX.name),
        textField("term", "Term", Store.MAX.term, "e.g. Term 1"),
        textField("year", "Year", Store.MAX.year, "e.g. 2027"),
        h("div", null,
          UA.field("First day of term", h("input", { type: "date", value: d.termStart, max: MAX_DAY, "data-fid": "ld-termStart", oninput: set("termStart") })),
          line)),
      el("p", "note", "These details appear in the Word report only. They are not sent to the AI service."),
      h("div", { className: "card-actions" }, button("Go to the term plan", "", "ld-start", () => goStep("term"))));
  }

  // ===== 2 term plan =====
  function weekRow(row, { current, byWeek, areas }) {
    const focus = row.focus.map((id) => areas.get(id)).filter(Boolean);
    const isCurrent = row.week === current;
    return h("details", { className: `week${isCurrent ? " is-current" : ""}`, open: isCurrent, "data-week": row.week },
      h("summary", null,
        el("span", "strand-code", `Week ${row.week}`),
        el("span", "week-focus", focus.map((area) => area.title).join(", ")),
        isCurrent ? el("span", "chip id-chip", "This week") : null,
        el("span", "tab-count", count(byWeek[row.week] || 0, "observation"))),
      el("p", "note", row.note),
      h("div", { className: "card-actions" }, focus.map((area) => button(
        `Observe ${area.id}: ${area.title}`, "ghost-btn", `week-${row.week}-${area.id}`, () => goArea(area.id)))));
  }

  function workflow(meta) {
    const flow = meta.workflow || {};
    return h("details", { className: "links flow" }, el("summary", null, "How the walkthrough runs across the term"),
      PHASES.filter(([key]) => (flow[key] || []).length).flatMap(([key, title]) => [
        el("h3", null, title), h("ul", null, flow[key].map((line) => el("li", null, line))),
      ]));
  }

  function termStep(content) {
    const { meta, focusAreas } = content.walkthrough;
    const { termStart } = leader().details;
    const { total, byWeek } = Store.progress(UA.state(), content).leader;
    const model = { current: Store.weekOf(termStart, UA.today()), byWeek, areas: new Map(focusAreas.map((area) => [area.id, area])) };
    const noWeek = total - Object.values(byWeek).reduce((sum, n) => sum + n, 0);
    return h("section", { className: "card" },
      el("h2", null, "Term plan"),
      el("p", "week-line", weekLine(termStart)),
      el("p", "note", meta.note || "Each week has its focus areas. Record only what you saw: a few items on each walk is enough."),
      meta.termPlan.map((row) => weekRow(row, model)),
      noWeek ? el("p", "note", `${count(noWeek, "observation")} not counted in a week: the date is outside the ten weeks, or the first day of term is not set.`) : null,
      workflow(meta));
  }

  // ===== 3 a focus area and its observations =====
  function observeModel(content) {
    const areas = content.walkthrough.focusAreas;
    const week = Store.weekOf(leader().details.termStart, UA.today());
    const planned = (content.walkthrough.meta.termPlan.find((row) => row.week === week) || { focus: [] }).focus[0];
    const index = Math.max(0, areas.findIndex((area) => area.id === (ui.areaId || planned)));
    return { areas, index, current: areas[index] };
  }

  function areaChips({ areas, current }) {
    return h("nav", { className: "section-chips", "aria-label": "Focus areas" }, areas.map((area) => {
      const n = area.items.reduce((sum, item) => sum + entriesOf(item.id).length, 0);
      return h("button", {
        type: "button", className: "tab-pill", "aria-pressed": String(area.id === current.id), "data-fid": `area-${area.id}`,
        "aria-label": `${area.id}: ${area.title}, ${count(n, "observation")}`, onclick: () => goArea(area.id),
      }, el("span", null, area.id), el("span", "tab-count", String(n)));
    }));
  }

  function scaleHelp(content) {
    return h("details", { className: "links" }, el("summary", null, t("scaleHelp")),
      h("dl", null, content.walkthrough.meta.scale.flatMap((point) => [
        h("dt", null, UA.ratingChip(point.value, point.label)), el("dd", null, point.desc),
      ])));
  }

  /** Opens the inline form on an item: a new observation, or `entry` to edit. One form is open at a time. */
  function openForm(item, entry) {
    if (ui.form && ui.dirty && !window.confirm(CONFIRM.discard)) return;
    const { className, level } = ui.last;
    const blank = { itemId: item.id, date: UA.today(), className, level: item.levels.includes(level) ? level : "", rating: null, note: "" };
    const { id = null, ...values } = entry || blank;
    setUi({ form: { ...values, entryId: id }, dirty: false });
    refresh("obs-form");
  }

  function obsForm(item, content) {
    const draft = ui.form;
    const edit = (key, value) => setUi({ form: { ...ui.form, [key]: value }, dirty: true });
    const typed = (key) => (e) => edit(key, e.target.value);
    const levels = content.labels.levels || {};
    const error = h("p", { className: "field-error", role: "alert" });
    const rating = UA.ratingControl({
      name: "obs-rate", legend: `Rating for ${item.id}`, value: draft.rating,
      options: content.walkthrough.meta.scale.map((point) => ({ value: point.value, label: point.label })),
      onChange: (value) => { error.textContent = ""; edit("rating", value); },
    });
    const close = () => { setUi({ form: null, dirty: false }); refresh(`add-${item.id}`); };
    const submit = (e) => {
      e.preventDefault();
      const { entryId, ...entry } = ui.form;
      if (entry.rating === null) {
        error.textContent = "Choose a rating to save the observation.";
        return rating.querySelector("input").focus();
      }
      setUi({ last: { className: entry.className, level: entry.level } });
      save(entryId ? Store.updateEntry(UA.state(), entryId, entry) : Store.addEntry(UA.state(), entry), { quiet: true });
      return close();
    };
    return h("form", {
      className: "obs-form", tabIndex: -1, "data-fid": "obs-form", onsubmit: submit,
      "aria-label": `${draft.entryId ? "Edit the" : "New"} observation for ${item.id}`,
    },
    h("div", { className: "form-grid" },
      UA.field("Date", h("input", { type: "date", value: draft.date, max: MAX_DAY, "data-fid": "obs-date", oninput: typed("date") })),
      UA.field("Class", h("input", {
        type: "text", value: draft.className, maxLength: Store.MAX.name, autocomplete: "off", "data-fid": "obs-class", oninput: typed("className"),
      })),
      UA.field("Level", h("select", { value: draft.level, "data-fid": "obs-level", onchange: typed("level") },
        h("option", { value: "" }, "Not recorded"),
        item.levels.map((id) => h("option", { value: id }, UA.tx(levels[id], "en") || id))))),
    rating, error,
    UA.field(t("noteLabel"), h("textarea", {
      value: draft.note, rows: 2, maxLength: Store.MAX.note, placeholder: "Describe what you saw. Do not name children or staff.",
      "data-fid": "obs-note", oninput: typed("note"),
    })),
    h("div", { className: "card-actions" },
      h("button", { type: "submit", "data-fid": "obs-save" }, "Save observation"), button("Cancel", "ghost-btn", "obs-cancel", close)));
  }

  /** One recorded observation. `item` is null when its item is no longer in the checklist: it can only be removed. */
  function entryRow(entry, n, item, content) {
    const week = Store.weekOf(leader().details.termStart, entry.date);
    const where = [
      entry.date ? longDate(entry.date) : "No date", week ? `Week ${week}` : "", entry.className.trim(),
      UA.tx((content.labels.levels || {})[entry.level], "en"),
    ].filter(Boolean).join(" · ");
    const remove = () => {
      if (!window.confirm(CONFIRM.remove)) return;
      save(Store.removeEntry(UA.state(), entry.id), { quiet: true });
      refresh(item ? `add-${item.id}` : "retired");
    };
    const act = (label, fid, onclick) => h("button", {
      type: "button", className: "ghost-btn mini-btn", "data-fid": fid, "aria-label": `${label} observation ${n} for ${entry.itemId}`, onclick,
    }, label);
    return h("li", { className: "obs", "data-entry": entry.id },
      h("div", { className: "obs-head" },
        item ? null : el("span", "strand-code", entry.itemId),
        UA.ratingChip(entry.rating, ratingLabel(content, entry.rating)), el("span", "obs-where", where)),
      entry.note ? el("p", "obs-note", entry.note) : null,
      h("div", { className: "obs-actions" },
        item ? act("Edit", `edit-${entry.id}`, () => openForm(item, entry)) : null, act("Remove", `remove-${entry.id}`, remove)));
  }

  // Observations whose item is not in the checklist (it changed, or the progress file is from an older one). They
  // are still in the Word report; this is the only place to see and remove them.
  function retiredBlock(content) {
    const known = new Set(content.walkthrough.focusAreas.flatMap((area) => area.items.map((item) => item.id)));
    const entries = leader().entries.filter((entry) => !known.has(entry.itemId));
    if (!entries.length) return null;
    return h("details", { className: "links retired", open: ui.retiredOpen, ontoggle: (e) => setUi({ retiredOpen: e.target.open }) },
      h("summary", { "data-fid": "retired" }, `${count(entries.length, "observation")} of items no longer in the checklist`),
      el("p", "note", "These were recorded against items that are not in the checklist now, or against an earlier version of it. They stay in the Word report until you remove them. They are not counted in the term plan or sent to the AI."),
      h("ul", { className: "obs-list" }, entries.map((entry, i) => entryRow(entry, i + 1, null, content))));
  }

  // The principles of the teachers' tool that hold the items a leader item links to, by number and name: the
  // teachers' item numbers differ from level to level, so they are not shown here.
  function edaPrinciples(content, ids) {
    return content.eda.sections.map((section, i) => ({ section, no: i + 1 }))
      .filter(({ section }) => section.items.some((item) => ids.includes(item.id)))
      .map(({ section, no }) => `Principle ${no} (${UA.tx(section.title, "en")})`);
  }

  function itemCard(item, content) {
    const { meta } = content.walkthrough;
    const entries = entriesOf(item.id);
    const form = ui.form && ui.form.itemId === item.id ? ui.form : null;
    const row = (entry, i) => (form && form.entryId === entry.id ? h("li", { className: "obs" }, obsForm(item, content)) : entryRow(entry, i + 1, item, content));
    return h("article", { className: `item-card${entries.length ? " is-rated" : ""}`, "data-item": item.id },
      h("div", { className: "item-head" }, el("span", "strand-code", item.id), el("p", "item-text", item.text)),
      (item.lookFor || []).length
        ? h("div", { className: "look-for" }, el("p", "look-label", meta.lookForLabel || t("lookFor")), h("ul", null, item.lookFor.map((line) => el("li", null, line))))
        : null,
      UA.linksTo(item, content.labels, "en", { summary: meta.linksLabel, extra: [["Teachers' EDA", edaPrinciples(content, item.edaLink || [])]] }),
      entries.length ? h("ul", { className: "obs-list" }, entries.map(row)) : null,
      form && !form.entryId
        ? obsForm(item, content)
        : h("div", { className: "card-actions" }, h("button", {
          type: "button", "data-fid": `add-${item.id}`, "aria-label": `Add observation for ${item.id}`, onclick: () => openForm(item),
        }, "Add observation")));
  }

  function observeStep(content) {
    const model = observeModel(content);
    const { areas, index, current } = model;
    const previous = areas[index - 1], next = areas[index + 1];
    return h("div", null,
      areaChips(model),
      retiredBlock(content),
      h("section", { className: "section-intro" },
        h("h2", null, el("span", "strand-code", current.id), current.title),
        el("p", "note", current.intent),
        h("p", { className: "area-meta" }, el("span", "chip id-chip", KINDS[current.kind] || current.kind), el("span", null, current.when)),
        el("p", "note", "Record only what you saw. An item can have several observations, from different classes and days. Observations save on this device only."),
        scaleHelp(content)),
      current.items.map((item) => itemCard(item, content)),
      h("div", { className: "card-actions section-nav" },
        previous ? button("Previous focus area", "ghost-btn", "prev-area", () => goArea(previous.id)) : null,
        next
          ? button(`Next focus area: ${next.id}`, "", "next-area", () => goArea(next.id))
          : button("Go to leadership strategies", "", "to-plan", () => goStep("plan"))));
  }

  // ===== 4 leadership strategies =====
  const rangeOf = () => (ui.range.mode === "dates" && (ui.range.from || ui.range.to) ? { from: ui.range.from, to: ui.range.to } : undefined);

  async function ask() {
    if (ui.busy) return;
    if (leader().plan && !window.confirm(CONFIRM.replace)) return;
    const asked = walkthroughNo;
    setUi({ busy: true, error: null });
    refresh("ask");
    try {
      const reply = await UA.analyse("walkthrough", { range: rangeOf() });
      if (asked !== walkthroughNo) return;
      setUi({ busy: false });
      save(Store.setPlan(UA.state(), "leader", Store.planFromReply(reply, UA.today())), { quiet: true });
    } catch (err) {
      if (asked !== walkthroughNo) return;
      // 401: the gate has already said why; nothing is left to show once the password is accepted
      setUi({ busy: false, error: err.status === 401 ? null : { status: err.status, message: err.message } });
    }
    refresh("ask");
  }

  function askPanel(content) {
    const range = rangeOf();
    const seen = Store.progress(UA.state(), content, range).leader;
    if (!seen.total) {
      return range ? [el("p", "note", "No observations fall between these dates.")] : [
        el("p", "note", "No observations are recorded yet. Record what you saw, then come back for the strategies."),
        h("div", { className: "card-actions" }, button("Go to the focus areas", "", "go-observe", () => goStep("observe"))),
      ];
    }
    const counts = el("p", "counts", `${count(seen.total, "observation")}${range ? " between these dates" : ""}. `
      + `${seen.notYet} rated “${ratingLabel(content, 0)}”, ${seen.partly} rated “${ratingLabel(content, 1)}”.`);
    if (!seen.low) return [counts, callout("check", "callout good", "Everything you recorded is consistently in place. Write your own strategies below.")];
    if (seen.total > MAX_OBSERVATIONS) {
      return [counts, callout("alert", "callout", `The AI takes up to ${MAX_OBSERVATIONS} observations at a time. Choose two dates with fewer observations between them.`)];
    }
    // counted as the server counts them: leaderObservations sends each note trimmed
    const noteChars = Store.leaderObservations(UA.state(), content, range).reduce((sum, o) => sum + (o.note || "").length, 0);
    if (noteChars > MAX_NOTE_CHARS) {
      return [counts, callout("alert", "callout", "The notes in these observations are too long to analyse in one go. Choose two dates with fewer observations between them.")];
    }
    if (ui.busy) {
      return [counts, h("p", { className: "busy-line", role: "status" }, el("span", "spinner"),
        el("span", null, "Looking for patterns in your observations. This can take up to a minute. Keep this page open."))];
    }
    const failed = ui.error ? h("p", { className: "error-banner", role: "alert" }, ERRORS[ui.error.status] || ui.error.message) : null;
    const label = ui.error ? t("tryAgain") : leader().plan ? "Suggest again" : "Suggest leadership strategies";
    return [counts, failed,
      h("div", { className: "ask-row" }, button(label, leader().plan && !ui.error ? "ghost-btn" : "", "ask", ask), el("p", "note privacy", PRIVACY))];
  }

  function planStep(content) {
    const panel = h("div", null, askPanel(content));
    const dateField = (key, label) => UA.field(label, h("input", {
      type: "date", value: ui.range[key], max: MAX_DAY, "data-fid": `range-${key}`, oninput: (e) => setRange({ [key]: e.target.value }),
    }));
    const dates = h("div", { className: `range-dates${ui.range.mode === "dates" ? "" : " hidden"}` }, dateField("from", "From"), dateField("to", "To"));
    // The counts and the button follow the range at once; the date boxes are left alone while someone types in them.
    function setRange(patch) {
      setUi({ range: { ...ui.range, ...patch } });
      dates.classList.toggle("hidden", ui.range.mode !== "dates");
      panel.replaceChildren(...askPanel(content).filter(Boolean));
    }
    const planRoot = h("div", null);
    window.UAPlan.render(planRoot, {
      who: "leader", lang: "en", plan: leader().plan,
      itemsById: Object.fromEntries(content.walkthrough.focusAreas.flatMap((area) => area.items).map((item) => [item.id, item])),
      onChange: (plan) => save(Store.setPlan(UA.state(), "leader", plan), { quiet: true }),
    });
    return h("div", null,
      h("section", { className: "card" },
        el("h2", null, "Leadership strategies"),
        h("fieldset", { className: "choice" }, el("legend", "field-label", "Observations to use"),
          RANGES.map(([mode, label]) => h("label", { className: "choice-opt" },
            h("input", { type: "radio", name: "range", value: mode, checked: ui.range.mode === mode, "data-fid": `range-${mode}`, onchange: () => setRange({ mode }) }),
            el("span", null, label))),
          dates),
        panel),
      h("section", { className: "card" }, el("h2", null, "Strategies"), el("p", "note", t("planIntro")), planRoot),
      h("div", { className: "card-actions section-nav" }, button("Go to the report", "", "to-files", () => goStep("files"))));
  }

  // ===== 5 report and files =====
  const fileMsg = (ok, key, detail) => setUi({ fileMsg: { ok, key, detail } });

  async function download(e) {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = t("preparing");
    try {
      await UA.downloadReport("leader", "en");
      setUi({ fileMsg: null });
    } catch (err) {
      fileMsg(false, "reportFailed", err.message);
    }
    refresh("download");
  }

  async function openFile(e) {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    if ((leader().entries.length || leader().plan) && !window.confirm(CONFIRM.open)) return;
    try {
      await UA.openProgress("leader", file);
      replaced();
      fileMsg(true, "opened");
    } catch (err) {
      fileMsg(false, "openFailed", err.message);
    }
    refresh("open-file");
  }

  function startNew() {
    if (!window.confirm(CONFIRM.startNew)) return;
    replaced();
    setUi({ step: "details", fileMsg: null });
    save(Store.resetLeader(UA.state()), { top: true });
  }

  function filesStep() {
    const picker = h("input", { type: "file", accept: ".json,application/json", className: "hidden", id: "lv-file", onchange: openFile });
    const msg = ui.fileMsg
      ? h("p", { className: ui.fileMsg.ok ? "callout good" : "error-banner", role: ui.fileMsg.ok ? "status" : "alert" },
        [t(ui.fileMsg.key), ui.fileMsg.detail].filter(Boolean).join(" "))
      : null;
    return h("div", null,
      h("section", { className: "card" },
        el("h2", null, t("filesHeading")),
        el("p", "note", "The Word report holds the details, the leadership strategies and every observation recorded so far."),
        h("div", { className: "card-actions" }, button(t("downloadReport"), "", "download", download)),
        el("p", "note", "Your work is saved in this browser on this device only. Save a progress file to carry on from another device."),
        h("div", { className: "card-actions" },
          button(t("saveFile"), "ghost-btn", "save-file", () => UA.saveProgress("leader")),
          button(t("openFile"), "ghost-btn", "open-file", () => picker.click()),
          picker),
        msg),
      h("section", { className: "card" },
        el("h2", null, "Next term"),
        el("p", "note", "Save a progress file before you start a new term: it is the only copy of this term's observations."),
        h("div", { className: "card-actions" }, button("Start a new term", "ghost-btn", "start-new", startNew))));
  }

  // ===== view =====
  const RENDER = { details: detailsStep, term: termStep, observe: observeStep, plan: planStep, files: filesStep };

  function render(root) {
    const content = UA.content();
    const { meta } = content.walkthrough;
    if (!ui.step) setUi({ step: leader().details.termStart || leader().entries.length ? "term" : "details" });
    root.append(h("div", { className: "lv" },
      h("header", { className: "app-header" }, h("div", null, el("h1", null, meta.title), el("p", "subtitle", meta.purpose))),
      stepTabs(), RENDER[ui.step](content)));
  }

  window.UAViews = window.UAViews || {};
  window.UAViews.leader = { render };
})();
