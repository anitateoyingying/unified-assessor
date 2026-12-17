"use strict";

// App shell (window.UAApp): password gate, routes (#home, #teacher, #leader), the saved state, the analyse call
// and the file helpers the views share. The checklist content comes from the edge function after the password
// check and is kept in memory only. Views register as window.UAViews.<route> = { render(root) }; root is emptied
// before each render.
(function () {
  const UA = window.UAApp;
  const Store = window.UAStore;
  const { el, h } = UA;
  const $ = (sel) => document.querySelector(sel);

  // ===== config =====
  const API_URL = "https://hrbhwnscjeokaovoivmn.supabase.co/functions/v1/unified-assessor";
  const SESSION_KEY = "ua_password";
  const UNLOCK_TIMEOUT_MS = 20000;
  const ANALYSE_TIMEOUT_MS = 145000; // the server itself gives up at 135 s
  const ERROR_SHOW_MS = 10000;
  const MAX_PROGRESS_FILE_BYTES = 2 * 1024 * 1024;
  const ROUTES = ["home", "teacher", "leader"];
  const SAVED_HERE = "Work is saved on this device only.";

  let state = Store.load();
  let content = null;
  let saveFailed = false;

  UA.content = () => content;
  UA.state = () => state;
  UA.today = () => Store.today();

  // ===== server =====
  // An error with a message to show and a `code` a view can word in its own language (UAI18n err_<code>).
  const coded = (code, message) => Object.assign(new Error(message), { code });

  async function postJson(body, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data: data && typeof data === "object" ? data : {} };
    } catch (err) {
      throw err.name === "AbortError"
        ? coded("slow", "The server took too long to respond. Please try again.")
        : coded("network", "Could not reach the server. Check your connection and try again.");
    } finally {
      clearTimeout(timer);
    }
  }

  const apiError = (message, status) => Object.assign(new Error(message), { status });

  /**
   * Asks the AI for the analysis of what is recorded so far.
   * @param {"eda"|"walkthrough"} tool  @param {{range?: {from?: string, to?: string}}} [opts] walkthrough only
   * @returns {Promise<object>} the reply (contract section 2); pass it to UAStore.planFromReply
   * @throws Error with a message to show and `status` (502 = providers busy, 504 = timed out) or, when the
   *         server was not reached, `code` ("slow" | "network"); a refused password (status 401) also sends
   *         the user back to the gate, with the saved work untouched
   */
  UA.analyse = async function analyse(tool, opts = {}) {
    const { details, lang } = state.teacher;
    const request = tool === "eda"
      ? { tool, lang, level: details.level, mode: details.mode, observations: Store.teacherObservations(state, content) }
      : { tool, lang: "en", observations: Store.leaderObservations(state, content, opts.range) };
    const { status, data } = await postJson({ password: getPassword(), action: "analyse", ...request }, ANALYSE_TIMEOUT_MS);
    if (status === 401) {
      showGate("Session expired. Please enter the password again.");
      throw apiError("The password was not accepted.", status);
    }
    if (status !== 200) throw apiError(typeof data.error === "string" && data.error ? data.error : `The server returned an error (${status}). Please try again.`, status);
    if (!Array.isArray(data.priorities)) throw apiError("The server sent back an unexpected answer. Please try again.", status);
    return data;
  };

  // ===== state =====
  function globalError(message) {
    const banner = el("div", "error-banner", message);
    $("#global-errors").appendChild(banner);
    setTimeout(() => banner.remove(), ERROR_SHOW_MS);
  }

  // Work recorded against another version of the leaders' checklist is set apart (Store.retireLeader) every time
  // the state is taken in, so a new walkthrough or an opened progress file also carries this checklist's stamp.
  const current = (next) => (content ? Store.retireLeader(next, content) : next);

  /** Saves the new state. opts.quiet: do not re-render (text being typed); other opts go to refresh. */
  UA.setState = function setState(next, opts = {}) {
    state = current(next);
    const saved = Store.save(state);
    if (!saved && !saveFailed) globalError("Your changes could not be saved on this device. Save a progress file to keep your work.");
    saveFailed = !saved;
    if (!opts.quiet) UA.refresh(opts);
  };

  // ===== rendering =====
  const route = () => (ROUTES.includes(location.hash.slice(1)) ? location.hash.slice(1) : "home");

  /** Goes to a route; the hash change renders it. */
  UA.go = function go(name) {
    if (route() === name) UA.refresh({ top: true });
    else location.hash = name;
  };

  function focusMemo() {
    const active = document.activeElement;
    const fid = active && active.dataset ? active.dataset.fid : "";
    if (!fid) return null;
    return { fid, caret: active.tagName === "TEXTAREA" ? [active.selectionStart, active.selectionEnd] : null };
  }

  function restoreFocus(memo) {
    const again = memo ? document.querySelector(`[data-fid="${CSS.escape(memo.fid)}"]`) : null;
    if (!again) return;
    again.focus({ preventScroll: true });
    if (memo.caret) again.setSelectionRange(memo.caret[0], memo.caret[1]);
  }

  /**
   * Re-renders the current view. The scroll position and the focused control (matched by data-fid) are kept,
   * unless opts.top (start of a new screen) or opts.scrollTo (a selector to bring to the top) is given.
   */
  UA.refresh = function refresh(opts = {}) {
    if (!content) return;
    const root = $("#view");
    const name = route();
    const memo = focusMemo();
    const y = window.scrollY;
    document.querySelectorAll(".topbar-link[data-route]").forEach((link) => {
      const current = link.dataset.route === name;
      link.classList.toggle("active", current);
      if (current) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    root.replaceChildren();
    if (name === "home") renderHome(root);
    else if (window.UAViews && window.UAViews[name]) window.UAViews[name].render(root);
    else renderNotLoaded(root);
    const target = opts.scrollTo ? root.querySelector(opts.scrollTo) : null;
    if (target) target.scrollIntoView({ block: "start", behavior: "instant" });
    else window.scrollTo({ top: opts.top ? 0 : y, behavior: "instant" });
    if (!opts.top) restoreFocus(memo);
  };

  function renderNotLoaded(root) {
    root.append(h("section", { className: "card" },
      el("h2", null, "This part of the app did not load"),
      el("p", "note", "Refresh the page and try again. Your saved work is not affected."),
      h("div", { className: "card-actions" }, h("a", { className: "btn ghost-btn", href: "#home" }, "Back to home"))));
  }

  // ===== home =====
  function teacherSaved(progress) {
    const name = state.teacher.details.className.trim();
    if (!progress.total || (!progress.rated && !name)) return "";
    return `${name || "Classroom"}: ${progress.rated} of ${progress.total} items rated`;
  }

  function leaderSaved() {
    const { details, entries } = state.leader;
    const name = [details.centre.trim(), details.term.trim()].filter(Boolean).join(", ");
    if (!entries.length && !name) return "";
    return `${name || "Centre"}: ${entries.length} ${entries.length === 1 ? "observation" : "observations"} recorded`;
  }

  function homeCard({ name, title, text, saved }) {
    return h("a", { className: "card home-card pop-in", href: `#${name}`, "data-route": name },
      el("h2", null, title),
      el("p", "home-text", text),
      saved ? el("p", "saved-line", saved) : null,
      el("p", "note", SAVED_HERE),
      el("span", "btn home-go", saved ? "Continue" : "Start"));
  }

  function renderHome(root) {
    const progress = Store.progress(state, content);
    root.append(
      h("header", { className: "app-header rise-1" }, h("div", null,
        el("h1", null, "AGAPE Environment and Walkthrough 2027"),
        el("p", "subtitle", "The Environment Design Assessment for teachers and the Centre Walkthrough for leaders, with next steps you can edit and a Word report to keep."))),
      h("div", { className: "home-grid" },
        homeCard({
          name: "teacher", title: "Assess a classroom (teachers)", saved: teacherSaved(progress.teacher),
          text: "Rate your own classroom or a colleague's, note what you saw, and get an analysis with next steps to discuss.",
        }),
        homeCard({
          name: "leader", title: "Centre walkthrough (leaders)", saved: leaderSaved(),
          text: "Record what you see a little at a time across the term, and get leadership strategies from your observations.",
        })));
  }

  // ===== files =====
  function reportName(kind, today) {
    const d = state[kind].details;
    const parts = kind === "teacher"
      ? ["EDA 2027", d.className.trim() || "classroom", d.date || today]
      : ["Centre Walkthrough 2027", d.centre.trim() || "centre", d.term.trim(), today];
    return `${parts.filter(Boolean).join(" - ")}.docx`;
  }

  /** Builds the Word report with UAReport and downloads it. @param {"teacher"|"leader"} kind  @throws Error to show */
  UA.downloadReport = async function downloadReport(kind, lang) {
    if (!window.UAReport || !window.docx) throw new Error("The Word writer did not load. Refresh the page and try again.");
    const today = UA.today();
    const blob = await window.UAReport.build(kind, { content, state: state[kind], lang: lang || "en", today });
    UA.saveBlob(blob, reportName(kind, today));
  };

  /** Downloads the progress file of one part ("teacher" | "leader"). */
  UA.saveProgress = function saveProgress(who) {
    const d = state[who].details;
    const label = who === "teacher" ? `EDA 2027 progress - ${d.className.trim() || "classroom"}` : `Centre Walkthrough 2027 progress - ${d.centre.trim() || "centre"}`;
    UA.saveBlob(new Blob([Store.exportFile(state, who)], { type: "application/json" }), `${label} - ${UA.today()}.json`);
  };

  /** Reads a progress file chosen by the user into the state and re-renders. @throws Error with a message to show and a `code` */
  UA.openProgress = async function openProgress(who, file) {
    if (file.size > MAX_PROGRESS_FILE_BYTES) throw coded("tooLarge", "This file is too large to be a progress file from this app.");
    UA.setState(Store.importFile(state, await file.text(), who), { top: true });
  };

  // ===== password gate =====
  const gate = $("#gate"), app = $("#app"), nav = $("#nav-links");
  const getPassword = () => sessionStorage.getItem(SESSION_KEY) || "";
  const isContent = (c) => Boolean(c && c.eda && Array.isArray(c.eda.sections) && c.eda.meta
    && c.walkthrough && Array.isArray(c.walkthrough.focusAreas) && c.walkthrough.meta && c.labels);

  async function unlock(password) {
    const { status, data } = await postJson({ password, action: "unlock" }, UNLOCK_TIMEOUT_MS);
    if (status === 401) return false;
    if (status !== 200 || !isContent(data.content)) throw new Error("The service is not available right now. Please try again later.");
    content = data.content;
    const kept = current(state);
    if (kept !== state) UA.setState(kept, { quiet: true });
    return true;
  }

  // Locking takes the checklist text out of the page as well as out of memory; the saved work stays.
  function showGate(message) {
    sessionStorage.removeItem(SESSION_KEY);
    content = null;
    $("#view").replaceChildren();
    revealGate(message);
  }

  function revealGate(message) {
    app.classList.add("hidden");
    nav.classList.add("hidden");
    gate.classList.remove("hidden");
    const error = $("#gate-error");
    error.textContent = message || "";
    error.classList.toggle("hidden", !message);
    $("#gate-input").focus();
  }

  function showApp() {
    gate.classList.add("hidden");
    app.classList.remove("hidden");
    nav.classList.remove("hidden");
    UA.refresh({ top: true });
  }

  async function enter(password) {
    const button = $("#gate-btn");
    button.disabled = true;
    button.textContent = "Checking…";
    try {
      if (await unlock(password)) {
        sessionStorage.setItem(SESSION_KEY, password);
        $("#gate-input").value = "";
        showApp();
      } else {
        showGate("Incorrect password. Please try again.");
      }
    } catch (err) {
      showGate(err.message);
    } finally {
      button.disabled = false;
      button.textContent = "Enter";
    }
  }

  $("#gate-form").addEventListener("submit", (e) => {
    e.preventDefault();
    enter($("#gate-input").value);
  });
  $("#lock-btn").addEventListener("click", () => showGate());
  window.addEventListener("hashchange", () => UA.refresh({ top: true }));
  // Another tab saved: take its state, so that the next edit here does not write an older copy over it.
  window.addEventListener("storage", (e) => {
    if (e.key !== null && e.key !== Store.KEY) return;
    state = current(Store.load());
    UA.refresh();
  });

  // ===== boot: a password kept for this browser session fetches the content again =====
  revealGate();
  if (getPassword()) enter(getPassword());
})();
