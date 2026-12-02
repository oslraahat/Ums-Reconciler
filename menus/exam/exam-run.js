/* Exam Create — the run. Lives in the app page (app.html) and moves one UMS tab; the steps
 * themselves run inside UMS (exam-page.js, with the rules from exam-core.js).
 *
 * Per server, in order:
 *   1. open /Exam/Exams/CreateExam and fill it (exam-page fill) — nothing sent;
 *   2. dry run: stop here, the filled form stays on screen to be read;
 *   3. otherwise press Submit ONCE (exam-page submit) — the exam is written;
 *   4. open /Exam/Exams/ExamListForEdit and find the exam by this run's name (exam-page find);
 *   5. import the questions: MCQ and/or Online Written (importQuestions), SAQ (importSaq) and the
 *      SAQ's written PDFs (importPdf);
 *   6. generate the question set (qset), 7. give the online permission (permit),
 *   8. Online Written / SAQ: the examiner permission (examiner), stamped in Dhaka time;
 *   9. create and publish the routine (routine), its window counted from that step, Dhaka time.
 * Before any server: each section's question file is fetched (or the user's own is read) and held
 * to the exam, so no exam is created for questions that do not fit it — in a dry run too.
 *
 * Only ums.osl.team / ums-N.osl.team (exam-core canWrite), checked before the tab is moved and
 * again inside the page before every write. Runs from the app page rather than background.js: the
 * tab APIs are the same, and the run belongs to the page that started it.
 * MCQ, Online Written (14.103.0) and SAQ (14.104.0). Several servers run at once, one tab each
 * (14.105.0); if the tabs cannot be opened, one after another in single tabs. */
