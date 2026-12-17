"use strict";

// Word reports (.docx) built with the docx library: the teacher's Environment Design Assessment and the leader's
// Centre Walkthrough. Each has the details, the plan as the users edited it, the full record and sign-off lines.
(function () {
  const NAVY = "005182";
  const ACCENT = "EE4054";
  const WHITE = "FFFFFF";
  const TINT = "E6EEF3";
  const GREY = "595959";
  const FONT = { ascii: "Century Gothic", hAnsi: "Century Gothic", cs: "Century Gothic", eastAsia: "Microsoft YaHei" };
  const BODY = 19; // half-points
  const SMALL = 18;
  const A4 = { width: 11906, height: 16838 }; // twips, portrait; the library swaps them for landscape
  const MARGIN = 720;
  const CONTENT_WIDTH = A4.height - 2 * MARGIN;
  const CELL_MARGINS = { top: 50, bottom: 50, left: 90, right: 90 };
  const DASH = "–";
  // A paragraph style, so that the page number field takes the size and colour too.
  const FOOTER_STYLE = { id: "ReportFooter", name: "Report footer", run: { size: 16, color: GREY } };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const MAX_NAME_PART = 60;
  // Not allowed in XML 1.0 (control characters, lone surrogates); Word refuses a file that contains them.
  const NOT_XML_TEXT = /[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
  const NOT_IN_FILE_NAMES = /[\\/:*?"<>|\x00-\x1f]/g;

  // [English, 中文]; the Chinese is added when the report language is "zh".
  const LABELS = {
    centre: ["Centre", "中心"], className: ["Class", "班级"], level: ["Level", "级别"],
    teachers: ["Teacher(s)", "教师"], assessedOn: ["Date of assessment", "评估日期"],
    mode: ["Type of assessment", "评估方式"], self: ["Self-assessment", "自我评估"], peer: ["Peer assessment", "同伴评估"],
    partner: ["Assessed with", "评估伙伴"], reportDate: ["Report date", "报告日期"], version: ["Version", "版本"],
    analysis: ["Analysis and next steps", "分析与跟进事项"], drawnUp: ["Plan drawn up on", "计划制定日期"],
    summary: ["Summary", "总结"], strengths: ["What is strong", "做得好的方面"],
    priorities: ["Priorities and actions", "优先事项与行动"],
    priority: ["Priority and linked items", "优先事项及相关项目"], linked: ["Linked items", "相关项目"],
    noticed: ["What we noticed", "我们观察到的情况"], why: ["Why it matters", "重要原因"],
    actions: ["Actions", "行动"], who: ["Who", "负责人"], byWhen: ["By when", "完成日期"],
    reviewedOn: ["Reviewed on", "检讨日期"],
    record: ["Full record", "完整记录"], item: ["Item", "项目"], statement: ["Statement", "评估内容"],
    rating: ["Rating", "评分"], saw: ["What we saw", "观察记录"], tally: ["Tally", "小计"], na: ["N.A.", "不适用"],
    signOff: ["Sign-off", "签署"], teacher: ["Teacher", "教师"], peerOrLeader: ["Peer or leader", "同伴或主管"],
    discussed: ["Date discussed", "讨论日期"], page: ["Page", "页"],
    term: ["Term"], year: ["Year"], leaders: ["Leader(s)"], termStart: ["First day of term"],
    strategies: ["Leadership strategies"], observations: ["Observations"], none: ["No observations recorded"],
    date: ["Date"], note: ["Note"], overview: ["Summary of observations"], focusArea: ["Focus area"],
    total: ["Total"], leader: ["Centre leader"], discussedWith: ["Discussed with"],
    retired: ["Items no longer in the checklist"],
  };

  /* ---------- text ---------- */

  const clean = (value) => String(value == null ? "" : value).replace(NOT_XML_TEXT, "");
  const linesOf = (value) => clean(value).split(/[\r\n]+/).map((line) => line.trim()).filter(Boolean);
  const oneLine = (value) => linesOf(value).join(" ");
  const labeller = (lang) => (key) => (lang === "zh" && LABELS[key][1] ? LABELS[key].join(" ") : LABELS[key][0]);
  // Content text is {en, zh} in the teachers' tool and a plain string in the leaders' tool.
  const pick = (text, lang) => (typeof text === "string" ? text : (text && (text[lang] || text.en)) || "");
  const both = (text, lang) => (lang === "zh" && text && text.zh ? `${text.en} ${text.zh}` : pick(text, "en"));
  const count = (values, wanted) => values.filter((value) => value === wanted).length;
  const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);
  const named = (id, title) => [id, title].filter(Boolean).join("  "); // "F1  Title"; either part may be missing
  const termLabel = (term) => (/^\d+$/.test(String(term).trim()) ? `Term ${String(term).trim()}` : oneLine(term));

  function showDate(iso) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return parts && MONTHS[parts[2] - 1] ? `${Number(parts[3])} ${MONTHS[parts[2] - 1]} ${parts[1]}` : oneLine(iso);
  }

  function ratingLabel(scale, rating, lang, t) {
    if (rating === "na") return t("na");
    const point = scale.find((entry) => entry.value === rating);
    return point ? both(point.label, lang) : "";
  }

  /* ---------- paragraphs and tables ---------- */

  function text(D, value, run, paragraph) {
    return new D.Paragraph({ children: [new D.TextRun({ text: clean(value), ...run })], ...paragraph });
  }

  // One paragraph per line of typed text; a dash when there is none.
  function block(D, value, run) {
    const lines = linesOf(value);
    return (lines.length ? lines : [DASH]).map((line) => text(D, line, run));
  }

  const heading = (D, value, level) => new D.Paragraph({ text: clean(value), heading: level, keepNext: true });
  const columns = (fractions) => fractions.map((fraction) => Math.round(fraction * CONTENT_WIDTH));
  const labelCell = (D, value) => ({ children: [text(D, value, { bold: true })], fill: TINT });
  const blankCell = (D) => ({ children: [text(D, "")] });

  // A cell is a string (typed text), a list of paragraphs, or { children, span, rowSpan, fill }.
  function cellOptions(D, cell) {
    if (typeof cell === "string") return { children: block(D, cell) };
    return Array.isArray(cell) ? { children: cell } : cell;
  }

  // `start` is the first grid column of the row when cells merged from the row above take the earlier ones.
  function row(D, widths, cells, options = {}) {
    let column = options.start || 0;
    const children = cells.map((cell) => {
      const { children: paragraphs, span = 1, rowSpan = 1, fill } = cellOptions(D, cell);
      const width = sum(widths.slice(column, column + span));
      column += span;
      return new D.TableCell({
        children: paragraphs, columnSpan: span, rowSpan, margins: CELL_MARGINS,
        width: { size: width, type: D.WidthType.DXA },
        shading: fill ? { type: D.ShadingType.CLEAR, color: "auto", fill } : undefined,
      });
    });
    return new D.TableRow({ children, tableHeader: Boolean(options.header), cantSplit: true });
  }

  function headerRow(D, widths, labels) {
    const cells = labels.map((label) => ({ children: [text(D, label, { bold: true, color: WHITE })], fill: NAVY }));
    return row(D, widths, cells, { header: true });
  }

  function table(D, widths, rows) {
    return new D.Table({
      rows, columnWidths: widths, layout: D.TableLayoutType.FIXED,
      width: { size: sum(widths), type: D.WidthType.DXA },
    });
  }

  // pairs = [label, value] in twos: each table row holds two of them.
  function detailsTable(D, pairs) {
    const widths = columns([0.16, 0.34, 0.16, 0.34]);
    const cells = pairs.flatMap(([label, value]) => [labelCell(D, label), oneLine(value)]);
    const rows = pairs.filter((_, i) => i % 2 === 0).map((_, i) => row(D, widths, cells.slice(i * 4, i * 4 + 4)));
    return table(D, widths, rows);
  }

  function signOff(D, t, labels) {
    const widths = columns(labels.map(() => 1 / labels.length));
    const cells = labels.map((label) => [text(D, label, { bold: true }), text(D, ""), text(D, "")]);
    return [heading(D, t("signOff"), D.HeadingLevel.HEADING_1), table(D, widths, [row(D, widths, cells)])];
  }

  function titleBlocks(D, titles, meta) {
    const rule = { bottom: { style: D.BorderStyle.SINGLE, size: 12, color: ACCENT, space: 6 } };
    return [
      ...titles.map((title) => new D.Paragraph({ text: clean(title), heading: D.HeadingLevel.TITLE })),
      text(D, meta, { color: GREY, size: SMALL }, { border: rule, spacing: { after: 200 } }),
    ];
  }

  /* ---------- the plan (both reports) ---------- */
  // `shown(itemIds)` gives what is printed for the linked items: the leaders' ids as they are, the teachers'
  // items by the number the teacher sees.

  function strengthParagraphs(D, strengths, shown) {
    if (!strengths.length) return block(D, "");
    return strengths.map((strength) => {
      const items = shown(strength.itemIds).length ? ` (${shown(strength.itemIds).join(", ")})` : "";
      return text(D, `${oneLine(strength.text) || DASH}${items}`, {}, { bullet: { level: 0 } });
    });
  }

  // One table row per action; the priority, what was noticed and why span the rows of its actions.
  function priorityRows(D, t, widths, priority, index, shown) {
    const actions = priority.actions.length ? priority.actions : [{ text: "", who: "", byWhen: "" }];
    const name = [text(D, `${index + 1}. ${oneLine(priority.title) || DASH}`, { bold: true })];
    const linked = shown(priority.itemIds).length
      ? [text(D, `${t("linked")}: ${shown(priority.itemIds).join(", ")}`, { color: GREY, size: SMALL })] : [];
    const lead = [{ children: [...name, ...linked] }, { children: block(D, priority.gap) }, { children: block(D, priority.why) }]
      .map((cell) => ({ ...cell, rowSpan: actions.length }));
    return actions.map((action, i) => row(
      D, widths,
      [...(i === 0 ? lead : []), action.text, oneLine(action.who), showDate(action.byWhen), blankCell(D)],
      { start: i === 0 ? 0 : lead.length },
    ));
  }

  function prioritiesTable(D, t, priorities, shown) {
    const widths = columns([0.15, 0.19, 0.17, 0.22, 0.09, 0.09, 0.09]);
    const labels = ["priority", "noticed", "why", "actions", "who", "byWhen", "reviewedOn"].map(t);
    const rows = priorities.length
      ? priorities.flatMap((priority, index) => priorityRows(D, t, widths, priority, index, shown))
      : [row(D, widths, ["", "", "", "", "", "", blankCell(D)])];
    return table(D, widths, [headerRow(D, widths, labels), ...rows]);
  }

  function planBlocks(D, t, title, plan, shown = (itemIds) => itemIds) {
    const { createdOn = "", summary = "", strengths = [], priorities = [] } = plan || {};
    const H2 = D.HeadingLevel.HEADING_2;
    return [
      heading(D, title, D.HeadingLevel.HEADING_1),
      ...(createdOn ? [text(D, `${t("drawnUp")}: ${showDate(createdOn)}`, { color: GREY, size: SMALL })] : []),
      heading(D, t("summary"), H2), ...block(D, summary),
      heading(D, t("strengths"), H2), ...strengthParagraphs(D, strengths, shown),
      heading(D, t("priorities"), H2), prioritiesTable(D, t, priorities, shown),
    ];
  }

  /* ---------- teacher: Environment Design Assessment ---------- */

  function teacherDetails(D, t, snapshot) {
    const { details } = snapshot.state;
    const level = snapshot.content.labels.levels[details.level];
    return detailsTable(D, [
      [t("centre"), details.centre], [t("className"), details.className],
      [t("level"), level ? both(level, snapshot.lang) : ""], [t("teachers"), details.teachers],
      [t("assessedOn"), showDate(details.date)], [t("mode"), t(details.mode === "peer" ? "peer" : "self")],
      [t("partner"), details.partner], [t("reportDate"), showDate(snapshot.today)],
    ]);
  }

  function tallyText(t, scale, lang, ratings) {
    const points = scale.map((point) => `${both(point.label, lang)} ${count(ratings, point.value)}`);
    return `${t("tally")}: ${[...points, `${t("na")} ${count(ratings, "na")}`].join(" · ")}`;
  }

  // `no` and `numbers`: the principle's number and the numbers the teacher sees for its items (UAStore.itemNumbers).
  function sectionBlocks(D, t, snapshot, { section, no, items }, numbers) {
    const { lang, state } = snapshot;
    const { scale } = snapshot.content.eda.meta;
    const widths = columns([0.06, 0.45, 0.15, 0.34]);
    const records = items.map((item) => ({ item, ...(state.ratings[item.id] || { rating: null, note: "" }) }));
    const rows = records.map(({ item, rating, note }) => row(D, widths, [
      numbers[item.id],
      [text(D, pick(item.text, lang)), ...(item.checklist || []).map((line) => text(D, pick(line, lang), { size: SMALL }, { bullet: { level: 0 } }))],
      block(D, ratingLabel(scale, rating, lang, t), rating === 0 ? { bold: true, color: ACCENT } : {}),
      note,
    ]));
    const tally = tallyText(t, scale, lang, records.map((record) => record.rating));
    return [
      heading(D, `${no}  ${pick(section.title, lang)}`, D.HeadingLevel.HEADING_2),
      table(D, widths, [
        headerRow(D, widths, ["item", "statement", "rating", "saw"].map(t)),
        ...rows,
        row(D, widths, [{ ...labelCell(D, tally), span: widths.length }]),
      ]),
    ];
  }

  // The level chooses the items; before a level is chosen every item is listed.
  function teacherRecord(D, t, snapshot, numbers) {
    const { level } = snapshot.state.details;
    return snapshot.content.eda.sections
      .map((section, i) => ({ section, no: i + 1, items: section.items.filter((item) => !level || item.levels.includes(level)) }))
      .filter(({ items }) => items.length)
      .flatMap((entry) => sectionBlocks(D, t, snapshot, entry, numbers));
  }

  function teacherReport(D, snapshot) {
    const { meta } = snapshot.content.eda;
    const t = labeller(snapshot.lang);
    const titles = [meta.title.en, meta.title.zh].filter(Boolean);
    // Linked items of the plan that are not in this level's checklist (an earlier one) are not printed.
    const numbers = window.UAStore.itemNumbers(snapshot.content, snapshot.state.details.level);
    const shown = (itemIds) => itemIds.map((id) => numbers[id]).filter(Boolean);
    return {
      title: snapshot.lang === "zh" ? titles.join(" ") : titles[0],
      lang: snapshot.lang,
      children: [
        ...titleBlocks(D, titles, `${t("version")}: ${meta.version}`),
        teacherDetails(D, t, snapshot),
        ...planBlocks(D, t, t("analysis"), snapshot.state.plan, shown),
        heading(D, t("record"), D.HeadingLevel.HEADING_1),
        ...teacherRecord(D, t, snapshot, numbers),
        ...signOff(D, t, ["teacher", "peerOrLeader", "discussed"].map(t)),
      ],
    };
  }

  /* ---------- leader: Centre Walkthrough ---------- */

  const byDate = (a, b) => String(a.date).localeCompare(String(b.date));

  // → [{ area, records: [{ item, entry }] }] in checklist order, each item's observations oldest first.
  // Observations whose item is not in the checklist any more come last in a group of their own (item id only),
  // so that the report leaves out nothing that was recorded.
  function observationsByArea(snapshot, t) {
    const { entries } = snapshot.state;
    const { focusAreas } = snapshot.content.walkthrough;
    const known = new Set(focusAreas.flatMap((area) => area.items.map((item) => item.id)));
    const retired = entries.filter((entry) => !known.has(entry.itemId)).sort(byDate)
      .map((entry) => ({ item: { id: entry.itemId, text: "" }, entry }));
    const areas = focusAreas.map((area) => ({
      area,
      records: area.items.flatMap((item) =>
        entries.filter((entry) => entry.itemId === item.id).sort(byDate).map((entry) => ({ item, entry }))),
    }));
    return retired.length ? [...areas, { area: { id: "", title: t("retired") }, records: retired }] : areas;
  }

  function areaBlocks(D, t, snapshot, { area, records }) {
    const { scale } = snapshot.content.walkthrough.meta;
    const { levels } = snapshot.content.labels;
    const title = heading(D, named(area.id, area.title), D.HeadingLevel.HEADING_2);
    if (!records.length) return [title, text(D, `${DASH} ${t("none")}`, { color: GREY })];
    const widths = columns([0.33, 0.09, 0.1, 0.13, 0.1, 0.25]);
    const rows = records.map(({ item, entry }) => row(D, widths, [
      named(item.id, item.text), showDate(entry.date), oneLine(entry.className),
      levels[entry.level] ? levels[entry.level].en : "",
      block(D, ratingLabel(scale, entry.rating, "en", t), entry.rating === 0 ? { bold: true, color: ACCENT } : {}),
      entry.note,
    ]));
    return [title, table(D, widths, [headerRow(D, widths, ["item", "date", "className", "level", "rating", "note"].map(t)), ...rows])];
  }

  function overviewTable(D, t, snapshot, areas) {
    const { scale } = snapshot.content.walkthrough.meta;
    const widths = columns([0.44, 0.14, 0.14, 0.14, 0.14]);
    const counts = areas.map(({ records }) => {
      const ratings = records.map(({ entry }) => entry.rating);
      return [ratings.length, ...scale.map((point) => count(ratings, point.value))];
    });
    const totals = counts.length ? counts[0].map((_, i) => sum(counts.map((line) => line[i]))) : [];
    const numbers = (line) => line.map((n) => String(n));
    return table(D, widths, [
      headerRow(D, widths, [t("focusArea"), t("observations"), ...scale.map((point) => pick(point.label, "en"))]),
      ...areas.map(({ area }, i) => row(D, widths, [named(area.id, area.title), ...numbers(counts[i])])),
      row(D, widths, [t("total"), ...numbers(totals)].map((value) => labelCell(D, value))),
    ]);
  }

  function leaderReport(D, snapshot) {
    const t = labeller("en");
    const { meta } = snapshot.content.walkthrough;
    const { details } = snapshot.state;
    const areas = observationsByArea(snapshot, t);
    return {
      title: meta.title,
      lang: "en",
      children: [
        ...titleBlocks(D, [meta.title], `${t("version")}: ${meta.version}`),
        detailsTable(D, [
          [t("centre"), details.centre], [t("term"), termLabel(details.term)],
          [t("year"), details.year], [t("leaders"), details.leaders],
          [t("termStart"), showDate(details.termStart)], [t("reportDate"), showDate(snapshot.today)],
        ]),
        ...planBlocks(D, t, t("strategies"), snapshot.state.plan),
        heading(D, t("observations"), D.HeadingLevel.HEADING_1),
        ...areas.flatMap((entry) => areaBlocks(D, t, snapshot, entry)),
        heading(D, t("overview"), D.HeadingLevel.HEADING_1),
        overviewTable(D, t, snapshot, areas),
        ...signOff(D, t, (meta.signOff || []).length ? meta.signOff : ["leader", "discussedWith", "discussed"].map(t)),
      ],
    };
  }

  /* ---------- the document ---------- */

  function footer(D, title, lang) {
    const run = new D.TextRun({ children: [`${clean(title)}  ·  ${labeller(lang)("page")} `, D.PageNumber.CURRENT] });
    return new D.Footer({
      children: [new D.Paragraph({ children: [run], style: FOOTER_STYLE.id, alignment: D.AlignmentType.CENTER })],
    });
  }

  function documentOf(D, { title, lang, children }) {
    const headingStyle = (size, before) => ({
      run: { size, bold: true, color: NAVY, font: FONT },
      paragraph: { spacing: { before, after: 100 } },
    });
    return new D.Document({
      title: clean(title),
      creator: "AGAPE Environment and Walkthrough 2027",
      styles: {
        default: {
          document: { run: { font: FONT, size: BODY }, paragraph: { spacing: { after: 60 } } },
          title: headingStyle(34, 0),
          heading1: headingStyle(26, 320),
          heading2: headingStyle(21, 220),
        },
        paragraphStyles: [FOOTER_STYLE],
      },
      sections: [{
        properties: {
          page: {
            size: { ...A4, orientation: D.PageOrientation.LANDSCAPE },
            margin: { top: MARGIN, right: MARGIN, bottom: MARGIN, left: MARGIN },
          },
        },
        footers: { default: footer(D, title, lang) },
        children,
      }],
    });
  }

  /**
   * @param {"teacher"|"leader"} kind
   * @param {{content: object, state: object, lang: "en"|"zh", today: string}} snapshot state = the teacher or leader part
   * @returns {Promise<Blob>}
   */
  async function build(kind, snapshot) {
    const D = window.docx;
    const report = kind === "leader" ? leaderReport(D, snapshot) : teacherReport(D, snapshot);
    return D.Packer.toBlob(documentOf(D, report));
  }

  const namePart = (value, fallback) =>
    clean(value).replace(NOT_IN_FILE_NAMES, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_PART).trim() || fallback;

  /** The download name for the report of `build(kind, snapshot)`. */
  function fileName(kind, snapshot) {
    const { details } = snapshot.state;
    const parts = kind === "leader"
      ? ["Centre Walkthrough 2027", namePart(details.centre, "centre"), namePart(termLabel(details.term), ""), namePart(snapshot.today, "")]
      : ["EDA 2027", namePart(details.className, "classroom"), namePart(details.date || snapshot.today, "")];
    return `${parts.filter(Boolean).join(" - ")}.docx`;
  }

  window.UAReport = { build, fileName };
})();
