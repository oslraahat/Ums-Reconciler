/* Exam Create — the run. Lives in the app page (app.html) and moves one UMS tab; the steps
 * themselves run inside UMS (exam-page.js, with the rules from exam-core.js).
 *
 * Per server, in order:
 *   1. open /Exam/Exams/CreateExam and fill it (exam-page fill) — nothing sent;
 *   2. dry run: stop here, the filled form stays on screen to be read;
 *   3. otherwise press Submit ONCE (exam-page submit) — the only write;
 *   4. open /Exam/Exams/ExamListForEdit and find the exam by this run's name (exam-page find).
 *
 * Only ums.osl.team / ums-N.osl.team (exam-core canWrite), checked before the tab is moved and
 * again inside the page before Submit. Runs from the app page rather than background.js: the tab
 * APIs are the same, and the run belongs to the page that started it.
 * 14.99.0: MCQ exams only; servers one after another. */
(function () {
  "use strict";
  var A = self.APP || (self.APP = {});
  const X = function () { return self.UMSEXAM; };
  const FILES = ["menus/exam/exam-core.js", "menus/exam/exam-page.js"];
  const CREATE = "/Exam/Exams/CreateExam", LIST = "/Exam/Exams/ExamListForEdit";
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  let tab = { tabId: null, winId: null };
  let state = null;   // { stop } while running

  function getTab(id) { return new Promise(function (res) { try { chrome.tabs.get(id, function (t) { res(chrome.runtime.lastError ? null : t); }); } catch (e) { res(null); } }); }
  async function ensureTab(show) {
    if (tab.tabId != null && await getTab(tab.tabId)) return tab.tabId;
    if (show === false) {
      let win;
      try { win = await chrome.windows.create({ url: "about:blank", focused: false, left: 30000, top: 30000, width: 1100, height: 800 }); }
      catch (e) { win = await chrome.windows.create({ url: "about:blank", focused: false, state: "minimized" }); }
      tab = { tabId: win && win.tabs && win.tabs[0] && win.tabs[0].id, winId: win.id };
    } else {
      const tb = await chrome.tabs.create({ url: "about:blank", active: true });
      tab = { tabId: tb.id, winId: null };
    }
    return tab.tabId;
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
  async function step(tabId, name, msg, ms) {
    await chrome.scripting.executeScript({ target: { tabId: tabId }, files: FILES, world: "MAIN" });
    const run = chrome.scripting.executeScript({ target: { tabId: tabId }, world: "MAIN",
      func: function (s, m) { return self.UMSEXAMPAGE[s](m); }, args: [name, msg || {}] });
    const res = await Promise.race([run, sleep(ms).then(function () { return null; })]);
    return (res && res[0] && res[0].result) || { ok: false, why: "পাতা " + Math.round(ms / 1000) + " সেকেন্ডে কোনো উত্তর দেয়নি" };
  }

  /* opts: { p (validate().p), dry, show, log(kind, text), result(row) } → resolves when done */
  async function start(opts) {
    if (state) return;
    state = { stop: false };
    const p = opts.p, log = opts.log, name = X().examPrefix(Date.now(), p);
    log("info", (opts.dry ? "🔍 মহড়া" : "▶ আসল run") + " · নাম: " + name);
    try {
      for (let i = 0; i < p.servers.length; i++) {
        const sv = p.servers[i], base = sv.base;
        const row = { server: sv.server, base: base, name: name, status: "fail", why: "" };
        if (state.stop) { row.status = "stop"; row.why = "থামানো হয়েছে"; opts.result(row); continue; }
        if (!X().canWrite(base)) { row.why = "এই সার্ভারে লেখা চলে না: " + base; opts.result(row); continue; }
        log("info", base + " · Create Exam খুলছি");
        const tabId = await ensureTab(opts.show);
        let g = await go(tabId, base, CREATE);
        if (!g.ok) { row.why = g.why; opts.result(row); if (g.code === "login") log("no", g.why); continue; }

        const f = await step(tabId, "fill", { p: p, name: name }, 90000);
        (f.log || []).forEach(function (l) { log("mut", "  " + l); });
        (f.warnings || []).forEach(function (w) { log("warn", "  পাতার আপত্তি: " + w); });
        if (!f.ok) { row.why = f.why; log("no", base + " · " + f.why); opts.result(row); continue; }

        if (opts.dry) {
          row.status = "dry"; row.why = "Form পূরণ হয়েছে, Submit চাপা হয়নি";
          log("ok", base + " · মহড়া ঠিক — form পূরণ হয়েছে, Submit চাপা হয়নি");
          opts.result(row); continue;
        }
        if (state.stop) { row.status = "stop"; row.why = "Submit-এর আগে থামানো হয়েছে"; opts.result(row); continue; }

        log("info", base + " · Submit");
        const s = await step(tabId, "submit", {}, 40000);
        if (!s.ok) {
          row.status = s.sent === null ? "unsure" : "fail"; row.why = s.why;
          log(row.status === "unsure" ? "warn" : "no", base + " · " + s.why);
          opts.result(row); continue;
        }
        log("ok", base + " · UMS: exam তৈরি হয়েছে" + (s.message ? " (" + s.message + ")" : ""));

        g = await go(tabId, base, LIST);
        if (!g.ok) { row.status = "unsure"; row.why = "তৈরি হয়েছে, কিন্তু exam list খোলা গেল না: " + g.why; opts.result(row); continue; }
        const fd = await step(tabId, "find", { p: p, name: name }, 60000);
        if (!fd.ok) { row.status = "unsure"; row.why = "তৈরি হয়েছে, কিন্তু list-এ খুঁজে পাওয়া গেল না: " + fd.why; log("warn", base + " · " + row.why); opts.result(row); continue; }
        row.status = "done"; row.exam = fd.exam; row.why = "Exam Id " + fd.exam.examId + " · Code " + fd.exam.examCode;
        log("ok", base + " · " + row.why);
        opts.result(row);
      }
    } catch (e) {
      log("no", "Run থেমে গেছে: " + (e && e.message || e));
    } finally {
      state = null;
      if (opts.show === false && tab.winId != null) { try { await chrome.windows.remove(tab.winId); } catch (e) {} tab = { tabId: null, winId: null }; }
    }
  }
  function stop() { if (state) state.stop = true; }

  A.examRun = { start: start, stop: stop, isRunning: function () { return !!state; } };
})();
