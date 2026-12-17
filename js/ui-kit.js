"use strict";

// Shared DOM helpers, icons, chips and form parts (namespace: window.UAApp; js/app.js adds the app itself).
// Text always goes in as text nodes: nothing here parses HTML.
(function () {
  const UA = window.UAApp = window.UAApp || {};
  const SVG_NS = "http://www.w3.org/2000/svg";
  const FILL = { fill: "currentColor", stroke: "none" };
  const TAG_GROUPS = ["beeCurious", "agape", "quality", "design", "leg"];
  const NOT_IN_FILE_NAMES = /[\\/:*?"<>|\u0000-\u001f]+/g;

  // 16x16 stroke icons; every rating is told apart by shape as well as colour.
  const ICONS = {
    ring: [["circle", { cx: 8, cy: 8, r: 5.5 }]],
    half: [["circle", { cx: 8, cy: 8, r: 5.5 }], ["path", { d: "M8 2.5a5.5 5.5 0 0 0 0 11z", ...FILL }]],
    check: [["path", { d: "M3 8.6l3.3 3.2L13 4.8" }]],
    dash: [["path", { d: "M4 8h8" }]],
    alert: [["path", { d: "M8 2.4l6.2 11H1.8z" }], ["path", { d: "M8 6.8v2.8M8 11.6v.1" }]],
  };
  UA.RATING_ICON = { 0: "ring", 1: "half", 2: "check", na: "dash" };

  UA.el = function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  /**
   * Element with properties, attributes, listeners and children in one call.
   * props: DOM properties where the element has one (className, value, checked…), attributes otherwise
   * (data-*, aria-*); "onclick"-style keys with a function are listeners; null and undefined are skipped.
   * children: nodes or strings (added as text); null and false are skipped.
   */
  UA.h = function h(tag, props, ...children) {
    const node = document.createElement(tag);
    node.append(...children.flat().filter((child) => child != null && child !== false));
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null) continue;
      if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
      else if (key in node) node[key] = value;
      else node.setAttribute(key, String(value));
    }
    return node;
  };

  UA.icon = function icon(name) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "ic");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    for (const [tag, attrs] of ICONS[name] || []) {
      const shape = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, String(v));
      svg.appendChild(shape);
    }
    return svg;
  };

  /** Content text in the given language: a plain string (walkthrough) or {en, zh} (EDA, labels). */
  UA.tx = (value, lang) => (typeof value === "string" ? value : (value && (value[lang] || value.en)) || "");

  /** Rating chip, e.g. ratingChip(1, "Partly"); value is 0 | 1 | 2 | "na". */
  UA.ratingChip = function ratingChip(value, label) {
    const chip = UA.el("span", `chip rt-${value}`);
    chip.append(UA.icon(UA.RATING_ICON[value]), UA.el("span", null, label));
    return chip;
  };

  /** A labelled control: <label class="field"><span>label</span>control</label>. */
  UA.field = (label, control, cls) => UA.h("label", { className: cls ? `field ${cls}` : "field" },
    UA.el("span", "field-label", label), control);

  /**
   * Ratings as a segmented control of radio buttons with large tap targets.
   * @param {{name: string, legend: string, options: Array<{value: 0|1|2|"na", label: string}>,
   *          value: *, onChange: (value) => void}} opts   each radio carries data-fid `${name}-${value}`
   */
  UA.ratingControl = function ratingControl({ name, legend, options, value, onChange }) {
    const choices = options.map((option) => UA.h("label", { className: `rate-opt r-${option.value}` },
      UA.h("input", {
        type: "radio", name, value: String(option.value), checked: option.value === value,
        "data-fid": `${name}-${option.value}`, onchange: () => onChange(option.value),
      }),
      UA.h("span", { className: "rate-face" }, UA.icon(UA.RATING_ICON[option.value]), UA.el("span", null, option.label))));
    return UA.h("fieldset", { className: "rate" }, UA.el("legend", "sr-only", legend),
      UA.h("div", { className: `rate-grid n${options.length}` }, choices));
  };

  function tagName(label, id, lang) {
    const name = UA.tx(label, lang) || id;
    return label && label.dim ? `${name} (${label.dim})` : name;
  }

  /**
   * The "Links to" disclosure of an item: the names of its tags by group, then the national references.
   * @param {{summary?: string, national?: string, groups?: string[], extra?: Array<[string, string[]]>}} [opts]
   *        labels in the view's language, the tag groups to show (all of them when left out) and extra rows,
   *        e.g. [["Teachers' EDA", ["Principle 3 (Title)"]]]
   */
  UA.linksTo = function linksTo(item, labels, lang, opts = {}) {
    const groups = TAG_GROUPS.filter((group) => !opts.groups || opts.groups.includes(group)).map((group) => [
      UA.tx((labels[group] || {})._, lang) || group,
      ((item.tags || {})[group] || []).map((id) => tagName((labels[group] || {})[id], id, lang)),
    ]);
    const rows = [...groups, [opts.national || "National frameworks", item.national || []], ...(opts.extra || [])]
      .filter(([, values]) => values.length);
    const list = UA.h("dl", null, rows.flatMap(([name, values]) => [UA.el("dt", null, name), UA.el("dd", null, values.join(", "))]));
    return UA.h("details", { className: "links" }, UA.el("summary", null, opts.summary || "Links to"), list);
  };

  UA.safeName = (name) => name.replace(NOT_IN_FILE_NAMES, " ").replace(/\s+/g, " ").trim();

  UA.saveBlob = function saveBlob(blob, name) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = UA.safeName(name);
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
})();