(function () {
  "use strict";
  var A = self.APP || (self.APP = {});
  const X = function () { return self.UMSEXAM; };
  const FILES = ["menus/exam/exam-core.js", "menus/exam/exam-page.js"];
  const CREATE = "/Exam/Exams/CreateExam", LIST = "/Exam/Exams/ExamListForEdit", IMPORT = "/Exam/ExamMcqWordOnlineQuestion/ImportQuestion",
    QSET = "/Exam/ExamWordMcqQuestionSet/WordSetGenerate", PERMIT = "/Exam/ExamMcqQuestionSetPrintPermission/OnlinePermission",
    ROUTINE = "/Administration/ExamRoutine/Create", IMPORT_OW = "/Exam/OnlineWrittenQuestion/ImportQuestion",
    EXAMINER = "/Exam/ExamPermission/Index", IMPORT_SAQ = "/Exam/WordImportSaqQuestion/Index",
    IMPORT_PDF = "/Exam/ExamWrittenQuestion/ImportWrittenQuestion";
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  let state = null;   // { stop } while running
  let headless = [];  // off-screen windows this run opened, closed when it ends

  function getTab(id) { return new Promise(function (res) { try { chrome.tabs.get(id, function (t) { res(chrome.runtime.lastError ? null : t); }); } catch (e) { res(null); } }); }
  /* A fresh tab for one server. Browser: a tab in the user's window (left open at the end, so a dry
     run's filled form can be read). Headless: its own off-screen — not minimized — window, so the
     page's timers are not throttled; closed when the run ends. */
  async function openTab(show) {
    if (show === false) {
      let win;
      try { win = await chrome.windows.create({ url: "about:blank", focused: false, left: 30000, top: 30000, width: 1100, height: 800 }); }
      catch (e) { win = await chrome.windows.create({ url: "about:blank", focused: false, state: "minimized" }); }
      headless.push(win.id);
      return { tabId: win && win.tabs && win.tabs[0] && win.tabs[0].id, winId: win.id };
    }
    const tb = await chrome.tabs.create({ url: "about:blank", active: true });
    return { tabId: tb.id, winId: null };
  }
  async function closeHeadless() {
    const ids = headless; headless = [];
    for (let i = 0; i < ids.length; i++) { try { await chrome.windows.remove(ids[i]); } catch (e) {} }
  }
  /* Navigate and wait for THIS navigation's "complete" (a "loading" must be seen first), as
     background.js ccLoadBy does. → "complete" | "timeout" | "gone" */
  function load(tabId, url, ms) {
    return new Promise(function (resolve) {
      let started = false, over = false;
      const h = function (id, info) {
        if (id !== tabId) return;
        if (info.status === "loading") started = true;
        else if (info.status === "complete" && started) fin("complete");
      };
      const fin = function (v) { if (over) return; over = true; clearTimeout(timer); chrome.tabs.onUpdated.removeListener(h); resolve(v); };
      chrome.tabs.onUpdated.addListener(h);
      const timer = setTimeout(function () { fin("timeout"); }, ms);
      chrome.tabs.update(tabId, { url: url }, function () { if (chrome.runtime.lastError) fin("gone"); });
    });
  }
  async function go(tabId, base, path) {
    const how = await load(tabId, base + path, 45000);
    const info = how === "gone" ? null : await getTab(tabId);
    if (!info) return { ok: false, code: "tab", why: "UMS ট্যাব বন্ধ হয়ে গেছে" };
    if (X().isLogin(info.url)) return { ok: false, code: "login", why: "🔒 " + base + "-এ login নেই — browser-এ login করে আবার চালাও" };
    if (how === "timeout") return { ok: false, code: "timeout", why: "UMS পাতা ৪৫ সেকেন্ডে খোলেনি" };
    if ((info.url || "").toLowerCase().indexOf((base + path).toLowerCase()) !== 0) return { ok: false, code: "page", why: "UMS অন্য পাতায় নিয়ে গেছে: " + info.url };
    await sleep(400);
    return { ok: true };
  }
  /* One step inside the page. A step whose page goes away under it (the form posted and the page
     navigated, the tab closed) cannot say what happened: that is "unsure" (sent: null), never a
     thrown error that ends the whole run, and never a success. */
  async function step(tabId, name, msg, ms) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tabId }, files: FILES, world: "MAIN" });
      const run = chrome.scripting.executeScript({ target: { tabId: tabId }, world: "MAIN",
        func: function (s, m) { return self.UMSEXAMPAGE[s](m); }, args: [name, msg || {}] });
      const res = await Promise.race([run, sleep(ms).then(function () { return null; })]);
      return (res && res[0] && res[0].result) || { ok: false, sent: null, why: "পাতা " + Math.round(ms / 1000) + " সেকেন্ডে কোনো উত্তর দেয়নি" };
    } catch (e) {
      return { ok: false, sent: null, why: "পাতা মাঝপথে বদলে গেছে বা বন্ধ হয়েছে (" + ((e && e.message) || e) + ") — UMS-এ দেখো হয়েছে কিনা" };
    }
  }

  /* ───────── the question files ─────────
     From the user's own .docx, or from the question generator (http://question.tryasp.net — plain
     http, an optional host permission asked for when Run is pressed). Either way each file is held
     to the exam before anything is created; an Online Written file is first fitted (exam-docx fitOw:
     the subjects' questions kept, serials and exact marks written); a Bangla-only exam has its
     English column emptied and is checked again. One file per section serves every server. */
  const GEN = "http://question.tryasp.net";
  const MAX_BYTES = 20 * 1024 * 1024;
  const KINDS = {
    mcq: { label: "MCQ", api: "/api/QuestionGenerator/generate-mcq", req: function (D, p) { return D.mcqRequest(p); }, check: function (D, b, p) { return D.checkMcq(b, p); } },
    ow: { label: "Online Written", api: "/api/QuestionGenerator/generate-saq", req: function (D, p) { return D.writtenRequest(p, "ow"); }, check: function (D, b, p) { return D.checkWritten(b, p, "ow"); } },
    saq: { label: "SAQ", api: "/api/QuestionGenerator/generate-saq", req: function (D, p) { return D.writtenRequest(p, "saq"); }, check: function (D, b, p) { return D.checkWritten(b, p, "saq"); } }
  };
  /* The written-question PDFs an SAQ exam prints from (it is set to print from the uploaded PDF).
     EXAM V5 made them with a Python script that is not available here, so they are the user's:
     the question PDF for every version the exam has is required, the solve PDFs are optional.
     Each must be a PDF by its header. */
  const PDF_BOXES = [
    { key: "bn", sel: "#BanglaDocx", label: "Bangla question PDF", need: function (p) { return p.version !== "english"; } },
    { key: "bnSolve", sel: "#BanglaSolveDocx", label: "Bangla solve PDF", need: function () { return false; } },
    { key: "en", sel: "#EnglishDocx", label: "English question PDF", need: function (p) { return p.version !== "bangla"; } },
    { key: "enSolve", sel: "#EnglishSolveDocx", label: "English solve PDF", need: function () { return false; } }
  ];
  async function writtenPdfs(p, given, log) {
    const D = self.UMSEXAMDOCX, out = [];
    for (let i = 0; i < PDF_BOXES.length; i++) {
      const b = PDF_BOXES[i], f = given && given[b.key];
      if (!f) { if (b.need(p)) return { ok: false, why: "SAQ-এর জন্য " + b.label + " লাগবে — SAQ অংশে file দাও" }; continue; }
      if (f.size > MAX_BYTES) return { ok: false, why: b.label + " 20 MB-এর বেশি" };
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (!D.isPdf(bytes)) return { ok: false, why: b.label + " PDF না: " + f.name };
      out.push({ sel: b.sel, name: f.name, b64: D.toBase64(bytes) });
      log("info", b.label + ": " + f.name);
    }
    return { ok: true, list: out };
  }
  async function questionFile(kind, p, file, log) {
    const D = self.UMSEXAMDOCX, K = KINDS[kind];
    let bytes, fileName;
    if (file) {
      if (!/\.docx$/i.test(file.name)) return { ok: false, why: K.label + ": শুধু .docx file চলবে: " + file.name };
      if (file.size > MAX_BYTES) return { ok: false, why: K.label + ": file 20 MB-এর বেশি" };
      bytes = new Uint8Array(await file.arrayBuffer()); fileName = file.name;
      log("info", K.label + " question file: " + file.name + " (নিজের)");
    } else {
      log("info", "Question generator থেকে " + K.label + " file আনছি…");
      let j;
      try {
        const r = await fetch(GEN + K.api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(K.req(D, p)), credentials: "omit" });
        j = await r.json();
      } catch (e) { return { ok: false, why: "Question generator-এ পৌঁছানো গেল না: " + (e && e.message || e) }; }
      if (!j || j.success !== true) return { ok: false, why: "Question generator (" + K.label + "): " + ((j && j.message) || "উত্তর বোঝা গেল না") };
      fileName = String(j.fileName || (j.files && j.files[0]) || "");
      if (!/^[\w.-]+\.docx$/.test(fileName)) return { ok: false, why: "Question generator অচেনা file নাম দিয়েছে: " + fileName.slice(0, 80) };
      const dl = await fetch(GEN + "/api/QuestionGenerator/download/" + encodeURIComponent(fileName), { credentials: "omit" });
      if (!dl.ok) return { ok: false, why: K.label + " file নামানো গেল না: HTTP " + dl.status };
      bytes = new Uint8Array(await dl.arrayBuffer());
      if (bytes.length > MAX_BYTES) return { ok: false, why: K.label + " file 20 MB-এর বেশি" };
      log("info", K.label + " question file: " + fileName + " (" + Math.round(bytes.length / 1024) + " KB)");
    }
    if (kind === "ow" || kind === "saq") {
      try { bytes = await D.fitWritten(bytes, p, kind); } catch (e) { return { ok: false, why: K.label + " file exam-এর মাপে আনা গেল না: " + e.message }; }
    }
    let c = await K.check(D, bytes, p);
    if (!c.ok) return { ok: false, why: K.label + " file exam-এর সাথে মেলে না: " + c.why };
    if (p.version === "bangla") {
      try { bytes = await D.stripEnglish(bytes, kind); } catch (e) { return { ok: false, why: K.label + ": English মোছা গেল না: " + e.message }; }
      c = await K.check(D, bytes, p);
      if (!c.ok) return { ok: false, why: K.label + ": English মোছার পরে file ভেঙেছে: " + c.why };
      log("mut", "  শুধু Bangla: " + K.label + "-এর English column মুছে দেওয়া হয়েছে");
    }
    log("ok", K.label + " question file ঠিক আছে: " + c.count + "টা প্রশ্ন");
    return { ok: true, b64: D.toBase64(bytes), fileName: fileName };
  }

  /* opts: { p (validate().p), dry, show, files { mcq, ow, saq } (File|null each), pdfs { bn, bnSolve, en, enSolve } (File|null),
     log(kind, text), result(row) } → resolves when done */
  async function start(opts) {
    if (state) return;
    state = { stop: false };
    const p = opts.p, log = opts.log, name = X().examPrefix(Date.now(), p);
    log("info", (opts.dry ? "🔍 মহড়া" : "▶ আসল run") + " · নাম: " + name);
    try {
      /* The questions first: no exam is created for a file that is not right. */
      const files = opts.files || {}, qf = {};
      const kinds = (p.flags.isMcq ? ["mcq"] : []).concat(p.flags.isWritten ? ["ow"] : [], p.flags.isSaq ? ["saq"] : []);
      for (let i = 0; i < kinds.length; i++) {
        const r = await questionFile(kinds[i], p, files[kinds[i]] || null, log);
        if (!r.ok) {
          log("no", r.why);
          p.servers.forEach(function (sv) { opts.result({ server: sv.server, base: sv.base, name: name, status: "fail", why: r.why }); });
          return;
        }
        qf[kinds[i]] = r;
      }
      let pdfs = null;
      if (p.flags.isSaq) {
        const pr = await writtenPdfs(p, opts.pdfs || {}, log);
        if (!pr.ok) {
          log("no", pr.why);
          p.servers.forEach(function (sv) { opts.result({ server: sv.server, base: sv.base, name: name, status: "fail", why: pr.why }); });
          return;
        }
        pdfs = pr.list;
      }
      /* One server, start to finish, in its own tab. Everything it reports carries its address,
         because with several servers the log lines interleave. */
      const runServer = async function (sv, tabId) {
        const base = sv.base;
        const row = { server: sv.server, base: base, name: name, status: "fail", why: "" };
        try {
          if (state.stop) { row.status = "stop"; row.why = "থামানো হয়েছে"; return row; }
          if (!X().canWrite(base)) { row.why = "এই সার্ভারে লেখা চলে না: " + base; return row; }
          log("info", base + " · Create Exam খুলছি");
          let g = await go(tabId, base, CREATE);
          if (!g.ok) { row.why = g.why; if (g.code === "login") log("no", g.why); return row; }

          const f = await step(tabId, "fill", { p: p, name: name }, 90000);
          (f.log || []).forEach(function (l) { log("mut", base + " ·   " + l); });
          (f.warnings || []).forEach(function (w) { log("warn", base + " ·   পাতার আপত্তি: " + w); });
          if (!f.ok) { row.why = f.why; log("no", base + " · " + f.why); return row; }

          if (opts.dry) {
            row.status = "dry"; row.why = "Form পূরণ হয়েছে, Submit চাপা হয়নি";
            log("ok", base + " · মহড়া ঠিক — form পূরণ হয়েছে, Submit চাপা হয়নি");
            return row;
          }
          if (state.stop) { row.status = "stop"; row.why = "Submit-এর আগে থামানো হয়েছে"; return row; }

          log("info", base + " · Submit");
          row.submitted = true;   // from here on, an unforeseen error means "unsure", never "failed"
          const s = await step(tabId, "submit", {}, 40000);
          if (!s.ok) {
            row.status = s.sent === null ? "unsure" : "fail"; row.why = s.why;
            log(row.status === "unsure" ? "warn" : "no", base + " · " + s.why);
            return row;
          }
          log("ok", base + " · UMS: exam তৈরি হয়েছে" + (s.message ? " (" + s.message + ")" : ""));

          g = await go(tabId, base, LIST);
          if (!g.ok) { row.status = "unsure"; row.why = "তৈরি হয়েছে, কিন্তু exam list খোলা গেল না: " + g.why; return row; }
          const fd = await step(tabId, "find", { p: p, name: name }, 60000);
          if (!fd.ok) { row.status = "unsure"; row.why = "তৈরি হয়েছে, কিন্তু list-এ খুঁজে পাওয়া গেল না: " + fd.why; log("warn", base + " · " + row.why); return row; }
          row.exam = fd.exam;
          const made = "Exam Id " + fd.exam.examId + " · Code " + fd.exam.examCode;
          log("ok", base + " · " + made);

          let done = made;

          /* After the exam: its questions (MCQ, Online Written, SAQ and its PDFs), the question set,
             the online permission, the examiner permission (Online Written / SAQ), then the routine.
             A step that fails ends this server's run there — the next one would only fail on top. */
          const after = [].concat(
            p.flags.isMcq ? [{ path: IMPORT, step: "importQuestions", kind: "mcq", label: "MCQ question import", ms: 400000 }] : [],
            p.flags.isWritten ? [{ path: IMPORT_OW, step: "importQuestions", kind: "ow", label: "Online Written question import", ms: 400000 }] : [],
            p.flags.isSaq ? [{ path: IMPORT_SAQ, step: "importSaq", kind: "saq", label: "SAQ question import", ms: 400000 },
                             { path: IMPORT_PDF, step: "importPdf", label: "Written PDF import", ms: 400000 }] : [],
            [{ path: QSET, step: "qset", label: "Question Set", ms: 400000 },
             { path: PERMIT, step: "permit", label: "Online Permission", ms: 90000 }],
            p.flags.isWritten || p.flags.isSaq ? [{ path: EXAMINER, step: "examiner", label: "Examiner Permission", ms: 90000 }] : [],
            [{ path: ROUTINE, step: "routine", label: "Routine publish", ms: 120000 }]
          );
          let stopped = false;
          for (let k = 0; k < after.length; k++) {
            const a = after[k];
            if (state.stop) { row.status = "stop"; row.why = done + " · " + a.label + "-এর আগে থামানো হয়েছে"; stopped = true; break; }
            log("info", base + " · " + a.label);
            g = await go(tabId, base, a.path);
            if (!g.ok) { row.why = done + " · কিন্তু " + a.label + " পাতা খোলা গেল না: " + g.why; stopped = true; break; }
            const msg = { p: p, exam: fd.exam, timeout: 180000 };
            if (a.kind) { msg.kind = a.kind; msg.b64 = qf[a.kind].b64; msg.fileName = qf[a.kind].fileName; }
            if (a.step === "examiner") msg.stamp = X().fmtStamp(Date.now());
            if (a.step === "importPdf") msg.pdfs = pdfs;
            /* The routine opens `startOffsetMinutes` from NOW — this step — in Dhaka time, so the
               minutes the earlier steps took are never eaten out of the window. */
            if (a.step === "routine") { msg.window = X().routineWindow(Date.now(), p); log("mut", base + " ·   " + msg.window.start + " → " + msg.window.end + " (Dhaka time)"); }
            const r = await step(tabId, a.step, msg, a.ms);
            /* who the routine reaches — read off its table row before publishing (14.110.0) */
            if (r.who) log(r.ok ? "mut" : "warn", base + " ·   routine পাবে: " + r.who.branches + " · " + r.who.campuses + " · " + r.who.who + " · " + (isNaN(r.who.students) ? "?" : r.who.students) + " জন ছাত্র");
            if (r.ok && a.step === "routine") row.routine = { start: r.start, end: r.end, students: r.who ? r.who.students : null };
            if (!r.ok) {
              row.status = r.sent === null ? "unsure" : "fail";
              row.why = done + " · কিন্তু " + (row.status === "unsure" ? r.why : a.label + " হয়নি: " + r.why);
              stopped = true; break;
            }
            done += " · " + a.label;
            log("ok", base + " · " + a.label + " হয়েছে" + (r.message ? " (" + r.message + ")" : ""));
          }
          if (stopped) { log(row.status === "unsure" ? "warn" : "no", base + " · " + row.why); return row; }
          row.status = "done"; row.why = done + " — সব হয়েছে" + (row.routine ? " · routine " + row.routine.start + " → " + row.routine.end + (row.routine.students ? " · " + row.routine.students + " জন ছাত্র" : "") : "");
          return row;
        } catch (e) {
          /* Something this run did not foresee. Whether the server got anything is not known. */
          row.status = row.submitted ? "unsure" : "fail";
          row.why = (row.why ? row.why + " · " : "") + "অপ্রত্যাশিত সমস্যা: " + ((e && e.message) || e) + " — UMS-এ দেখো";
          log("warn", base + " · " + row.why);
          return row;
        }
      };

      /* Several servers run at once, each in its own tab (Headless: its own off-screen window, so
         no server's page sits in a throttled background tab of another's window). If the tabs
         cannot all be opened, the run falls back to one tab, one server after another — as EXAM
         V5 did. One server's trouble never stops another's run. */
      const list = p.servers;
      let tabs = null;
      if (list.length > 1) {
        try {
          tabs = [];
          for (let i = 0; i < list.length; i++) tabs.push(await openTab(opts.show));
          log("info", "একসাথে " + list.length + "টা server, প্রতিটা আলাদা " + (opts.show === false ? "window" : "tab") + "-এ");
        } catch (e) {
          log("warn", "আলাদা tab খোলা গেল না (" + ((e && e.message) || e) + ") — একটার পর একটা চালাচ্ছি");
          tabs = null;
        }
      }
      if (tabs) {
        await Promise.all(list.map(function (sv, i) {
          return runServer(sv, tabs[i].tabId).then(function (row) { opts.result(row); });
        }));
      } else {
        for (let i = 0; i < list.length; i++) {
          const t = await openTab(opts.show);
          opts.result(await runServer(list[i], t.tabId));
        }
      }
    } catch (e) {
      log("no", "Run থেমে গেছে: " + (e && e.message || e));
    } finally {
      state = null;
      await closeHeadless();
    }
  }
  function stop() { if (state) state.stop = true; }

  A.examRun = { start: start, stop: stop, isRunning: function () { return !!state; } };
})();
