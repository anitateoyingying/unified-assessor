"use strict";

// Teacher view (#teacher): details, the assessment one section at a time, the analysis with the editable plan,
// then the report and the progress files. Interface text goes through UAI18n; content text is shown in the
// chosen language. Ratings and notes save without a re-render, so a phone keeps its place and its keyboard.
(function () {
  const UA = window.UAApp;
  const Store = window.UAStore;
  const { el, h, tx } = UA;
  const STEPS = [["details", "stepDetails"], ["assess", "stepAssess"], ["plan", "stepPlan"], ["files", "stepFiles"]];
  const LANGS = [["en", "English", "en"], ["zh", "中文", "zh-Hans"]];
  const MODES = [["self", "modeSelf"], ["peer", "modePeer"]];
  const ERROR_KEYS = { 502: "errBusy", 504: "errTimeout" };
  const LINK_GROUPS = ["beeCurious", "agape", "quality"]; // the tags shown on an item, as in the printed tool

  // What is on screen (not saved): the step, the open section, the analysis in flight, the last file message.
  let ui = { step: "", sectionId: "", busy: false, error: null, fileMsg: null };
  const setUi = (patch) => { ui = { ...ui, ...patch }; };
  // Goes up when the assessment on screen is replaced (a new one, a progress file): a reply still on its way
  // belongs to the old one and is dropped.
  let assessmentNo = 0;
  const replaced = () => { assessmentNo += 1; setUi({ busy: false, error: null }); };

  const teacher = () => UA.state().teacher;
  const lang = () => teacher().lang;
  const t = (key, vars) => window.UAI18n.t(key, lang(), vars);
  const save = (next, opts) => UA.setState(next, opts);
  const byFid = (fid) => document.querySelector(`[data-fid="${fid}"]`);
  const button = (label, cls, fid, onclick) => h("button", { type: "button", className: cls, "data-fid": fid, onclick }, label);
  const failure = (err) => ({ status: err.status, code: err.code, message: err.message });
  // An error from the app or the store in the view's language: by its code where there is a translation,
  // otherwise its own (English) message in English and nothing in 中文.
  function errorText(error) {
    const key = `err_${error.code}`;
    if (window.UAI18n.has(key, lang())) return t(key);
    return lang() === "en" ? error.message : "";
  }

  // Re-renders; when the control that had focus is gone, focus goes to `fid` instead of the top of the page.
  function refresh(fid, opts) {
    UA.refresh(opts);
    const next = document.activeElement === document.body ? byFid(fid) : null;
    if (next) next.focus({ preventScroll: true });
  }

  function goStep(step) {
    setUi({ step, fileMsg: null });
    refresh(`step-${step}`, { scrollTo: ".tv-steps" });
  }

  // Focus goes to the section's chip: "Next section" would otherwise keep it on the same button, now out of view
  // at the bottom of the new section.
  function goSection(sectionId) {
    setUi({ sectionId });
    UA.refresh({ scrollTo: ".section-chips" });
    const chip = byFid(`sec-${sectionId}`);
    if (chip) chip.focus({ preventScroll: true });
  }

  // ===== shell =====
  function head(content) {
    const langSwitch = h("div", { className: "lang-switch", role: "group", "aria-label": t("langLabel") },
      LANGS.map(([code, name, tag]) => h("button", {
        type: "button", className: "tab-pill", lang: tag, "aria-pressed": String(lang() === code), "data-fid": `lang-${code}`,
        onclick: () => save(Store.setLang(UA.state(), code)),
      }, name)));
    return h("header", { className: "app-header tv-head" },
      h("div", null, el("h1", null, tx(content.eda.meta.title, lang())), el("p", "subtitle", tx(content.eda.meta.purpose, lang()))),
      langSwitch);
  }

  function stepTabs() {
    return h("nav", { className: "tv-steps", "aria-label": t("stepsLabel") }, STEPS.map(([step, key]) => h("button", {
      type: "button", className: "tab-pill", "aria-current": ui.step === step ? "step" : null, "data-fid": `step-${step}`,
      onclick: () => goStep(step),
    }, t(key))));
  }

  function needLevel() {
    return h("section", { className: "card" },
      h("p", { className: "callout" }, UA.icon("alert"), el("span", null, t("needLevel"))),
      h("div", { className: "card-actions" }, button(t("goDetails"), "", "go-details", () => goStep("details"))));
  }

  // Said once, above every step: ratings saved for items of an earlier checklist are kept but not used.
  function staleNotice(content) {
    const n = Store.staleRatings(UA.state(), content).length;
    if (!n) return null;
    return h("p", { className: "callout", "data-fid": "stale" }, UA.icon("alert"), el("span", null, t(n === 1 ? "staleOne" : "stale", { n })));
  }

  const stepList = (steps) => h("ol", { className: "steps-list" }, (steps || []).map((step) => el("li", null, tx(step, lang()))));

  // ===== 1 details =====
  function detailsStep(content) {
    const d = teacher().details;
    const set = (key, quiet) => (e) => save(Store.setTeacherDetail(UA.state(), key, e.target.value), { quiet });
    const textField = (key) => UA.field(t(key), h("input", {
      type: "text", value: d[key], maxLength: Store.MAX.name, autocomplete: "off", "data-fid": `d-${key}`, oninput: set(key, true),
    }));
    const levels = content.labels.levels || {};
    const levelSelect = h("select", { value: d.level, required: true, "data-fid": "d-level", onchange: set("level") },
      h("option", { value: "" }, t("levelChoose")),
      Store.LEVELS.map((id) => h("option", { value: id }, tx(levels[id], lang()) || id)));
    const levelError = h("p", { className: "field-error", role: "alert" });
    const start = () => {
      if (teacher().details.level) return goStep("assess");
      levelError.textContent = t("needLevel");
      levelSelect.focus();
    };
    const hasRatings = Object.keys(teacher().ratings).length > 0;
    return h("div", null,
      h("section", { className: "card" },
        el("h2", null, t("detailsHeading")),
        h("div", { className: "form-grid" },
          textField("centre"), textField("className"),
          h("div", null, UA.field(t("level"), levelSelect), el("p", "note", t("levelHint")), levelError),
          textField("teachers"),
          UA.field(t("date"), h("input", {
            type: "date", value: d.date, max: Store.MAX_DAY, "data-fid": "d-date",
            oninput: (e) => { if (e.target.validity.valid) set("date", true)(e); }, // not while the date is not a real day yet
          })),
          h("fieldset", { className: "choice" }, el("legend", "field-label", t("mode")),
            MODES.map(([value, key]) => h("label", { className: "choice-opt" },
              h("input", { type: "radio", name: "d-mode", value, checked: d.mode === value, "data-fid": `d-mode-${value}`, onchange: set("mode") }),
              el("span", null, t(key))))),
          d.mode === "peer" ? textField("partner") : null),
        el("p", "note", t("detailsPrivacy")),
        h("div", { className: "card-actions" }, button(t(hasRatings ? "continueAssess" : "startAssess"), "", "start", start))),
      h("section", { className: "card" }, el("h2", null, t("howToUse")), stepList((content.eda.meta.howToUse || {})[d.mode])));
  }

  // ===== 2 assess =====
  function assessModel(content) {
    const sections = Store.sectionsFor(content, teacher().details.level);
    const index = Math.max(0, sections.findIndex((section) => section.id === ui.sectionId));
    return { sections, index, current: sections[index], progress: Store.progress(UA.state(), content).teacher };
  }

  function sectionChips({ sections, current, progress }) {
    const counts = new Map(progress.sections.map((row) => [row.id, row]));
    return h("nav", { className: "section-chips", "aria-label": t("sectionsLabel") }, sections.map((section) => {
      const { rated, total } = counts.get(section.id);
      return h("button", {
        type: "button", className: "tab-pill", "aria-pressed": String(section.id === current.id), "data-fid": `sec-${section.id}`,
        "aria-label": t("sectionCountTitle", { id: section.no, rated, total, title: tx(section.title, lang()) }),
        onclick: () => goSection(section.id),
      }, el("span", null, section.no), rated === total ? UA.icon("check") : null, el("span", "tab-count", `${rated} / ${total}`));
    }));
  }

  const ratingOptions = (content) => [
    ...content.eda.meta.scale.map((point) => ({ value: point.value, label: tx(point.label, lang()), desc: tx(point.desc, lang()) })),
    { value: "na", label: t("na"), desc: t("naDesc") },
  ];

  function scaleHelp(content) {
    return h("details", { className: "links" }, el("summary", null, t("scaleHelp")),
      h("dl", null, ratingOptions(content).flatMap((option) => [
        h("dt", null, UA.ratingChip(option.value, option.label)), el("dd", null, option.desc),
      ])));
  }

  // The seven principles and what each means, shown once before the first of them.
  function principlesPanel(content) {
    const colon = lang() === "zh" ? "：" : ": ";
    return h("section", { className: "card principles" },
      el("h2", null, tx(content.eda.meta.principlesTitle, lang())),
      h("ol", { className: "steps-list" }, content.eda.sections.map((section) => h("li", null,
        el("strong", null, tx(section.title, lang())), `${colon}${tx(section.overview, lang())}`))));
  }

  // `item.no` is the number the teacher sees (Store.itemNumbers); the id stays the key of what is saved.
  function itemCard(item, content) {
    const saved = teacher().ratings[item.id] || { rating: null, note: "" };
    const list = (lines) => h("ul", null, lines.map((line) => el("li", null, tx(line, lang()))));
    const control = UA.ratingControl({
      name: `rate-${item.id}`, legend: t("ratingFor", { id: item.no }), options: ratingOptions(content), value: saved.rating, onChange: rate,
    });
    const clear = button(t("clearRating"), `link-btn${saved.rating === null ? " hidden" : ""}`, `clear-${item.id}`, () => rate(null));
    const card = h("article", { className: `item-card${saved.rating === null ? "" : " is-rated"}`, "data-item": item.id },
      h("div", { className: "item-head" }, el("span", "strand-code", item.no), el("p", "item-text", tx(item.text, lang()))),
      (item.checklist || []).length ? h("div", { className: "covers" }, list(item.checklist)) : null,
      (item.lookFor || []).length ? h("div", { className: "look-for" }, el("p", "look-label", t("lookFor")), list(item.lookFor)) : null,
      control, clear,
      UA.field(t("noteLabel"), h("textarea", {
        value: saved.note, rows: 2, maxLength: Store.MAX.note, placeholder: t("notePlaceholder"), "data-fid": `note-${item.id}`,
        oninput: (e) => save(Store.setRating(UA.state(), item.id, { note: e.target.value }), { quiet: true }),
      })),
      UA.linksTo(item, content.labels, lang(), {
        summary: tx(content.eda.meta.linksLabel, lang()) || t("linksTo"), national: t("national"), groups: LINK_GROUPS,
      }));

    // Saved at once; only the parts of the page that show the rating are touched.
    function rate(value) {
      save(Store.setRating(UA.state(), item.id, { rating: value }), { quiet: true });
      card.classList.toggle("is-rated", value !== null);
      clear.classList.toggle("hidden", value === null);
      if (value === null) {
        const radios = [...control.querySelectorAll("input")];
        radios.forEach((radio) => { radio.checked = false; });
        radios[0].focus();
      }
      const chips = document.querySelector(".section-chips");
      if (chips) chips.replaceWith(sectionChips(assessModel(content)));
    }
    return card;
  }

  function assessStep(content) {
    const model = assessModel(content);
    if (!model.sections.length) return needLevel();
    const { sections, index, current } = model;
    const previous = sections[index - 1], next = sections[index + 1];
    return h("div", null,
      sectionChips(model),
      index === 0 ? principlesPanel(content) : null,
      h("section", { className: "section-intro" },
        h("h2", null, el("span", "strand-code", current.no), tx(current.title, lang())),
        el("p", "note", tx(current.overview, lang())),
        el("p", "note", t("savedHere")),
        scaleHelp(content)),
      current.items.map((item) => itemCard(item, content)),
      h("div", { className: "card-actions section-nav" },
        previous ? button(t("prevSection"), "ghost-btn", "prev-section", () => goSection(previous.id)) : null,
        next
          ? button(t("nextSectionTo", { id: next.no }), "", "next-section", () => goSection(next.id))
          : button(t("toPlan"), "", "to-plan", () => goStep("plan"))));
  }

  // ===== 3 analysis and next steps =====
  async function ask() {
    if (ui.busy) return;
    if (teacher().plan && !window.confirm(t("confirmReplace"))) return;
    const asked = assessmentNo;
    setUi({ busy: true, error: null });
    refresh("ask");
    try {
      const reply = await UA.analyse("eda");
      if (asked !== assessmentNo) return;
      setUi({ busy: false });
      save(Store.setPlan(UA.state(), "teacher", Store.planFromReply(reply, UA.today())), { quiet: true });
    } catch (err) {
      if (asked !== assessmentNo) return;
      // 401: the gate has already said why; nothing is left to show once the password is accepted
      setUi({ busy: false, error: err.status === 401 ? null : failure(err) });
    }
    refresh("ask");
  }

  // `observed`: how many items carry a rating the AI can use (N.A. is not one).
  function askPanel(content, progress, observed) {
    const scale = content.eda.meta.scale;
    const label = (value) => tx((scale.find((point) => point.value === value) || {}).label, lang());
    const counts = el("p", "counts", t(progress.low === 1 ? "analysisCountsOne" : "analysisCounts",
      { rated: progress.rated, total: progress.total, low: progress.low, l0: label(0), l1: label(1) }));
    if (!observed) {
      return [el("p", "note", t("nothingRated")), h("div", { className: "card-actions" }, button(t("goAssess"), "", "go-assess", () => goStep("assess")))];
    }
    if (!progress.low) return [counts, h("p", { className: "callout good" }, UA.icon("check"), el("span", null, t("allConsistent")))];
    if (ui.busy) return [counts, h("p", { className: "busy-line", role: "status" }, el("span", "spinner"), el("span", null, t("analysing")))];
    const errorKey = ui.error ? ERROR_KEYS[ui.error.status] : "";
    const failed = ui.error
      ? h("p", { className: "error-banner", role: "alert" }, errorKey ? t(errorKey) : errorText(ui.error) || t("errGeneric"))
      : null;
    const askLabel = ui.error ? t("tryAgain") : t(teacher().plan ? "analyseAgain" : "analyseBtn");
    return [counts, failed,
      h("div", { className: "ask-row" }, button(askLabel, teacher().plan && !ui.error ? "ghost-btn" : "", "ask", ask), el("p", "note privacy", t("privacy")))];
  }

  function planStep(content) {
    const sections = Store.sectionsFor(content, teacher().details.level);
    if (!sections.length) return needLevel();
    const progress = Store.progress(UA.state(), content).teacher;
    const observed = Store.teacherObservations(UA.state(), content).length;
    const allInPlace = observed > 0 && !progress.low;
    const itemsById = Object.fromEntries(sections.flatMap((section) => section.items).map((item) => [item.id, item]));
    const planRoot = h("div", null);
    window.UAPlan.render(planRoot, {
      who: "teacher", lang: lang(), itemsById,
      plan: teacher().plan || (allInPlace ? Store.emptyPlan(UA.today()) : null),
      onChange: (plan) => save(Store.setPlan(UA.state(), "teacher", plan), { quiet: true }),
    });
    const after = (content.eda.meta.howToUse || {}).after || [];
    return h("div", null,
      h("section", { className: "card" }, el("h2", null, t("analysisHeading")), askPanel(content, progress, observed)),
      h("section", { className: "card" }, el("h2", null, t("planHeading")), el("p", "note", t("planIntro")), planRoot),
      after.length ? h("section", { className: "card" }, el("h2", null, t("afterHeading")), stepList(after)) : null,
      h("div", { className: "card-actions section-nav" }, button(t("stepFiles"), "", "to-files", () => goStep("files"))));
  }

  // ===== 4 report and files =====
  /** @param {Error} [err] what went wrong, shown after the line for `key` */
  const fileMsg = (ok, key, err) => setUi({ fileMsg: { ok, key, error: err ? failure(err) : null } });

  async function download(e) {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = t("preparing");
    try {
      await UA.downloadReport("teacher", lang());
      setUi({ fileMsg: null });
    } catch (err) {
      fileMsg(false, "reportFailed", err);
    }
    refresh("download");
  }

  async function openFile(e) {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const hasWork = Object.keys(teacher().ratings).length > 0 || teacher().plan;
    if (hasWork && !window.confirm(t("confirmOpen"))) return;
    try {
      await UA.openProgress("teacher", file);
      replaced();
      setUi({ sectionId: "" });
      fileMsg(true, "opened");
    } catch (err) {
      fileMsg(false, "openFailed", err);
    }
    refresh("open-file");
  }

  function startNew() {
    if (!window.confirm(t("confirmNew"))) return;
    replaced();
    setUi({ step: "details", sectionId: "", fileMsg: null });
    save(Store.resetTeacher(UA.state()), { top: true });
  }

  function filesStep() {
    const picker = h("input", { type: "file", accept: ".json,application/json", className: "hidden", id: "tv-file", onchange: openFile });
    const msg = ui.fileMsg
      ? h("p", { className: ui.fileMsg.ok ? "callout good" : "error-banner", role: ui.fileMsg.ok ? "status" : "alert" },
        [t(ui.fileMsg.key), ui.fileMsg.error ? errorText(ui.fileMsg.error) : ""].filter(Boolean).join(lang() === "zh" ? "" : " "))
      : null;
    return h("div", null,
      h("section", { className: "card" },
        el("h2", null, t("filesHeading")),
        el("p", "note", t("reportNote")),
        h("div", { className: "card-actions" }, button(t("downloadReport"), "", "download", download)),
        el("p", "note", t("filesNote")),
        h("div", { className: "card-actions" },
          button(t("saveFile"), "ghost-btn", "save-file", () => UA.saveProgress("teacher")),
          button(t("openFile"), "ghost-btn", "open-file", () => picker.click()),
          picker),
        msg),
      h("section", { className: "card" },
        el("h2", null, t("newHeading")),
        h("div", { className: "card-actions" }, button(t("startNew"), "ghost-btn", "start-new", startNew))));
  }

  // ===== view =====
  const RENDER = { details: detailsStep, assess: assessStep, plan: planStep, files: filesStep };

  function render(root) {
    const content = UA.content();
    if (!ui.step) setUi({ step: teacher().details.level ? "assess" : "details" });
    root.append(h("div", { className: "tv", lang: lang() === "zh" ? "zh-Hans" : "en" },
      head(content), stepTabs(), staleNotice(content), RENDER[ui.step](content)));
  }

  window.UAViews = window.UAViews || {};
  window.UAViews.teacher = { render };
})();
