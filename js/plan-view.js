"use strict";

// Shared plan editor (window.UAPlan) for the teacher's next steps and the leader's strategies.
//   UAPlan.render(root, { who, plan, itemsById, lang, onChange(plan), onAsk() })
// - plan: a Plan (contract section 3) or null. With null the editor offers to start an empty plan.
// - itemsById: { [itemId]: item } for the linked-item chips (item.text is a string or {en, zh}). An item with a
//   `no` (the teachers' items) is shown by that number, never by its id; a teacher's plan shows no chip for an id
//   that is not in itemsById (an item of an earlier checklist). The ids in the plan are left as they are.
// - onChange(plan) is called with a new Plan on every edit; the caller only has to save it
//   (UAApp.setState(next, { quiet: true })). The editor redraws itself when rows are added or removed, so the
//   caller must not re-render on text edits: that would take the caret away while someone is typing.
// - onAsk (optional) adds an "Ask the AI again" button under the plan.
(function () {
  const UA = window.UAApp;
  const Store = window.UAStore;
  const { el, h } = UA;
  const LIMIT = { strengths: Store.MAX.strengths, priorities: Store.MAX.priorities, actions: Store.MAX.actions };

  const patchIn = (list, id, patch) => list.map((row) => (row.id === id ? { ...row, ...patch } : row));
  const without = (list, id) => list.filter((row) => row.id !== id);

  function render(root, opts) {
    const { who, lang, itemsById = {} } = opts;
    const t = (key, vars) => window.UAI18n.t(key, lang, vars);
    const fid = (...parts) => ["plan", who, ...parts].join("-");
    let plan = opts.plan;

    // Every edit goes through here. focusFid = the rows changed: redraw and put focus on that control.
    function commit(next, focusFid) {
      plan = next;
      opts.onChange(next);
      if (!focusFid) return;
      draw();
      const target = root.querySelector(`[data-fid="${focusFid}"]`);
      if (target) target.focus();
    }
    // Edits read the current plan, never the one a control was drawn from: text edits do not redraw.
    const editPriority = (id, change, focusFid) => commit({
      ...plan, priorities: plan.priorities.map((p) => (p.id === id ? change(p) : p)),
    }, focusFid);
    const editAction = (pid, aid, patch) => editPriority(pid, (p) => ({ ...p, actions: patchIn(p.actions, aid, patch) }));

    function textBox(id, label, value, max, onText, rows) {
      return UA.field(label, h("textarea", {
        value, rows: rows || 2, maxLength: max, "data-fid": id, oninput: (e) => onText(e.target.value),
      }));
    }

    const longDate = (date) => new Date(`${date}T00:00:00`).toLocaleDateString(lang === "zh" ? "zh-SG" : "en-SG", { day: "numeric", month: "long", year: "numeric" });
    const itemText = (id) => (itemsById[id] ? UA.tx(itemsById[id].text, lang) : "");
    const shownAs = (id) => (itemsById[id] && itemsById[id].no) || id;
    const shown = (itemIds) => (who === "teacher" ? itemIds.filter((id) => itemsById[id]) : itemIds);
    const idChip = (id) => h("span", { className: "chip id-chip", title: itemText(id) || null }, shownAs(id));

    function linkedItems(allIds) {
      const itemIds = shown(allIds);
      if (!itemIds.length) return null;
      return h("details", { className: "linked" },
        h("summary", null, el("span", "linked-label", t("pItems")), itemIds.map(idChip)),
        h("ul", null, itemIds.map((id) => h("li", null, el("strong", null, shownAs(id)), ` ${itemText(id)}`))));
    }

    function strengthRow(strength, index) {
      const n = index + 1;
      return h("li", { className: "plan-row" },
        h("div", { className: "plan-row-main" },
          h("textarea", {
            value: strength.text, rows: 2, maxLength: Store.MAX.text, "aria-label": t("planStrength", { n }),
            "data-fid": fid(strength.id, "text"),
            oninput: (e) => commit({ ...plan, strengths: patchIn(plan.strengths, strength.id, { text: e.target.value }) }),
          }),
          shown(strength.itemIds).length ? h("div", { className: "chip-row" }, shown(strength.itemIds).map(idChip)) : null),
        h("button", {
          type: "button", className: "ghost-btn mini-btn", "aria-label": t("removeStrength", { n }),
          onclick: () => commit({ ...plan, strengths: without(plan.strengths, strength.id) }, fid("add-strength")),
        }, t("removeShort")));
    }

    function strengthsBlock() {
      const add = () => {
        const id = Store.newId(plan.strengths, "s");
        commit({ ...plan, strengths: [...plan.strengths, { id, text: "", itemIds: [] }] }, fid(id, "text"));
      };
      return h("section", { className: "plan-block" }, el("h3", null, t("planStrengths")),
        h("ul", { className: "plan-rows" }, plan.strengths.map(strengthRow)),
        plan.strengths.length < LIMIT.strengths
          ? h("button", { type: "button", className: "ghost-btn mini-btn", "data-fid": fid("add-strength"), onclick: add }, t("addStrength"))
          : null);
    }

    function actionRow(priority, action, index) {
      const n = index + 1;
      const id = (part) => fid(action.id, part);
      return h("li", { className: "action" },
        textBox(id("text"), t("aText", { n }), action.text, Store.MAX.text, (text) => editAction(priority.id, action.id, { text })),
        h("div", { className: "action-meta" },
          UA.field(t("aWho"), h("input", {
            type: "text", value: action.who, maxLength: Store.MAX.who, autocomplete: "off", "data-fid": id("who"),
            oninput: (e) => editAction(priority.id, action.id, { who: e.target.value }),
          })),
          UA.field(t("aWhen"), h("input", {
            type: "date", value: action.byWhen, max: Store.MAX_DAY, "data-fid": id("when"),
            // not while the date is not a real day yet
            oninput: (e) => { if (e.target.validity.valid) editAction(priority.id, action.id, { byWhen: e.target.value }); },
          })),
          h("button", {
            type: "button", className: "ghost-btn mini-btn", "aria-label": t("removeAction", { n }),
            onclick: () => editPriority(priority.id, (p) => ({ ...p, actions: without(p.actions, action.id) }), fid(priority.id, "add-action")),
          }, t("removeShort"))));
    }

    function priorityCard(priority, index) {
      const id = (part) => fid(priority.id, part);
      const set = (key) => (value) => editPriority(priority.id, (p) => ({ ...p, [key]: value }));
      const addAction = () => {
        const actionId = Store.newId(priority.actions, `${priority.id}a`);
        editPriority(priority.id, (p) => ({ ...p, actions: [...p.actions, { id: actionId, text: "", who: "", byWhen: "" }] }), fid(actionId, "text"));
      };
      const remove = () => {
        if (!window.confirm(t("confirmRemovePriority"))) return;
        commit({ ...plan, priorities: without(plan.priorities, priority.id) }, fid("add-priority"));
      };
      return h("li", { className: "priority" },
        el("h4", null, t("priorityN", { n: index + 1 })),
        UA.field(t("pTitle"), h("input", {
          type: "text", value: priority.title, maxLength: Store.MAX.title, autocomplete: "off", "data-fid": id("title"),
          oninput: (e) => set("title")(e.target.value),
        })),
        linkedItems(priority.itemIds),
        textBox(id("gap"), t("pGap"), priority.gap, Store.MAX.text, set("gap"), 3),
        textBox(id("why"), t("pWhy"), priority.why, Store.MAX.text, set("why")),
        el("h5", null, t("pActions")),
        h("ol", { className: "actions" }, priority.actions.map((action, i) => actionRow(priority, action, i))),
        h("div", { className: "card-actions" },
          priority.actions.length < LIMIT.actions
            ? h("button", { type: "button", className: "ghost-btn mini-btn", "data-fid": id("add-action"), onclick: addAction }, t("addAction"))
            : null,
          h("button", { type: "button", className: "link-btn", "data-fid": id("remove"), onclick: remove }, t("removePriority"))));
    }

    function prioritiesBlock() {
      const add = () => {
        const id = Store.newId(plan.priorities, "p");
        commit({ ...plan, priorities: [...plan.priorities, { id, title: "", itemIds: [], gap: "", why: "", actions: [] }] }, fid(id, "title"));
      };
      return h("section", { className: "plan-block" }, el("h3", null, t("planPriorities")),
        h("ol", { className: "priorities" }, plan.priorities.map(priorityCard)),
        plan.priorities.length < LIMIT.priorities
          ? h("button", { type: "button", className: "ghost-btn", "data-fid": fid("add-priority"), onclick: add }, t("addPriority"))
          : h("p", { className: "note", tabIndex: -1, "data-fid": fid("add-priority") }, t("maxPriorities", { n: LIMIT.priorities })));
    }

    function editor() {
      return h("div", { className: "plan" },
        plan.model && plan.createdOn ? el("p", "note", t("planDrafted", { date: longDate(plan.createdOn) })) : null,
        h("section", { className: "plan-block" },
          textBox(fid("summary"), t("planSummary"), plan.summary, Store.MAX.summary, (summary) => commit({ ...plan, summary }), 4)),
        strengthsBlock(),
        prioritiesBlock(),
        opts.onAsk
          ? h("div", { className: "card-actions" }, h("button", { type: "button", className: "ghost-btn", "data-fid": fid("ask"), onclick: () => opts.onAsk() }, t("planAskAgain")))
          : null);
    }

    function emptyState() {
      const start = () => commit(Store.emptyPlan(UA.today()), fid("summary"));
      const key = (name) => (who === "leader" ? `${name}Leader` : name); // "strategies" for leaders, "next steps" for teachers
      return h("div", { className: "plan plan-empty" }, el("p", "note", t(key("planEmpty"))),
        h("button", { type: "button", className: "ghost-btn", "data-fid": fid("start"), onclick: start }, t(key("planWriteOwn"))));
    }

    function draw() { root.replaceChildren(plan ? editor() : emptyState()); }
    draw();
  }

  window.UAPlan = { render };
})();
