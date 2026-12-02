/* Exam Create (exam*) menu — the form, and a preview of the exam it would build.
 * Loads before app.js; resolves the shared core helpers lazily through self.APP at call time.
 *
 * Every value is checked by menus/exam/exam-core.js validate() as it is typed, and the preview says
 * what would be created — on which servers, under which name, with which subjects, marks and
 * routine window. The form is remembered in chrome.storage.local (this browser only).
 *
 * Run (14.99.0: MCQ exams) hands the checked exam to exam-run.js. It WRITES to UMS, on
 * ums.osl.team / ums-N.osl.team only (exam-core.js canWrite). The dry run is on whenever the page
 * opens; with it off, Run turns red, a warning shows, and Run asks once more before anything is
 * sent. */
(function () {
  "use strict";
  var A = self.APP || (self.APP = {});
  function $(id) { return A.$(id); }
  function t(k) { return A.t(k); }
  const X = function () { return self.UMSEXAM; };
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  const lit = function (v) { return function () { return String(v); }; };

  const STORE_KEY = "examForm";
  let loaded = false, saveTimer = null, paintTimer = null, last = null;

  // ---------- the form ----------
  function readForm() {
    const v = {};
    X().FIELDS.forEach(function (f) { const el = $(f.id); v[f.id] = el ? el.value : ""; });
    return v;
  }
  function fillForm(v) {
    X().FIELDS.forEach(function (f) {
      const el = $(f.id); if (!el) return;
      const val = v && v[f.id] != null ? String(v[f.id]) : (f.def || "");
      if (el.getAttribute && el.getAttribute("data-cascade")) { keepOption(el, val); return; }
      if (el.tagName === "SELECT" && ![].some.call(el.options, function (o) { return o.value === val; })) el.value = f.def || el.options[0].value;
      else el.value = val;
    });
  }

  // ---------- the UMS address, and the lists it gives (like New Admission) ----------
  /* Organization / Program / Session / Course are the UMS's own lists for the first address in
     the box, fetched the way its Create Exam page fetches them. An option's value is its TEXT —
     what validate() and the page's own pick-by-text work with — and its UMS id rides along in
     data-id for the next list down. Until Fetch Data runs, the remembered choice stands alone in
     its dropdown, so the preview still reads. Reading only: nothing is sent but list requests. */
  const CASC = [
    { id: "exOrg" },
    { id: "exProgram", path: "/Administration/CommonAjax/LoadProgram", body: function (ids) { return { organizationIds: ids.exOrg, isAuthorized: "true" }; } },
    { id: "exSession", path: "/Administration/CommonAjax/LoadSession", body: function (ids) { return { programIds: ids.exProgram, isAuthorized: "true" }; } },
    { id: "exCourse", path: "/Administration/CommonAjax/LoadCourse", body: function (ids) { return { programIds: ids.exProgram, sessionIds: ids.exSession }; } }
  ];
  let fetched = false, connSeq = 0;
  function keepOption(sel, text) {
    if (!sel) return;
    if (![].some.call(sel.options || [], function (o) { return o.value === text; })) {
      sel.innerHTML = "";
      const o = document.createElement("option"); o.value = text; o.textContent = text || t("ex_pick_fetch"); sel.appendChild(o);
    }
    sel.value = text;
  }
  function setOptions(sel, list, want) {
    sel.innerHTML = "";
    const ph = document.createElement("option"); ph.value = ""; ph.textContent = t("ex_pick"); sel.appendChild(ph);
    list.forEach(function (it) { const o = document.createElement("option"); o.value = it.name; o.textContent = it.name; o.setAttribute("data-id", it.id); sel.appendChild(o); });
    const w = String(want || "").trim().toLowerCase();
    const hit = list.find(function (it) { return it.name.toLowerCase() === w; });
    sel.value = hit ? hit.name : "";
    return !!hit;
  }
  function idOf(sel) { const o = sel && sel.options[sel.selectedIndex]; return o ? (o.getAttribute("data-id") || "") : ""; }
  /* UMS wraps lists under varying keys (returnProgramList, returnSessionList, …): the first array. */
  function normList(raw) {
    let arr = Array.isArray(raw) ? raw : null;
    if (!arr && raw && typeof raw === "object") { const k = Object.keys(raw).find(function (x) { return Array.isArray(raw[x]); }); arr = k ? raw[k] : []; }
    const seen = {};
    return (arr || []).map(function (it) {
      return { id: String(it.Value != null ? it.Value : it.value != null ? it.value : it.Id != null ? it.Id : it.id != null ? it.id : ""), name: String(it.Text != null ? it.Text : it.text != null ? it.text : it.Name != null ? it.Name : it.name || "").trim() };
    }).filter(function (x) { if (!x.id || x.id === "0" || !x.name || seen[x.id]) return false; seen[x.id] = 1; return true; });
  }
  function firstBase() {
    const r = X().parseServers($("exServers") ? $("exServers").value : "");
    return r.ok ? r.list[0].base : "";
  }
  function setConn(state, why) {
    const el = $("exConn"); if (!el) return;
    el.className = "crmconn" + (state ? " " + state : "");
    el.textContent = state === "busy" ? t("checking") : state === "ok" ? t("crm_reach_ok") : state === "no" ? (why || t("crm_reach_no")) : t("conn_unchecked");
  }
  function loadNote(text) { const n = $("exLoadNote"); if (n) n.textContent = text || ""; }
  function loadBtn(on) {
    const b = $("exLoad"); if (!b) return;
    b.disabled = on; b.classList.toggle("loading", on);
    const s = b.querySelector("[data-i18n]"); if (s) s.textContent = t(on ? "ex_loading" : "ex_load");
  }
  /* The list requests carry the Create Exam page as Referer/Origin, as New Admission's do — a
     session rule scoped to this host, never touching a request a UMS page makes itself. */
  let refBase = "";
  async function refererRule(base) {
    try {
      if (base === refBase || !(chrome.declarativeNetRequest && chrome.declarativeNetRequest.updateSessionRules)) return;
      const host = base.replace(/^https:\/\//i, "").replace(/\/.*$/, ""), reg = host.split(".").slice(-2).join(".");
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [8802],
        addRules: [{ id: 8802, priority: 1,
          action: { type: "modifyHeaders", requestHeaders: [{ header: "referer", operation: "set", value: base + "/Exam/Exams/CreateExam" }, { header: "origin", operation: "set", value: base }] },
          condition: { requestDomains: [host], resourceTypes: ["xmlhttprequest"], excludedInitiatorDomains: [reg] } }]
      });
      refBase = base;
    } catch (e) {}
  }
  async function umsPost(base, path, data) {
    const body = new URLSearchParams(); Object.keys(data).forEach(function (k) { body.append(k, data[k] == null ? "" : data[k]); });
    const r = await fetch(base + path, { method: "POST", credentials: "include", cache: "no-store",
      headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8", "X-Requested-With": "XMLHttpRequest" }, body: body });
    if (X().isLogin(r.url)) throw new Error("login");
    const txt = await r.text();
    try { return JSON.parse(txt); } catch (e) { throw new Error(path + ": HTTP " + r.status); }
  }
  /* Fill the lists from level `from` down, each keeping the remembered choice when the UMS has it. */
  async function loadFrom(from, wants) {
    const base = firstBase();
    const ids = {};
    for (let i = 0; i < CASC.length; i++) {
      const c = CASC[i], sel = $(c.id);
      if (i < from) { ids[c.id] = idOf(sel); continue; }
      let list;
      if (i === 0) list = wants.__orgs;
      else {
        const up = CASC[i - 1].id;
        if (!ids[up]) { setOptions(sel, [], ""); ids[c.id] = ""; continue; }
        list = normList(await umsPost(base, c.path, c.body(ids)));
      }
      const had = setOptions(sel, list, wants[c.id]);
      ids[c.id] = idOf(sel);
      if (!had && wants[c.id]) loadNote(t("ex_load_missing").replace("{what}", t(c.id === "exOrg" ? "ex_org_l" : c.id === "exProgram" ? "ex_program_l" : c.id === "exSession" ? "ex_session_l" : "ex_course_l")).replace("{name}", wants[c.id]));
    }
  }
  async function fetchData() {
    const base = firstBase();
    if (!base) { loadNote(t("ex_need_base")); setConn("no", t("ex_need_base")); return; }
    const mine = ++connSeq;
    loadBtn(true); setConn("busy"); loadNote("");
    try {
      await refererRule(base);
      const r = await fetch(base + "/Exam/Exams/CreateExam", { credentials: "include", cache: "no-store" });
      if (X().isLogin(r.url)) throw new Error("login");
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      const orgSel = doc.querySelector("#OrganizationId");
      if (!orgSel) throw new Error(t("ex_no_create"));
      const orgs = [].filter.call(orgSel.options, function (o) { return o.value && o.value !== "0"; }).map(function (o) { return { id: o.value, name: o.textContent.trim() }; });
      const wants = { __orgs: orgs };
      CASC.forEach(function (c) { wants[c.id] = $(c.id).value; });
      await loadFrom(0, wants);
      if (mine !== connSeq) return;
      fetched = true;
      setConn("ok");
      if (!$("exLoadNote").textContent) loadNote(t("ex_loaded").replace("{base}", base));
      save(); paintSections(); render();
    } catch (e) {
      if (mine !== connSeq) return;
      const login = e && e.message === "login";
      setConn("no", login ? t("ex_login_no") : t("crm_reach_no"));
      loadNote(login ? t("ex_login_no_long").replace("{base}", base) : "⚠ " + ((e && e.message) || e));
    } finally { loadBtn(false); }
  }
  async function cascadeChanged(i) {
    if (!fetched) return;
    const wants = {}; CASC.forEach(function (c) { wants[c.id] = $(c.id).value; });
    try { loadNote(""); await loadFrom(i + 1, wants); } catch (e) { loadNote("⚠ " + ((e && e.message) || e)); }
    save(); render();
  }
  /* Hide what the chosen mode and subject types do not use. Each input sits in a wrapper carrying
     data-exsec; a whole fieldset carries it too. */
  /* Exam Mode offers only what the chosen Exam Type may have (exam-core modesFor): Live — MCQ,
     MCQ + Online Written, Online Written only; Practice — MCQ only; In-Branch — SAQ, MCQ + SAQ.
     A mode the new type does not allow gives way to the type's first. */
  function paintModes() {
    const ty = $("exType"), mo = $("exMode"); if (!ty || !mo) return;
    const ok = X().modesFor(ty.value);
    [].forEach.call(mo.options, function (o) { const allowed = ok.indexOf(o.value) >= 0; o.hidden = !allowed; o.disabled = !allowed; });
    if (ok.length && ok.indexOf(mo.value) < 0) mo.value = ok[0];
  }
  function paintSections() {
    paintModes();
    const v = readForm();
    [].forEach.call(document.querySelectorAll("#pgExam [data-exsec]"), function (el) {
      el.style.display = X().sectionOn(el.getAttribute("data-exsec"), v.exMode, v.exMcqType, v.exOwType) ? "" : "none";
    });
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { try { const o = {}; o[STORE_KEY] = readForm(); chrome.storage.local.set(o); } catch (e) {} }, 400);
  }

  // ---------- the preview ----------
  function row(label, value) { return "<tr><th>" + esc(label) + "</th><td>" + value + "</td></tr>"; }
  function planTable(plan, withMarks) {
    let h = '<table class="extbl"><thead><tr><th>' + esc(t("ex_p_subject")) + "</th><th>" + esc(t("ex_p_code")) +
      "</th><th>" + esc(t("ex_p_range")) + '</th><th class="num">' + esc(t("ex_p_count")) + "</th>";
    if (withMarks) h += '<th class="num">' + esc(t("ex_p_marks")) + '</th><th class="num">' + esc(t("ex_p_each")) + "</th>";
    h += "<th>" + esc(t("ex_p_comp")) + "</th></tr></thead><tbody>";
    plan.forEach(function (s) {
      h += "<tr><td>" + esc(s.name) + "</td><td>" + esc(s.code) + "</td><td>" + s.from + "–" + s.to + '</td><td class="num">' + s.count + "</td>";
      if (withMarks) h += '<td class="num">' + esc(s.marks) + '</td><td class="num">' + esc(s.perQuestion == null ? "—" : s.perQuestion) + "</td>";
      h += "<td>" + (s.compulsory ? "✓" : "") + "</td></tr>";
    });
    return h + "</tbody></table>";
  }

  function render() {
    const box = $("exPreview"), st = $("exState"); if (!box) return;
    const res = X().validate(X().rawFromForm(readForm()));
    last = res;
    if (!res.ok) {
      if (st) { st.className = "badge no"; st.textContent = t("ex_state_bad").replace("{n}", lit(res.errors.length)); }
      box.innerHTML = '<div class="exmsg no"><b>' + esc(t("ex_errors_h")) + "</b><ul>" +
        res.errors.map(function (e) { return "<li>" + esc(e) + "</li>"; }).join("") + "</ul></div>";
      return;
    }
    if (st) { st.className = "badge ok"; st.textContent = t("ex_state_ok"); }
    const p = res.p, now = Date.now(), win = X().routineWindow(now, p);
    let h = "";
    if (res.warnings.length) {
      h += '<div class="exmsg warn"><b>' + esc(t("ex_warn_h")) + "</b><ul>" +
        res.warnings.map(function (w) { return "<li>" + esc(w) + "</li>"; }).join("") + "</ul></div>";
    }
    h += '<table class="extbl exkv"><tbody>';
    h += row(t("ex_p_servers"), p.servers.map(function (s) { return "<code>" + esc(s.base) + "</code>"; }).join(" · "));
    h += row(t("ex_p_name"), "<code>" + esc(X().examPrefix(now, p)) + " …</code>");
    h += row(t("ex_p_kind"), esc(t("ex_type_" + p.type) + " · " + t("ex_mode_" + p.mode) + " · " + t("ex_ver_" + p.version)));
    h += row(t("ex_p_where"), esc([p.cascade.org, p.cascade.session, p.cascade.program, p.cascade.course].join(" › ")));
    if (p.mcq) {
      const m = p.mcq;
      h += row(t("ex_p_mcq"), esc(t("ex_p_mcq_v")
        .replace("{q}", lit(m.totalQuestions)).replace("{mpq}", lit(m.marksPerQuestion))
        .replace("{full}", lit(m.fullMarks)).replace("{neg}", lit(m.negativeMarkPct))
        .replace("{min}", lit(p.durationMinutes))) +
        (m.multi ? "" : " · " + esc(m.subject) + " (" + esc(m.code) + ") · " + esc(t("ex_p_seq")) + " " + esc(m.sequence)) +
        (m.multi ? " · " + esc(t("ex_p_max")) + " " + m.maxSubjects : ""));
    }
    if (p.ow) {
      const o = p.ow;
      h += row(t("ex_p_ow"), esc(t("ex_p_ow_v")
        .replace("{q}", lit(o.totalQuestions)).replace("{full}", lit(o.fullMarks))
        .replace("{min}", lit(o.durationMinutes)).replace("{up}", lit(o.uploadMinutes))
        .replace("{type}", lit(t(o.uploadType === "20" ? "ex_up_split" : "ex_up_qwise")))) +
        (o.multi ? " · " + esc(t("ex_p_max")) + " " + o.maxSubjects : " · " + esc(o.subject) + " (" + esc(o.code) + ") · " + esc(t("ex_p_each")) + " " + esc(o.perQuestion)));
    }
    if (p.saq) {
      const s = p.saq;
      h += row(t("ex_p_saq"), esc(t("ex_p_saq_v").replace("{q}", lit(s.totalQuestions)).replace("{full}", lit(s.fullMarks)).replace("{each}", lit(s.perQuestion)).replace("{min}", lit(p.durationMinutes))) +
        " · " + esc(s.subject) + " (" + esc(s.code) + ")");
    }
    h += row(t("ex_p_routine"), esc(t("ex_p_routine_v").replace("{start}", lit(win.start)).replace("{end}", lit(win.end))
      .replace("{len}", lit(p.routine.durationMinutes)).replace("{need}", lit(X().minutesNeeded(p)))));
    h += "</tbody></table>";
    if (p.mcq && p.mcq.multi) h += '<div class="exsub">' + esc(t("ex_p_mcq_plan")) + "</div>" + planTable(p.mcq.plan, false);
    if (p.ow && p.ow.multi) h += '<div class="exsub">' + esc(t("ex_p_ow_plan")) + "</div>" + planTable(p.ow.plan, true);
    h += '<p class="hint" style="margin:10px 0 0">' + esc(t("ex_p_note")) + "</p>";
    box.innerHTML = h;
  }
  function soon() { clearTimeout(paintTimer); paintTimer = setTimeout(render, 150); }

  function onInput() { paintSections(); save(); soon(); }

  function reset() {
    fillForm(null); paintSections(); save(); render();
  }

  // ---------- the run (14.99.0: MCQ) ----------
  let showMode = true, rows = [];
  function dry() { const c = $("exDry"); return !c || c.checked; }
  function paintRun() {
    const d = dry(), running = !!(A.examRun && A.examRun.isRunning());
    const run = $("exRun"), sw = $("exDrySw"), live = $("exLive");
    if (sw) sw.classList.toggle("on", d);
    if (run) {
      run.textContent = t(d ? "ex_run_dry" : "ex_run_live");
      run.classList.toggle("ok", d); run.classList.toggle("exdanger", !d);
      run.disabled = running;
    }
    if (live) live.style.display = d ? "none" : "";
    if ($("exStop")) $("exStop").disabled = !running;
    if ($("exShow")) $("exShow").classList.toggle("on", showMode);
    if ($("exHeadless")) $("exHeadless").classList.toggle("on", !showMode);
  }
  function status(text) { const s = $("exStatus"); if (s) s.textContent = text || ""; }
  function logLine(kind, text) {
    const box = $("exLog"); if (!box) return;
    const div = document.createElement("div");
    div.className = kind || "";
    const now = new Date();
    div.textContent = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0") + ":" + String(now.getSeconds()).padStart(2, "0") + "  " + text;
    box.appendChild(div); box.scrollTop = box.scrollHeight;
  }
  function paintResults() {
    const box = $("exResult"); if (!box) return;
    if (!rows.length) { box.innerHTML = ""; return; }
    const cls = { done: "ok", dry: "info", fail: "no", unsure: "warn", stop: "mut" };
    let h = '<table class="extbl"><thead><tr><th>' + esc(t("ex_r_server")) + "</th><th>" + esc(t("ex_r_status")) + "</th><th>" + esc(t("ex_r_detail")) + "</th></tr></thead><tbody>";
    rows.forEach(function (r) {
      h += "<tr><td><code>" + esc(r.base) + "</code></td><td class=\"" + (cls[r.status] || "") + "\"><b>" + esc(t("ex_r_" + r.status)) + "</b></td><td>" + esc(r.why) + "</td></tr>";
    });
    box.innerHTML = h + "</tbody></table>";
  }
  async function runClick() {
    if (A.examRun.isRunning()) return;
    const res = X().validate(X().rawFromForm(readForm()));
    render();
    if (!res.ok) { status(t("ex_run_fix")); return; }
    /* Each section's question file: the user's own, or the generator — whose (plain http) host
       permission is optional and asked for here, inside the click, before anything is awaited.
       An SAQ exam's written PDFs are always the user's (exam-run writtenPdfs checks them). */
    const pick = function (id) { const el = $(id); return el && el.files && el.files[0] ? el.files[0] : null; };
    const f = res.p.flags;
    const files = { mcq: f.isMcq ? pick("exMcqFile") : null, ow: f.isWritten ? pick("exOwFile") : null, saq: f.isSaq ? pick("exSaqFile") : null };
    const pdfs = f.isSaq ? { bn: pick("exPdfBn"), bnSolve: pick("exPdfBnSolve"), en: pick("exPdfEn"), enSolve: pick("exPdfEnSolve") } : null;
    const needGen = (f.isMcq && !files.mcq) || (f.isWritten && !files.ow) || (f.isSaq && !files.saq);
    let perm = Promise.resolve(true);
    if (needGen) { try { perm = chrome.permissions.request({ origins: ["http://question.tryasp.net/*"] }); } catch (e) { perm = Promise.resolve(false); } }
    const d = dry();
    if (!d) {
      const list = res.p.servers.map(function (s) { return s.base; }).join(", ");
      if (!confirm(t("ex_confirm").replace("{servers}", lit(list)))) { status(t("ex_run_cancelled")); return; }
    }
    let granted = false;
    try { granted = await perm; } catch (e) { granted = false; }
    if (!granted) { status(t("ex_perm_no")); return; }
    rows = []; paintResults();
    const box = $("exLog"); if (box) box.innerHTML = "";
    status(t(d ? "ex_running_dry" : "ex_running_live"));
    const started = A.examRun.start({
      p: res.p, dry: d, show: showMode, files: files, pdfs: pdfs, log: logLine,
      result: function (r) { rows.push(r); paintResults(); }
    });
    paintRun();
    await started;
    paintRun();
    const n = function (s) { return rows.filter(function (r) { return r.status === s; }).length; };
    status(t("ex_run_end").replace("{done}", lit(n("done"))).replace("{dry}", lit(n("dry"))).replace("{fail}", lit(n("fail") + n("unsure"))));
  }

  // ---------- wiring ----------
  function wire() {
    if ($("exDry")) $("exDry").addEventListener("change", paintRun);
    if ($("exShow")) $("exShow").addEventListener("click", function () { showMode = true; paintRun(); try { chrome.storage.local.set({ examShow: true }); } catch (e) {} });
    if ($("exHeadless")) $("exHeadless").addEventListener("click", function () { showMode = false; paintRun(); try { chrome.storage.local.set({ examShow: false }); } catch (e) {} });
    if ($("exRun")) $("exRun").addEventListener("click", runClick);
    if ($("exStop")) $("exStop").addEventListener("click", function () { if (A.examRun) A.examRun.stop(); status(t("ex_stopping")); });
    if ($("exLoad")) $("exLoad").addEventListener("click", fetchData);
    /* the address is remembered on its own, like New Admission's admBase; a new address means
       the lists no longer belong to it until fetched again */
    if ($("exServers")) $("exServers").addEventListener("input", function () {
      try { chrome.storage.local.set({ examBase: this.value }); } catch (e) {}
      fetched = false; setConn(null); loadNote("");
    });
    CASC.forEach(function (c, i) { const el = $(c.id); if (el) el.addEventListener("change", function () { cascadeChanged(i); }); });
    X().FIELDS.forEach(function (f) {
      const el = $(f.id); if (!el) return;
      el.addEventListener("input", onInput);
      el.addEventListener("change", onInput);
    });
    if ($("exCheck")) $("exCheck").addEventListener("click", function () { paintSections(); render(); });
    if ($("exReset")) $("exReset").addEventListener("click", reset);
  }

  function onShow() {
    if (loaded) { render(); return; }
    loaded = true;
    wire();
    /* The dry run is ON every time the page opens — never remembered as off. */
    if ($("exDry")) $("exDry").checked = true;
    const done = function (v, show, base) {
      fillForm(v);
      /* the last address typed wins; else the form's; else ums-4, as New Admission starts */
      if ($("exServers")) $("exServers").value = base || (v && v.exServers) || "https://ums-4.osl.team";
      if (show === false) showMode = false;
      setConn(null); paintSections(); paintRun(); render();
    };
    try { chrome.storage.local.get([STORE_KEY, "examShow", "examBase"], function (o) { done(o && o[STORE_KEY], o && o.examShow, o && o.examBase); }); }
    catch (e) { done(null); }
  }
  /* The preview and the results are written by JS, so a language switch repaints them here. */
  function relang() { if (loaded) { render(); paintRun(); paintResults(); } }

  A.exam = { onShow: onShow, relang: relang, lastCheck: function () { return last; } };
})();
