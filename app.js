/* UMS Payment Verify — full-screen dashboard (extension page).
 * Runs in the user's session (cross-origin fetch with credentials, host permission).
 * Reconcile logic reused from reconcile.js (self.UMSREC). */
(function () {
  "use strict";
  const U = self.UMSREC;
  const $ = function (id) { return document.getElementById(id); };
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  /* Minutes past a hundred stop reading as a duration: a run with five and a half hours to go
     said "332:50", which is arithmetically right and tells nobody anything. Hours get their own
     field once there are any; below an hour it stays mm:ss, which is what a short run wants. */
  function span(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 3600) return mmss(ms);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h + ":" + String(m).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }
  function mmss(ms) { const s = Math.floor(ms / 1000); return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0"); }

  // tol 0 like the CLI: at 1 the near() test swallows exactly the ৳1 row-wise differences we are
  // hunting for. Still editable in Settings if a run needs slack.
  let baseUrl = "https://ums-5.osl.team", conc = 10, tol = 0;
  /* Which ↗ links have been opened, and the one opened last — so going down a list of students to
     check in UMS, you can see at a glance which you have already opened and where you left off. Kept
     by URL so it survives a re-render (filter change / re-run rebuilds the cards). */
  const seenLinks = new Set(); let lastLink = "";
  /* The same for the ⧉ copy icons (Reg, SPID, link): a copied one turns green and the last one copied
     gets a pill, so you can see which Reg/SPID you have already picked up. Kept by the copied text. */
  const copiedVals = new Set(); let lastCopy = "";
  function cpyCls(v) { return "cpy" + (copiedVals.has(v) ? " copd" : "") + (lastCopy === v ? " lastc" : ""); }
  /* Time-based "Students at once": within the night window [nightFrom, nightTo) (minutes of the day)
     the run uses nightConc instead of conc — so a long run can widen itself while the server is empty
     at night and narrow again by day, without anyone at the keyboard. */
  let nightOn = false, nightFrom = 0, nightTo = 360, nightConc = 25;   // 00:00–06:00 → 25, by default
  function nightClamp(v) { return Math.max(1, Math.min(300, parseInt(v, 10) || 1)); }
  function inNightWindow() { const d = new Date(), cur = d.getHours() * 60 + d.getMinutes(); return nightFrom <= nightTo ? (cur >= nightFrom && cur < nightTo) : (cur >= nightFrom || cur < nightTo); }
  function effConc() { return (nightOn && inNightWindow()) ? nightClamp(nightConc) : conc; }   // the ceiling right now
  function maxConc() { return nightOn ? Math.max(conc, nightClamp(nightConc)) : conc; }         // most workers the run may ever need
  /* Two-server mode. baseUrl is the Expected (reference) server and baseUrl2 the Actual one being
     checked; srvMode says which question a run is answering — one server's two views against each
     other, or one page across two servers. Off by default: the single-server run is what this page
     has always done and nothing about it changes. */
  let baseUrl2 = "https://ums-41.osl.team", srvMode = false;
  let entries = [];
  let students = [], run = null, _token = null, renderBuf = null;

  /* One truth for "work is in progress" — the reconcile run here, or a Function Check sweep in its own
     module. Reloading or updating mid-run throws that work away, so both the beforeunload warning and
     the Update button ask this before doing anything destructive. */
  function isBusy() {
    if (run && !run.stop) return true;
    try { if (self.APP && self.APP.fn && self.APP.fn.busy && self.APP.fn.busy()) return true; } catch (e) {}
    return false;
  }
  (self.APP = self.APP || {}).isBusy = isBusy;

  // b omitted = the Expected server, so every existing caller keeps its meaning
  function payBase(b) { return String(b || baseUrl).replace(/\/+$/, "") + "/Student/Payment/"; }

  /* How hard the runner tries before it will say anything at all.
     A page that never arrived proves nothing about the student, so it is asked again rather than
     filed as a fault — "load error" and "পাতা খোলেনি" both read as findings about the data, and
     neither is one. These numbers are deliberately generous: waiting costs a slower run, giving up
     early costs a wrong answer that nobody will ever go back and re-check. */
  const NET_TRIES = 6;        // one page — attempts before the fetch itself gives up
  const CW_TRIES = 6;         // Course Wise must produce a real answer, not a half-built page
  const ITEM_TRIES = 5;       // one student, end to end
  const SWEEP_ROUNDS = 6;     // whole-run passes over whatever still has no answer
  /* A request that has said nothing for this long is not coming back — but each retry allows
     longer, because a server that is merely slow should be given the time it actually needs
     instead of being cut off at the same mark over and over. */
  const reqTimeout = function (a) { return Math.min(45000 * (a + 1), 180000); };

  /* Growing, jittered pause. The jitter matters at 25 parallel requests: without it every worker
     that hit the same hiccup comes back at the same instant and hits it together again. */
  function backoff(attempt, retryAfter) {
    const ra = parseFloat(retryAfter);
    const ms = (isFinite(ra) && ra > 0) ? Math.min(ra * 1000, 30000)
      : Math.min(800 * Math.pow(2, attempt), 20000);
    return sleep(Math.round(ms * (0.75 + Math.random() * 0.5)));
  }

  /* Twenty-five parallel requests is often what makes a struggling server struggle. Count how many
     refusals are arriving and make every worker wait before its next page while they pile up: the
     run slows down instead of the server falling over, which is the difference between finishing
     late and finishing with a page full of "load error". */
  let pressure = 0;
  function netPressure(bad) { pressure = bad ? Math.min(pressure + 1, 20) : Math.max(0, pressure - 1); }
  /* Shorter than it was. It used to reach three seconds because it was the only brake there was;
     now that the number of workers comes down too, a long blanket sleep on top of a narrower run
     is braking twice for one problem — and it is the pause everyone takes together, which is the
     part that bunches the traffic back up when it ends. */
  function breathe() { return pressure > 2 ? sleep(Math.min(pressure * 120, 1500)) : Promise.resolve(); }

  /* How many workers may be running right now, against how many the user allowed.

     Falling is quick: by the time refusals have been counted the server has been struggling for a
     while already, and 30% off each time reaches a gentle rate in a few steps. Climbing is slow
     and only while nothing at all is being refused — a server that has just stopped refusing is
     not yet a server that wants twenty-five more pages. The floor is 2 rather than 1 so a run can
     always still make progress, and the ceiling is always conc. */
  let live = 0, liveAt = 0;
  function pace() {
    const now = Date.now();
    const ceil = (typeof effConc === "function") ? effConc() : conc;   // time-based ceiling: conc by day, nightConc inside the night window
    if (live > ceil) { live = Math.max(2, ceil); liveAt = now; return; }   // the window just closed (day) — come back down
    if (pressure > 3) {
      if (now - liveAt < 4000) return;
      liveAt = now;
      live = Math.max(2, Math.floor(live * 0.7));
    } else if (pressure === 0 && live < ceil) {
      if (now - liveAt < 12000) return;
      liveAt = now;
      live = Math.min(ceil, live + Math.max(1, Math.round(ceil / 10)));
    }
  }

  // ---------- i18n ----------
  let lang = "bn";
  const DICT = {
    subtitle: { bn: "Program Wise ⇄ Course Wise — Registration No. ও StudentProgramId দিন, রান চাপুন, রিপোর্ট পান", en: "Program Wise ⇄ Course Wise — enter Registration No. & StudentProgramId, run, get the report" },
    upd_btn: { bn: "⬇ আপডেট", en: "⬇ Update" }, upd_check: { bn: "↻ আপডেট দেখো", en: "↻ Check Update" },
    p_eased: { bn: "সার্ভার চাপে — একসাথে {n}টি", en: "server under strain — {n} at a time" },
    dl_failed: { bn: "রিপোর্টটা বানানো গেল না — ফিল্টার বেছে (যেমন Total Problem) আবার চেষ্টা করো, বা শিটটা ভাগ করে চালাও", en: "the report could not be built — choose a filter (Total Problem, say) and try again, or run the sheet in parts" },
    tab_all: { bn: "ফলাফল", en: "Result" },
    tab_problem: { bn: "সমস্যা", en: "Problems" },
    tab_ok: { bn: "ঠিক আছে", en: "Matched" },
    s_tab_problem: { bn: "আলাদা", en: "Different" },
    s_tab_ok: { bn: "দুই সার্ভারে এক", en: "Identical" },
    xlsx_toobig: { bn: "Excel-এ এক শিটে {m} সারির বেশি ধরে না, এখানে {n} সারি — ফিল্টার বেছে (যেমন Total Problem) আবার Export করো, বা শিটটা ভাগ করে চালাও", en: "Excel holds at most {m} rows in one sheet and this is {n} — choose a filter (Total Problem, say) and export again, or run the sheet in parts" },
    /* The number, in the units the box above is set in — "all of them" named nothing a reader
       could point at, and the protocol that explains it belongs with the rest of the explanation,
       in the tooltip. */
    conc_real: { bn: "✓ {n} ছাত্র = {r}টি অনুরোধ", en: "✓ {n} students = {r} requests" },
    conc_capped: { bn: "⚠ {n} ছাত্র যাচ্ছে, {c} নয় — {r}টি অনুরোধ",
      en: "⚠ {n} students go at once, not {c} — {r} requests" },
    /* The one thing the tool cannot see: the other machines. Said in the tooltip because the
       number in the box is per browser, and a server is met by all of them together. */
    conc_many_pc: { bn: "এক ছাত্র মানে {e}টি পাতা, তাই {n} লিখলে এই ব্রাউজার থেকে {r}টি অনুরোধ একসাথে যায়। কয়েকটা PC থেকে একসাথে চালালে সার্ভার পায় তার গুণফল — ৪টি PC হলে {r4}টি।",
      en: "One student is {e} pages, so {n} here means {r} requests at once from this browser. Run it from several PCs and the server meets the sum of them — {r4} from four." },
    /* The ✓ has two different reasons behind it and they lead to opposite advice, so it gets two
       tooltips. Saying "the server speaks HTTP/2" under a ✓ that only means "4 is under the
       browser's 6" would be false — and it is the sentence someone reads before deciding whether
       raising the number is worth anything. */
    conc_why_h2: { bn: "সার্ভার HTTP/2 ({p}) বলে, তাই সব অনুরোধ একটাই সংযোগে ভাগাভাগি হয় — ব্রাউজারের ৬টির সীমা এখানে খাটে না। বাকি সীমাটা সার্ভারের নিজের (সাধারণত ১০০-র কাছাকাছি), তাই সংখ্যা বাড়িয়ে দেখা যায়: সার্ভার আপত্তি করলে রান নিজেই সরু হবে আর progress লাইনে তা লিখে জানাবে।", en: "The server speaks HTTP/2 ({p}), so every request shares one connection and the browser's six-per-host limit does not apply. What is left is the server's own limit (commonly around 100), so the number is worth raising: if the server objects, the run narrows itself and says so on the progress line." },
    conc_why_room: { bn: "সার্ভার {p} বলে। এতে ব্রাউজার এক সার্ভারে একসাথে ৬টির বেশি সংযোগ রাখে না — তোমার সংখ্যাটা এখনো তার নিচে, তাই পুরোটাই সার্ভারে পৌঁছাচ্ছে। ৬-এর (দুই সার্ভারে ১২-র) বেশি লিখলে বাড়তিগুলো ব্রাউজারেই লাইনে দাঁড়াবে, রান দ্রুত হবে না।", en: "The server speaks {p}, so the browser keeps at most 6 connections to one server — your number is still under that, so all of it reaches the server. Above 6 (12 across two servers) the extra ones queue in the browser and the run gets no faster." },
    conc_why_capped: { bn: "সার্ভার {p} বলে। এতে ব্রাউজার এক সার্ভারে একসাথে ৬টির বেশি সংযোগ রাখে না — বাকিগুলো ব্রাউজারেই লাইনে দাঁড়িয়ে থাকে, সার্ভারে পৌঁছায় না। এর চেয়ে বড় সংখ্যা লিখলে রান দ্রুত হয় না।", en: "The server speaks {p}, so the browser keeps at most 6 connections to one server — the rest queue inside the browser and never reach it. A bigger number here will not make the run faster." },
    ck_upto: { bn: "পর্যন্ত সেভ করা আছে", en: "saved so far" },
    ck_go: { bn: "▶ বাকিটা চালাও", en: "▶ Carry on" },
    ck_drop: { bn: "✕ বাদ দাও", en: "✕ Discard" },
    ck_loading: { bn: "⏳ সেভ করা ফল ফিরিয়ে আনা হচ্ছে…", en: "⏳ Loading the saved answers…" },
    ck_src: { bn: "আগের অসম্পূর্ণ রান", en: "an unfinished run" },
    /* Not an error — a run with nowhere chosen still saves, to Downloads, and that is a real
       answer for someone who never wanted a folder. But it is a poor thing to find out after a
       run instead of before one, so it is put as a question while the folder can still be
       chosen, and Start says why it did nothing if the answer is no. */
    /* The menu, and the two places it leads. */
    nav_head: { bn: "বিভাগ", en: "Sections" },
    nav_pay: { bn: "Payment History", en: "Payment History" },
    nav_crm: { bn: "CRM", en: "CRM" },
    nav_adm: { bn: "New Admission", en: "New Admission" },
    nav_fn: { bn: "Function Check", en: "Function Check" },
    nav_cc: { bn: "Course Cancel", en: "Course Cancel" },
    /* Course Cancel (menus/cc) — writes real cancellations, so the words keep saying so */
    cc_sub: { bn: "Course Cancel — Excel থেকে অনেক ছাত্রের course বাতিল, আগে মহড়া", en: "Course Cancel — cancel courses for many students from a sheet, dry run first" },
    cc_h: { bn: "Course Cancel", en: "Course Cancel" },
    cc_intro: { bn: "Reg · StudentProgramId · CourseId দাও → আগে 🔍 মহড়া চালাও (সব ধাপ হয়, শুধু Submit বাদে) → অঙ্ক দেখে মহড়া বন্ধ করে ✂ বাতিল শুরু। ⚠ আসল বাতিল হয়, এখান থেকে ফেরানো যায় না — শুধু *.osl.team আর orgbd.net।",
      en: "Give Reg · StudentProgramId · CourseId → run a 🔍 dry run first (every step except Submit) → check the amounts, switch the dry run off and ✂ start cancelling. ⚠ These are real cancellations and cannot be undone from here — *.osl.team and orgbd.net only." },
    cc_base_l: { bn: "UMS Address — বাতিল এই সার্ভারেই হবে", en: "UMS Address — cancellations happen on this server" },
    cc_show: { bn: "🌐 Browser", en: "🌐 Browser" },
    cc_headless: { bn: "⚙️ Headless", en: "⚙️ Headless" },
    cc_route_direct: { bn: "⚡ সরাসরি URL", en: "⚡ Direct URL" },
    cc_route_search: { bn: "🔎 Reg খুঁজে", en: "🔎 Search Reg" },
    cc_route_t: { bn: "সরাসরি URL = Reg ও StudentProgramId দিয়ে form-এর ঠিকানা খোলে, UMS-এর খোঁজ দিয়ে জোড়া মিলিয়ে নেয় (দ্রুত) · Reg খুঁজে = আগের পদ্ধতি: Cancel Course পাতায় Reg লিখে Submit, তারপর Cancel Course বোতাম চেপে form",
      en: "Direct URL = opens the form's own address from Reg and StudentProgramId, the pair confirmed by UMS's lookup (fast) · Search Reg = the old way: type the Reg on the Cancel Course page, Submit, then press the Cancel Course button" },
    cc_mode_t: { bn: "Browser = সামনের ট্যাবে দেখা যায় · Headless = স্ক্রিনের বাইরের উইন্ডোতে, focus কাড়ে না", en: "Browser = in a tab you can watch · Headless = in an off-screen window that never takes focus" },
    cc_paste_ph: { bn: "…Excel থেকে কপি করে এখানে পেস্ট করো — প্রতি লাইনে: Reg ⇥ StudentProgramId ⇥ CourseId (একাধিক course হলে কমা দিয়ে)", en: "…or copy from Excel and paste here — one per line: Reg ⇥ StudentProgramId ⇥ CourseId (several courses: separate with commas)" },
    cc_check: { bn: "✓ Check", en: "✓ Check" },
    cc_import: { bn: "⬆ Import Excel", en: "⬆ Import Excel" },
    cc_clear: { bn: "✕ Clear", en: "✕ Clear" },
    cc_pasted: { bn: "পেস্ট", en: "pasted" },
    cc_pin_l: { bn: "Approved By (PIN)", en: "Approved By (PIN)" },
    cc_reason_l: { bn: "Cancellation Reason", en: "Cancellation Reason" },
    cc_date_l: { bn: "Next Receiving Date — ঐচ্ছিক", en: "Next Receiving Date — optional" },
    cc_date_hint: { bn: "Next Receiving Date শুধু তখন লাগে যখন বাতিলের পরও Current Due থাকে — না দিলে সেই ছাত্র বাদ পড়ে, কারণসহ। একই ছাত্রের একাধিক course এক রসিদে বাতিল হয়।",
      en: "Next Receiving Date is only needed when a Current Due remains after the cancellation — without it that student is skipped, with the reason. Several courses of one student are cancelled on one receipt." },
    cc_dry: { bn: "🔍 মহড়া — Submit চাপবে না", en: "🔍 Dry run — never presses Submit" },
    cc_zero: { bn: "💰 শুধু ০ টাকা — অন্য অঙ্ক এলে বাদ", en: "💰 Zero taka only — skip any other amount" },
    cc_zero_confirm: { bn: "💰 শুধু ০ টাকার বাতিল — form-এ কোনো অঙ্ক ০ না হলে সেই ছাত্র বাদ পড়বে", en: "💰 Zero-taka cancellations only — any student whose form shows a non-zero amount is skipped" },
    cc_run_dry: { bn: "▶ মহড়া শুরু", en: "▶ Start dry run" },
    cc_run_live: { bn: "✂ বাতিল শুরু", en: "✂ Start cancelling" },
    cc_stop: { bn: "⏹ থামাও", en: "⏹ Stop" },
    cc_live: { bn: "⚠ মহড়া বন্ধ — Start চাপলে প্রতিটা সারি UMS-এ সত্যিই বাতিল হবে। এখান থেকে ফেরানো যায় না।", en: "⚠ Dry run is off — Start will really cancel every row in UMS. This cannot be undone from here." },
    cc_res_h: { bn: "ফলাফল", en: "Results" },
    cc_t_done: { bn: "বাতিল হয়েছে", en: "Cancelled" },
    cc_t_dry: { bn: "মহড়া ঠিক", en: "Dry run OK" },
    cc_t_skip: { bn: "বাদ — কিছু পাঠানো হয়নি", en: "Skipped — nothing sent" },
    cc_t_unsure: { bn: "অনিশ্চিত — হাতে দেখো", en: "Unsure — check by hand" },
    cc_t_wait: { bn: "বাকি", en: "Left" },
    cc_tile_t: { bn: "চাপলে নিচে শুধু এগুলো দেখায় (CSV-ও) · আবার চাপলে সব", en: "Click to list only these (the CSV too) · click again for all" },
    cc_csv: { bn: "⬇ ফল (CSV)", en: "⬇ Results (CSV)" },
    cc_none_yet: { bn: "এখনো কিছু চালানো হয়নি", en: "Nothing has been run yet" },
    cc_col_line: { bn: "লাইন", en: "Line" },
    cc_col_res: { bn: "ফল", en: "Result" },
    cc_more: { bn: "দেখাচ্ছে {a} / মোট {b}", en: "showing {a} of {b}" },
    cc_rows: { bn: "{a} সারি → {b} টি বাতিল ({c} টি course)", en: "{a} rows → {b} cancellations ({c} courses)" },
    cc_grouped: { bn: "একই Reg + StudentProgramId-এর সারিগুলো এক রসিদে", en: "rows with the same Reg + StudentProgramId go on one receipt" },
    cc_dupes: { bn: "{n} টি course দুবার ছিল, একবার ধরা হয়েছে", en: "{n} courses were listed twice and are counted once" },
    cc_bad: { bn: "{n} সারি বাদ (কারণ নিচে)", en: "{n} rows left out (reasons below)" },
    cc_lost: { bn: "হেডারে {cols} কলাম চেনা যায়নি — কলামের নাম দাও: Reg, StudentProgramId, CourseId", en: "The header has no {cols} column — name the columns: Reg, StudentProgramId, CourseId" },
    cc_mixed: { bn: "sheet-এ একাধিক {what} আছে ({vals}) — এক রানে একটাই পাঠানো হয়; আলাদা sheet-এ ভাগ করো", en: "The sheet has more than one {what} ({vals}) — one run sends one; split the sheet" },
    cc_sheet_pin: { bn: "Approved By sheet থেকে বসানো হলো: {pin}", en: "Approved By taken from the sheet: {pin}" },
    cc_sheet_reason: { bn: "Reason sheet থেকে: \"{reason}\"", en: "Reason taken from the sheet: \"{reason}\"" },
    cc_empty: { bn: "কোনো সারি নেই", en: "No rows" },
    cc_excel_fail: { bn: "Excel পড়া গেল না", en: "Couldn't read the Excel file" },
    cc_e_reg_blank: { bn: "Reg ফাঁকা", en: "Reg is blank" },
    cc_e_reg_two: { bn: "Reg-এর ঘরে একাধিক সংখ্যা", en: "More than one number in the Reg cell" },
    cc_e_reg_digits: { bn: "Reg-এ শুধু সংখ্যা থাকবে", en: "Reg must be digits only" },
    cc_e_reg_len: { bn: "Reg ৭ (Registration) বা ১১ (Roll) অঙ্কের হতে হবে", en: "Reg must be 7 digits (Registration) or 11 (Roll)" },
    cc_e_spid_blank: { bn: "StudentProgramId ফাঁকা", en: "StudentProgramId is blank" },
    cc_e_spid_digits: { bn: "StudentProgramId-তে শুধু সংখ্যা থাকবে", en: "StudentProgramId must be digits only" },
    cc_e_course_blank: { bn: "CourseId ফাঁকা", en: "CourseId is blank" },
    cc_e_course_digits: { bn: "CourseId-তে শুধু সংখ্যা থাকবে (একাধিক হলে কমা দিয়ে)", en: "CourseId must be digits only (several: separate with commas)" },
    cc_p_wait: { bn: "অপেক্ষায়", en: "Waiting" },
    cc_p_run: { bn: "চলছে…", en: "Running…" },
    cc_p_done: { bn: "✓ বাতিল হয়েছে", en: "✓ Cancelled" },
    cc_p_dry: { bn: "🔍 মহড়া ঠিক", en: "🔍 Dry run OK" },
    cc_p_skip: { bn: "✕ বাদ", en: "✕ Skipped" },
    cc_p_unsure: { bn: "⚠ অনিশ্চিত", en: "⚠ Unsure" },
    cc_dry_ok: { bn: "Submit চাপলে বাতিল হতো · Approved By: {who}", en: "Would be cancelled on Submit · Approved By: {who}" },
    cc_receipt: { bn: "↗ রসিদ", en: "↗ Receipt" },
    cc_need_rows: { bn: "আগে সারি দাও — পেস্ট করে ✓ Check, বা ⬆ Import Excel", en: "Give the rows first — paste and ✓ Check, or ⬆ Import Excel" },
    cc_need_pin: { bn: "Approved By-তে PIN দাও (শুধু সংখ্যা)", en: "Enter the Approved By PIN (digits only)" },
    cc_need_reason: { bn: "Cancellation Reason লেখো", en: "Write a Cancellation Reason" },
    cc_need_host: { bn: "Course Cancel শুধু *.osl.team আর orgbd.net-এ চলে (যেমন https://orgbd.net বা https://ums-2.osl.team) — umsbd.net সহ অন্য সার্ভারে কিছু লেখা হয় না", en: "Course Cancel runs on *.osl.team and orgbd.net only (e.g. https://orgbd.net or https://ums-2.osl.team) — nothing is written to umsbd.net or any other server" },
    cc_confirm: { bn: "{base}\n\n{n} জন ছাত্রের {c} টি course সত্যিই বাতিল হবে।\nApproved By: {pin} · Reason: {reason}\n\nএটা এখান থেকে ফেরানো যায় না। চালাবো?",
      en: "{base}\n\n{c} courses of {n} students will really be cancelled.\nApproved By: {pin} · Reason: {reason}\n\nThis cannot be undone from here. Go ahead?" },
    cc_checking_login: { bn: "UMS-এ লগইন যাচাই হচ্ছে…", en: "Checking the UMS login…" },
    cc_conn_ok: { bn: "✓ লগইন আছে", en: "✓ Logged in" },
    cc_conn_no: { bn: "✗ লগইন নেই", en: "✗ Not logged in" },
    cc_login_no: { bn: "🔒 লগইন নেই — আগে এই সার্ভারে ব্রাউজারে লগইন করুন: {base}", en: "🔒 Not logged in — log in to this server in the browser first: {base}" },
    cc_noperm: { bn: "Cancel Course পাতা খোলেনি — এই অ্যাকাউন্টে অনুমতি নেই?", en: "The Cancel Course page did not open — does this account have permission?" },
    cc_running_dry: { bn: "মহড়া চলছে — Submit চাপা হবে না", en: "Dry run in progress — Submit will not be pressed" },
    cc_running_live: { bn: "বাতিল চলছে — UMS ট্যাবটা বন্ধ কোরো না", en: "Cancelling — don't close the UMS tab" },
    cc_stopping: { bn: "থামছে — যেটা চলছে সেটা শেষ করে", en: "Stopping — after the one in progress" },
    cc_done: { bn: "শেষ", en: "Done" },
    cc_stopped: { bn: "থামানো হয়েছে — {n} টি বাকি", en: "Stopped — {n} left" },
    cc_halted: { bn: "থেমে গেছে: {why}", en: "Halted: {why}" },
    cc_left: { bn: "{n} টি বাকি", en: "{n} left" },
    /* Exam Create (menus/exam) — 14.98.0 is the form and its preview; nothing is sent yet */
    nav_exam: { bn: "Exam Create", en: "Exam Create" },
    ex_sub: { bn: "Exam Create — test server-এ exam তৈরি (MCQ / Online Written / SAQ), আগে মহড়া", en: "Exam Create — build an exam on a test server (MCQ / Online Written / SAQ), dry run first" },
    ex_h: { bn: "Exam Create", en: "Exam Create" },
    ex_intro: { bn: "Form পূরণ করো → নিচে দেখাবে কোন server-এ, কোন নামে, কোন subject আর marks দিয়ে কী তৈরি হবে। ভুল থাকলে লাল তালিকায় কারণ দেখাবে। আগে 🔍 মহড়া চালাও (UMS-এর form পূরণ হয়, Submit চাপে না) → ঠিক থাকলে মহড়া বন্ধ করে exam তৈরি। লেখে শুধু ums.osl.team আর ums-N.osl.team-এ, তোমার নিজের UMS session দিয়ে — password লাগে না। MCQ, Online Written আর SAQ।",
      en: "Fill the form → the preview below shows what would be created: on which servers, under which name, with which subjects and marks. Anything wrong is listed in red with the reason. Run a 🔍 dry run first (the UMS form is filled, Submit is not pressed) → if it looks right, switch the dry run off and create the exam. Writes to ums.osl.team and ums-N.osl.team only, on your own UMS session — no password needed. MCQ, Online Written and SAQ." },
    ex_g_basic: { bn: "Exam", en: "Exam" },
    ex_g_mcq: { bn: "MCQ", en: "MCQ" },
    ex_g_ow: { bn: "Online Written", en: "Online Written" },
    ex_g_saq: { bn: "SAQ (Templated Written)", en: "SAQ (Templated Written)" },
    ex_g_routine: { bn: "Routine", en: "Routine" },
    ex_servers_l: { bn: "UMS ঠিকানা", en: "UMS Address" },
    ex_servers_ph: { bn: "https://ums-4.osl.team", en: "https://ums-4.osl.team" },
    ex_load: { bn: "Fetch", en: "Fetch" },
    ex_load_t: { bn: "এই ঠিকানার UMS থেকে Organization, Program, Session আর Course আনো (login আছে কিনাও দেখে)", en: "Fetch Organization, Program, Session and Course from this UMS (also checks the login)" },
    ex_loading: { bn: "আনছি…", en: "Fetching…" },
    ex_pick: { bn: "— বাছো —", en: "— pick —" },
    ex_pick_fetch: { bn: "— আগে Fetch Data চাপো —", en: "— press Fetch Data first —" },
    ex_need_base: { bn: "আগে ঠিক UMS ঠিকানা দাও — যেমন https://ums-4.osl.team", en: "Give a valid UMS address first — e.g. https://ums-4.osl.team" },
    ex_no_create: { bn: "Create Exam পাতায় Organization-এর তালিকা নেই — এই user-এর Create Exam-এর অনুমতি আছে তো?", en: "The Create Exam page has no Organization list — does this user have Create Exam access?" },
    ex_loaded: { bn: "{base} থেকে তালিকা এসেছে", en: "Lists fetched from {base}" },
    ex_load_missing: { bn: "⚠ আগের {what} \"{name}\" এই server-এ নেই — নতুন করে বাছো", en: "⚠ The earlier {what} \"{name}\" is not on this server — pick again" },
    ex_login_no: { bn: "🔒 login নেই", en: "🔒 not logged in" },
    ex_login_no_long: { bn: "🔒 {base}-এ login নেই — browser-এ login করে আবার Fetch Data চাপো", en: "🔒 Not logged in to {base} — log in in the browser, then Fetch Data again" },
    ex_type_l: { bn: "Exam Type", en: "Exam Type" },
    ex_type_live: { bn: "Live", en: "Live" },
    ex_type_practice: { bn: "Practice", en: "Practice" },
    ex_mode_l: { bn: "Exam Mode", en: "Exam Mode" },
    ex_mode_mcq: { bn: "MCQ", en: "MCQ" },
    ex_mode_mcq_written: { bn: "MCQ + Online Written", en: "MCQ + Online Written" },
    ex_mode_written_only: { bn: "শুধু Online Written", en: "Online Written only" },
    ex_mode_saq_only: { bn: "শুধু SAQ", en: "SAQ only" },
    ex_mode_mcq_saq: { bn: "MCQ + SAQ", en: "MCQ + SAQ" },
    ex_ver_l: { bn: "Version", en: "Version" },
    ex_ver_both: { bn: "Bangla + English", en: "Bangla + English" },
    ex_ver_bangla: { bn: "শুধু Bangla", en: "Bangla only" },
    ex_ver_english: { bn: "শুধু English", en: "English only" },
    ex_org_l: { bn: "Organization", en: "Organization" },
    ex_session_l: { bn: "Session", en: "Session" },
    ex_program_l: { bn: "Program", en: "Program" },
    ex_course_l: { bn: "Course", en: "Course" },
    ex_subtype_l: { bn: "Subject Type", en: "Subject Type" },
    ex_subtype_single: { bn: "Single", en: "Single" },
    ex_subtype_multiple: { bn: "Multiple", en: "Multiple" },
    ex_subject_l: { bn: "Subject", en: "Subject" },
    ex_subject_ph: { bn: "যেমন Physics বা Phy", en: "e.g. Physics or Phy" },
    ex_ow_subject_ph: { bn: "ফাঁকা = MCQ-এর subject", en: "blank = the MCQ subject" },
    ex_saq_subject_ph: { bn: "ফাঁকা = MCQ-এর subject", en: "blank = the MCQ subject" },
    ex_totalq_l: { bn: "মোট প্রশ্ন", en: "Total Questions" },
    ex_seq_l: { bn: "Question Sequence", en: "Question Sequence" },
    ex_seq_ph: { bn: "ফাঁকা = 1 থেকে মোট প্রশ্ন", en: "blank = 1 to total questions" },
    ex_subjects_l: { bn: "Subjects (প্রশ্নের ক্রমে)", en: "Subjects (in question order)" },
    ex_subjects_ph: { bn: "Physics, Chemistry, Higher Mathematics", en: "Physics, Chemistry, Higher Mathematics" },
    ex_ow_subjects_ph: { bn: "ফাঁকা = MCQ-এর subjects", en: "blank = the MCQ subjects" },
    ex_seqlist_l: { bn: "প্রতি subject-এর range", en: "Range per subject" },
    ex_seqlist_ph: { bn: "1-10,11-20 বা 10,10 · ফাঁকা = সমান ভাগ", en: "1-10,11-20 or 10,10 · blank = split evenly" },
    ex_comp_l: { bn: "Compulsory", en: "Compulsory" },
    ex_comp_ph: { bn: "Physics, Chemistry বা all · ফাঁকা = নেই", en: "Physics, Chemistry or all · blank = none" },
    ex_max_l: { bn: "Max. Subject Count (0 = সব)", en: "Max. Subject Count (0 = all)" },
    ex_markslist_l: { bn: "প্রতি subject-এর marks", en: "Marks per subject" },
    ex_markslist_ph: { bn: "20,20 · ফাঁকা = প্রশ্ন অনুযায়ী ভাগ", en: "20,20 · blank = by question count" },
    ex_mpq_l: { bn: "প্রতি প্রশ্নের নম্বর", en: "Marks per Question" },
    ex_neg_l: { bn: "Negative Mark %", en: "Negative Mark %" },
    ex_full_l: { bn: "Full Marks", en: "Full Marks" },
    ex_full_ph: { bn: "0 = প্রশ্ন × নম্বর", en: "0 = questions × marks" },
    ex_dur_l: { bn: "সময় (মিনিট)", en: "Duration (min)" },
    ex_owdur_l: { bn: "সময় (মিনিট)", en: "Duration (min)" },
    ex_uptype_l: { bn: "Script Upload Type", en: "Script Upload Type" },
    ex_up_qwise: { bn: "Question-wise", en: "Question-wise" },
    ex_up_split: { bn: "Full Script & Is Splitting", en: "Full Script & Is Splitting" },
    ex_upmin_l: { bn: "Upload-এর সময় (মিনিট)", en: "Upload Time (min)" },
    ex_offset_l: { bn: "কত মিনিট পরে শুরু", en: "Starts in (min)" },
    ex_routine_l: { bn: "Routine কতক্ষণ খোলা (মিনিট)", en: "Routine open for (min)" },
    ex_reset: { bn: "↺ Default", en: "↺ Defaults" },
    ex_check: { bn: "✓ যাচাই", en: "✓ Check" },
    ex_preview_h: { bn: "কী তৈরি হবে", en: "What would be created" },
    ex_state_ok: { bn: "ঠিক আছে", en: "Ready" },
    ex_state_bad: { bn: "{n}টা ভুল", en: "{n} to fix" },
    ex_errors_h: { bn: "এগুলো ঠিক না করলে চলবে না:", en: "Fix these first:" },
    ex_warn_h: { bn: "দেখে নাও:", en: "Worth a look:" },
    ex_p_servers: { bn: "Server", en: "Servers" },
    ex_p_name: { bn: "Exam-এর নাম", en: "Exam name" },
    ex_p_kind: { bn: "ধরন", en: "Kind" },
    ex_p_where: { bn: "কোথায়", en: "Where" },
    ex_p_mcq: { bn: "MCQ", en: "MCQ" },
    ex_p_mcq_v: { bn: "{q}টা প্রশ্ন × {mpq} = {full} নম্বর · negative {neg}% · {min} মিনিট", en: "{q} questions × {mpq} = {full} marks · negative {neg}% · {min} min" },
    ex_p_ow: { bn: "Online Written", en: "Online Written" },
    ex_p_ow_v: { bn: "{q}টা প্রশ্ন · {full} নম্বর · {min} মিনিট + upload {up} মিনিট · {type}", en: "{q} questions · {full} marks · {min} min + {up} min upload · {type}" },
    ex_p_saq: { bn: "SAQ", en: "SAQ" },
    ex_p_saq_v: { bn: "{q}টা প্রশ্ন · {full} নম্বর (প্রতিটা {each}) · {min} মিনিট", en: "{q} questions · {full} marks ({each} each) · {min} min" },
    ex_p_routine: { bn: "Routine", en: "Routine" },
    ex_p_routine_v: { bn: "{start} → {end} (Dhaka time) · {len} মিনিট খোলা, exam-এ লাগে {need} মিনিট", en: "{start} → {end} (Dhaka time) · open {len} min, the exam needs {need} min" },
    ex_p_seq: { bn: "sequence", en: "sequence" },
    ex_p_max: { bn: "max subject", en: "max subjects" },
    ex_p_mcq_plan: { bn: "MCQ subject গুলো", en: "MCQ subjects" },
    ex_p_ow_plan: { bn: "Online Written subject গুলো", en: "Online Written subjects" },
    ex_p_subject: { bn: "Subject", en: "Subject" },
    ex_p_code: { bn: "Short name", en: "Short name" },
    ex_p_range: { bn: "প্রশ্ন", en: "Questions" },
    ex_p_count: { bn: "সংখ্যা", en: "Count" },
    ex_p_marks: { bn: "Marks", en: "Marks" },
    ex_p_each: { bn: "প্রতি প্রশ্ন", en: "Per question" },
    ex_p_comp: { bn: "Compulsory", en: "Compulsory" },
    ex_qfile_l: { bn: "নিজের MCQ Word file (ঐচ্ছিক)", en: "Your own MCQ Word file (optional)" },
    ex_qfile_hint: { bn: "না দিলে question generator (question.tryasp.net) থেকে আনা হবে। যেটাই হোক, প্রশ্নের সংখ্যা আর subject exam-এর সাথে না মিললে কিছু তৈরি হয় না।", en: "Without one, the question generator (question.tryasp.net) makes it. Either way, if its question count or subjects do not match the exam, nothing is created." },
    ex_perm_no: { bn: "Question generator-এর অনুমতি দেওয়া হয়নি — নিজের Word file দাও, বা অনুমতি দিয়ে আবার চালাও", en: "The question generator was not allowed — give your own Word file, or allow it and run again" },
    ex_dry: { bn: "🔍 মহড়া — Submit চাপবে না", en: "🔍 Dry run — Submit is not pressed" },
    ex_mode_t: { bn: "Browser = সামনের ট্যাবে দেখা যায় · Headless = স্ক্রিনের বাইরের উইন্ডোতে", en: "Browser = in a tab you can watch · Headless = in an off-screen window" },
    ex_show: { bn: "🌐 Browser", en: "🌐 Browser" },
    ex_headless: { bn: "⚙️ Headless", en: "⚙️ Headless" },
    ex_run_dry: { bn: "▶ মহড়া শুরু", en: "▶ Start dry run" },
    ex_run_live: { bn: "▶ Exam তৈরি করো", en: "▶ Create the exam" },
    ex_stop: { bn: "⏹ থামাও", en: "⏹ Stop" },
    ex_live: { bn: "⚠ মহড়া বন্ধ: Run চাপলে তালিকার প্রতিটা server-এ সত্যিই exam তৈরি হবে। এখান থেকে মোছা যায় না।", en: "⚠ Dry run is off: Run really creates the exam on every listed server. It cannot be deleted from here." },
    ex_confirm: { bn: "সত্যিই exam তৈরি হবে এই server-এ: {servers}\n\nচালাব?", en: "This really creates the exam on: {servers}\n\nGo ahead?" },
    ex_run_fix: { bn: "আগে লাল তালিকার ভুলগুলো ঠিক করো", en: "Fix the red list first" },
    ex_saqfile_l: { bn: "নিজের SAQ Word file (ঐচ্ছিক — না দিলে question generator)", en: "Your own SAQ Word file (optional — the question generator otherwise)" },
    ex_pdf_bn_l: { bn: "Bangla question PDF", en: "Bangla question PDF" },
    ex_pdf_bnsolve_l: { bn: "Bangla solve PDF (ঐচ্ছিক)", en: "Bangla solve PDF (optional)" },
    ex_pdf_en_l: { bn: "English question PDF", en: "English question PDF" },
    ex_pdf_ensolve_l: { bn: "English solve PDF (ঐচ্ছিক)", en: "English solve PDF (optional)" },
    ex_pdf_hint: { bn: "SAQ exam ছাপা হয় upload করা PDF থেকে, তাই exam-এর প্রতিটা version-এর question PDF লাগবে (Bangla + English হলে দুটোই)। Solve PDF না দিলেও চলে। না থাকলে কিছু তৈরি হয় না।", en: "An SAQ exam prints from the uploaded PDF, so the question PDF for every version of the exam is needed (both for Bangla + English). Solve PDFs are optional. Without them nothing is created." },
    ex_owfile_l: { bn: "নিজের Online Written Word file (ঐচ্ছিক)", en: "Your own Online Written Word file (optional)" },
    ex_owfile_hint: { bn: "না দিলে question generator থেকে আনা হবে। প্রতিটা প্রশ্নের ক্রমিক আর নম্বর exam অনুযায়ী লিখে দেওয়া হয়; প্রশ্ন কম পড়লে কিছু তৈরি হয় না।", en: "Without one, the question generator makes it. Every question's serial and marks are written to match the exam; if there are too few questions, nothing is created." },
    ex_run_cancelled: { bn: "বাতিল — কিছু পাঠানো হয়নি", en: "Cancelled — nothing was sent" },
    ex_running_dry: { bn: "মহড়া চলছে…", en: "Dry run in progress…" },
    ex_running_live: { bn: "Exam তৈরি হচ্ছে…", en: "Creating the exam…" },
    ex_stopping: { bn: "এই ধাপ শেষ হলে থামবে…", en: "Stopping after this step…" },
    ex_run_end: { bn: "শেষ · তৈরি {done} · মহড়া ঠিক {dry} · সমস্যা {fail}", en: "Finished · created {done} · dry run ok {dry} · problems {fail}" },
    ex_log_h: { bn: "Run-এর ফল", en: "Run results" },
    ex_r_server: { bn: "Server", en: "Server" },
    ex_r_status: { bn: "অবস্থা", en: "Status" },
    ex_r_detail: { bn: "বিস্তারিত", en: "Detail" },
    ex_r_done: { bn: "তৈরি হয়েছে", en: "Created" },
    ex_r_dry: { bn: "মহড়া ঠিক", en: "Dry run ok" },
    ex_r_fail: { bn: "হয়নি", en: "Failed" },
    ex_r_unsure: { bn: "অনিশ্চিত", en: "Unsure" },
    ex_r_stop: { bn: "থামানো", en: "Stopped" },
    ex_p_note: { bn: "নাম আর routine-এর সময় এই মুহূর্ত ধরে দেখানো — আসল run-এ চালানোর সময় থেকে হিসাব হবে। Preview নিজে UMS-এ কিছু পাঠায় না।", en: "The name and the routine times are shown as of now — a real run counts from when it starts. The preview itself sends nothing." },
    /* The filter pills and the screenshot link are icon-only, so a tooltip is all they say — and a
       tooltip typed straight into the markup keeps the language it was typed in. These are written by
       JS, not by a data-i18n node, so applyLang() cannot repaint them; fn.relang() rebuilds the row,
       which is why t() at render time is enough. */
    /* The button is labelled with the language it switches TO, so it reads "EN" while the interface
       is Bengali — which reads to a hurried eye as "you are in EN", and then every Bengali title on
       the page looks like a bug. The tooltip says both halves: what a click does, and where you are. */
    /* Tooltips that were typed into app.html and so kept the language they were typed in. The
       literal stays as the fallback shown before applyLang() runs; data-title is what repaints it. */
    busy_t: { bn: "চলছে", en: "Running" },
    panel_t: { bn: "UMS Payment পেজে in-page reconcile panel দেখাবে কিনা", en: "Whether the in-page reconcile panel is shown on the UMS Payment page" },
    conc_t: { bn: "সর্বোচ্চ 300", en: "300 at most" },
    fn_mode_t: { bn: "HTTP = দ্রুত, শুধু পেজ GET করে যাচাই · Browser = সামনের ট্যাবে সত্যিকারভাবে লোড করে (JS/console error ধরে) · Headless = ব্যাকগ্রাউন্ডে (focus কাড়ে না)", en: "HTTP = quick, verifies by GET alone · Browser = really loaded in a visible tab (catches JS/console errors) · Headless = in the background (does not steal focus)" },
    fn_speed_t: { bn: "Browser/Headless মোডে প্রতিটি পেজ কত দ্রুত যাচাই হবে — Slow হলে প্রতিটি পেজে বেশিক্ষণ থামে (দেখা যায় / সার্ভারে নরম)", en: "How fast each page is checked in Browser/Headless mode — Slow waits longer on every page (visible / gentler on the server)" },
    lang_t: { bn: "ইংরেজিতে বদলাও — এখন বাংলা", en: "Switch to Bengali — now English" },
    fn_f_pass: { bn: "শুধু Pass দেখাও", en: "Show only Pass" },
    fn_f_fail: { bn: "শুধু Fail দেখাও", en: "Show only Fail" },
    fn_f_all: { bn: "সব দেখাও", en: "Show all" },
    fn_shot_t: { bn: "স্ক্রিনশট — খুলতে ক্লিক করো", en: "Screenshot — click to open" },
    fn_sub: { bn: "Clickable Function Check — পেজের সব লিংক (menu/সাব-মেনু সহ) দ্রুত যাচাই", en: "Clickable Function Check — sweep every link on the page (menus & sub-menus included)" },
    fn_h: { bn: "Clickable Function Check", en: "Clickable Function Check" },
    fn_intro: { bn: "UMS ঠিকানা দাও, Check Now চাপো। প্রতিটা menu ও সাব-মেনু পেজ খুলে Pass/Fail দেখাবে (Fail হলে স্ক্রিনশট সহ)। শুধু পেজ খোলে — কিছু save/delete হয় না, তাই নিরাপদ।", en: "Enter a UMS address and press Check Now. It opens every menu and sub-menu page and marks each Pass or Fail (with a screenshot on failure). It only opens pages — nothing is saved or deleted — so it's safe." },
    fn_base_l: { bn: "UMS ঠিকানা (Base URL)", en: "UMS address (Base URL)" },
    fn_start: { bn: "Check Now", en: "Check Now" },
    fn_stop: { bn: "⏹ থামাও", en: "⏹ Stop" },
    fn_pause: { bn: "⏸ বিরতি", en: "⏸ Pause" },
    fn_resume: { bn: "▶ চালাও", en: "▶ Resume" },
    fn_export: { bn: "⬇ Excel", en: "⬇ Excel" },
    fn_area_l: { bn: "কোন কোন Area যাচাই হবে:", en: "Which areas to check:" },
    fn_area_t: { bn: "যে Area-গুলো বেছে দেবে, শুধু সেগুলোর মেনু ও সাব-মেনু যাচাই হবে। বাকি Area-র পেজ খোলাই হবে না, তাই সময়ও কম লাগে। একাধিক বেছে দেওয়া যায়; কিছু না বাছলে সব Area যাচাই হবে।", en: "Only the ticked areas' menus and sub-menus are checked. Pages in the other areas are never opened, so a narrowed run also finishes sooner. You can tick more than one; ticking nothing checks every area." },
    fn_area_all: { bn: "সব Area", en: "All Areas" },
    fn_area_n: { bn: "টি Area", en: " Areas" },
    fn_area_student: { bn: "Student", en: "Student" },
    fn_area_administration: { bn: "Administration", en: "Administration" },
    fn_area_exam: { bn: "Exam", en: "Exam" },
    fn_area_teacher: { bn: "Teacher", en: "Teacher" },
    fn_area_crm: { bn: "CRM", en: "CRM" },
    fn_area_team: { bn: "Team", en: "Team" },
    fn_area_inventory: { bn: "Inventory", en: "Inventory" },
    fn_area_other: { bn: "Other", en: "Other" },
    fn_area_none: { bn: "বেছে দেওয়া Area-তে কোনো পেজ পাওয়া যায়নি", en: "No pages found in the selected areas" },
    fn_actions_l: { bn: "বাটনও পরীক্ষা করো — প্রতিটি ফর্ম পূরণ করে সব বাটনে ক্লিক", en: "Test buttons too — fill each form and click every button" },
    fn_actions_h: { bn: "শুধু Browser / Headless মোডে, আর লেখা-পরিবর্তনকারী বাটন শুধু *.osl.team টেস্ট সার্ভারে", en: "Browser / Headless only; buttons that write data are clicked only on the *.osl.team test server" },
    fn_actions_http: { bn: "HTTP মোডে সম্ভব নয়: এটি শুধু পেজের HTML নামায়, কোনো ব্রাউজার ট্যাব খোলে না — তাই পেজের JavaScript চলে না এবং ক্লিক করার মতো কিছু থাকে না। বাটন পরীক্ষা করতে Browser বা Headless মোড বেছে নাও।", en: "Not possible in HTTP mode: it only downloads the page's HTML and opens no browser tab, so the page's JavaScript never runs and there is nothing to click. Pick Browser or Headless to test buttons." },
    fn_actions_t: { bn: "প্রতিটি পেজে field ও dropdown নিজে থেকে পূরণ করে প্রতিটি বাটনে ক্লিক করে দেখে কাজ করে কি না। Save/Submit/Delete-এর মতো লেখা-পরিবর্তনকারী বাটন নিরাপত্তার জন্য শুধু *.osl.team টেস্ট সার্ভারে ক্লিক হয় — অন্য সার্ভারে কিছুই ছোঁয়া হয় না। পাসওয়ার্ড কখনো পূরণ হয় না।", en: "Fills every field and dropdown on each page, then clicks each button to see whether it works. For safety, buttons that write data (Save/Submit/Delete) are clicked only on the *.osl.team test server — on any other server nothing is touched. Passwords are never filled." },
    fn_vals_l: { bn: "বাটন-টেস্টে এই মানগুলো বসবে:", en: "Button test uses these values:" },
    fn_fast_l: { bn: "🚀 Fast", en: "🚀 Fast" },
    fn_slow_l: { bn: "⏳ Slow", en: "⏳ Slow" },
    fn_http_l: { bn: "⚡ HTTP", en: "⚡ HTTP" },
    fn_browser_l: { bn: "🌐 Browser", en: "🌐 Browser" },
    fn_headless_l: { bn: "⚙️ Headless", en: "⚙️ Headless" },
    fn_logged: { bn: "✓ Logged in", en: "✓ Logged in" },
    fn_notlogged: { bn: "✗ লগইন নেই", en: "✗ Not logged in" },
    fn_conn_chk: { bn: "⏳ দেখছি…", en: "⏳ Checking…" },
    fn_reading: { bn: "মেনু পড়ছি…", en: "Reading the menu…" },
    fn_sections: { bn: "সব বিভাগের sub-menu আনছি…", en: "Collecting every section's sub-menus…" },
    fn_checking: { bn: "পেজ যাচাই করছি…", en: "Checking pages…" },
    fn_visiting: { bn: "পেজ লোড করে যাচাই করছি…", en: "Loading & checking pages…" },
    fn_shooting: { bn: "Fail-এর স্ক্রিনশট নিচ্ছি…", en: "Capturing failure screenshots…" },
    fn_done: { bn: "✓ শেষ", en: "✓ Done" },
    // the label reads the same in both languages, on purpose — it names the status, not a sentence
    fn_mark: { bn: "✓ As Pass", en: "✓ As Pass" },
    fn_mark_t: { bn: "এই Fail জানা ও গ্রহণযোগ্য — As Pass ধরো", en: "This failure is known and acceptable — count it As Pass" },
    fn_unmark: { bn: "↩ Fail", en: "↩ Fail" },
    fn_unmark_t: { bn: "আবার Fail হিসেবে গণ্য করো", en: "Count it as a failure again" },
    fn_accepted: { bn: "As Pass", en: "As Pass" },
    fn_skipped: { bn: "খোলা হয়নি", en: "Skipped" },
    fn_skipped_t: { bn: "যে লিংকগুলো সুইপ খোলেনি — দেখে মনে হয়েছে এগুলো কিছু লিখে ফেলতে পারে, বা ফাইল নামায়। ক্লিক করে তালিকা দেখো; কোনোটা আসলে পেজ হলে হাতে খুলে যাচাই করো।", en: "Links the sweep did not open — they looked like they might write something, or hand back a file. Click to list them; if one is really a page, check it by hand." },
    fn_skip_intro: { bn: "এগুলো খোলা হয়নি। নাম দেখে মনে হয়েছে কিছু লিখে ফেলতে পারে বা ফাইল নামাবে — কিন্তু নাম সবসময় সত্যি বলে না, তাই কোনোটা আসলে পেজ হলে নিজে খুলে দেখো।", en: "These were not opened: the name suggested they might write something or return a file. A name is not proof, so if one is really a page, open it yourself." },
    fn_skip_action: { bn: "কিছু লিখে ফেলতে পারে", en: "might write something" },
    fn_skip_file: { bn: "ফাইল নামায়", en: "returns a file" },
    fn_skip_logout: { bn: "লগআউট করে দিত", en: "would log out" },
    fn_skip_none: { bn: "কোনো লিংক বাদ পড়েনি", en: "No link was skipped" },
    fn_accepted_t: { bn: "শুধু As Pass করা Fail দেখাও", en: "Show only failures marked As Pass" },
    fn_login: { bn: "লগইন দরকার — আগে এই সার্ভারে ব্রাউজারে লগইন করো", en: "Login needed — sign in to this server in the browser first" },
    fn_fail: { bn: "হোম পেজ আনা গেল না", en: "Could not fetch the home page" },
    fn_nomenu: { bn: "কোনো মেনু লিংক পাওয়া গেল না — ঠিকানা ঠিক তো?", en: "No menu links found — is the address right?" },
    adm_sub: { bn: "নতুন Admission — যত খুশি, নিজের সেশনে", en: "New Admission — as many as you like, on your session" },
    adm_h: { bn: "New Admission", en: "New Admission" },
    adm_load: { bn: "তথ্য আনো", en: "Fetch Data" },
    adm_loading: { bn: "আনছে…", en: "loading…" },
    adm_defaults: { bn: "▸ Gender · Religion · Branch · Campus · Amount · Institute · Discount", en: "▸ Gender · Religion · Branch · Campus · Amount · Institute · Discount" },
    adm_gender_l: { bn: "Gender", en: "Gender" },
    adm_religion_l: { bn: "Religion", en: "Religion" },
    adm_class_l: { bn: "Student Class", en: "Student Class" },
    adm_session_l: { bn: "Session", en: "Session" },
    adm_branch_l: { bn: "Branch", en: "Branch" },
    adm_campus_l: { bn: "Campus", en: "Campus" },
    adm_inst_l: { bn: "Institute", en: "Institute" },
    adm_discount_l: { bn: "Special Discount — ঐচ্ছিক", en: "Special Discount — optional" },
    adm_appr_l: { bn: "Discount Approved By", en: "Discount Approved By" },
    adm_pick_prog: { bn: "— আগে Fetch Data চাপো —", en: "— press Fetch Data first —" },
    adm_courses_l: { bn: "Courses (টিক দাও · পাশে batch দেখাবে)", en: "Courses (tick · batch shown)" },
    adm_courses_hint: { bn: "ফর্ম আনলে কোর্স এখানে আসবে", en: "courses appear here once the form is loaded" },
    adm_no_courses: { bn: "এই প্রোগ্রামে কোর্স নেই", en: "no courses on this program" },
    adm_seq: { bn: "একটা করে", en: "One at a time" },
    adm_par: { bn: "একসাথে", en: "All at once" },
    adm_intro: { bn: "⟳ Fetch Data → dropdown বাছো → মোবাইল ও সংখ্যা দিয়ে ▶ Run। ⚠ আসল admission হয় — টেস্ট সার্ভারে চালাও।",
      en: "⟳ Fetch Data → pick dropdowns → give mobile and count → ▶ Run. ⚠ Creates real admissions — use a test server." },
    adm_base_l: { bn: "UMS Address", en: "UMS Address" },
    adm_mobile_l: { bn: "Mobile Number", en: "Mobile Number" },
    adm_prog_l: { bn: "Program", en: "Program" },
    adm_amount_l: { bn: "Amount", en: "Amount" },
    adm_count_l: { bn: "কতজন", en: "Count" },
    adm_r_reg: { bn: "রেজি", en: "Reg" },
    adm_r_roll: { bn: "রোল", en: "Roll" },
    adm_r_mr: { bn: "রসিদ", en: "MR" },
    adm_r_id: { bn: "রসিদ-Id", en: "MR Id" },
    adm_r_paid: { bn: "দেওয়া", en: "Paid" },
    adm_r_due: { bn: "বাকি", en: "Due" },
    adm_http_l: { bn: "⚡ HTTP", en: "⚡ HTTP" },
    adm_browser_l: { bn: "🌐 ব্রাউজার", en: "🌐 Browser" },
    adm_headless_l: { bn: "⚙️ Headless", en: "⚙️ Headless" },
    adm_browser_t: { bn: "ব্রাউজারে আসল ফর্ম খুলে দৃশ্যমান করে চালায় (ধীর, একজন একজন)", en: "opens the real form in a tab and runs it visibly (slower, one at a time)" },
    adm_pool_l: { bn: "একসাথে", en: "at once" },
    adm_pool_n: { bn: "একসাথে", en: "at once" },
    adm_need_load: { bn: "আগে ⟳ ফর্ম আনো চাপো", en: "press ⟳ Load form first" },
    adm_need_course: { bn: "অন্তত একটা কোর্স টিক দাও", en: "tick at least one course" },
    adm_inst_ph: { bn: "নাম টাইপ করো…", en: "type a name…" },
    adm_appr_ph: { bn: "PIN / Mobile / Name", en: "PIN / Mobile / Name" },
    adm_mobile_ph: { bn: "8801XXXXXXXXX", en: "8801XXXXXXXXX" },
    adm_amount_ph: { bn: "min (অটো)", en: "min (auto)" },
    adm_discount_ph: { bn: "0", en: "0" },
    adm_need_appr: { bn: "Discount দিলে Discount Approved By বেছে নাও", en: "pick Discount Approved By when a discount is set" },
    adm_loaded: { bn: "✓ {n}টা program এলো", en: "✓ {n} programs loaded" },
    adm_no_program: { bn: "কোনো program পাওয়া গেল না", en: "no programs found" },
    adm_run: { bn: "▶ Start", en: "▶ Start" },
    adm_pause: { bn: "⏸ Pause", en: "⏸ Pause" },
    adm_resume: { bn: "⏵ Resume", en: "⏵ Resume" },
    adm_running: { bn: "⏳ চলছে…", en: "⏳ Running…" },
    adm_paused: { bn: "⏸ থামানো", en: "⏸ Paused" },
    adm_stop: { bn: "⏹ থামাও", en: "⏹ Stop" },
    adm_run_hint: { bn: "প্রতিটার Reg No দেখায়, শেষে কয়টা সফল/ব্যর্থ। ⏹ থামায়।",
      en: "Shows each Reg No, then how many passed/failed. ⏹ stops it." },
    adm_need_base: { bn: "আগে UMS ঠিকানা দাও", en: "fill in the UMS address first" },
    adm_need_mobile: { bn: "মোবাইল নম্বর দাও", en: "enter a mobile number" },
    crm_sub: { bn: "CRM — আলাদা নিয়মে কাজ", en: "CRM — a different set of rules" },
    crm_dash: { bn: "Dashboard", en: "Dashboard" },
    crm_dash_h: { bn: "CRM · Dashboard", en: "CRM · Dashboard" },
    /* CRM · Dashboard is a load-test configurator: it cannot run the test — one browser is one
       session — so it builds the users.txt and the command for the separate crm-loadtest tool. */
    crm_lt_intro: { bn: "অনেকজন একসাথে CRM Dashboard খুললে ধীর হয় কিনা মেপে দেখো। নিচে ঠিকানা ও ইউজার দাও, তারপর ▶ Run।",
      en: "See if the CRM Dashboard slows when many open it at once. Add the address and users below, then press ▶ Run." },
    crm_mode_l: { bn: "কীভাবে ভিজিট করবে", en: "How to visit" },
    crm_parallel: { bn: "একসাথে", en: "All at once" },
    crm_sequential: { bn: "একজন একজন", en: "One at a time" },
    crm_base_l: { bn: "UMS ঠিকানা", en: "UMS address" },
    crm_count_l: { bn: "একসাথে কতজন", en: "How many at once" },
    crm_headed: { bn: "ব্রাউজার দেখাও", en: "Show the browser" },
    crm_users_ph: { bn: "প্রতি লাইনে: username, password", en: "one per line: username, password" },
    crm_import: { bn: "⬆ Import Excel", en: "⬆ Import Excel" },
    crm_link_ph: { bn: "…অথবা Google Sheet লিংক", en: "…or a Google Sheet link" },
    crm_link_btn: { bn: "↧ Sheet Link", en: "↧ Sheet Link" },
    crm_clear: { bn: "✕ Clear", en: "✕ Clear" },
    crm_pairs: { bn: "{n} জন", en: "{n} users" },
    crm_dl: { bn: "⬇ users.txt", en: "⬇ users.txt" },
    crm_cmd_l: { bn: "crm-loadtest ফোল্ডারে চালাও", en: "Run in the crm-loadtest folder" },
    crm_copy: { bn: "⧉ Copy", en: "⧉ Copy" },
    crm_run: { bn: "▶ চালাও", en: "▶ Run" },
    crm_running: { bn: "⏳ চলছে…", en: "⏳ running…" },
    crm_run_hint: { bn: "লগইন করে Dashboard খোলে ও সময় মাপে। ✕ দিয়ে বন্ধ।",
      en: "Logs in, opens the Dashboard and times it. ✕ closes it." },
    crm_manual_sum: { bn: "▸ অথবা নিজে টার্মিনালে চালাও", en: "▸ or run it yourself in a terminal" },
    crm_need_users: { bn: "আগে username, password দাও", en: "add some username,password lines first" },
    crm_need_base: { bn: "আগে UMS ঠিকানা দাও", en: "fill in the UMS address first" },
    crm_host_missing: { bn: "সহায়ক প্রোগ্রামটা ইনস্টল নেই। crm-loadtest/host ফোল্ডারে টার্মিনাল খুলে চালাও:  node install.js  — তারপর এক্সটেনশন reload করো।",
      en: "The helper isn't installed. Open a terminal in crm-loadtest/host and run:  node install.js  — then reload the extension." },
    crm_close: { bn: "ভিজিটের পর বন্ধ করো", en: "Close after each visit" },
    crm_max: { bn: "স্ক্রিনজুড়ে বড় করো", en: "Maximize to screen" },
    crm_reach_ok: { bn: "✓ সার্ভার পাওয়া গেছে", en: "✓ Server reachable" },
    crm_reach_no: { bn: "✗ পৌঁছানো যায়নি — ঠিকানা দেখো", en: "✗ Can't reach — check the address" },
    crm_stop: { bn: "✕ ব্রাউজার বন্ধ", en: "✕ Close Browser" },
    crm_closed: { bn: "— ব্রাউজার বন্ধ, আবার প্রথম থেকে —", en: "— browser closed, back to the start —" },
    crm_next: { bn: "পরের: {u}  ({n}/{m})", en: "next: {u}  ({n}/{m})" },
    crm_next_wrap: { bn: "সব শেষ — আবার প্রথম জন থেকে", en: "reached the end — starts over from the first" },
    crm_copied: { bn: "✓ কপি হয়েছে", en: "✓ copied" },
    crm_steps: { bn: "১) ⬇ users.txt চেপে ফাইলটা crm-loadtest ফোল্ডারে রাখো  ২) প্রথমবার: npm install  ৩) উপরের কমান্ডটা চালাও।  ছোট সংখ্যায় শুরু করো — এটা সার্ভারে সত্যিকারের চাপ ফেলে।",
      en: "1) press ⬇ users.txt and save it into the crm-loadtest folder  2) first time only: npm install  3) run the command above.  Start with a small number — this puts real load on the server." },
    save_nodir_ask: { bn: "“ফল সেভ করো” চালু আছে, কিন্তু কোনো ফোল্ডার বাছা হয়নি।\n\nএভাবে চালালে ফল যাবে Downloads / UMS Reconciler-এ।\n\nএভাবেই চালাব?",
      en: "“Save the result” is on, but no folder has been chosen.\n\nRun anyway and the files go to Downloads / UMS Reconciler.\n\nStart like that?" },
    save_nodir_stopped: { bn: "শুরু করা হয়নি — “📁 ফোল্ডার” চেপে জায়গা বেছে নাও, নয়তো “ফল সেভ করো” বন্ধ করো।",
      en: "Not started — press “📁 Folder” to choose somewhere, or switch “Save the result” off." },
    /* A fault in the tool, not a verdict about anybody's data — and the difference decides
       whether the next thing someone does is look at a student or tell you. */
    run_broke: { bn: "রান থেমে গেছে — টুলের ভেতরে একটা গোলমাল", en: "The run stopped — something went wrong inside the tool" },
    ck_kept: { bn: "শুরু করা হয়নি — আগের রানটা রাখা আছে, উপরে “▶ বাকিটা চালাও” আছে",
      en: "Not started — the earlier run is kept; “▶ Carry on” is at the top" },
    ck_dead: { bn: "⚠ এই রানটা সেভ হচ্ছে না — থামলে বা ট্যাব বন্ধ হলে আবার শুরু থেকে চালাতে হবে।",
      en: "⚠ This run is not being saved — if it stops, or the tab closes, it starts over." },
    ck_ask: { bn: "আগের রানের {n} টি ফল সেভ করা আছে। নতুন করে শুরু করলে সেগুলো মুছে যাবে।\n\nউপরের “▶ বাকিটা চালাও” চাপলে ওখান থেকেই চলবে।\n\nতবু নতুন করে শুরু করবে?",
      en: "{n} answers from the last run are saved. Starting fresh throws them away.\n\n“▶ Carry on” at the top picks up where it stopped.\n\nStart fresh anyway?" },
    ck_ask_other: { bn: "অন্য একটা শিটের অসম্পূর্ণ রান সেভ করা আছে ({n} টি ফল)। এই শিট দিয়ে শুরু করলে সেটা মুছে যাবে।\n\nশুরু করব?",
      en: "An unfinished run on a different sheet is saved ({n} answers). Starting this one throws it away.\n\nStart?" },
    ck_hint: { bn: "আগের রানটা শেষ হয়নি — ট্যাব বন্ধ হয়েছিল বা তুমি থামিয়েছিলে। শিট আবার import করতে হবে না।", en: "The last run did not finish — the tab closed, or you stopped it. The sheet does not need importing again." },
    /* not s_-prefixed: t() looks for "s_" + key first, so a key that already begins with s_ and
       has no base reads as a twin whose base has been deleted */
    srv_tag: { bn: "দুই সার্ভার", en: "two servers" },
    ago_now: { bn: "এই মাত্র", en: "just now" },
    ago_min: { bn: "{n} মিনিট আগে", en: "{n} min ago" },
    ago_hr: { bn: "{n} ঘণ্টা আগে", en: "{n} hr ago" },
    ago_day: { bn: "{n} দিন আগে", en: "{n} days ago" },
    conn_h: { bn: "সংযোগ", en: "Connection" }, conn_unchecked: { bn: "যাচাই করা হয়নি", en: "not checked" },
    base_l: { bn: "UMS ঠিকানা (Base URL)", en: "UMS address (Base URL)" }, test: { bn: "Test Connection", en: "Test Connection" }, save: { bn: "সেভ করুন", en: "Save" },
    sess_hint: { bn: "UMS-এ লগইন থাকলেই চলবে — আলাদা ইমেইল/পাসওয়ার্ড লাগে না।", en: "Runs on your UMS login in this browser — no separate email/password." },
    verify_h: { bn: "কী মিলিয়ে দেখা হবে", en: "What to Reconciliation" },
    single_l: { bn: "Single Reconcile", en: "Single Reconcile" },
    in_hint: { bn: "Excel/CSV বা Google Sheet দাও — Reg ও Program ID কলাম নিজেই ধরবে।", en: "Give an Excel/CSV or a Google Sheet — Reg and Program ID columns are auto-detected." },
    import_btn: { bn: "⬆ Import Excel", en: "⬆ Import Excel" }, link_btn: { bn: "↧ Sheet Link", en: "↧ Sheet Link" },
    link_ph: { bn: "…অথবা Google Sheet / OneDrive লিংক", en: "…or a Google Sheet / OneDrive link" },
    paste_ph: { bn: "…অথবা এখানে পেস্ট করো — প্রতি লাইনে: Student Reg, Student Program ID", en: "…or paste here — one line each: Student Reg, Student Program ID" },
    paste_btn: { bn: "✓ Check", en: "✓ Check" },
    paste_empty: { bn: "পেস্ট বক্সটা ফাঁকা — Reg ও Program Id বসিয়ে আবার Check চাপো", en: "Paste box is empty — put Reg and Program Id in it, then press Check" },
    paste_norow: { bn: "কোনো Reg পাওয়া গেল না — প্রতি লাইনে Reg (ও চাইলে Program Id) থাকতে হবে", en: "No Reg found — each line needs a Reg (and optionally a Program Id)" },
    clear_btn: { bn: "✕ Clear", en: "✕ Clear" }, pv_reg: { bn: "Reg No.", en: "Reg No." },
    pv_search_ph: { bn: "খুঁজুন…", en: "Search…" },
    pv_more: { bn: "দেখাচ্ছে {a}টি / মোট {b}টি", en: "showing {a} of {b}" }, pv_none: { bn: "কিছু মিলল না", en: "no match" },
    
    imp_dropped: { bn: "টি ডুপ্লিকেট বাদ", en: "duplicate(s) dropped" }, imp_will_run: { bn: "টি চলবে", en: "will run" }, imp_noreg: { bn: "টিতে Reg নেই", en: "without a Reg" }, imp_trim: { bn: "টিতে Reg ঘরে একাধিক সংখ্যা ছিল, প্রথমটা নেওয়া হয়েছে", en: "had more than one number in the Reg cell — first one used" },
    imp_checking: { bn: "কোন কলাম Reg, UMS-এ যাচাই হচ্ছে…", en: "checking with UMS which column is the Reg…" },
    imp_swap: { bn: "কলাম উল্টো ছিল — Reg আর Student PID বদলে নেওয়া হয়েছে", en: "columns were the wrong way round — Reg and Student PID swapped back" },
    rr_run: { bn: "টি আবার চালাও", en: "to re-run" }, rr_none: { bn: "কিছু নেই", en: "nothing here" }, rr_busy: { bn: "চলছে…", en: "running…" },
    settings_h: { bn: "সেটিংস ও রান", en: "Settings & Run" }, tol_l: { bn: "গ্রহণযোগ্য পার্থক্য", en: "Tolerance" }, conc_l: { bn: "একসাথে কয়টি ছাত্র", en: "Students at once" },
    night_l: { bn: "রাতে বেশি (সার্ভার ফাঁকা)", en: "More at night (server free)" },
    run_btn: { bn: "▶ Start", en: "▶ Start" },
    imp_row: { bn: "টি", en: "entries" }, imp_empty: { bn: "ফাইল খালি", en: "File empty" },
    imp_excel: { bn: "⏳ Excel পড়ছি…", en: "⏳ Reading Excel…" }, imp_excel_fail: { bn: "Excel পড়া গেল না", en: "Could not read Excel" },
    imp_sheet: { bn: "⏳ Sheet আনছি…", en: "⏳ Fetching Sheet…" }, imp_login: { bn: "লগইন/অ্যাক্সেস দরকার (শিটটি পাবলিক তো?)", en: "Login/access needed (is the sheet public?)" }, imp_fail: { bn: "আনা গেল না", en: "Could not fetch" }, imp_badlink: { bn: "লিংক ঠিক নয়", en: "Invalid link" },
    e_need: { bn: "spid বা program দাও", en: "give spid or program" }, e_pw: { bn: "Program Wise data নেই (redirect/ভুল spid?)", en: "No Program Wise data (redirect/wrong spid?)" }, e_perm: { bn: "search permission নেই", en: "no search permission" }, e_regspid: { bn: "এই সারিতে Reg আর Student PID একই সংখ্যা — এক ঘরের নম্বরই দুই ঘরে বসে গেছে কিনা দেখো (কলাম উল্টে দিলেও এই সারিতে কিছু বদলাত না)", en: "Reg and Student PID are the same number on this row — check one value has not been pasted into both cells (swapping the columns would change nothing here)" },
    results_h: { bn: "ফলাফল", en: "Results" }, ready: { bn: "প্রস্তুত", en: "Ready" },
    t_ok: { bn: "মিলেছে", en: "Matched" }, t_no: { bn: "অমিল", en: "Mismatch" }, t_cw: { bn: "CW ফাঁকা", en: "CW Empty" }, t_zero: { bn: "Zero Pay", en: "Zero Pay" }, t_stu: { bn: "Total Problem", en: "Total Problem" }, t_nf: { bn: "Program পাওয়া যায়নি", en: "Program Not Found" }, 
    tt_prob: { bn: "অমিল + CW ফাঁকা + Program পাওয়া যায়নি + লোড এরর — সব মিলিয়ে (Reg + Student PID ধরে)। Zero Pay এতে নেই — টাকাই ওঠেনি, মেলানোর কিছু নেই", en: "Mismatch + CW empty + Program not found + Load error, all together (by Reg + Student PID). Zero Pay is not in it — no money was ever taken, so there is nothing to reconcile" },
    f_all: { bn: "সব", en: "All" }, f_no: { bn: "শুধু অমিল", en: "Mismatch" }, f_ok: { bn: "শুধু মিলেছে", en: "Matched" }, f_cw: { bn: "শুধু CW ফাঁকা", en: "CW Empty" }, f_zero: { bn: "Zero Pay", en: "Zero Pay" }, f_nf: { bn: "Program পাওয়া যায়নি", en: "Program Not Found" },
    pill_ok: { bn: "✓ মিলেছে", en: "✓ Matched" }, pill_no: { bn: "✕ অমিল", en: "✕ Mismatch" }, pill_cw: { bn: "CW ফাঁকা", en: "CW Empty" }, pill_zero: { bn: "Zero Pay", en: "Zero Pay" }, pill_nf: { bn: "Program পাওয়া যায়নি", en: "Program Not Found" }, pill_error: { bn: "লোড এরর", en: "Load error" },
    /* per minute, and the time still to go. Both are read off the run rather than estimated
       from the setting, because what the setting allows and what the server gives are two
       different numbers and only the second one is the run. */
    p_rate: { bn: "{n}/মিনিট", en: "{n}/min" },
    /* Where a finished run's time actually went. Only said when a phase took long enough to be
       worth explaining — on a short run the three numbers would be noise. */
    p_phases: { bn: "রান {a} · আবার-চাওয়া {b} · সেভ {c}",
      en: "run {a} · re-asking {b} · saving {c}" },
    p_left: { bn: "আর ~{t}", en: "~{t} left" },
    p_verifying: { bn: "যাচাই", en: "Verified" }, p_running: { bn: "চলছে", en: "running" }, p_done: { bn: "শেষ", en: "Done" }, p_input: { bn: "ইনপুট দাও", en: "Enter input" },
    conn_ok: { bn: "✓ লগইন আছে", en: "✓ Logged in" }, conn_no: { bn: "✗ লগইন নেই", en: "✗ Not logged in" }, conn_fail: { bn: "✗ সংযোগ ব্যর্থ", en: "✗ Connection failed" },
    items: { bn: "টি", en: "items" }, stu_checked: { bn: "টি Program যাচাই · মোট", en: "program(s) checked · of" }, stu_of: { bn: "টির মধ্যে", en: "total" },
    d_allmatch: { bn: "সব মিলেছে", en: "all matched" }, d_cwempty: { bn: "Course Wise ফাঁকা (No Data)", en: "Course Wise empty (No Data)" }, d_tries: { bn: "বার চেষ্টা করা হয়েছে", en: "attempts" }, d_zero: { bn: "কোনো Payment হয়নি — সব ঘরে ০, Course Wise ফাঁকা থাকাই স্বাভাবিক", en: "No payment at all — every figure is 0, so an empty Course Wise is expected" },
    d_cwredir: { bn: "Course Wise পাতাটা খুললই না (reg ভুল, নাকি permission নেই?) — Program Wise ঠিকই এসেছে", en: "Course Wise page did not open (wrong reg, or no permission?) — Program Wise loaded fine" },
    d_cwnotable: { bn: "Course Wise পাতা এসেছে, কিন্তু টেবিলটাই পাওয়া গেল না (permission, নাকি পাতার markup বদলেছে?) — ফাঁকা নয়, কিছুই পড়া হয়নি", en: "Course Wise page loaded but its table was not found (permission, or the page markup changed?) — not empty, nothing was read at all" },
    d_noprog: { bn: "এই Student-এর এমন কোনো Program নেই", en: "This student has no such program" }, d_has: { bn: "· আছে:", en: "· has:" },
    
    sheet_l: { bn: "কোন শিট পড়া হবে", en: "Which sheet to read" },
    sheet_unknown: { bn: "শিটের তালিকা পড়া গেল না — ফাইলের প্রথম worksheet নেওয়া হয়েছে, তাই শিট বাছার বাক্সটা নেই", en: "could not read the workbook’s sheet list — the first worksheet in the file was used, so there is no sheet picker" },
    src_sheet: { bn: "শিট", en: "Sheet" }, src_link: { bn: "Google Sheet", en: "Google Sheet" }, src_paste: { bn: "✎ পেস্ট বক্স", en: "✎ Paste box" },
    mk_do: { bn: "✓ Mark as Matched", en: "✓ Mark as Matched" }, mk_undo: { bn: "↺ Undo", en: "↺ Undo" },
    mk_tip: { bn: "UMS-এ হাতে দেখে ঠিক পেয়েছি — মিলেছে ধরো", en: "Checked by hand in UMS and found correct — treat as matched" },
    mk_tip_undo: { bn: "হাতে-দেওয়া রায় তুলে নাও", en: "Take the manual verdict back" },
    pill_manual: { bn: "✓ মিলেছে · হাতে দেখা", en: "✓ Matched · checked" },
    saved: { bn: "✓ সেভ হয়েছে", en: "✓ Saved" }, checking: { bn: "যাচাই হচ্ছে…", en: "checking…" },
    conn_exp: { bn: "Expected", en: "Expected" }, conn_act: { bn: "Actual", en: "Actual" },
    pause: { bn: "⏸ Pause", en: "⏸ Pause" }, resume: { bn: "▶ Resume", en: "▶ Resume" }, paused: { bn: "⏸ থামানো (Resume চাপো)", en: "⏸ Paused (press Resume)" },
    stopping: { bn: "⏹ থামানো হচ্ছে…", en: "⏹ Stopping…" },
    p_retry: { bn: "{n} টির উত্তর আসেনি — আবার চাইছি (রাউন্ড {r})", en: "{n} unanswered — asking again (round {r})" },
    save_l: { bn: "রান শেষে", en: "When the run ends" },
    save_run: { bn: "ফল সেভ করো", en: "Save the results" },
    save_pick: { bn: "কোথায় সেভ হবে — ফোল্ডার বাছো", en: "Where to save — choose a folder" },
    save_folder: { bn: "প্রতি রানে তারিখ-সময়ের ফোল্ডার", en: "a dated folder per run" },
    save_downloads: { bn: "Downloads / UMS Reconciler / তারিখ-সময়ের ফোল্ডার", en: "Downloads / UMS Reconciler / a dated folder" },
    save_nopicker: { bn: "এই ব্রাউজার ফোল্ডার বাছতে দেয় না — Downloads-এ যাবে", en: "this browser cannot pick a folder — it will go to Downloads" },
    /* Three clauses, and they are the three things worth knowing standing at this switch: what
       is saved, that the page is a button rather than part of it, and where it lands if no
       folder was chosen. The reasons behind each are in the README, which is where a reason
       gets read — under a toggle it is just small grey type nobody finishes. */
    save_hint: { bn: "দুটি ফাইল — Success ও Error আলাদা (নাম: ইনপুট ফাইল/শিট + তারিখ-সময়)। HTML পেজ চাইলে ⬇ HTML Report। ফোল্ডার না বাছলে Downloads-এ যায়।",
      en: "Two files — Success and Error, separately (named by input file / sheet + date-time). For a page, ⬇ HTML Report. No folder → Downloads." },
    save_failed: { bn: "সেভ করা গেল না", en: "could not save" },
    p_saving: { bn: "ফল সেভ করা হচ্ছে…", en: "saving the results…" },
    list_capped: { bn: "নিচে প্রথম {a} টি দেখানো হচ্ছে · মোট {b} টি — পুরোটা HTML / Excel রিপোর্টে আছে", en: "showing the first {a} of {b} below — the HTML and Excel reports carry them all" },
    p_unanswered: { bn: "{n} টিতে উত্তর নেই", en: "{n} unanswered" },
    /* Not "the server is busy" — a busy server refuses, and refusals are counted. This is a
       server answering promptly with a page that has no table on it, for everyone. */
    p_none_answered: { bn: "⚠ {n} টি ({p}%) ছাত্রের উত্তর আসেনি — সার্ভার সাড়া দিচ্ছে কিন্তু টেবিল দিচ্ছে না। লগইন আর ঠিকানা দেখো; আবার চাওয়ার মানে নেই, তাই চাওয়া হয়নি।",
      en: "⚠ {n} students ({p}%) went unanswered — the server replies but has no table on the page. Check the login and the address; asking again would prove nothing, so it was not done." },
    d_noanswer: { bn: "সার্ভার সাড়া দেয়নি — {n} বার চাওয়া হয়েছে, ডেটা নিয়ে কিছুই বলা যায়নি", en: "no answer from the server — asked {n} times; nothing was concluded about the data" },

    /* ---- two-server mode ---- */
    srv_mode: { bn: "দুই সার্ভার মেলাও (Expected ↔ Actual)", en: "Compare two servers (Expected ↔ Actual)" },
    srv_hint: { bn: "একই ছাত্রকে দুই সার্ভারে খুলে ঘরে-ঘরে মিলিয়ে দেখে। দুই সার্ভারেই লগইন লাগবে।", en: "Opens the same student on both servers and compares cell by cell. Log in to both." },
    s_base_l: { bn: "Expected URL (যেটাকে ঠিক ধরা হচ্ছে)", en: "Expected URL (the reference)" },
    base_act_l: { bn: "Actual URL (যেটা যাচাই হবে)", en: "Actual URL (the one being checked)" },
    e_pw_both: { bn: "কোনো সার্ভারেই Program Wise পাওয়া গেল না (ভুল reg/spid?)", en: "No Program Wise on either server (wrong reg/spid?)" },
    s_subtitle: { bn: "Expected ⇄ Actual — একই ছাত্র দুই সার্ভারে, প্রতিটা ঘর মিলিয়ে দেখা", en: "Expected ⇄ Actual — one student on two servers, every cell compared" },
    s_t_ok: { bn: "দুই সার্ভারে এক", en: "Identical" }, s_t_no: { bn: "ডেটা আলাদা", en: "Data differs" },
    s_t_cw: { bn: "Actual-এ সারি নেই", en: "Missing on Actual" }, s_t_zero: { bn: "Actual-এ বাড়তি", en: "Extra on Actual" },
    s_t_nf: { bn: "পাতা পড়া যায়নি", en: "Page not read" },
    s_pill_ok: { bn: "✓ এক", en: "✓ Identical" }, s_pill_no: { bn: "✕ আলাদা", en: "✕ Differs" },
    s_pill_cw: { bn: "Actual-এ নেই", en: "Missing on Actual" }, s_pill_zero: { bn: "Actual-এ বাড়তি", en: "Extra on Actual" },
    s_pill_nf: { bn: "পাতা পড়া যায়নি", en: "Page not read" },
    s_f_ok: { bn: "শুধু এক", en: "Identical" }, s_f_no: { bn: "শুধু আলাদা", en: "Differs" },
    s_f_cw: { bn: "Actual-এ নেই", en: "Missing on Actual" }, s_f_zero: { bn: "Actual-এ বাড়তি", en: "Extra on Actual" },
    s_f_nf: { bn: "পাতা পড়া যায়নি", en: "Page not read" },
    s_d_allmatch: { bn: "দুই সার্ভারে হুবহু এক", en: "identical on both servers" },
    s_tt_prob: { bn: "দুই সার্ভারে যা এক নয় — ডেটা আলাদা + Actual-এ নেই + Actual-এ বাড়তি + পাতা পড়া যায়নি + লোড এরর (Reg + Student PID ধরে)", en: "Everything that is not identical — data differs + missing on Actual + extra on Actual + page not read + load error (by Reg + Student PID)" },
    s_verify_h: { bn: "কোন ছাত্রদের মেলানো হবে", en: "Which students to compare" }
  };
  /* In two-server mode a key with an "s_" twin resolves to the twin. One lookup, so a label that
     means something different across two servers cannot be updated in one place and forgotten in
     the other. */
  function t(k) { const e = (srvMode && DICT["s_" + k]) || DICT[k]; return e ? (e[lang] || e.bn) : k; }
  function applyLang(l) {
    lang = (l === "en") ? "en" : "bn";
    document.querySelectorAll("[data-i18n]").forEach(function (el) { const s = t(el.getAttribute("data-i18n")); if (s != null) el.textContent = s; });
    document.querySelectorAll("[data-ph]").forEach(function (el) { const s = t(el.getAttribute("data-ph")); if (s != null) el.setAttribute("placeholder", s); });
    /* a tooltip is the third thing an element can say, and an icon-only button has nothing else */
    document.querySelectorAll("[data-title]").forEach(function (el) { const s = t(el.getAttribute("data-title")); if (s != null) el.setAttribute("title", s); });
    const b = $("lang"); if (b) b.textContent = (lang === "bn" ? "EN" : "BN");
    /* The import summary is a sentence built at import time out of counts and the file's name;
       there is nothing to translate it back from, so switching language clears it. The count it
       carried is still on the card's badge, which updateCount() repaints below. */
    const imp = $("impNote"); if (imp) imp.innerHTML = "";
    /* the reachability pills are written by JS (no data-i18n), so repaint them in the new language */
    if (self.APP.crm) self.APP.crm.setConn(self.APP.crm.getConn());
    if (self.APP.adm) self.APP.adm.setConn(self.APP.adm.getConn());
    if (self.APP.fn && self.APP.fn.relang) self.APP.fn.relang();
    if (self.APP.cc && self.APP.cc.relang) self.APP.cc.relang();
    if (self.APP.exam && self.APP.exam.relang) self.APP.exam.relang();
    const pv = $("preview"); if (pv) pv.removeAttribute("data-col"); // force head rebuild in the new language
    /* Everything whose words are written by JS rather than by a data-i18n node has to be
       repainted here too, or it keeps the language it was first drawn in. paintSaveRow() runs
       during wire(), before the stored language is applied, so the save line stayed Bengali under
       an English interface. */
    updateCount(); rerenderList(); renderPreview(); paintRerun(); paintConn(); paintSaveRow();
    if (self.APP.crm) self.APP.crm.render();
    measureTop();   // the words in the topbar just changed, and so may its height
  }

  // ---------- scrape ----------
  // Column naming, money parsing and table reading all live in reconcile.js (the CLI's parse.js).
  function scrape(table, type) { return U.parseTable(table, type === "course" ? "cw" : "pw"); }
  /* The header region of a table fragment: <thead> when there is one, else the first few rows —
     the same region content.js reads off the live DOM. Row one alone was not enough: a search or
     filter row, a grouped header, or a DataTables split header pushes the real labels below it,
     and the old test (row one must hold mrn AND current due AND received) then missed the table
     entirely. The student came back "Program পাওয়া যায়নি" while the in-page panel, which already
     scored the region, read the very same page. */
  /* The header, as TEXT — which is what content.js hands headScore() from a rendered page.
     Handing it markup instead meant also searching tag names and attribute values, so a table
     whose header reads "Sl. Reg Date Course" but whose markup carries data-col="current due" and
     class="received" scored 0 in the panel and 4 here: the same page, a different table read, and
     two different reports about one student. */
  function headOf(frag) {
    const th = frag.match(/<thead[\s\S]*?<\/thead>/i);
    const part = th ? th[0] : (frag.match(/(?:<tr[\s\S]*?<\/tr>\s*){1,3}/i) || [""])[0];
    return part.replace(/<[^>]*>/g, " ");
  }
  function sliceTable(html, type) {
    if (type === "course") { const i = html.indexOf('id="courseWisePaymentTable"'); if (i < 0) return null; const s = html.lastIndexOf("<table", i), e = html.indexOf("</table>", i); return (s >= 0 && e >= 0) ? html.slice(s, e + 8) : null; }
    // best-scoring table wins, exactly as in content.js findTable() — U.headScore is shared
    let idx = 0, best = null, bestScore = 0;
    while (true) {
      const s = html.indexOf("<table", idx); if (s < 0) break;
      const e = html.indexOf("</table>", s); if (e < 0) break;
      const frag = html.slice(s, e + 8);
      const sc = U.headScore(headOf(frag));
      if (sc > bestScore) { bestScore = sc; best = frag; }
      idx = e + 8;
    }
    return best;
  }
  function parseFrag(frag) { return frag ? new DOMParser().parseFromString(frag, "text/html").querySelector("table") : null; }

  /* Waiting is not failing. A request that times out, is refused, or comes back 5xx/429/408 has
     said nothing about the student, so it is asked again — with a growing jittered pause, and
     honouring Retry-After when the server sends one. Only a real reply, or Stop, ends the loop.

     The per-request timeout is what keeps a run moving: without it one socket that goes quiet
     holds its worker for as long as the browser allows, and at 25 workers a handful of those is
     the whole run stopped. It aborts THAT request only — run.ac stays the user's Stop button. */
  async function fetchHtml(url) {
    let last;
    for (let a = 0; a < NET_TRIES; a++) {
      const ac = (typeof AbortController !== "undefined") ? new AbortController() : null;
      const stopIt = function () { if (ac) try { ac.abort(); } catch (e) {} };
      const runSig = (run && run.ac) ? run.ac.signal : null;
      if (runSig && ac) { if (runSig.aborted) stopIt(); else runSig.addEventListener("abort", stopIt); }
      let timer = null, timedOut = false;
      if (ac) timer = setTimeout(function () { timedOut = true; stopIt(); }, reqTimeout(a));
      try {
        const r = await fetch(url, { credentials: "include", signal: ac ? ac.signal : undefined });
        if (r.status >= 500 || r.status === 429 || r.status === 408) {
          netPressure(true);
          last = new Error("HTTP " + r.status);
          /* On the last attempt hand the response back rather than throwing: the caller can still
             tell a redirect from a table, and a 503 body is at least a fact about the page. */
          if (a < NET_TRIES - 1) { await backoff(a, r.headers.get("retry-after")); continue; }
          return { html: await r.text(), redirected: r.redirected, status: r.status, ok: r.ok };
        }
        netPressure(false);
        return { html: await r.text(), redirected: r.redirected, status: r.status, ok: r.ok };
      } catch (e) {
        // Stop is the user's decision, not a slow server — it is never retried
        if (run && run.stop) { const a2 = new Error("stopped"); a2.name = "AbortError"; throw a2; }
        if (e && e.name === "AbortError" && !timedOut) throw e;
        netPressure(true);
        last = timedOut ? new Error("timeout after " + Math.round(reqTimeout(a) / 1000) + "s") : e;
        if (a < NET_TRIES - 1) await backoff(a);
      } finally {
        if (timer) clearTimeout(timer);
        if (runSig && ac) try { runSig.removeEventListener("abort", stopIt); } catch (e) {}
      }
    }
    throw last || new Error("fetch failed");
  }
  function pwUrl(reg, spid, b) { return payBase(b) + "HistoryOfPayment?studentProgramId=" + encodeURIComponent(spid) + "&programId=0&sessionId=0&stdRollOrRegistrationNo=" + encodeURIComponent(reg); }
  function cwUrl(reg, spid, b) { return payBase(b) + "HistoyOfPaymentCourseWise?studentProgramId=" + encodeURIComponent(spid) + "&stdRollOrRegistrationNo=" + encodeURIComponent(reg); }

  /* Has the Course Wise side given a real answer yet? A table with rows, or a table that says
     "No Data" in so many words, is settled — the server has spoken. A redirect, or a page with no
     table in it, is not an answer at all; nothing was read, so there is nothing to conclude. */
  function cwSettled(c, cw) {
    if (c.redirected) return false;
    if (!cw || !cw.ok) return false;
    return cw.rows.length > 0 || cw.noData === true;
  }

  async function testOne(reg, spid) {
    // Fetch both pages at once — the two round-trips overlap instead of running back-to-back.
    const pP = fetchHtml(pwUrl(reg, spid)), pC = fetchHtml(cwUrl(reg, spid));
    const p = await pP;
    const pw = scrape(parseFrag(sliceTable(p.html, "program")), "program");
    if (!pw || !pw.ok || !pw.rows.length) { pC.catch(function () {}); return { kind: "error", msg: t("e_pw"), notFound: true }; }
    /* Program Wise came back, so this student loaded fine — only the Course Wise side produced
       nothing. Calling that a Load Error put it in the wrong bucket and made it look like a
       connection problem worth retrying; it belongs with the other students whose Course Wise
       side is empty, where the Program Wise receipts are still listed and still checkable. */
    let c = await pC;
    let cTable = c.redirected ? null : parseFrag(sliceTable(c.html, "course"));
    let cw = cTable ? scrape(cTable, "course") : null;

    /* Wait for the Course Wise side to actually arrive. "Nothing came back" has two very different
       meanings, and only one of them is an answer: a table that is present and says No Data is the
       server's final word, while a page that redirected — or that arrived without the table in it
       at all — means nothing was ever read. The in-page panel already waits for the table to show
       up (content.js captureWhenReady); the batch runner took the first reply and filed the
       student under CW ফাঁকা for good, so a slow session or a half-built response became a
       permanent verdict. Unread answers are fetched again, twice, with a growing pause.
       A settled No Data is never re-requested — a run holds hundreds of them. */
    let cwTries = 1;
    while (cwTries < CW_TRIES && !cwSettled(c, cw)) {
      await backoff(cwTries - 1);
      try { c = await fetchHtml(cwUrl(reg, spid)); }
      catch (e) { if (e && e.name === "AbortError") throw e; break; }   // Stop pressed
      cTable = c.redirected ? null : parseFrag(sliceTable(c.html, "course"));
      cw = cTable ? scrape(cTable, "course") : null;
      cwTries++;
    }
    const cwEmpty = !cw || !cw.ok || cw.rows.length === 0;
    /* Three different things used to arrive as one "Course Wise ফাঁকা (No Data)":
         redirected   → the page never opened (wrong reg / no permission)
         no table     → the page opened, but #courseWisePaymentTable was not in it
         no rows      → the table is there and genuinely says No Data — the only benign one
       Only the last needs no action, and the middle one is not "empty" at all: nothing was ever
       read. Told apart, a run's largest bucket says which of the three each student is. */
    const cwNoTable = !c.redirected && !cTable;
    const cwData = (cw && cw.ok) ? cw : { ok: true, rows: [], cols: {}, totalRow: null, noData: true };
    return { kind: "done", pw: pw, cw: cwData, cwEmpty: cwEmpty, cwRedirect: !!c.redirected,
      cwNoTable: cwNoTable, cwTries: cwTries, result: U.compare(pw, cwData, { tolerance: tol }) };
  }

  /* Both pages of ONE server, with the same wait for Course Wise the single-server path uses:
     a redirect or a table-less page is not an answer, so it is asked again before being believed. */
  async function fetchTables(base, reg, spid) {
    const pP = fetchHtml(pwUrl(reg, spid, base)), pC = fetchHtml(cwUrl(reg, spid, base));
    let p;
    try { p = await pP; } catch (e) { pC.catch(function () {}); throw e; }
    const pwT = p.redirected ? null : parseFrag(sliceTable(p.html, "program"));
    const pw = pwT ? scrape(pwT, "program") : null;
    let c = null;
    try { c = await pC; } catch (e) { if (e && e.name === "AbortError") throw e; }
    let cw = (c && !c.redirected) ? scrape(parseFrag(sliceTable(c.html, "course")), "course") : null;
    let tries = 1;
    /* Asking again is for a Course Wise page that has not finished being built — a real answer
       is a moment away, and the ladder waits for it. It is not for a server that has stopped
       producing pages: when THIS server gave no Program Wise table either, the two blanks have
       one cause — the session, the permission, or a student it does not hold — and no amount of
       asking for the other page will change it.

       Walking the ladder anyway costs 0.8 + 1.6 + 3.2 + 6.4 + 12.8 seconds of waiting and five
       more requests, per student, at the exact moment the server is least able to serve them;
       then sweepUnanswered() takes every one of them round again. Measured on ten students with
       one side blind: 354 seconds and 36 requests each, against 0.2 seconds and 4.

       The single-server path has always done this — testOne() returns the moment Program Wise
       comes back without a table, and never opens the Course Wise loop. This is the two-server
       path catching up with it. */
    const serverIsAnswering = !!(pw && pw.ok);
    while (serverIsAnswering && tries < CW_TRIES && !(c && cwSettled(c, cw))) {
      await backoff(tries - 1);
      try { c = await fetchHtml(cwUrl(reg, spid, base)); }
      catch (e) { if (e && e.name === "AbortError") throw e; break; }
      cw = c.redirected ? null : scrape(parseFrag(sliceTable(c.html, "course")), "course");
      tries++;
    }
    /* { ok: false } is "nothing was read", which compareServers() reports as its own finding
       rather than as a difference — a page that never arrived proves nothing about the data. */
    return { pw: (pw && pw.ok) ? pw : { ok: false }, cw: (cw && cw.ok) ? cw : { ok: false }, tries: tries };
  }

  async function testOneServers(reg, spid) {
    /* allSettled, not Promise.all: the second server's failure must still be handled even when the
       first one throws first, or a run leaves unhandled rejections behind it. */
    const got = await Promise.allSettled([fetchTables(baseUrl, reg, spid), fetchTables(baseUrl2, reg, spid)]);
    const bad = got.filter(function (x) { return x.status === "rejected"; })[0];
    if (bad) throw bad.reason;
    const exp = got[0].value, act = got[1].value;
    /* Neither server knows this pair — that is a wrong reg/spid, not a difference between them. */
    if (!exp.pw.ok && !act.pw.ok) return { kind: "error", msg: t("e_pw_both"), notFound: true };
    return { kind: "done", srv: true, exp: exp, act: act,
      cwTries: Math.max(exp.tries, act.tries),
      result: U.compareServers(exp, act, { tolerance: tol }) };
  }

  // ---------- reg → program resolve ----------
  async function getToken() {
    if (_token != null) return _token;
    try { const r = await fetchHtml(payBase() + "PaymentHistory"); const m = r.html.match(/name="__RequestVerificationToken"[^>]*value="([^"]+)"/); _token = m ? m[1] : ""; }
    catch (e) { _token = ""; }
    return _token;
  }
  async function resolvePrograms(reg) {
    const tok = await getToken();
    const headers = { "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" };
    if (tok) headers["RequestVerificationToken"] = tok;
    const r = await fetch(payBase() + "GenerateStudentProgramDetails", { method: "POST", credentials: "include", headers: headers, body: "stdRollOrRegistrationNo=" + encodeURIComponent(reg) + "&isWithInactive=true&isPaymentHistory=true" });
    const html = await r.text();
    if (r.redirected || /Permission Denied|PermissionDenied/i.test(html)) throw new Error(t("e_perm"));
    const doc = new DOMParser().parseFromString(html, "text/html");
    return [].slice.call(doc.querySelectorAll("#DataGrid tbody tr")).map(function (tr) {
      const tds = tr.querySelectorAll("td"); const a = tr.querySelector('a[href*="studentProgramId="]');
      let spid = ""; if (a) { const m = a.getAttribute("href").match(/studentProgramId=(\d+)/); if (m) spid = m[1]; }
      return { program: tds[1] ? tds[1].textContent.trim() : "", session: tds[2] ? tds[2].textContent.trim() : "", spid: spid };
    }).filter(function (x) { return x.spid; });
  }
  function norm(s) { return String(s || "").toLowerCase().replace(/\s+/g, " ").trim(); }
  function matchEntry(list, e) {
    const wp = norm(e.program), ws = norm(e.session || "");
    if (ws) { const h = list.find(function (p) { return norm(p.program) === wp && norm(p.session) === ws; }); if (h) return h; }
    return list.find(function (p) { return norm(p.program) === wp; })
      || list.find(function (p) { return norm(p.program).indexOf(wp) >= 0 || wp.indexOf(norm(p.program)) >= 0; }) || null;
  }

  function buildStudents(entries) {
    const map = {}; const order = [];
    entries.forEach(function (e) {
      if (!map[e.reg]) { map[e.reg] = { reg: e.reg, items: [], _resolved: null, results: [] }; order.push(e.reg); }
      map[e.reg].items.push({ program: e.program, session: e.session, spid: e.spid });
    });
    return order.map(function (r) { return map[r]; });
  }

  // ---------- run ----------
  // the CLI's runner.js ladder: error → Course Wise empty → errors → warnings → clean
  /* Two-server verdict, most serious first. A page that was never read outranks everything, since
     nothing was measured; then a row that did not survive the move, then a cell that changed,
     then a row that appeared out of nowhere. Same six buckets as the single-server run, so the
     tiles, the filter, the re-run button and the exports all work untouched — only the labels
     change (see the s_ entries in DICT). */
  function statusOfSrv(out) {
    const r = out.result, has = {};
    (r.errors || []).forEach(function (e) { has[e.kind] = 1; });
    if (has.srvside) return "nf";
    if (!r.errors.length) return "ok";
    if (has.srvlost) return "cw";
    if (has.srvcell || has.srvtext || has.srvcol) return "no";
    if (has.srvextra) return "zero";
    /* a row missing (or extra) that carries NO money is financially identical — the servers agree on
       every taka, only a moneyless row differs — so it is not a problem: filed clean, not as an error.
       (classifyServers keeps the srvempty headline for the detail; this is just the tile/colour.)
       Checked last, after every money finding, and only recognised kinds reach it — an unknown finding
       still falls through to "no". */
    if (has.srvempty) return "ok";
    return "no";
  }
  function statusOf(out) {
    // no Program Wise rows means the program was not found for this reg/spid — its own bucket,
    // not a load error and not a reconciliation failure
    if (out.kind === "error") return out.notFound ? "nf" : "error";
    if (out.srv) return statusOfSrv(out);
    const r = out.result;
    /* No payment was ever made: Program Wise has rows but every figure on them is 0, so Course
       Wise having nothing is the correct outcome, not a gap. It used to sit inside CW ফাঁকা and
       be counted as a problem — it is neither. compare() already tells them apart. */
    if (r.zeroPayment) return "zero";
    if (out.cwEmpty || r.emptyCourseWise) return "cw";
    if (r.errors.length) return "no";
    return "ok";
  }
  /* Course Wise is re-fetched while it has not really answered, so a line that still reports it
     empty should say the waiting happened — otherwise "try again" is the first thing anyone thinks. */
  function tries(out) { return out.cwTries > 1 ? " (" + out.cwTries + " " + t("d_tries") + ")" : ""; }
  // one-line headline for the on-screen list; the export keeps the full itemDetail()
  function shortLine(st, out) {
    if (out.kind === "error") return out.msg;
    if (out.srv) return U.summaryServers(out.result);
    if (st === "ok") return t("d_allmatch");
    if (st === "zero") return U.summary(out.result) || t("d_zero");
    // summary() reports "Course Wise ফাঁকা", which hides both the page never opening and its table
    // never being found — but Program Wise was still read and checked, so keep whatever it found
    if (st === "cw" && out.cwRedirect) return t("d_cwredir") + tries(out) + U.pwFindings(out.result);
    if (st === "cw" && out.cwNoTable) return t("d_cwnotable") + tries(out) + U.pwFindings(out.result);
    return U.summary(out.result) || itemDetail(st, out);
  }
  function itemDetail(st, out) {
    if (out.kind === "error") return out.msg;
    if (out.srv) {
      const rs = out.result;
      if (!rs.errors.length) return U.summaryServers(rs);
      const cs = U.classifyServers(rs), ps = [];
      if (cs) ps.push(cs.label + (cs.why ? " (" + cs.why + ")" : ""));
      rs.errors.forEach(function (e, i) { ps.push((i + 1) + ") " + U.shortError(e)); });
      (rs.notes || []).forEach(function (nt) { ps.push(nt.detail); });
      return ps.join("   ");
    }
    if (st === "ok") return t("d_allmatch");
    const r = out.result; const parts = [];
    if (st === "zero") return t("d_zero");
    if (st === "cw") {
      // "did not open", "table not found" and "opened but empty" all land here, and each needs a
      // different fix — only the last one is benign
      parts.push((out.cwRedirect ? t("d_cwredir") : out.cwNoTable ? t("d_cwnotable") : t("d_cwempty")) + tries(out));
      /* Course Wise being empty stops the two pages being compared — it does not stop Program
         Wise being checked, and compare() does check it (§3.5, due chain, row sanity, row order).
         Those findings were computed and then dropped right here, so the largest bucket of a run
         exported a Details column saying only "Course Wise ফাঁকা". Numbered, like the other rows. */
      (r.errors || []).forEach(function (e, i) { parts.push((i + 1) + ") " + U.shortError(e)); });
      (r.notes || []).forEach(function (n) { parts.push(n.detail); });
      return parts.join(" | ");
    }
    const cat = r.errors.length ? U.classify(r) : null;
    // label alone reads as jargon in an exported sheet, so carry the plain-words line with it
    if (cat) parts.push(cat.label + (cat.why && !cat.selfEvident ? " (" + cat.why + ")" : ""));
    /* numbered, so a cell holding six findings can be read; "✕ … · ✕ …" ran together */
    (r.errors || []).forEach(function (e, i) { parts.push((i + 1) + ") " + U.shortError(e)); });
    U.shortWarnings(r.warnings).forEach(function (w) { parts.push("⚠ " + w); });
    /* No status function returns "warn" any more, so the fallback this used to have could not
       be reached — and the phrase it reached for was never translated. */
    return parts.join("   ");
  }

  /* prior: the result being re-asked about, if this is a sweep round — its attempt count carries
     forward so the line can say how many times the server was actually asked, not how many times
     the last round asked. */
  async function processItem(stu, item, prior) {
    let spid = item.spid;
    if (!spid) {
      if (!item.program) return { st: "error", detail: t("e_need"), spid: "" };
      if (!stu._resolved) { try { stu._resolved = await resolvePrograms(stu.reg); } catch (e) { return { st: "error", detail: String(e.message || e), spid: "" }; } }
      const m = matchEntry(stu._resolved, item);
      if (!m) return { st: "nf", detail: t("d_noprog") + (stu._resolved.length ? " " + t("d_has") + " " + stu._resolved.map(function (x) { return x.program; }).join(", ") : ""), spid: "" };
      spid = m.spid;
    }
    /* Equal numbers are a hint, not a verdict — see the note on e_regspid. The student is checked
       like any other; the hint is added below only if UMS then has no such programme, which is
       where it explains something. */
    const regEqSpid = String(spid).trim() === String(stu.reg).trim();
    /* A load failure is the session or the network, not the data, so it retries itself — twice
       more, with a growing pause. There is no Load error tile to press ⟳ on any more (the slot is
       Zero Pay now), and a fault that clears on its own should never have needed a person.
       fetchHtml() already retries a 5xx/429 inside one attempt; this covers the whole student. */
    let out, attempts = 0;
    for (let a = 0; a < ITEM_TRIES; a++) {
      attempts = a + 1;
      try { out = srvMode ? await testOneServers(stu.reg, spid) : await testOne(stu.reg, spid); break; }
      catch (e) {
        out = { kind: "error", msg: String((e && e.message) || e) };
        if (e && e.name === "AbortError") break;      // Stop was pressed — do not keep trying
        if (a < ITEM_TRIES - 1) await backoff(a);
      }
    }
    const st = statusOf(out);
    const cat = (out.result && out.result.errors && out.result.errors.length)
      ? (out.srv ? U.classifyServers(out.result) : U.classify(out.result)) : null;
    /* Keep the raw cells of anything that still needs a person. Arguing about whether a receipt is
       really a mismatch takes the actual numbers off both pages, and pulling those out of UMS by
       hand — one student at a time, eleven columns each — is where the day goes. They are already
       parsed and in memory; holding them costs a couple of KB per flagged student and nothing at
       all for the clean ones, which are the overwhelming majority. */
    const raw = (notOk(st) && out.kind === "done")
      ? (out.srv
        ? U.rawTextServers(out.exp, out.act, { spid: spid, reg: stu.reg,
          expUrl: pwUrl(stu.reg, spid), actUrl: pwUrl(stu.reg, spid, baseUrl2) })
        : U.rawText(out.pw, out.cw, { spid: spid, reg: stu.reg })) : "";
    const res0 = { st: st, detail: shortLine(st, out), detailFull: itemDetail(st, out),
      why: cat ? cat.why : "", whySelf: !!(cat && cat.selfEvident), raw: raw,
      spid: spid, program: item.program || "" };
    /* Say it on the line. "লোড এরর" alone reads as a fact about the student; what happened is that
       the server was asked N times and never replied, and the difference decides whether anyone
       goes and looks at the data or at the network. */
    /* …and here, where it is the likeliest explanation for a programme UMS says it does not have.
       On a student who checks out fine it is said nowhere, because there is nothing to explain. */
    if (regEqSpid && out.notFound) {
      res0.detail += " · " + t("e_regspid");
      if (res0.detailFull) res0.detailFull += " · " + t("e_regspid");
    }
    res0.unanswered = unanswered(out);
    res0.tried = ((prior && prior.tried) || 0) + attempts;
    if (res0.unanswered) res0.detail += " · " + t("d_noanswer").replace("{n}", res0.tried);
    applyManual(res0, stu.reg);
    return res0;
  }

  /* Did the servers actually answer about this student?
     A table with rows is an answer. A table that says No Data is an answer — the server has spoken.
     A page that never arrived, was redirected away, or came back without its table is NOT: nothing
     was read, so nothing can be concluded, and the verdict on screen would be about the network
     while reading as a verdict about the money. Everything marked here goes back into the queue —
     see sweepUnanswered(). */
  function unanswered(out) {
    if (!out || out.kind === "error") return true;
    if (out.notFound) return true;    // Program Wise produced no table — could be the server, not the id
    if (out.srv) return (((out.result || {}).errors) || []).some(function (e) { return e.kind === "srvside"; });
    return !!(out.cwRedirect || out.cwNoTable);
  }
  function countUnanswered() {
    let k = 0;
    students.forEach(function (stu) {
      (stu.results || []).forEach(function (x) { if (x.res && x.res.unanswered) k++; });
    });
    return k;
  }

  /* Rounds of asking again, with a growing pause between them, for every student the servers never
     answered about. A run is not finished while any of them is outstanding — a slow server is
     allowed to delay the result, never to decide it.

     It ends when there is nothing left, when Stop is pressed, or when two whole rounds in a row
     change nothing — at that point the server is saying no rather than saying nothing, and the
     line says exactly that, with the number of attempts behind it, instead of pretending. */
  /* One case the rounds cannot help with, and it is the expensive one.

     If a large share of the sheet came back unanswered while the servers were answering
     promptly — no timeouts, no 5xx, pressure at zero — then nothing is struggling. The pages
     are arriving and the tables are not on them, which is a session that has expired, a
     permission, or an address: one cause, shared by every row it touches, and unchanged by
     asking again.

     Flakiness does not look like this. A server that is dropping requests refuses them —
     timeouts, 5xx, 429 — and every refusal is counted into pressure, so pressure at zero is
     what separates a server that cannot keep up from one that is answering and saying nothing.
     That, rather than the share, is what this rests on.

     A QUARTER, not all of them. "All" was the first version of this rule and it was too narrow
     to catch the run that prompted it: 798,950 students, 351,335 of them blank — 44%, so the
     guard held its peace and the sweep spent four and a half hours, 63% of the whole run,
     re-asking 351,335 students and rescuing none of them. Below a quarter the rounds still run:
     that is the per-student flakiness they exist for.

     Nothing is lost by declining. The answers that did arrive are kept and reported, the count
     is on the finished line, and a login fixed in a minute costs one more run rather than a
     morning of asking a healthy server for pages it has already refused. */
  const SWEEP_POINTLESS = 0.25;
  function mostlyUnanswered() {
    return T.total >= 20 && !pressure && countUnanswered() >= T.total * SWEEP_POINTLESS;
  }
  async function sweepUnanswered(t0) {
    if (mostlyUnanswered()) return;   // …the finished line says so, where it will still be read
    let barren = 0;
    for (let round = 1; round <= SWEEP_ROUNDS && run && !run.stop; round++) {
      const jobs = [];
      students.forEach(function (stu) {
        (stu.results || []).forEach(function (x) { if (x.res && x.res.unanswered) jobs.push({ stu: stu, slot: x }); });
      });
      if (!jobs.length) return;
      $("prog").textContent = "⏳ " + t("p_retry").replace("{n}", jobs.length).replace("{r}", round) +
        " · ⏱ " + mmss(Date.now() - t0);
      await sleep(Math.min(2000 * round, 15000));
      if (run.stop) return;
      let fixed = 0, next = 0, done = 0;
      const tick = function () {
        $("prog").textContent = "⏳ " + t("p_retry").replace("{n}", jobs.length).replace("{r}", round) +
          " · " + done + "/" + jobs.length + " · ⏱ " + mmss(Date.now() - t0);
      };
      async function worker() {
        while (!run.stop) {
          const i = next++; if (i >= jobs.length) return;
          const j = jobs[i];
          await breathe();
          if (run.stop) return;
          let res;
          // a re-ask that itself blows up must not lose the slot — keep what was there
          try { res = await processItem(j.stu, j.slot.item, j.slot.res); }
          catch (e) { res = j.slot.res; }
          if (run.stop) return;
          if (!res.unanswered) fixed++;
          j.slot.res = res;
          done++; tick();
        }
      }
      /* Half the usual parallelism: the server has already shown it cannot keep up, and asking
         harder is what put these here. */
      await Promise.all(Array.from({ length: Math.min(Math.max(1, Math.ceil(conc / 2)), jobs.length) },
        function () { return worker(); }));
      recountAll(); paintTiles(); rerenderList(); applyFilterAll();
      barren = fixed ? 0 : barren + 1;
      /* Give up only when the server is answering normally and STILL has nothing for these. While
         it is visibly struggling (pressure > 0), a round that fixed nothing says nothing about the
         data either — it says the server is busy, which is the one case the sweep exists for. */
      if (barren >= 3 && !pressure) return;
    }
  }

  /* Total Problem = everything that still needs a person. "ok" is clean; so is "zero" — a student
     who never paid has nothing to reconcile, and counting them as problems put hundreds of
     perfectly ordinary records on the work list. */
  /* "zero" is Zero Pay on a single-server run — nothing to reconcile, so not a problem. On a
     two-server run the same slot holds "Actual has a row Expected never had", which very much is
     one, so the exemption does not carry over. */
  const notOk = function (st) { return srvMode ? st !== "ok" : (st !== "ok" && st !== "zero"); };
  /* Findings a person has gone to UMS, checked by hand, and judged correct. Kept against the
     exact wording of the finding they cleared: if the rules change, or the receipt does, the
     signature stops matching and the student comes back for a fresh look rather than staying
     silently cleared. Keyed by Reg + Student PID, the same pair everything else counts on. */
  let manualOk = {};
  const manualKey = function (reg, spid) { return reg + "|" + spid; };
  function saveManual() { try { chrome.storage.local.set({ manualOk: manualOk }); } catch (e) {} }
  /* A cleared finding still IS the finding — the detail stays, so the report never pretends the
     receipt was clean. Only the verdict moves, and `manual` says who moved it. */
  function applyManual(res, reg) {
    if (!notOk(res.st)) return res;
    if (manualOk[manualKey(reg, res.spid)] !== res.detail) return res;
    res.manualOf = res.st; res.st = "ok"; res.manual = true;
    return res;
  }
  function markStudent(stu, undo) {
    (stu.results || []).forEach(function (x) {
      const k = manualKey(stu.reg, x.res.spid);
      if (undo) {
        if (!x.res.manual) return;
        x.res.st = x.res.manualOf; x.res.manual = false; delete x.res.manualOf;
        delete manualOk[k];
      } else {
        if (!notOk(x.res.st)) return;
        x.res.manualOf = x.res.st; x.res.st = "ok"; x.res.manual = true;
        manualOk[k] = x.res.detail;      // the exact finding this verdict answers
      }
    });
    saveManual(); recountAll(); paintTiles(); rerenderList(); applyFilterAll();
  }
  const T = { ok: 0, no: 0, cw: 0, zero: 0, nf: 0, err: 0, stu: 0, done: 0, total: 0 };
  /* which counter a verdict belongs to — one definition, so the tally can be moved both ways */
  const tileKey = function (st) {
    return (st === "ok" || st === "no" || st === "cw" || st === "zero" || st === "nf") ? st : "err";
  };
  function bumpTile(st) { T[tileKey(st)]++; if (notOk(st)) T.stu++; }
  function dropTile(st) { T[tileKey(st)]--; if (notOk(st)) T.stu--; }
  function paintTiles() {
    $("t-ok").textContent = T.ok; $("t-no").textContent = T.no;
    $("t-cw").textContent = T.cw; $("t-stu").textContent = T.stu; $("t-nf").textContent = T.nf;
    if ($("t-zero")) $("t-zero").textContent = T.zero;
    /* Every failing bucket rolled into one number, on the same Reg + PID basis as the rest, so
       this tile is always their sum — if it ever is not, something above is miscounting. */
    const probTile = document.querySelector('.tile[data-f="prob"]');
    if (probTile) probTile.title = t("tt_prob");
    paintRerun();
  }

  /* Re-run just one bucket. A load error is usually the session or the network, not the data —
     re-running only those beats starting the whole sheet again. Works for any tile. */
  function pickByStatus(st) {
    const out = [];
    students.forEach(function (stu) {
      (stu.results || []).forEach(function (x) {
        const hit = st === "prob" ? notOk(x.res.st) : x.res.st === st;
        if (hit) out.push({ stu: stu, slot: x });
      });
    });
    return out;
  }
  function recountAll() {
    ["ok", "no", "cw", "zero", "nf", "err", "stu"].forEach(function (k) { T[k] = 0; });
    /* A student is one Reg + Student PID pair (that is the key duplicates are dropped on at
       import), so a Reg listed against two programs is two students here. Counting by Reg alone
       made this tile read one short of the buckets above it. */
    students.forEach(function (stu) {
      (stu.results || []).forEach(function (x) {
        bumpTile(x.res.st);
      });
    });
  }
  /* The tally already knows how many are in each bucket, so ask it. This used to call
     pickByStatus() once per ⟳ button — six walks of every student and every result, each BUILDING
     AN ARRAY of the matches only to read .length off it — and paintTiles() calls it on every
     repaint, about eight times a second. At 100,000 students that measured 30 ms a repaint: a
     quarter of the main thread spent counting things it had just finished counting, which is
     thread the run needs to dispatch its fetches. */
  const bucketCount = function (st) { return st === "prob" ? T.stu : (st === "error" ? T.err : T[st] || 0); };
  function paintRerun() {
    const busy = !!run;
    [].slice.call(document.querySelectorAll(".rr")).forEach(function (b) {
      const st = b.getAttribute("data-rr");
      const n = bucketCount(st);
      b.disabled = busy || n === 0;
      b.title = busy ? t("rr_busy") : (n ? n + " " + t("rr_run") : t("rr_none"));
    });
  }
  async function rerunStatus(st) {
    if (run) return;
    const jobs = pickByStatus(st);
    if (!jobs.length) return;
    run = { stop: false, paused: false, ac: (typeof AbortController !== "undefined" ? new AbortController() : null) };
    $("run").disabled = true; $("stop").disabled = false;
    $("pause").disabled = false; $("pause").textContent = t("pause");
    paintRerun();
    const t0 = Date.now();
    let done = 0, next = 0;
    const tick = function () {
      $("prog").textContent = "⟳ " + t("p_verifying") + " " + done + "/" + jobs.length + " · ⏱ " + mmss(Date.now() - t0);
    };
    tick();
    async function worker() {
      while (!run.stop) {
        while (run.paused && !run.stop) { $("prog").textContent = t("paused"); await sleep(200); }
        const i = next++; if (i >= jobs.length) return;
        const j = jobs[i];
        await breathe();
        if (run.stop) return;
        let res;
        // one bad item must not sink the whole re-run — record it and carry on
        try { res = await processItem(j.stu, j.slot.item, j.slot.res); }
        catch (e) { res = { st: "error", detail: String((e && e.message) || e), spid: j.slot.res.spid || "" }; }
        if (run.stop) return;
        /* Move the two counters this slot touches instead of re-counting the sheet. recountAll()
           walks every student, and running it every ten items cost about four seconds of pure
           counting on 50,000 — time the re-run needed for its own fetches, growing with the square
           of the sheet. The recount in the finally block below still has the last word. */
        dropTile(j.slot.res.st);
        j.slot.res = res;            // replace in place — order and student grouping stay put
        bumpTile(res.st);
        done++; tick();
        if (done % 10 === 0) paintTiles();   // tiles move while it runs
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(Math.max(1, conc), jobs.length) }, function () { return worker(); }));
    } finally {
      // whatever happened, never leave `run` set — that would disable every button for good
      const stopped = run && run.stop;
      run = null;
      recountAll(); paintTiles(); rerenderList(); applyFilterAll();
      $("run").disabled = !entries.length; $("stop").disabled = true; $("pause").disabled = true;
      $("prog").textContent = "✅ " + t("p_done") + " · " + done + "/" + jobs.length +
        " · ⏱ " + mmss(Date.now() - t0) + (stopped ? " · " + t("stopping") : "");
    }
  }

  /* How fast it is going — which is not how fast it has been on average since it started.
     Those two diverge on a run that lasts hours, and it is the first one an estimate needs: a
     run that opened fast and has since been throttled goes on quoting the fast number for the
     rest of the afternoon, and promises a finishing time it passed long ago. So the rate is
     read over the last minute of work rather than over the whole run. */
  const RATE_WINDOW = 60000;
  let rateMarks = [];

  /* ---------- the checkpoint ----------
     Written as the run goes, so that closing the page costs the students still in flight and
     nothing else. Batched, because writing a hundred thousand answers every few seconds would
     cost more than the work it protects: each write appends only what has finished since the
     last one, and the run is never re-read to make it.

     Nothing here may stop a run. A database that is full, blocked by another tab, or turned off
     entirely sets ckOff and the run carries on exactly as it did before — unprotected, but
     running, which is the way round that matters. */
  const CK_EVERY = 300;      // students between writes
  const CK_MS = 15000;       // …and never longer than this, so a slow run still checkpoints
  let ckKey = "", ckSeq = 0, ckBuf = [], ckLast = 0, ckOff = false;
  /* A database that is full, blocked by another tab, or switched off stops the checkpoint and
     not the run — that much has to stay true. But it was also silent, so a run could go for an
     hour with nothing behind it and the only way to find out was to lose it. */
  function ckDie() { ckOff = true; const e = $("ckDead"); if (e) e.style.display = ""; }
  function ckAlive() { ckOff = false; const e = $("ckDead"); if (e) e.style.display = "none"; }

  /* What this run is: the sheet, the servers, and the question being asked. Resuming into a
     different sheet — or into the other mode — would graft answers onto the wrong students, so
     the signature has to move when any of those move. FNV-1a over the pairs in order: a few
     milliseconds at 100,000 rows, and it changes if two rows merely swap places, which is right,
     because the students are addressed by their position in the list. */
  function ckSig() {
    let h = 2166136261 >>> 0;
    const add = function (s) {
      s = String(s == null ? "" : s);
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    };
    entries.forEach(function (e) {
      add(e.reg); add("\u0001"); add(e.spid); add("\u0001"); add(e.program); add("\u0002");
    });
    add(srvMode ? "srv" : "one"); add(baseUrl); add(srvMode ? baseUrl2 : ""); add(String(tol));
    return entries.length + "-" + h.toString(36);
  }
  /* Which file and which tab the rows came from travels with the checkpoint. Without it a resumed
     run says only "an unfinished run", and the thing setSource() exists to prevent — two tabs of
     one workbook, or last week's copy of the same file, being indistinguishable once the rows are
     in — comes straight back for exactly the run that has been going longest. */
  function ckMeta(done) {
    return { sig: ckKey, total: T.total, done: done, at: Date.now(), srv: srvMode,
      url: baseUrl, url2: srvMode ? baseUrl2 : "", tol: tol, lang: lang, src: srcBase,
      file: srcFile, sheet: srcSheet };   // so a resumed run still names its files for the input
  }
  /* Every key this run owns, and only this run's: the sheet, the meta line, and the chunks. */
  function ckWipe(sig) {
    return idb(function (st) {
      st.delete(IDBKeyRange.bound(sig + "|", sig + "|\uffff"));
      st.delete("last");
    }, "ck").catch(function () {});
  }
  /* Everything in the store that is not the run named here. Only one checkpoint is ever
     offered — the one "last" points at — so anything else is a run that was stopped and then
     not picked up, and it is not small: the whole imported sheet is kept beside the answers, so
     an abandoned 100,000-row run is tens of megabytes that nothing will ever read again. Left
     to accumulate they are a database that grows for as long as the tool is used, on exactly
     the machines that use it most. Swept when a run starts and when the page opens. */
  function ckSweep(keep) {
    return idb(function (st) { return st.getAllKeys(); }, "ck").then(function (keys) {
      const dead = (keys || []).filter(function (k) {
        k = String(k);
        return k !== "last" && (!keep || k.indexOf(keep + "|") !== 0);
      });
      if (!dead.length) return 0;
      return idb(function (st) { dead.forEach(function (k) { st.delete(k); }); }, "ck")
        .then(function () { return dead.length; });
    }).catch(function () { return 0; });
  }
  function ckStart() {
    ckKey = ckSig(); ckSeq = 0; ckBuf = []; ckLast = Date.now(); ckAlive();
    return ckSweep(ckKey).then(function () {
      return ckWipe(ckKey);
    }).then(function () {
      return idb(function (st) {
        /* the sheet travels with the checkpoint, so resuming does not ask for the file again */
        st.put(entries, ckKey + "|ent");
        st.put(ckMeta(0), ckKey + "|meta");
        st.put(ckKey, "last");
      }, "ck");
    }).catch(ckDie);
  }
  function ckFlush() {
    if (ckOff || !ckKey || !ckBuf.length) return Promise.resolve();
    const rows = ckBuf, seq = ckSeq++;
    ckBuf = []; ckLast = Date.now();
    const meta = ckMeta(T.done);
    return idb(function (st) {
      st.put(rows, ckKey + "|c" + seq);
      st.put(meta, ckKey + "|meta");
      st.put(ckKey, "last");
    }, "ck").catch(ckDie);
  }
  /* Only whole students are checkpointed. A student stopped between its two programmes would come
     back on resume looking answered with half its rows missing, and no tile would ever disagree. */
  function ckPush(i, stu) {
    if (ckOff || !ckKey) return;
    ckBuf.push({ i: i, r: stu.results.map(function (x) { return x.res; }) });
    if (ckBuf.length >= CK_EVERY || Date.now() - ckLast >= CK_MS) ckFlush();
  }
  /* Read one back. Returns null for anything incomplete or unreadable — a checkpoint that cannot
     be trusted whole is worth less than no checkpoint at all. */
  function ckRead(sig) {
    return idb(function (st) { return st.getAllKeys(IDBKeyRange.bound(sig + "|", sig + "|\uffff")); }, "ck")
      .then(function (keys) {
        if (!keys || !keys.length) return null;
        return idb(function (st) {
          const out = {};
          keys.forEach(function (k) { const r = st.get(k); r.onsuccess = function () { out[k] = r.result; }; });
          return { result: out };
        }, "ck").then(function (out) {
          const meta = out[sig + "|meta"], ent = out[sig + "|ent"];
          if (!meta || !ent || !ent.length) return null;
          const chunks = [];
          keys.forEach(function (k) {
            const m = String(k).match(/\|c(\d+)$/);
            if (m) chunks.push({ seq: +m[1], rows: out[k] || [] });
          });
          chunks.sort(function (a, b) { return a.seq - b.seq; });
          return { sig: sig, meta: meta, entries: ent, chunks: chunks,
            seq: chunks.length ? chunks[chunks.length - 1].seq + 1 : 0 };
        });
      }).catch(function () { return null; });
  }

  /* Show it, hide it, or say what it found. Kept apart from ckOffer() so that finishing a run
     can take the bar down without having to know anything about how it was put up. */
  let ckFound = null;
  function ckBar(found) {
    ckFound = found || null;
    const bar = $("ckBar"); if (!bar) return;
    if (!ckFound) { bar.style.display = "none"; return; }
    const m = ckFound.meta, n = ckFound.done;
    const num = function (v) { return lang === "bn" ? Number(v).toLocaleString("bn-BD") : Number(v).toLocaleString(); };
    $("ckTxt").innerHTML = "<b>" + num(n) + "</b> / " + num(m.total) + " " +
      t("ck_upto") + " · " + ago(m.at) + (m.srv ? " · " + t("srv_tag") : "");
    bar.style.display = "";
  }
  /* "3 minutes ago" beats a timestamp here: the question the bar answers is whether this is the
     run you were watching or one from last week. */
  function ago(ts) {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 90) return t("ago_now");
    const mn = Math.round(s / 60);
    if (mn < 90) return t("ago_min").replace("{n}", mn);
    const hr = Math.round(mn / 60);
    if (hr < 36) return t("ago_hr").replace("{n}", hr);
    return t("ago_day").replace("{n}", Math.round(hr / 24));
  }
  /* Is there something to come back to? Only ever one — the last run to be interrupted. */
  async function ckOffer() {
    if (run) return;
    let sig = "";
    try { sig = await idb(function (st) { return st.get("last"); }, "ck"); } catch (e) { return; }
    /* Whatever else is in there is from a run nobody came back for. This is the only moment the
       tool is reliably idle, so it is where the clearing out happens. */
    ckSweep(sig);
    if (!sig) return;
    const got = await ckRead(sig);
    if (!got) { ckWipe(sig); return; }
    let done = 0;
    got.chunks.forEach(function (c) { (c.rows || []).forEach(function (r) { done += (r.r || []).length; }); });
    if (!done || done >= got.meta.total) { ckWipe(sig); return; }
    got.done = done;
    ckBar(got);
  }
  /* Put the saved half back on screen, then run only the other half. Everything is rebuilt from
     the sheet that travelled with the checkpoint — buildStudents() is deterministic, so student i
     here is the same student i that was saved, and the tiles are counted up from the answers
     rather than trusted from the meta line. */
  async function ckResume() {
    const got = ckFound; if (!got || run) return;
    ckBar(null);
    $("prog").textContent = t("ck_loading");
    /* the mode the run was asking in, or the answers would meet a different question */
    if (!!got.meta.srv !== srvMode) { srvMode = !!got.meta.srv; $("srvSw").checked = srvMode; applySrvMode(); }
    if (got.meta.url) { baseUrl = got.meta.url; $("base").value = baseUrl; }
    if (got.meta.url2) { baseUrl2 = got.meta.url2; $("base2").value = baseUrl2; }
    if (got.meta.tol != null) { tol = got.meta.tol; $("tol").value = tol; }

    entries = got.entries;
    /* both facts: where the rows came from, and that this run was picked up rather than begun.
       A checkpoint written before the source travelled with it has only the second. */
    srcBase = got.meta.src || "";
    srcFile = got.meta.file || ""; srcSheet = got.meta.sheet || "";   // keep the output-file naming across a resume
    importSrc = srcBase ? srcBase + "  ·  " + t("ck_src") : t("ck_src");
    students = buildStudents(entries);
    ["ok", "no", "cw", "zero", "nf", "err", "stu", "done"].forEach(function (k) { T[k] = 0; });
    T.total = entries.length;
    got.chunks.forEach(function (c) {
      (c.rows || []).forEach(function (row) {
        const stu = students[row.i]; if (!stu || stu._ck) return;
        const rs = row.r || [];
        /* a chunk that does not line up with the sheet is a checkpoint from another run wearing
           this one's signature — vanishingly unlikely, and silently wrong if it were let through */
        if (rs.length !== stu.items.length) return;
        stu.results = rs.map(function (res, k) { return { item: stu.items[k], res: res }; });
        stu._ck = 1;
        rs.forEach(function (res) { bumpTile(res.st); T.done++; });
      });
    });
    ckKey = got.sig; ckSeq = got.seq; ckBuf = []; ckLast = Date.now(); ckAlive();
    renderPreview(); updateCount();
    $("impNote").innerHTML = '<span class="isrc">' + esc(importSrc) + "</span>";
    rerenderList(); applyFilterAll(); paintTiles();
    await startRun(true);
  }

  /* Start sits an inch from the offer and used to eat it without a word: ckStart() wipes the
     saved run before the first fetch goes out. Whoever has just lost four hours to a closed
     laptop reaches for the button they know, so the button has to ask first. */
  /* Saving is switched on and nothing has been chosen to save into.

     Start is a click, so the picker can be opened right here — which is the useful thing to do,
     because the person meant to choose a folder and can still do it. Dismissing the picker is an
     answer too, and the run is then told plainly where the files will go, rather than reporting it
     hours later on the finished line beside work that cannot be repeated cheaply. Saying no stops
     the run before a single page is fetched. */
  async function readyToSave() {
    if (!saveOnFinish || dirHandle) return true;
    await pickDir();
    if (dirHandle) return true;
    try { return confirm(t("save_nodir_ask")); } catch (e) { return true; }
  }

  async function startPressed() {
    /* Both of these spend the click, so they come before anything that could let it lapse: the
       picker and the permission prompt are the two things here a browser will only open for a
       gesture. */
    if (!(await readyToSave())) { $("prog").textContent = t("save_nodir_stopped"); return; }
    await claimDir();
    if (ckFound && !run) {
      const same = entries.length && ckFound.sig === ckSig();
      const n = lang === "bn" ? Number(ckFound.done).toLocaleString("bn-BD")
        : Number(ckFound.done).toLocaleString();
      let ok = false;
      try { ok = confirm(t(same ? "ck_ask" : "ck_ask_other").replace("{n}", n)); } catch (e) { ok = true; }
      /* Escape closes that dialog as surely as Cancel does, and a Start that answers a press by
         doing nothing at all is indistinguishable from a Start that is broken. Say which. */
      if (!ok) { $("prog").textContent = t("ck_kept"); return; }
    }
    startRun();
  }

  async function startRun(resumed) {
    /* only ckResume() passes this, and only ever as true — anything else is a caller that did not
       mean to say it, which is how the Start button once started a run with no students in it */
    resumed = resumed === true;
    if (!entries.length) { $("prog").textContent = t("p_input"); return; }
    if (!resumed) students = buildStudents(entries);
    run = { stop: false, paused: false, ac: (typeof AbortController !== "undefined" ? new AbortController() : null) };
    if (!resumed) ["ok", "no", "cw", "zero", "nf", "err", "stu", "done"].forEach(function (k) { T[k] = 0; });
    /* One unit of work is one Reg + Student PID pair — the key duplicates are dropped on at import,
       and the basis every tile counts on. students[] groups by Reg alone (a Reg against two
       programs is ONE card carrying two rows), so its length is the card count, not the work
       count: a 10,515-pair sheet spread over 9,832 Regs read "Done · 9832/9832" while the tiles
       above it added up to 10,515. Count the pairs — entries.length is exactly Σ items.length. */
    T.total = entries.length;
    if (!resumed) { $("list").innerHTML = ""; listShown = 0; listTotal = 0; paintListNote(); }
    { const sn = $("srvNote"); if (sn) { sn.style.display = "none"; sn.textContent = ""; } }
    paintTiles(); $("fill").style.width = (T.total ? Math.round(T.done / T.total * 100) : 0) + "%";
    /* Whichever way a run starts, the offer is over: resuming takes it, and starting afresh
       wipes it in ckStart() below — leaving the bar up would keep offering a checkpoint that no
       longer exists, and it would still be there when this run ended. */
    ckBar(null);
    /* Nothing wrote the progress line until the first student came back, so on a big sheet — or a
       slow server — Start looked like it had done nothing at all for minutes. Which is also why
       the checkpoint is written after this line and not before it: opening a database and writing
       a hundred thousand rows of sheet to it is a round trip, and putting one in front of the
       first thing Start says would bring the silence straight back. */
    $("prog").textContent = "⏳ 0/" + T.total + " · " + t("p_running");
    if (!resumed) await ckStart();
    $("run").disabled = true; $("stop").disabled = false; $("pause").disabled = false; $("pause").textContent = t("pause");
    paintBusy();
    $("html").disabled = true; $("xlsx").disabled = true; $("raw").disabled = true;
    const t0 = Date.now();
    /* Where this run's own counting begins. A resumed run arrives with T.done already holding
       everything the last one finished — tens of thousands of answers — against a clock that
       starts now, and dividing one by the other reported a speed the run had never reached. */
    const done0 = T.done;
    rateMarks = [];
    let next = 0, running = 0;
    /* When the run has narrowed itself, say so. Without it the tool simply looks slow, and the
       one thing worth knowing — that it is the server, and that the run is adapting rather than
       failing — is the thing nobody can see. */
    /* The first seconds of a run are all latency and no answers, and a rate computed over them
       says 0/min and then 4,000/min. Wait for both a little time and a few answers before
       claiming a speed — an honest blank beats a number that swings by a factor of ten.

       Everything is measured from a mark taken inside this run, so the answers a resume brought
       with it are on both sides of the subtraction and cancel. */
    function rateNow() {
      const now = Date.now();
      rateMarks.push({ at: now, done: T.done });
      while (rateMarks.length > 2 && now - rateMarks[0].at > RATE_WINDOW) rateMarks.shift();
      const from = rateMarks[0];
      const secs = (now - from.at) / 1000, got = T.done - from.done;
      if (secs < 10 || got < 5) return 0;
      return Math.round(got / secs * 60);
    }
    function prog() {
      const pct = T.total ? Math.round(T.done / T.total * 100) : 0;
      const rate = rateNow(), left = T.total - T.done;
      $("prog").textContent = "⏳ " + T.done + "/" + T.total + " · " + pct + "% · ⏱ " + mmss(Date.now() - t0) +
        (rate ? " · ⚡ " + t("p_rate").replace("{n}", rate.toLocaleString("en-US")) : "") +
        (rate && left > 0 ? " · " + t("p_left").replace("{t}", span(left / rate * 60000)) : "") +
        " · " + t("p_running") + " " + running +
        (live < conc ? " · 🐢 " + t("p_eased").replace("{n}", live) : "");
    }
    // Batched UI: DOM cards + tiles + progress repaint at most ~every 120ms so the main thread stays free to dispatch fetches.
    renderBuf = document.createDocumentFragment();
    let lastUI = 0, uiTimer = null;
    /* Painting must never be able to end a run.
       ui() schedules this on a timer, and a timer is nobody's call stack: a throw in here does not
       land in startRun()'s try, it lands on window.onerror, and the run goes on waiting for a
       flush that will never come — buttons disabled, nothing said, forever. So the paint is
       wrapped where it happens rather than where it is asked for, which covers the direct call
       too. A repaint that fails is a repaint missed; the next one is 120 ms away. */
    function flushUI() {
      if (uiTimer) { clearTimeout(uiTimer); uiTimer = null; }
      lastUI = Date.now();
      try {
        if (renderBuf && renderBuf.childNodes.length) {
          // re-apply the filter on the way in, in case it changed while these were queued
          [].slice.call(renderBuf.childNodes).forEach(function (n) { if (n.nodeType === 1) applyFilterTo(n); });
          $("list").appendChild(renderBuf); renderBuf = document.createDocumentFragment();
        }
        $("fill").style.width = (T.total ? Math.round(T.done / T.total * 100) : 0) + "%";
        /* the cap note has to move while the run fills the list, not only when the list is rebuilt —
           otherwise a long run silently stops adding cards and never says why */
        paintTiles(); paintListNote(); prog();
        if (T.done > 0) { $("html").disabled = false; $("xlsx").disabled = false; $("raw").disabled = false; }
      } catch (e) { /* see above — the run outranks its own progress bar */ }
    }
    function ui() { const now = Date.now(); if (now - lastUI >= 120) flushUI(); else if (!uiTimer) uiTimer = setTimeout(flushUI, 120 - (now - lastUI)); }
    /* A worker numbered beyond the current limit parks here rather than exiting, so the run can
       widen again later without starting more workers than the user allowed — and it parks BEFORE
       taking a student, so a parked worker is never sitting on work nobody is doing. */
    async function slot(n) {
      /* …and only while there is still work for the room to be made for. The queue can empty while
         a worker is parked here, and pressure only moves when a fetch answers — so a run that had
         narrowed itself would leave its parked workers waiting on a gauge that nothing could
         change, and never finish at all. */
      while (!run.stop && n >= live && next < students.length) { pace(); await sleep(200); }
    }
    async function worker(n) {
      while (!run.stop) {
        while (run.paused && !run.stop) { $("prog").textContent = t("paused"); await sleep(200); }
        if (run.stop) return;
        await slot(n);
        if (run.stop) return;
        const i = next++; if (i >= students.length) return;
        const stu = students[i];
        if (stu._ck) continue;    // answered before the tab closed — see the checkpoint above
        await breathe();          // the server is refusing — slow down rather than pile on
        if (run.stop) return;
        running++;
        for (let j = 0; j < stu.items.length && !run.stop; j++) {
          const res = await processItem(stu, stu.items[j]);
          if (run.stop) break;   // aborted mid-flight — don't record partial/error result
          stu.results.push({ item: stu.items[j], res: res });
          bumpTile(res.st);              // Reg + PID, and T.stu with it
          T.done++;                       // per pair, like T.total — not once per card
          ui();                           // …so a Reg with many programs cannot stall the counter
        }
        renderStudent(stu);
        /* Stop breaks out of the loop above mid-student, and renderStudent() still draws what
           there is. Checkpointing that would freeze a half-answered student as answered. */
        if (!run.stop && stu.results.length === stu.items.length) { stu._ck = 1; ckPush(i, stu); }
        running--;
        pace();     // …and reconsider the width of the run, whether or not anyone is parked
        ui();
      }
    }
    /* Start at the ceiling: the user's number is what they asked for, and nothing has gone wrong
       yet. pace() is what takes it down, and only a refusing server makes it do so.

       Including the pressure gauge: it is what the LAST run met, and a run started by hand — maybe
       hours later — should not begin already throttled by it. If the server is still struggling
       the first refusals say so within seconds. */
    /* spawn enough workers for the widest the run may ever get (night ceiling if enabled); slot()
       parks the ones past `live`, and live starts at the ceiling that applies right now */
    const workers = Math.min(Math.max(1, maxConc()), students.length);
    live = Math.min(effConc(), workers); liveAt = Date.now(); pressure = 0;
    /* Everything from here to the end runs inside a try, and the buttons come back in the finally.

       Start disables itself and enables Stop as its first act, and the line that undoes that sat
       at the very end of the happy path. So anything that threw in between — a builder, a render,
       a browser refusing memory to a hundred-thousand-row page — left Start disabled, Stop
       enabled, `run` still set and not one word on screen: a tool that had stopped and looked
       exactly like a tool still working, until the tab was reloaded and the hours went with it.

       The checkpoint is flushed rather than wiped: whatever the run had answered is still worth
       having, and the resume offer is the whole point of keeping it. */
    try {
    await Promise.all(Array.from({ length: workers }, function (_, n) { return worker(n); }));
    flushUI(); renderBuf = null;
    /* A run is three things, and the clock only ever named the sum. The rate on screen is the
       first one — it stops moving when the workers do — but the ⏱ keeps counting through the
       other two, so a run reporting 8,000/min could take twenty minutes for a hundred thousand
       rather than twelve, with the missing eight minutes attributable to nothing on screen. */
    const msRun = Date.now() - t0;
    /* Not done yet. Everything the servers never actually answered about goes round again before
       the run calls itself finished — nothing is left standing on a non-answer. */
    await sweepUnanswered(t0);
    const msSweep = Date.now() - t0 - msRun;
    const left = countUnanswered();
    /* Stopped is the case the checkpoint exists for, so it stays and the bar offers it back.
       Finished, it is only clutter — and a stale offer to resume a run that has already been
       saved and exported is worse than clutter. */
    const stopped = !!(run && run.stop);
    await ckFlush();
    if (!stopped) { await ckWipe(ckKey); ckKey = ""; ckBar(null); }
    /* Written before the buttons are re-enabled, so "finished" and "saved" are one moment and
       nobody closes the tab in between. */
    let saved = "";
    const beforeSave = Date.now();
    if (saveOnFinish) {
      $("prog").textContent = "💾 " + t("p_saving");
      try { saved = await saveRun(); } catch (e) { saved = ""; }
    }
    const msSave = Date.now() - beforeSave;
    /* Said again when it is over, because this is the number someone quotes when they say the
       tool was faster last week — and without it the comparison is two half-remembered
       stopwatch readings over sheets of different sizes. */
    const took = Date.now() - t0;
    /* what THIS run did, in the time this run took — a resumed one inherits the count but not
       the hours that produced it */
    const mine = T.done - done0;
    const rate = took > 1000 && mine > 0 ? Math.round(mine / (took / 1000) * 60) : 0;
    /* The rate above is over the whole run including the two tails, so it is smaller than the
       one that was on screen while the workers were going. That is not a contradiction, and the
       breakdown is what makes it read as one rather than as a discrepancy. Below ten seconds a
       tail explains nothing, so it is not mentioned. */
    const tails = (msSweep >= 10000 || msSave >= 10000)
      ? " · " + t("p_phases").replace("{a}", span(msRun))
        .replace("{b}", span(msSweep)).replace("{c}", span(msSave)) : "";
    /* 798950/798950 says one number twice; when a run is stopped the two differ and both are
       worth seeing. Grouped, because six digits unbroken is not a number anyone reads. */
    const n3 = function (v) { return Number(v).toLocaleString("en-US"); };
    const count = T.done === T.total ? n3(T.total) : n3(T.done) + "/" + n3(T.total);
    /* The destination, not the timestamp. Which folder it went to is the fact worth reading —
       the chosen one or Downloads, which is what the fallback looks like from outside — and the
       timestamped subfolder underneath is both the longest part of the path and the least
       surprising. The whole thing is a hover away; see the title below. */
    const where = saved ? String(saved).split(" / ")[0] : "";
    $("prog").textContent = "✅ " + t("p_done") + " · " + count + " · ⏱ " + span(took) + tails +
      (rate ? " · ⚡ " + t("p_rate").replace("{n}", rate.toLocaleString("en-US")) : "") +
      (left ? " · ⚠ " + t("p_unanswered").replace("{n}", n3(left)) : "") +
      (saved ? " · 💾 " + where : (saveOnFinish ? " · ⚠ " + t("save_failed") : ""));
    /* what would not fit: the full path, and the phases when they were too short to be named */
    $("prog").title = (saved ? saved + "\n" : "") +
      t("p_phases").replace("{a}", span(msRun)).replace("{b}", span(msSweep)).replace("{c}", span(msSave));
    /* …and when the rounds were declined, why — under the line rather than in it, because it
       is the one thing here that asks the reader to go and do something. */
    const sn = $("srvNote");
    if (sn) {
      const dead = left > 0 && mostlyUnanswered();
      sn.style.display = dead ? "" : "none";
      sn.textContent = dead ? t("p_none_answered").replace("{n}", n3(left))
        .replace("{p}", Math.round(left / Math.max(1, T.total) * 100)) : "";
    }
    run = null;
    if (stopped) ckOffer();       // …and here is where you left off, should you want it back
    } catch (e) {
      /* Not a verdict about anybody's data — a fault in the tool, said as one. What was answered
         is kept, and the offer to carry on is put back up beside it. */
      try { await ckFlush(); } catch (e2) {}
      $("prog").textContent = "⚠ " + t("run_broke") + " · " + ((e && e.message) || e);
      run = null;
      ckOffer();
    } finally {
      /* Whatever happened, the page comes back: Start pressable, Stop and Pause not, and the
         re-run arrows repainted — which has to be after `run` is cleared, because flushUI() paints
         them while a run is still going and would leave them all disabled. */
      run = null;
      $("run").disabled = !entries.length; $("stop").disabled = true; $("pause").disabled = true;
      paintBusy();
      paintRerun();
    }
  }

  // ---------- render ----------
  /* One card per student is fine for a few thousand and ruinous for a hundred thousand: the
     browser relayouts the whole document on every append, and appending is what a run does all
     day. The list is for looking at; the HTML and Excel reports are the deliverable and still
     carry every row, so the list stops here and says so. */
  const LIST_MAX = 1000;
  let listShown = 0, listTotal = 0;
  function paintListNote() {
    const el = $("listNote"); if (!el) return;
    const capped = listTotal > listShown;
    el.style.display = capped ? "" : "none";
    if (capped) el.textContent = t("list_capped").replace("{a}", listShown.toLocaleString())
      .replace("{b}", listTotal.toLocaleString());
  }
  const PILLC = { ok: "ok", no: "no", cw: "mut", zero: "mut", nf: "mut", error: "no" };
  /* Quotes too: this output goes into attributes (data-reg, data-copy, and a sheet name in an
     <option value>), and a Reg or a tab called \u0022x\u0022 would otherwise close the attribute early
     and take the rest of the tag with it. */
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function rerenderList() {
    const l = $("list"); if (!l) return;
    l.innerHTML = ""; listShown = 0; listTotal = 0;
    /* Straight into the list. During a run renderStudent() appends to the pending fragment, and
       rendering into that would leave the list empty until the next flush — and would then add
       these cards a second time. Whatever was pending is rebuilt here anyway. */
    const buf = renderBuf;
    renderBuf = null;
    students.forEach(function (s) { if (s.results && s.results.length) renderStudent(s); });
    if (buf) renderBuf = document.createDocumentFragment();
    paintListNote();
  }
  function renderStudent(stu) {
    /* Decide from the answers, before composing anything. The filter's verdict on a card is
       already settled by the statuses it holds, and building a hundred thousand cards' worth of
       HTML only to throw it away is what made re-rendering on a filter change unaffordable — which
       is why it did not happen during a run, which is why the list disagreed with the tiles. */
    const shows = (stu.results || []).some(function (x) { return matchFilter(x.res.st); });
    if (!shows) return;
    listTotal++;                 // matching students, so the note counts what the filter would show
    if (listShown >= LIST_MAX) return;
    listShown++;

    const total = stu._resolved ? stu._resolved.length : stu.items.length;
    const div = document.createElement("div"); div.className = "stu";
    /* Marking sits on the student header, not on each finding: the verdict is "I went and looked
       at this student", which covers every row on the card. It only appears where there is
       something to clear — a clean card has nothing to say yes to. */
    const anyManual = (stu.results || []).some(function (x) { return x.res.manual; });
    const anyBad = (stu.results || []).some(function (x) { return notOk(x.res.st); });
    const mk = (anyManual || anyBad)
      ? '<button class="mk' + (anyManual ? ' on' : '') + '" data-reg="' + esc(stu.reg) + '" data-undo="' + (anyManual ? "1" : "") + '" title="' + esc(t(anyManual ? "mk_tip_undo" : "mk_tip")) + '">' + t(anyManual ? "mk_undo" : "mk_do") + '</button>'
      : "";
    let h = '<div class="sh"><span class="reg">' + esc(stu.reg) + '</span><span class="mut">· ' + stu.items.length + ' ' + t("stu_checked") + ' ' + total + ' ' + t("stu_of") + '</span>' + mk + '</div>';
    stu.results.forEach(function (x) {
      const pcls = PILLC[x.res.st] || "no";
      const plbl = x.res.manual ? t("pill_manual") : (t("pill_" + x.res.st) || x.res.st);
      const nm = x.res.program || x.item.program || "";
      const dcls = x.res.st === "ok" ? "pd okd" : ((x.res.st === "no" || x.res.st === "error") ? "pd" : "pd warnd");
      const reg = esc(stu.reg), spid = esc(x.res.spid || "");
      let pn = (nm ? esc(nm) + " — " : "");
      pn += '<span class="mut">Reg:</span> ' + reg + ' <span class="' + cpyCls(reg) + '" data-copy="' + reg + '" title="Copy Reg">⧉</span>';
      pn += ' <span class="mut">—</span> <span class="mut">SPID:</span> ' + (spid || "—");
      if (x.res.spid) {
        pn += ' <span class="' + cpyCls(spid) + '" data-copy="' + spid + '" title="Copy SPID">⧉</span>';
        /* Each address gets the ⧉ the Reg and the SPID already have: opening it is one thing,
           pasting it into a message or another browser profile is another, and until now the only
           way to get the text was to open the page and copy the address bar. */
        const eUrl = pwUrl(stu.reg, x.res.spid);
        const olnk = function (u) { return "olnk" + (seenLinks.has(u) ? " seen" : "") + (lastLink === u ? " last" : ""); };
        pn += ' <span class="mut">—</span> <a class="' + olnk(eUrl) + '" data-lk="' + esc(eUrl) + '" href="' + eUrl + '" target="_blank" style="color:#8fb4ff" title="' + (srvMode ? "Expected" : "Open Payment History") + '">↗' + (srvMode ? " E" : "") + '</a>';
        pn += ' <span class="' + cpyCls(eUrl) + '" data-copy="' + esc(eUrl) + '" title="' + (srvMode ? "Copy the Expected link" : "Copy the link") + '">⧉</span>';
        // both servers, one click each — the whole point of the mode is reading them side by side
        if (srvMode) {
          const aUrl = pwUrl(stu.reg, x.res.spid, baseUrl2);
          pn += ' <a class="' + olnk(aUrl) + '" data-lk="' + esc(aUrl) + '" href="' + aUrl + '" target="_blank" style="color:#ffb454" title="Actual">↗ A</a>';
          pn += ' <span class="' + cpyCls(aUrl) + '" data-copy="' + esc(aUrl) + '" title="Copy the Actual link">⧉</span>';
        }
      }
      /* the headline names the fault; this says what it actually means, which until now was
         written but never shown anywhere */
      const why = (x.res.why && !x.res.whySelf) ? '<div class="pwhy">' + esc(x.res.why) + "</div>" : "";
      h += '<div class="prow" data-st="' + x.res.st + '"><span class="pill ' + pcls + '">' + plbl + '</span>' +
        '<div class="pinfo"><div class="pn">' + pn + '</div>' +
        '<div class="' + dcls + '">' + esc(x.res.detail) + "</div>" + why + "</div></div>";
    });
    div.innerHTML = h;
    /* the card is shown; this hides the rows inside it that the filter does not want */
    applyFilterTo(div);
    (renderBuf || $("list")).appendChild(div);   // during a run, cards accumulate in a fragment and flush in batches
  }

  // ---------- filter ----------
  let filter = "all";
  function matchFilter(st) {
    if (filter === "all") return true;
    if (filter === "ok") return st === "ok";
    if (filter === "no") return st === "no";
    if (filter === "error") return st === "error";
    if (filter === "cw") return st === "cw";
    if (filter === "zero") return st === "zero";
    if (filter === "nf") return st === "nf";
    if (filter === "prob") return notOk(st);
    return true;
  }
  function setFilter(f) {
    filter = f;
    [].slice.call(document.querySelectorAll(".fb")).forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-f") === f); });
    /* Hiding what is on screen cannot show what was never drawn, and the cards past the cap are
       exactly the ones a filter is chosen to find. This used to be skipped during a run — and a run
       is when people filter, because a run at this size takes hours. */
    rerenderList();
  }
  function applyFilterTo(stuDiv) {
    let visible = 0;
    [].slice.call(stuDiv.querySelectorAll(".prow")).forEach(function (pr) {
      const show = matchFilter(pr.getAttribute("data-st"));
      pr.style.display = show ? "" : "none"; if (show) visible++;
    });
    stuDiv.style.display = visible ? "" : "none";
  }
  // Cards that are still queued in the render buffer must be filtered too — otherwise they land in
  // the list carrying the display state they were built with, ignoring the filter chosen since.
  function applyFilterAll() {
    [].slice.call($("list").children).forEach(function (el) { applyFilterTo(el); });
    if (renderBuf) [].slice.call(renderBuf.childNodes).forEach(function (n) { if (n.nodeType === 1) applyFilterTo(n); });
  }

  // ---------- CSV / Excel import ----------
  /* The pure import readers — parseCSV, detectCols, swapCheck — moved to lib/import.js (self.APP.imp),
     the same way lib/xlsx.js took the pure workbook engine. Thin references kept here for the import
     orchestration below (applyImported) and for the menus. The orchestration itself stays: it writes
     `entries` and reads importSrc/srcBase, which the checkpoint writes too. */
  const parseCSV = self.APP.imp.parseCSV;
  const detectCols = self.APP.imp.detectCols;
  const swapCheck = self.APP.imp.swapCheck;

  async function applyImported(all) {
    if (!all || !all.length) { $("impNote").textContent = t("imp_empty"); return; }
    const d = detectCols(all);
    /* the probe is a network round-trip; say what the wait is for rather than leaving the last
       import's counts on screen, which would read as this import's result */
    if (!d.regHdr) $("impNote").textContent = t("imp_checking");   // the Reg column is a positional guess → swapCheck will verify
    const flip = await swapCheck(d.hdr ? all.slice(1) : all, d);
    if (flip) { d.reg = flip.reg; d.val = flip.val; }
    const data = d.hdr ? all.slice(1) : all;
    const kept = data.filter(function (r) { return String(r[d.reg] || "").trim(); });
    if (!kept.length) { $("impNote").textContent = t("paste_norow"); return; }
    /* A Reg cell holding two numbers ("1957189 1536554" — a Reg and a Roll pasted into one column)
       is sent to UMS verbatim and comes back as a redirect, which reads as "reg/permission?" and
       survives every re-run because the stored entry is still wrong. Reg numbers have no spaces,
       so keep the first number and say how many rows were trimmed. */
    let trimmed = 0;
    const oneReg = function (s) {
      const parts = String(s).trim().split(/\s+/);
      if (parts.length > 1) trimmed++;
      return parts[0];
    };
    const rawEntries = kept.map(function (r) {
      const reg = oneReg(r[d.reg]); const v = String(r[d.val] || "").trim();
      if (!v) return { reg: reg };
      return d.mode === "program" ? { reg: reg, program: v } : { reg: reg, spid: v };
    });
    // Rule (user): a Reg + StudentProgramId pair must be unique — drop exact-duplicate rows.
    const seen = {}; entries = [];
    rawEntries.forEach(function (e) {
      const k = e.reg + "|" + (e.spid || e.program || "");
      if (seen[k]) return; seen[k] = 1; entries.push(e);
    });
    const dropped = kept.length - entries.length;
    renderPreview();
    updateCount();
    /* Show the total the moment anything was dropped — otherwise "149 · 7 dropped" leaves you
       doing the addition yourself. When nothing was dropped the single number says it all. */
    const blank = data.length - kept.length;
    let note;
    if (dropped > 0 || blank > 0) {
      note = '✓ <b>' + data.length + '</b> ' + t("imp_row") + ' → <b>' + entries.length + '</b> ' + t("imp_will_run");
      if (dropped > 0) note += ' · <b>' + dropped + '</b> ' + t("imp_dropped");
      if (blank > 0) note += ' · <b>' + blank + '</b> ' + t("imp_noreg");
      if (trimmed > 0) note += ' · <b>' + trimmed + '</b> ' + t("imp_trim");
    } else if (trimmed > 0) {
      note = '✓ <b>' + entries.length + '</b> ' + t("imp_row") + ' · <b>' + trimmed + '</b> ' + t("imp_trim");
    } else {
      note = '✓ <b>' + entries.length + '</b> ' + t("imp_row");
    }
    /* Say so when the columns were turned round. Correcting it silently would leave the sheet and
       the run disagreeing about which column is which, with no way to tell which one was read. */
    if (flip) note += ' · <b>' + t("imp_swap") + '</b>';
    // lead with the file/tab the rows came from, so the counts below it can be trusted
    $("impNote").innerHTML = (importSrc ? '<span class="isrc">' + esc(importSrc) + "</span><br>" : "") + note;
  }
  /* The box is about five rows tall and the rest scrolls, so drawing all of them was only ever
     paid for, never seen. At 100,000 rows that is 100,000 <tr> built, painted and laid out — and
     renderPreview() re-runs on every keystroke in the search box, so it is paid again per letter.
     Search still looks at every row; only the drawing stops at PV_MAX. */
  var PV_MAX = 500;
  function renderPreview() {
    const box = $("preview"); const bar = $("pvWrap"); if (!box) return;
    if (!entries.length) { box.innerHTML = ""; if (bar) bar.style.display = "none"; return; }
    if (bar) bar.style.display = "block";
    const isProg = entries.some(function (e) { return e.program !== undefined; });
    const lastCol = isProg ? "Program" : "Student PID";
    // Head (with the search box in it) is built once — only the body is re-rendered while typing,
    // so the input keeps its focus and caret.
    let sb = $("pvSearch");
    if (!sb || box.getAttribute("data-col") !== lastCol) {
      const keep = sb ? sb.value : "";
      box.setAttribute("data-col", lastCol);
      box.innerHTML = '<table class="ptbl"><thead><tr><th>#</th><th>' + t("pv_reg") + '</th><th>' + lastCol +
        '</th><th class="pvs"><input id="pvSearch" class="pvsearch"></th></tr></thead>' +
        '<tbody id="pvBody"></tbody></table><div id="pvMore"></div>';
      sb = $("pvSearch");
      sb.placeholder = t("pv_search_ph");
      sb.value = keep;
      sb.addEventListener("input", renderPreview);
    }
    const q = sb.value.trim().toLowerCase();
    const matched = [];
    entries.forEach(function (e, i) {
      const val = String(e.spid || e.program || "");
      if (q && String(e.reg).toLowerCase().indexOf(q) < 0 && val.toLowerCase().indexOf(q) < 0) return;
      matched.push({ e: e, i: i });
    });
    const body = $("pvBody"), more = $("pvMore");
    if (!matched.length) {
      body.innerHTML = '<tr><td colspan="4" style="padding:14px;color:var(--muted);text-align:center">' + t("pv_none") + '</td></tr>';
      more.innerHTML = ""; return;
    }
    const show = matched.slice(0, PV_MAX);
    let h = "";
    show.forEach(function (m) {
      h += '<tr><td>' + (m.i + 1) + '</td><td>' + esc(m.e.reg) + '</td><td>' + esc(m.e.spid || m.e.program || "—") + '</td><td></td></tr>';
    });
    body.innerHTML = h;
    more.innerHTML = matched.length > show.length
      ? '<div style="padding:8px 10px;color:var(--muted);font-size:12px;text-align:center">' + t("pv_more").replace("{a}", show.length).replace("{b}", matched.length) + '</div>'
      : "";
  }
  /* The xlsx/zip read side (inflateRaw, unzip, colIdx, RELS_NS, sheetsOf, shared, sheet, readXlsx)
     moved to lib/xlsx.js — self.XLSX. Pure and stateless, so it reads a workbook the same whoever
     calls it. readXlsx is still called from loadXlsx below and handed to the menus through
     self.APP, so it keeps a thin reference; the rest are only reached through self.XLSX. */
  const readXlsx = self.XLSX.readXlsx;
  /* Where the rows came from. Two tabs of one workbook can look identical in the preview, and so
     can last week's file — once the rows are in, nothing on screen said which file or which tab
     produced them, so a run against the wrong one was invisible. The note now leads with it. */
  /* Two things, deliberately: where the rows came from, and the line on screen about them. They
     were one string, and ckMeta() stored it — so a resumed run saved "…xlsx · an unfinished run"
     as its source, and resuming THAT wrote "…xlsx · an unfinished run · an unfinished run", once
     more for every time the run was picked up. srcBase is what travels; importSrc is what reads. */
  let importSrc = "", srcBase = "", srcFile = "", srcSheet = "";
  function setSource(name, sheetName) {
    srcFile = String(name || "").replace(/^📄\s*/, "").trim();   // raw, for the saved-file names
    srcSheet = String(sheetName || "").trim();
    const bits = [];
    if (name) bits.push(name);
    if (sheetName) bits.push(t("src_sheet") + ": " + sheetName);
    importSrc = srcBase = bits.join("  ·  ");
  }
  /* The saved files are named for what fed the run: the input file (minus its extension), the sheet
     within it when there is one, then Success / Error and the date-time — so a folder of them reads
     at a glance. Characters a filesystem refuses are stripped; with no imported file (paste / Google
     Sheet) it falls back to a fixed name. */
  function sanitizeName(s) {
    return String(s || "")
      .replace(/^[\s📄↧✎⬆⬇]+/, "")            // drop the import-icon prefix (📄 file, ↧ sheet link, ✎ paste)
      .replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function outBase() {
    /* Strip ONLY a real spreadsheet extension — not any trailing ".word", which would eat a sheet
       named like "4.MPMC_MrOnly" (and a Google-Sheet import has no file extension at all). */
    let base = sanitizeName((srcFile || "").replace(/\.(xlsx|xlsm|xls|csv)$/i, ""));
    const sheet = sanitizeName(srcSheet);
    if (sheet) base = base ? base + " - " + sheet : sheet;
    return base || "UMS Reconcile";
  }
  /* shared/sheet/readXlsx moved to lib/xlsx.js (self.XLSX); readXlsx has its thin reference above. */
  /* The workbook a tab can be picked from, and what it holds. The File itself is kept rather
     than the unzipped parts: switching tab costs one more unzip, against holding every worksheet
     inflated for as long as the page is open — on a workbook with a 100,000-row tab that is
     hundreds of megabytes sitting there for tabs nobody asked for. */
  let xlsxFile = null, xlsxTabs = [], xlsxTarget = "";
  function paintSheetPicker() {
    const row = $("sheetRow"), sel = $("sheetSel");
    if (!row || !sel) return;
    /* One tab is not a choice. A picker with a single entry only asks a question that has no other
       answer, so it stays out of the way until a workbook actually has tabs. */
    if (xlsxTabs.length < 2) { row.style.display = "none"; sel.innerHTML = ""; return; }
    row.style.display = "";
    sel.innerHTML = xlsxTabs.map(function (x) {
      return '<option value="' + esc(x.target) + '">' + esc(x.name) + "</option>";
    }).join("");
    sel.value = xlsxTarget;
  }
  function clearSheetPicker() { xlsxFile = null; xlsxTabs = []; xlsxTarget = ""; paintSheetPicker(); }

  /** want: the tab to read; omitted means the workbook's first. */
  function loadXlsx(file, want) {
    xlsxFile = file;
    const r = new FileReader();
    r.onload = function () {
      $("impNote").textContent = t("imp_excel");
      readXlsx(r.result, want).then(function (x) {
        xlsxTabs = x.sheets || []; xlsxTarget = x.target || "";
        paintSheetPicker();
        setSource("📄 " + file.name, x.sheet);
        return applyImported(x.rows).then(function () {
          /* An .xlsx whose own index will not parse still imports — readXlsx falls back to the
             first worksheet file it can find — but then there is no tab list, so no picker, and
             nothing on screen to say why. Silence here reads as "the feature does not work". */
          if (!xlsxTabs.length) {
            $("impNote").innerHTML += '<br><span class="mut">' + esc(t("sheet_unknown")) + "</span>";
          }
        });
      }).catch(function (e) {
        // name the file that failed — "Excel পড়া গেল না" alone left you guessing which one
        clearSheetPicker();
        setSource("📄 " + file.name, "");
        $("impNote").textContent = importSrc + " — " + t("imp_excel_fail") + " (" + (e.message || e) + ")";
      });
    };
    r.readAsArrayBuffer(file);
  }
  function onImport(file) {
    const r = new FileReader();
    r.onload = function () {
      const u8 = new Uint8Array(r.result);
      const zip = u8.length > 3 && u8[0] === 0x50 && u8[1] === 0x4B && (u8[2] === 0x03 || u8[2] === 0x05 || u8[2] === 0x07);
      if (zip) { loadXlsx(file); return; }
      // a .csv has one sheet by definition — leave no picker behind from a previous workbook
      clearSheetPicker();
      setSource("📄 " + file.name, "");
      applyImported(parseCSV(new TextDecoder("utf-8").decode(u8)));
    };
    r.readAsArrayBuffer(file);
  }

  // ---------- CSV / xlsx export ----------
  const STLBL_SRV = { ok: "Identical", no: "Data differs", error: "Error",
    cw: "Missing on Actual", zero: "Extra on Actual", nf: "Page not read" };
  const STLBL = { ok: "Matched", no: "Mismatch", error: "Error", cw: "CW Empty", zero: "Zero Pay", nf: "Program Not Found" };
  /* Green means nothing to do, red means money, amber means look at it. Which bucket is which
     depends on the mode — the same rule the tiles follow, so a row in the Excel file is the colour
     its tile was on screen. */
  function statusColor(st) {
    if (srvMode) {
      /* cw = Missing on Actual (money that did not survive the move) · zero = Extra on Actual */
      if (st === "ok") return "g";
      if (st === "no" || st === "cw" || st === "error") return "r";
      return "y";
    }
    return (st === "ok" || st === "zero") ? "g" : ((st === "no" || st === "error") ? "r" : "y");
  }
  /* all: ignore the on-screen filter. The buttons honour it — that is the point of exporting
     "only mismatches" — but an automatic archive that quietly held whatever chip happened to be
     selected would be worse than no archive at all. */
  function flatRows(all) {
    const out = [];
    students.forEach(function (stu) {
      stu.results.forEach(function (x) {
        if (!all && !matchFilter(x.res.st)) return;   // export honours the selected filter
        const spid = x.res.spid || "";
        out.push({
          status: (x.res.manual ? "Matched (manual)" : ((srvMode ? STLBL_SRV : STLBL)[x.res.st] || x.res.st)),
          reg: stu.reg,
          spid: spid,
          program: x.res.program || x.item.program || "",
          link: spid ? pwUrl(stu.reg, spid) : "",
          link2: (srvMode && spid) ? pwUrl(stu.reg, spid, baseUrl2) : "",
          /* Remarks used to carry detailFull — the long internal listing — while the screen showed
             the short line, so the file never matched what was read on screen. Remarks is now that
             same sentence, and the listing moves to its own column for whoever needs it. */
          remarks: x.res.detail || "",
          details: x.res.detailFull && x.res.detailFull !== x.res.detail ? x.res.detailFull : "",
          result: x.res.st,
          raw: x.res.raw || "",
          color: statusColor(x.res.st)
        });
      });
    });
    return out;
  }
  // display each version part zero-padded to 2 digits: 14.1.6 → v14.01.06 (manifest keeps 14.1.6,
  // since Chrome rejects leading zeros in the manifest version itself)
  function padVer(v) { return String(v || "").split(".").map(function (p) { return p.length === 1 ? "0" + p : p; }).join("."); }
  function ver() { try { return "v" + padVer(chrome.runtime.getManifest().version); } catch (e) { return ""; } }
  function stamp() { const d = new Date(); const p = function (n) { return String(n).padStart(2, "0"); }; return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()); }
  /* What the file is about, in its name — the selected chip's own label, so a download says at a
     glance which bucket it holds (Matched / Mismatch / CW Empty / Program Not Found / Zero Pay /
     Total Problem). Fixed English words rather than the interface's labels: a filename that changes
     with the language is one nobody can search for later, and Bengali in a filename travels badly
     between machines. The two modes name the same chips differently on screen, so they do here too. */
  const FILE_TAG = { all: "All", ok: "Matched", no: "Mismatch", cw: "CW Empty",
    zero: "Zero Pay", nf: "Program Not Found", prob: "Total Problem" };
  const FILE_TAG_SRV = { all: "All", ok: "Identical", no: "Data Differs", cw: "Missing on Actual",
    zero: "Extra on Actual", nf: "Page Not Read", prob: "Total Problem" };
  function fileTag(n) {
    const m = srvMode ? FILE_TAG_SRV : FILE_TAG;
    return (m[filter] || filter) + " (" + n + ")";
  }
  /* Named like the auto-saved files — input file + sheet (outBase), then the chip, then the date-time
     — so a manual download sits beside the run's own output and reads the same way. */
  function dl(blob, ext, tag) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u;
    a.download = outBase() + (tag ? " - " + tag : "") + " - " + stamp() + "." + ext;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(u); }, 1000);
  }
  /* Say it where the run says everything else, and put back what was there.
     A report too big to build is the one failure a person can do something about — choose a
     filter, or run the sheet in parts — and it is no use to them in the console. */
  let progWas = null, progTimer = null;
  function exportFailed(e) {
    const el = $("prog"); if (!el) return;
    if (progWas === null) progWas = { text: el.textContent, cls: el.className };
    el.textContent = "⚠ " + ((e && e.message) || t("dl_failed"));
    el.className = "badge";
    if (progTimer) clearTimeout(progTimer);
    progTimer = setTimeout(function () {
      if (progWas) { el.textContent = progWas.text; el.className = progWas.cls; progWas = null; }
      progTimer = null;
    }, 12000);
  }

  function exportHtml() {
    const rows = flatRows(); if (!rows.length) return;
    try { dl(new Blob([buildHtml(rows)], { type: "text/html;charset=utf-8;" }), "html", fileTag(rows.length)); }
    catch (e) { exportFailed(e); }
  }
  function buildHtml(rows) {
    const LBL = srvMode ? STLBL_SRV : STLBL;
    const cnt = {}; rows.forEach(function (r) { cnt[r.result] = (cnt[r.result] || 0) + 1; });
    const regSet = {}; rows.forEach(function (r) { regSet[r.reg] = 1; }); const nStu = Object.keys(regSet).length;
    const chip = function (k, lbl) { return cnt[k] ? '<span class="chip ' + (LBL[k] ? k : "") + '"><b>' + cnt[k] + '</b> ' + (lbl || LBL[k] || k) + '</span>' : ''; };
    /* The link is the same sentence on every row with two numbers changed, and both numbers are
       already in their own cells beside it — 26 MB of the 70 at 100,000 students, spent writing
       them out again. The anchors are built when the page opens, from the cells that are there:
       still real links, still middle-clickable, for the price of one loop.

       The colour was carried three times too — class="r-x" on the row, class="st-x" on the first
       cell, and the status attribute, which the filter needs anyway. CSS reads that one for all
       three now, and it is called d= because it is written once per row and there are a hundred
       thousand of them. */
    /* No classes on the cells: which column a cell is in is what those classes were saying, and
       the stylesheet can see that for itself. The status attribute stays — the filter reads it —
       under a shorter name, because it is written once per row and there are a hundred thousand
       of them. Together, 4 MB of the 30 at that size. */
    /* k marks a link cell, n one with no Student PID to build a link from. Two letters, because
       they are written once per row and there have been eight hundred thousand of them. */
    const LK = srvMode ? '<td class="k"></td><td class="k"></td>' : '<td class="k"></td>';
    const NOLK = srvMode ? '<td class="k n"></td><td class="k n"></td>' : '<td class="k n"></td>';
    let body = "";
    rows.forEach(function (r) {
      body += '<tr d="' + r.result + '">' +
        "<td>" + xesc(LBL[r.result] || r.result) + "</td>" +
        "<td>" + xesc(r.reg) + "</td><td>" + xesc(r.spid) + "</td>" + (r.spid ? LK : NOLK) +
        "<td>" + xesc(r.remarks || "") + "</td>" +
        "<td>" + xesc(r.details || "") + "</td></tr>";
    });
    const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>UMS Reconciler — Report</title><style>' +
      'body{margin:0;background:#0d0f1a;color:#eef1fb;padding:24px;' +
      /* the same stack the app itself uses — this file is mostly Bengali and is the one that
         gets mailed to people whose machines are not this one */
      'font:14px/1.5 system-ui,"Segoe UI",Roboto,"Noto Sans Bengali",sans-serif}' +
      'h1{font-size:20px;margin:0 0 4px}.sub{color:#8b91b4;margin:0 0 16px;font-size:13px}' +
      '.chips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}' +
      '.chip{background:#161a2b;border:1px solid #2a3050;border-radius:20px;padding:5px 12px;font-size:13px}' +
      '.chip.ok{border-color:#37d18b}.chip.no,.chip.error{border-color:#ff6b7d}.chip.warn,.chip.nf{border-color:#ffb454}.chip.cw,.chip.zero{border-color:#8b91b4}' +
      /* …and the same two swap meaning in two-server mode, so they swap colour with them */
      (srvMode ? '.chip.cw{border-color:#ff6b7d}.chip.zero{border-color:#ffb454}' : "") +
      '.bar{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}' +
      '.f{cursor:pointer;background:#161a2b;border:1px solid #2a3050;color:#eef1fb;border-radius:8px;padding:6px 12px;font-size:13px}' +
      '.f.active{background:#5b4ff0;border-color:#5b4ff0}' +
      'table{border-collapse:collapse;width:100%;font-size:13px}' +
      'th,td{border:1px solid #2a3050;padding:7px 10px;text-align:left;vertical-align:top;color:#c3c8e6}' +
      'th{background:#161a2b;color:#8b91b4;position:sticky;top:0}' +
      /* the colour comes off d=, the attribute the filter needs on every row anyway — carrying it
         a second and third time as classes cost 8 MB at 100,000 students and said nothing new */
      'td:first-child{font-weight:700;white-space:nowrap}' +
      'tr[d=ok] td:first-child{color:#37d18b;box-shadow:inset 3px 0 #37d18b}' +
      'tr[d=zero] td:first-child,tr[d=nf] td:first-child{color:#ffb454;box-shadow:inset 3px 0 #ffb454}' +
      'tr[d=no] td:first-child,tr[d=error] td:first-child,tr[d=cw] td:first-child{color:#ff6b7d;box-shadow:inset 3px 0 #ff6b7d}' +
      (srvMode
        ? 'tr[d=cw] td:first-child{color:#ff6b7d;box-shadow:inset 3px 0 #ff6b7d}' +
          'tr[d=zero] td:first-child{color:#ffb454;box-shadow:inset 3px 0 #ffb454}'
        : 'tr[d=cw] td:first-child{color:#8b91b4;box-shadow:inset 3px 0 #8b91b4}' +
          'tr[d=zero] td:first-child{color:#8b91b4;box-shadow:inset 3px 0 #8b91b4}') +
      /* the last column is the quiet one and the link columns are the fourth and fifth — the
         cells no longer carry a class to say what their position already says */
      '#tb td:last-child{font-size:12px;color:#8b91b4}' +
      '#tb td:nth-child(4) a,#tb td:nth-child(5) a{color:#8fb4ff;text-decoration:none}' +
      '#tb td:nth-child(4) a:hover,#tb td:nth-child(5) a:hover{text-decoration:underline}' +
      /* An empty link cell says "Open ↗" without carrying the words: written by the
         stylesheet, it costs nothing per row, and the moment a real anchor goes in the cell
         stops being empty and the rule stops applying. */
      '#tb td.k:empty::after{content:"Open ↗";color:#8fb4ff;cursor:pointer}' +
      '#tb td.k:empty:hover::after{text-decoration:underline}' +
      '#tb td.k.n:empty::after{content:"—";color:#8b91b4;cursor:default;text-decoration:none}' +
      '.hide{display:none}' +
      '@media print{.bar{display:none}body{background:#fff;color:#000}th{background:#eee}}' +
      '</style></head><body>' +
      '<h1>UMS Reconciler — Report</h1>' +
      '<p class="sub">' + xesc(baseUrl) + ' · ' + nStu + ' students · ' + rows.length + ' rows · ' + xesc(new Date().toLocaleString()) + '</p>' +
      '<div class="chips">' + chip("ok") + chip("no") + chip("error") + chip("cw") + chip("zero") + chip("nf") + '</div>' +
      '<div class="bar">' +
      '<button class="f active" data-f="all">All</button>' +
      '<button class="f" data-f="no">' + xesc(LBL.no) + '</button>' +
      '<button class="f" data-f="cw">' + xesc(LBL.cw) + '</button>' +
      '<button class="f" data-f="zero">' + xesc(LBL.zero) + '</button>' +
      '<button class="f" data-f="ok">' + xesc(LBL.ok) + '</button>' +
      '<button class="f" data-f="nf">' + xesc(LBL.nf) + '</button></div>' +
      '<table><thead><tr><th>Status</th><th>Student Reg</th><th>Program Id</th>' +
      (srvMode ? '<th>Expected Link</th><th>Actual Link</th>' : '<th>Payment History Link</th>') +
      '<th>Remarks</th><th>Details</th></tr></thead>' +
      '<tbody id="tb">' + body + '</tbody></table>' +
      /* The two ids are in cells 2 and 3 and the rest of the address is the same on every row,
         so it is written once here and the anchor is made from it — but only for the row the
         pointer is actually over.

         Building all of them up front is what this used to do, and at the sizes the tool now
         produces it is what stopped the page working: two innerHTML assignments a row, 1.6
         million anchors on an 800,000-row report, on a page already 660 MB. Measured at 400,000
         rows: 6.8 s of parsing HTML into anchors — and then the browser holds every one of
         them. The report was that the links never appeared at all.

         A row is filled when the pointer arrives on it, which is before any click, any
         middle-click and any right-click — so Open in new tab and Copy link address all still
         work, on the row you are pointing at. Nothing is built for the rows nobody visits.
         Touch has no hover, so a click on an unfilled cell opens it directly. */
      '<script>(function(){var E=' + JSON.stringify(payBase()) + ',A=' + JSON.stringify(srvMode ? payBase(baseUrl2) : "") + ';' +
      'function u(b,reg,spid){return b+"HistoryOfPayment?studentProgramId="+encodeURIComponent(spid)+' +
      '"&programId=0&sessionId=0&stdRollOrRegistrationNo="+encodeURIComponent(reg)}' +
      'var tb=document.getElementById("tb");' +
      'function fill(tr){if(!tr||tr.__k)return;tr.__k=1;var c=tr.cells,reg=c[1].textContent,spid=c[2].textContent;' +
      'if(!spid)return;' +
      'function mk(td,b){var a=document.createElement("a");a.href=u(b,reg,spid);a.target="_blank";' +
      'a.rel="noopener";a.textContent="Open ↗";td.appendChild(a)}' +
      'mk(c[3],E);if(A)mk(c[4],A)}' +
      'tb.addEventListener("mouseover",function(e){var tr=e.target.closest("tr");if(tr)fill(tr)});' +
      'tb.addEventListener("click",function(e){var td=e.target.closest("td");' +
      'if(!td||td.querySelector("a"))return;var i=td.cellIndex;if(i!==3&&(i!==4||!A))return;' +
      'var c=td.parentNode.cells,spid=c[2].textContent;if(!spid)return;' +
      'window.open(u(i===3?E:A,c[1].textContent,spid),"_blank","noopener")});' +
      'var bar=document.querySelector(".bar");bar.addEventListener("click",function(e){var b=e.target.closest(".f");if(!b)return;' +
      '[].forEach.call(bar.children,function(x){x.classList.remove("active")});b.classList.add("active");var f=b.getAttribute("data-f");' +
      '[].forEach.call(document.querySelectorAll("#tb tr"),function(tr){var st=tr.getAttribute("d");var show=f==="all"||st===f||(f==="no"&&st==="error");tr.classList.toggle("hide",!show)})})})();<\/script>' +
      '</body></html>';
    return html;
  }
  /* The xlsx/zip write side (CRC, crc32Run, crc32, cat, xesc, cl, FILL_STYLE, LINK_STYLE, rowXml,
     sheetChunks, sheetXml, ctXml, tabName, wbXml, wbrXml, deflateRaw, deflateChunks, zipPack,
     zipStore) moved to lib/xlsx.js — self.XLSX. xesc is still used by the HTML report below, so it
     keeps a thin reference; the sheet/zip helpers that buildBook calls keep theirs further down. */
  const xesc = self.XLSX.xesc;

  /* Excel will not open a sheet with more rows than this, and a workbook that says it has more
     is "repaired" — which means emptied — rather than refused. */
  const XLSX_MAX_ROWS = 1048576;

  /* rowXml, sheetChunks, sheetXml, ctXml, tabName, wbXml, wbrXml moved to lib/xlsx.js (self.XLSX).
     buildBook below writes worksheets through sheetChunks and names the parts through ctXml/wbXml/
     wbrXml, so those four keep thin references; rowXml/sheetXml/tabName are reached via self.XLSX. */
  const sheetChunks = self.XLSX.sheetChunks;
  const ctXml = self.XLSX.ctXml, wbXml = self.XLSX.wbXml, wbrXml = self.XLSX.wbrXml;
  const RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  const STY = '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><u/><color rgb="FF0563C1"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="6"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFC6EFCE"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFC7CE"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE0E0E0"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFEB9C"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="0" fillId="5" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top"/></xf><xf numFmtId="0" fontId="1" fillId="5" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  /* deflateRaw, deflateChunks, zipPack, zipStore moved to lib/xlsx.js (self.XLSX). buildBook packs
     the workbook through zipPack, so it keeps a thin reference; the rest are reached via self.XLSX. */
  const zipPack = self.XLSX.zipPack;
  /* Every flagged receipt's raw cells in one file. The HTML and Excel reports say WHAT the tool
     concluded; this says what it read. When a verdict is disputed the argument only moves on the
     numbers, and fetching them again by hand — page by page, student by student — is the slow part
     of every such round. Honours the chosen filter, so "Mismatch" exports only those. */
  function exportRaw() {
    const rows = flatRows().filter(function (r) { return r.raw; });
    if (!rows.length) return;
    /* the raw file holds only the rows that kept their cells, so it says its own count */
    try { dl(new Blob([buildRaw(rows)], { type: "text/plain;charset=utf-8;" }), "txt", fileTag(rows.length)); }
    catch (e) { exportFailed(e); }
  }
  function buildRaw(rows) {
    /* Two seventy-eight-character rules per student came to 22% of the file — a fifth of it spent
       on ink. A blank line above each heading and one short rule under it separate the students
       just as clearly, and what is left is the cells, which are why the file exists. */
    const NL = "\n", THIN = "-".repeat(20) + NL;
    let out = "UMS Reconciler " + ver() + " · " + new Date().toLocaleString() +
      " · " + rows.length + " flagged" + NL + baseUrl + NL;
    rows.forEach(function (r) {
      out += NL +
        r.status + " · reg " + r.reg + " · spid " + r.spid +
        (r.program ? " · " + r.program : "") + NL +
        r.remarks + NL + THIN + r.raw;
    });
    return out;
  }

  async function exportXlsx() {
    const rows = flatRows(); if (!rows.length) return;
    try {
      dl(new Blob([await buildXlsx(rows)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "xlsx", fileTag(rows.length));
    } catch (e) { exportFailed(e); }
  }
  /* async because compressing is: CompressionStream has no synchronous form. */
  /* one tab: a name and the rows that go on it */
  /* noDetails drops the long "Details" listing column — the auto-saved Success/Error files leave it
     out (the Remarks line is enough there); the ⬇ Excel Report button keeps it. The Link columns sit
     before Remarks, so dropping the last column never shifts the link indexes. */
  function xlsxTab(name, rows, noDetails) {
    const base = srvMode
      ? ["Status", "Student Reg", "Program Id", "Expected Link", "Actual Link", "Remarks"]
      : ["Status", "Student Reg", "Program Id", "Payment History Link", "Remarks"];
    const header = noDetails ? base : base.concat(["Details"]);
    const mat = rows.map(function (r) {
      const cells = srvMode
        ? [r.status, r.reg, r.spid, r.link, r.link2, r.remarks]
        : [r.status, r.reg, r.spid, r.link, r.remarks];
      if (!noDetails) cells.push(r.details);
      return cells;
    });
    return { name: name, header: header, mat: mat,
      colors: rows.map(function (r) { return r.color; }),
      links: srvMode ? [3, 4] : [3] };
  }

  /* A workbook of one tab or several. Every part that names the sheets is built from the same
     list, so they cannot disagree — and a workbook whose parts disagree is not refused by Excel,
     it is "repaired", which means opened empty. */
  async function buildBook(tabs) {
    const enc = new TextEncoder();
    tabs.forEach(function (s) {
      /* Excel will not open a sheet with more rows than this, and a workbook claiming more is
         repaired rather than refused, so it is better to say so than to write one. */
      if (s.mat.length + 1 > XLSX_MAX_ROWS) {
        throw new Error(t("xlsx_toobig")
          .replace("{n}", (s.mat.length + 1).toLocaleString())
          .replace("{m}", XLSX_MAX_ROWS.toLocaleString()));
      }
    });
    const parts = [
      { name: "[Content_Types].xml", data: enc.encode(ctXml(tabs.length)) },
      { name: "_rels/.rels", data: enc.encode(RELS) },
      { name: "xl/workbook.xml", data: enc.encode(wbXml(tabs.map(function (s) { return s.name; }))) },
      { name: "xl/_rels/workbook.xml.rels", data: enc.encode(wbrXml(tabs.length)) },
      { name: "xl/styles.xml", data: enc.encode(STY) }
    ];
    tabs.forEach(function (s, i) {
      /* in pieces: see sheetChunks — the whole worksheet as one string stops existing at about
         560,000 students, which is a size this tool is asked for.
         The first tab is the selected one, matching activeTab="0" in the workbook above. */
      parts.push({ name: "xl/worksheets/sheet" + (i + 1) + ".xml",
        chunks: function () { return sheetChunks(s.header, s.mat, s.colors, s.links, 0, i === 0); } });
    });
    return zipPack(parts);
  }

  /* what the ⬇ Excel Report button writes: one tab, holding whatever the filter selected */
  async function buildXlsx(rows) {
    return buildBook([xlsxTab(t("tab_all"), rows)]);
  }

  /* …and what the run saves by itself: the same split the Total Problem tile makes, so the tab
     that needs someone can be opened without filtering a sheet of ninety thousand rows first. */
  async function buildBookSplit(rows) {
    /* r.result, not r.status — status is the sentence on screen ("Matched (manual)"), result is
       the code the tiles count. A student marked matched by hand already carries "ok" here, so the
       two tabs and the Total Problem tile always name the same students. */
    const bad = rows.filter(function (r) { return notOk(r.result); });
    const ok = rows.filter(function (r) { return !notOk(r.result); });
    return buildBook([
      xlsxTab(t("tab_problem") + " (" + bad.length + ")", bad),
      xlsxTab(t("tab_ok") + " (" + ok.length + ")", ok)
    ]);
  }

  /* ---------- saving a finished run ----------
     Switched on, everything the run produced goes into a folder of its own, named for when the run
     finished, so two runs never land on top of each other. */
  let saveOnFinish = false, dirHandle = null, dirName = "";

  /* A directory handle is not JSON, so chrome.storage cannot hold it; IndexedDB can, and that is
     the only way the chosen folder survives closing the page. */
  function idb(fn, store) {
    store = store || "kv";
    return new Promise(function (res, rej) {
      let rq;
      try { rq = indexedDB.open("umsrec", 2); } catch (e) { rej(e); return; }
      /* Version 2 adds "ck", the run checkpoint. Both stores are created by name and only when
         absent, so a browser arriving from version 1 keeps the folder handle already in "kv". */
      rq.onupgradeneeded = function () {
        const db = rq.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
        if (!db.objectStoreNames.contains("ck")) db.createObjectStore("ck");
      };
      rq.onerror = function () { rej(rq.error); };
      rq.onsuccess = function () {
        const db = rq.result;
        let out;
        try {
          const tx = db.transaction(store, "readwrite");
          const r = fn(tx.objectStore(store));
          tx.oncomplete = function () { db.close(); res(r ? r.result : undefined); };
          tx.onerror = function () { db.close(); rej(tx.error); };
        } catch (e) { db.close(); rej(e); }
        return out;
      };
    });
  }

  /* Permission to write does not survive closing the page, and asking again needs a click — which
     is exactly what there is none of at the end of a long run. So it is asked for when the folder
     is chosen and only CHECKED when the run ends; if it has lapsed the run falls back to Downloads
     rather than losing what it just spent an hour producing. */
  async function dirUsable(h) {
    if (!h || !h.queryPermission) return false;
    try { return (await h.queryPermission({ mode: "readwrite" })) === "granted"; }
    catch (e) { return false; }
  }

  /* Permission to write to the chosen folder does not survive the page being closed: the handle
     comes back out of IndexedDB, the grant does not. Getting it back needs a user gesture, and
     the end of a run is the one moment there is certainly no click — so saveRun() could only
     ever ask whether it still had permission, find that it did not, and quietly write to
     Downloads instead. Chosen folder, switch on, and the files somewhere else, every session
     after the first.

     Start is a click. That is the whole fix: ask here, before the run, and by the time it
     finishes the answer is already known. A refusal is not fatal — the run still saves, to
     Downloads, and the progress line says where it went. */
  async function claimDir() {
    if (!saveOnFinish || !dirHandle || !dirHandle.queryPermission) return;
    try {
      if ((await dirHandle.queryPermission({ mode: "readwrite" })) === "granted") return;
      if (dirHandle.requestPermission) await dirHandle.requestPermission({ mode: "readwrite" });
    } catch (e) { /* refused, or the folder is gone — saveRun() falls back to Downloads */ }
    paintSaveRow();
  }

  /* Local time, and safe on every filesystem — no colons, no slashes. Seconds are in it because
     re-running a small sheet twice in one minute is ordinary. */
  function runFolder() {
    const d = new Date(), p = function (n) { return String(n).padStart(2, "0"); };
    return "UMS " + d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) +
      " " + p(d.getHours()) + "-" + p(d.getMinutes()) + "-" + p(d.getSeconds());
  }

  /* Two files, both holding the whole run — whatever the filter on screen says, because nobody
     chose it for the archive.

     The page is the big one: a hundred thousand rows take about seventeen seconds to become
     usable, against under a second for five thousand, and no amount of trimming bytes changes
     that — the rows are the wait. It carries them anyway. Someone reading a saved run wants the
     clean students in front of them too, and the filter chips at the top of the page put either
     half on screen in a click. */
  /* The workbook, and only the workbook.

     The page used to be written beside it, on the reasoning that someone opening a saved run
     wants to read it rather than open Excel. But it is the expensive half — a hundred thousand
     rows of HTML is tens of megabytes to build and write, at the end of a run, while the tab is
     still the thing standing between the work and its report — and the workbook already holds
     every row, in two tabs, problems first. The ⬇ HTML button is still there for the times a
     page is what is wanted, and it makes one from whatever is on screen in a second or two. */
  async function runFiles() {
    const rows = flatRows(true);
    if (!rows.length) return [];
    /* Two separate workbooks, not two tabs: all Error (what needs a person) and all Success — each
       named for the input file + sheet, the outcome, and the date-time, so they are told apart at a
       glance and never overwrite one another. Both are always written, even an empty one, so "0
       errors" is itself on record. */
    const bad = rows.filter(function (r) { return notOk(r.result); });
    const ok = rows.filter(function (r) { return !notOk(r.result); });
    const base = outBase(), ts = stamp();
    const mk = async function (rs, word) {
      /* noDetails: the auto-saved files skip the long Details column — ⬇ Excel Report keeps it */
      return new Blob([await buildBook([xlsxTab(word + " (" + rs.length + ")", rs, true)])],
        { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    };
    return [
      { name: base + " - Error - " + ts + ".xlsx", blob: await mk(bad, t("tab_problem")) },
      { name: base + " - Success - " + ts + ".xlsx", blob: await mk(ok, t("tab_ok")) }
    ];
  }

  /* Downloads cannot be given an absolute path — whatever is asked for lands inside the user's
     Downloads folder — so this is the fallback, not the main road. */
  function saveViaDownloads(folder, files) {
    return new Promise(function (res) {
      let n = 0;
      const done = function () { if (++n >= files.length) res("Downloads / UMS Reconciler / " + folder); };
      files.forEach(function (f) {
        const url = URL.createObjectURL(f.blob);
        try {
          chrome.downloads.download({ url: url, filename: "UMS Reconciler/" + folder + "/" + f.name,
            saveAs: false, conflictAction: "uniquify" }, function () {
              setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
              done();
            });
        } catch (e) { URL.revokeObjectURL(url); done(); }
      });
      if (!files.length) res("");
    });
  }

  /** Returns where it went, or "" if it did not run or produced nothing. */
  async function saveRun() {
    if (!saveOnFinish) return "";
    const files = await runFiles();
    if (!files.length) return "";
    const folder = runFolder();
    if (await dirUsable(dirHandle)) {
      try {
        const sub = await dirHandle.getDirectoryHandle(folder, { create: true });
        for (let i = 0; i < files.length; i++) {
          const fh = await sub.getFileHandle(files[i].name, { create: true });
          const w = await fh.createWritable();
          await w.write(files[i].blob);
          await w.close();
        }
        return dirName + " / " + folder;
      } catch (e) { /* the folder moved, was deleted, or is not writable — fall through */ }
    }
    return saveViaDownloads(folder, files);
  }

  function paintSaveRow() {
    const sw = $("saveSw"); if (sw) { sw.checked = saveOnFinish; if (sw.parentNode) sw.parentNode.classList.toggle("on", saveOnFinish); }
    const btn = $("pickDir"); if (btn) { btn.disabled = !saveOnFinish; btn.style.display = saveOnFinish ? "" : "none"; }   // the Folder button belongs to the save flow — show it only when "save the results" is on
    const el = $("saveWhere");
    if (el) el.textContent = saveOnFinish
      ? (dirName ? "→ " + dirName + " / " + t("save_folder") : "→ " + t("save_downloads"))
      : "";
  }

  async function pickDir() {
    if (!window.showDirectoryPicker) { const el = $("saveWhere"); if (el) el.textContent = t("save_nopicker"); return; }
    try {
      const h = await window.showDirectoryPicker({ mode: "readwrite", id: "umsrec" });
      if (h.requestPermission && (await h.requestPermission({ mode: "readwrite" })) !== "granted") return;
      dirHandle = h; dirName = h.name;
      try { await idb(function (st) { return st.put(h, "dir"); }); } catch (e) {}
      try { chrome.storage.local.set({ saveDirName: dirName }); } catch (e) {}
      paintSaveRow();
    } catch (e) { /* the picker was cancelled — nothing to say */ }
  }

  // ---------- misc ----------
  function updateCount() {
    const cn = $("cnt"); if (!cn) return;
    const n = entries.length;
    cn.textContent = (lang === "bn" ? n.toLocaleString("bn-BD") : n) + " " + t("items");
    // nothing to check → Start stays disabled (a run in progress keeps it disabled anyway)
    const btn = $("run");
    if (btn && !run) { btn.disabled = n === 0; btn.title = n ? "" : t("p_input"); }
  }
  /* What the last test found on each server: null = never tested, "busy" = asking now.
     Both badges are drawn from here and nowhere else — they used to carry their own data-i18n, so
     switching language repainted a tested badge back to "not checked" and asked for the test
     again for no reason. */
  const connState = { conn: null, conn2: null };
  const CONN_CLS = { ok: "ok", no: "no", fail: "no" };
  const connProto = { conn: "", conn2: "" };
  function paintConn() {
    const c2 = $("conn2"); if (c2) c2.style.display = srvMode ? "" : "none";
    [["conn", "conn_exp"], ["conn2", "conn_act"]].forEach(function (p) {
      const el = $(p[0]); if (!el) return;
      const st = connState[p[0]];
      /* Two badges side by side must say which is which, or a red one sends you to the wrong
         server. With one server there is nothing to disambiguate, so the tag stays off. */
      const tag = srvMode ? t(p[1]) + " · " : "";
      el.textContent = tag + (st === null ? t("conn_unchecked") : st === "busy" ? t("checking")
        : st === "ok" ? t("conn_ok") : st === "no" ? t("conn_no") : t("conn_fail"));
      el.className = "badge " + (st === null || st === "busy" ? "mut" : CONN_CLS[st] || "no");
    });
  }
  /* What the browser will actually do with "একসাথে কয়টি অনুরোধ".

     Over HTTP/1.1 Chrome opens at most six connections to one host and queues everything else, so
     a run set to 25 has 25 fetches outstanding and six on the wire. Over HTTP/2 they share one
     connection and the setting means what it says. Measured, not assumed: fifty simultaneous
     fetches to an HTTP/1.1 host arrived six at a time.

     The connection test has just loaded a page from this server, so the answer is already in the
     Resource Timing entry for it. */
  const HOST_LIMIT_H1 = 6;
  /* One student is not one request. Program Wise and Course Wise are fetched together, and in
     two-server mode that pair goes to each server at once — so the box, which is set in
     students, is a number of pages twice or four times its size. It said "requests" for a long
     time, which mattered most to whoever was holding it down to protect the server. */
  function pagesPerStudent() { return srvMode ? 4 : 2; }
  function pagesPerHost() { return 2; }   // …and both of them go to the same host
  function protoOf(url) {
    try {
      const es = performance.getEntriesByType("resource");
      for (let i = es.length - 1; i >= 0; i--) {
        if (es[i].name === url && es[i].nextHopProtocol) return es[i].nextHopProtocol;
      }
    } catch (e) {}
    return "";
  }
  /* How many STUDENTS can be in flight at once, given what the servers speak.

     Two servers are two hosts and two connection pools — but a student needs both of them, so
     the two pools do not add up: the run goes at the speed of whichever host allows fewer
     students, and each host is asked for two pages per student, not one. Summing the pools and
     counting a student as a request said 12 where the truth is 3, which is the number someone
     reads before deciding the tool is fast enough. */
  function realConc() {
    const ps = [connProto.conn, srvMode ? connProto.conn2 : null].filter(function (p) { return p; });
    if (!ps.length) return null;                       // not tested yet — say nothing
    let cap = Infinity;
    ps.forEach(function (p) {
      const students = /^h2|^h3/.test(p) ? 1000 : Math.floor(HOST_LIMIT_H1 / pagesPerHost());
      if (students < cap) cap = students;
    });
    return Math.min(conc, Math.max(1, cap));
  }
  async function testOneConn(badge, base) {
    if (!$(badge)) return;
    connState[badge] = "busy"; connProto[badge] = ""; paintConn();
    try {
      const url = payBase(base) + "PaymentHistory";
      const r = await fetchHtml(url);
      const ok = r.ok && !/Account\/Login/i.test(r.html) && /stdRollOrRegistrationNo/i.test(r.html);
      connState[badge] = ok ? "ok" : "no";
      connProto[badge] = protoOf(url);
    } catch (e) { connState[badge] = "fail"; }
    paintConn(); paintConc();
  }
  /* Said under the Parallel box, where the number that may be a fiction actually is. */
  function paintConc() {
    const el = $("concNote"); if (!el) return;
    const real = realConc();
    if (real === null) { el.textContent = ""; el.className = "cnote"; return; }
    const p = connProto.conn || "http/1.1";
    const capped = real < conc;
    /* {n} is what actually goes at once, {c} what the box says — the same number when nothing is
       holding the run back, which is all the ✓ claims. Numerals go through the same localisation
       as every other number on the page; a Latin 25 inside a Bengali sentence is a different kind
       of wrong from a bad translation and just as visible. */
    const num = function (v) { return lang === "bn" ? Number(v).toLocaleString("bn-BD") : String(v); };
    const each = pagesPerStudent(), reqs = real * each;
    el.textContent = t(capped ? "conc_capped" : "conc_real")
      .replace("{n}", num(real)).replace("{c}", num(conc)).replace("{r}", num(reqs));
    /* two sentences: what the browser will let through, and what the box means in pages */
    el.title = t(capped ? "conc_why_capped" : (/^h2|^h3/.test(p) ? "conc_why_h2" : "conc_why_room"))
      .replace("{p}", p) + "\n\n" + t("conc_many_pc")
        .replace("{e}", num(each)).replace("{n}", num(conc))
        .replace("{r}", num(conc * each)).replace("{r4}", num(conc * each * 4));
    el.className = "cnote " + (capped ? "warn" : "ok");
  }
  /* Both servers, because a run needs a session on both — one green badge would say the run is
     ready when half of it cannot load a page. */
  async function testConn() {
    await testOneConn("conn", baseUrl);
    if (srvMode) await testOneConn("conn2", baseUrl2);
    paintConc();
  }
  function saveCfg() { try { chrome.storage.local.set({ baseUrl: baseUrl, baseUrl2: baseUrl2, srvMode: srvMode, appConc: conc, appTol: tol }); $("saveCfg").textContent = t("saved"); setTimeout(function () { $("saveCfg").textContent = t("save"); }, 1500); } catch (e) {} }

  /* Show what the chosen mode needs and relabel everything for it. t() already resolves the s_
     twins, so applyLang() repainting the data-i18n nodes is the whole relabelling — the tiles, the
     filters and the pills follow from it. */
  function applySrvMode() {
    const row = $("base2row"); if (row) row.style.display = srvMode ? "" : "none";
    /* the track has to gain a column with the field, or the buttons land in the wrong one */
    const cg = $("connGrid"); if (cg) cg.classList.toggle("two", srvMode);
    /* The tiles and chips are the same six buckets in both modes, but not the same severities:
       grey means "nothing to do here" on a single-server run and "money did not survive the
       migration" on a two-server one. One class on body, and the colours follow the meaning. */
    document.body.classList.toggle("srv", srvMode);
    const sh = $("srvHint"); if (sh) sh.style.display = srvMode ? "" : "none";
    const sw = $("srvSw"); if (sw && sw.parentNode) sw.parentNode.classList.toggle("on", srvMode);
    /* every mode-dependent word, in one sweep: t() resolves the s_ twins and applyLang() repaints
       each data-i18n node from it, so nothing here writes a label by hand and no label can be set
       and then quietly overwritten. */
    applyLang(lang);
    paintConc();      // two servers means two connection pools, so the ceiling moves with the mode
  }
  function setSrvMode(v) {
    srvMode = !!v;
    applySrvMode();
    /* A finished run answered the other question — its verdicts do not carry over, and leaving the
       cards on screen under the new labels would put two different meanings on one word. */
    students = []; $("list").innerHTML = "";
    ["ok", "no", "cw", "zero", "nf", "err", "stu", "done"].forEach(function (k) { T[k] = 0; });
    T.total = 0; paintTiles(); $("fill").style.width = "0%";
    $("html").disabled = true; $("xlsx").disabled = true; $("raw").disabled = true;
    $("prog").textContent = t("ready");
    try { chrome.storage.local.set({ srvMode: srvMode }); } catch (e) {}
  }

  /* What the sticky topbar leaves for everything under it.
     Measured, not assumed: 61px on a wide screen and 77px once the subtitle wraps onto a
     second line, and it moves again with the language, the theme's font or a zoom. Anything
     that sticks below the topbar reads this, so it is taken from the element and re-taken
     whenever the thing that changes it changes. */
  function measureTop() {
    const t = document.querySelector(".topbar"); if (!t) return;
    const h = Math.round(t.getBoundingClientRect().height);
    if (h) document.documentElement.style.setProperty("--top-h", h + "px");
  }

  /* ---------- sections ----------
     Both live in this document and one of them is shown. Nothing is torn down on the way out:
     a run in Payment History keeps its workers, its answers and its list, because none of that
     survives a page that is left. */
  let page = "pay";

  function showPage(p) {
    page = (p === "crm" || p === "adm" || p === "fn" || p === "cc" || p === "exam") ? p : "pay";
    const set = function (id, yes) { const e = $(id); if (e) e.classList.toggle("on", yes); };
    set("pgPay", page === "pay"); set("pgCrm", page === "crm"); set("pgAdm", page === "adm"); set("pgFn", page === "fn"); set("pgCc", page === "cc"); set("pgExam", page === "exam");
    set("navPay", page === "pay"); set("navCrm", page === "crm"); set("navAdm", page === "adm"); set("navFn", page === "fn"); set("navCc", page === "cc"); set("navExam", page === "exam");
    /* what is inside CRM is listed only while CRM is the open section */
    set("crmSub", page === "crm");
    if (page === "crm") self.APP.crm.show(crmTab);
    if (page === "adm") self.APP.adm.onShow();
    if (page === "cc" && self.APP.cc) self.APP.cc.onShow();
    if (page === "exam" && self.APP.exam) self.APP.exam.onShow();
    /* The subtitle belongs to whichever section is open. Written as a data-i18n key rather than
       as text, so applyLang() keeps it right when the language changes under it. */
    const key = page === "pay" ? "subtitle" : page === "crm" ? "crm_sub" : page === "fn" ? "fn_sub" : page === "cc" ? "cc_sub" : page === "exam" ? "ex_sub" : "adm_sub";
    const sub = $("sub");
    if (sub) { sub.setAttribute("data-i18n", key); sub.textContent = t(key); }
    try { chrome.storage.local.set({ page: page }); } catch (e) {}
    measureTop();      // the subtitle changed, and on a narrow screen that changes the height
  }
  /* Which of CRM's own pages is open. One so far; the shape is here so that the second is a
     button and a div rather than a rearrangement. */
  let crmTab = "dash";
  /* Debounce timers for the New Admission institute/approver typeaheads. The handlers live in
     js/adm.js; only these wire-owned timers stay here, where the input listeners are attached. */
  let admInstTimer = null, admApprTimer = null;

  /* …and the menu says whether the other section is busy, since leaving it running is the whole
     point of keeping both in one page */
  function paintBusy() {
    const b = $("navPay"); if (b) b.classList.toggle("running", !!run);
  }

  // ---------- wire ----------
  /* toggle, not assign: body also carries .srv, which says the tiles are counting a different set
     of things, and an outright assignment threw that away every time the theme was switched. */
  function applyTheme(t) {
    document.body.classList.toggle("light", t === "light");
    /* The page's own scrollbar belongs to the ROOT element, and the theme class is on <body> — so
       the CSS rule above reaches every box inside the page but not the one down the side of it.
       This does. */
    try { document.documentElement.style.colorScheme = (t === "light" ? "light" : "dark"); } catch (e) {}
    const b = $("theme"); if (b) b.textContent = (t === "light" ? "🌙 Dark" : "☀ Light");
  }
  function wire() {
    try { const v = chrome.runtime.getManifest().version; const el = $("ver"); if (el) el.textContent = "v" + padVer(v); } catch (e) {}
    $("base").value = baseUrl; $("conc").value = conc; $("tol").value = tol;
    /* Remember the last-used addresses on their own, without waiting for the Save button — so a
       reload comes back to the server you were actually using, not the default. Debounced so it is
       not written on every keystroke. */
    let baseSaveT;
    const persistBase = function () {
      clearTimeout(baseSaveT);
      baseSaveT = setTimeout(function () { try { chrome.storage.local.set({ baseUrl: baseUrl, baseUrl2: baseUrl2 }); } catch (e) {} }, 400);
    };
    $("base").addEventListener("input", function () { baseUrl = this.value.trim() || "https://ums-5.osl.team"; persistBase(); });
    if ($("base2")) {
      $("base2").value = baseUrl2;
      $("base2").addEventListener("input", function () { baseUrl2 = this.value.trim() || "https://ums-41.osl.team"; persistBase(); });
    }
    if ($("srvSw")) {
      $("srvSw").checked = srvMode;
      $("srvSw").addEventListener("change", function () { setSrvMode(this.checked); testConn(); });
    }
    /* Single Reconcile on/off — the in-page panel (content.js) reads this "singleOn" setting and
       shows or hides its Single Reconcile button. Default on. */
    if ($("singleSw")) {
      $("singleSw").addEventListener("change", function () {
        try { chrome.storage.local.set({ singleOn: this.checked }); } catch (e) {}
        if (this.parentNode) this.parentNode.classList.toggle("on", this.checked);
      });
    }
    applySrvMode();
    /* Painted from the settings that are already loaded, not from the folder handle: the handle
       arrives later, or never (IndexedDB can be unavailable), and until it did the switch read OFF
       while saving was on — so the run wrote files the page said it would not. All the handle adds
       is the folder name. */
    paintSaveRow();
    $("conc").addEventListener("input", function () { let v = parseInt(this.value, 10); if (isNaN(v)) return; conc = Math.max(1, Math.min(300, v)); if (v !== conc) this.value = conc; paintConc(); try { chrome.storage.local.set({ appConc: conc }); } catch (e) {} });
    /* night-window "Students at once": persist and apply the time-based ceiling */
    const hmToMin = function (s) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "")); return m ? (Math.min(23, +m[1]) * 60 + Math.min(59, +m[2])) : 0; };
    const saveNight = function () { try { chrome.storage.local.set({ nightOn: nightOn, nightFrom: nightFrom, nightTo: nightTo, nightConc: nightConc }); } catch (e) {} };
    /* Show the times only when the toggle is on, and let the whole settings row reflow: off, the
       night cell shrinks to just the switch and the other fields spread back to their former widths;
       on, the grid widens the night cell (via .night-on) to fit the times on one line. */
    const showNightCfg = function () {
      const c = $("nightCfg"); if (c) c.style.display = nightOn ? "" : "none";
      const g = $("setGrid"); if (g) g.classList.toggle("night-on", nightOn);
    };
    if ($("nightSw")) $("nightSw").addEventListener("change", function () { nightOn = this.checked; if (this.parentNode) this.parentNode.classList.toggle("on", nightOn); showNightCfg(); saveNight(); });
    showNightCfg();   // sync the row to the restored toggle state on load
    if ($("nightFrom")) $("nightFrom").addEventListener("input", function () { nightFrom = hmToMin(this.value); saveNight(); });
    if ($("nightTo")) $("nightTo").addEventListener("input", function () { nightTo = hmToMin(this.value); saveNight(); });
    if ($("nightConc")) $("nightConc").addEventListener("input", function () { let v = parseInt(this.value, 10); if (isNaN(v)) return; nightConc = Math.max(1, Math.min(300, v)); if (v !== nightConc) this.value = nightConc; saveNight(); });
    $("tol").addEventListener("input", function () { const v = parseFloat(this.value); tol = isNaN(v) ? 0 : Math.max(0, v); try { chrome.storage.local.set({ appTol: tol }); } catch (e) {} });
    /* "Carry on" is a run starting, and every reason Start has to ask for the folder first
       applies here twice over: a resumed run is one whose page was closed, which is exactly when
       the write permission was lost. Without this the recovered run — the one that cost hours —
       is the one that quietly saves itself to Downloads instead of the chosen folder. */
    $("ckGo").addEventListener("click", async function () { await claimDir(); ckResume(); });
    $("ckDrop").addEventListener("click", function () {
      const g = ckFound; ckBar(null); if (g) ckWipe(g.sig);
    });
    $("theme").addEventListener("click", function () { const th = document.body.classList.contains("light") ? "dark" : "light"; applyTheme(th); try { chrome.storage.local.set({ theme: th }); } catch (e) {} });
    $("lang").addEventListener("click", function () { const l = (lang === "bn" ? "en" : "bn"); applyLang(l); try { chrome.storage.local.set({ lang: l }); } catch (e) {} });
    // Clear empties the whole "What to Reconciliation" card — paste box, sheet link, the chosen
    // file, the preview and its search — so the next import starts from nothing.
    $("clearImp").addEventListener("click", function () {
      entries = []; importSrc = srcBase = ""; srcFile = srcSheet = "";   // forget the output-file naming too
      clearSheetPicker();
      ["paste", "link", "pvSearch", "file"].forEach(function (id) {
        const el = $(id); if (el) el.value = "";
      });
      const pv = $("preview"); if (pv) { pv.innerHTML = ""; pv.removeAttribute("data-col"); }
      renderPreview(); updateCount();
      $("impNote").textContent = "";
    });
    $("testConn").addEventListener("click", testConn);
    $("saveCfg").addEventListener("click", saveCfg);
    /* not startRun directly: a click handler is handed the MouseEvent, and startRun's first
       argument means "this is a resumed run" — an event object is a truthy one. */
    $("run").addEventListener("click", startPressed);
    measureTop();
    window.addEventListener("resize", measureTop);
    /* let the menu labels be selected and copied: if the click ended a text selection, don't
       navigate (navigating would clear the selection before the person could copy it) */
    const hasSel = function () { try { return !!(window.getSelection && String(window.getSelection()).trim()); } catch (e) { return false; } };
    $("navPay").addEventListener("click", function () { if (hasSel()) return; showPage("pay"); });
    $("navCrm").addEventListener("click", function () { if (hasSel()) return; showPage("crm"); });
    $("navCrmDash").addEventListener("click", function () { if (hasSel()) return; showPage("crm"); self.APP.crm.show("dash"); });
    if ($("navAdm")) $("navAdm").addEventListener("click", function () { if (hasSel()) return; showPage("adm"); });
    if ($("navFn")) $("navFn").addEventListener("click", function () { if (hasSel()) return; showPage("fn"); });
    if ($("navCc")) $("navCc").addEventListener("click", function () { if (hasSel()) return; showPage("cc"); });
    if ($("navExam")) $("navExam").addEventListener("click", function () { if (hasSel()) return; showPage("exam"); });
    if ($("admRun")) $("admRun").addEventListener("click", self.APP.adm.run);
    if ($("admStop")) $("admStop").addEventListener("click", self.APP.adm.stop);
    if ($("admSeq")) $("admSeq").addEventListener("click", function () { self.APP.adm.setMode("sequential"); });
    if ($("admPar")) $("admPar").addEventListener("click", function () { self.APP.adm.setMode("parallel"); });
    if ($("admHttp")) $("admHttp").addEventListener("click", function () { self.APP.adm.setRunMode("http"); });
    if ($("admBrowserBtn")) $("admBrowserBtn").addEventListener("click", function () { self.APP.adm.setRunMode("browser"); });
    if ($("admHeadless")) $("admHeadless").addEventListener("click", function () { self.APP.adm.setRunMode("headless"); });
    if ($("admLoad")) $("admLoad").addEventListener("click", self.APP.adm.loadForm);
    if ($("admProgram")) $("admProgram").addEventListener("change", self.APP.adm.onProgram);
    if ($("admSession")) $("admSession").addEventListener("change", self.APP.adm.onSession);
    if ($("admBranch")) $("admBranch").addEventListener("change", self.APP.adm.onBranch);
    if ($("admGender")) $("admGender").addEventListener("change", function () { self.APP.adm.onSession(); });   // branch depends on gender; onSession no-ops until the form is loaded
    if ($("admInst")) $("admInst").addEventListener("input", function () { if (admInstTimer) clearTimeout(admInstTimer); admInstTimer = setTimeout(self.APP.adm.instSearch, 350); });
    if ($("admApprover")) $("admApprover").addEventListener("input", function () { if (admApprTimer) clearTimeout(admApprTimer); admApprTimer = setTimeout(self.APP.adm.apprSearch, 350); });
    self.APP.adm.setMode("sequential");
    if ($("admBase")) $("admBase").addEventListener("input", function () { try { chrome.storage.local.set({ admBase: this.value }); } catch (e) {} self.APP.adm.connDebounced(); });
    ["crmBase", "crmCount", "crmUsers"].forEach(function (id) { const e = $(id); if (e) e.addEventListener("input", self.APP.crm.render); });
    if ($("crmBase")) $("crmBase").addEventListener("input", function () { try { chrome.storage.local.set({ crmBase: this.value }); } catch (e) {} self.APP.crm.connDebounced(); });
    if ($("crmUsers")) $("crmUsers").addEventListener("input", self.APP.crm.nextLabel);
    if ($("crmHeaded")) $("crmHeaded").addEventListener("change", self.APP.crm.render);
    if ($("crmClose")) $("crmClose").addEventListener("change", self.APP.crm.render);
    if ($("crmMax")) $("crmMax").addEventListener("change", self.APP.crm.render);
    if ($("crmFile")) $("crmFile").addEventListener("change", function (ev) { const f = ev.target.files && ev.target.files[0]; if (f) self.APP.crm.importFile(f); ev.target.value = ""; });
    if ($("crmLinkBtn")) $("crmLinkBtn").addEventListener("click", self.APP.crm.importSheet);
    if ($("crmLink")) $("crmLink").addEventListener("keydown", function (e) { if (e.key === "Enter") self.APP.crm.importSheet(); });
    if ($("crmDl")) $("crmDl").addEventListener("click", self.APP.crm.download);
    if ($("crmClear")) $("crmClear").addEventListener("click", self.APP.crm.clear);
    if ($("crmRun")) $("crmRun").addEventListener("click", self.APP.crm.run);
    if ($("crmStop")) $("crmStop").addEventListener("click", self.APP.crm.stop);
    if ($("crmPar")) $("crmPar").addEventListener("click", function () { self.APP.crm.setMode("parallel"); });
    if ($("crmSeq")) $("crmSeq").addEventListener("click", function () { self.APP.crm.setMode("sequential"); });
    self.APP.crm.setMode(self.APP.crm.getMode());
    if ($("crmCopy")) $("crmCopy").addEventListener("click", self.APP.crm.copy);
    self.APP.crm.render();
    if (self.APP.fn) self.APP.fn.wire();
    $("stop").addEventListener("click", function () { if (run) { run.stop = true; run.paused = false; if (run.ac) try { run.ac.abort(); } catch (e) {} } this.disabled = true; $("pause").disabled = true; $("prog").textContent = t("stopping"); });
    $("pause").addEventListener("click", function () { if (!run) return; run.paused = !run.paused; this.textContent = run.paused ? t("resume") : t("pause"); });
    if ($("saveSw")) $("saveSw").addEventListener("change", function () {
      saveOnFinish = this.checked;
      try { chrome.storage.local.set({ saveOnFinish: saveOnFinish }); } catch (e) {}
      paintSaveRow();
      /* Asking for the folder the moment it is switched on: this is the click, and at the end of
         the run there will not be another one. */
      if (saveOnFinish && !dirHandle) pickDir();
    });
    if ($("pickDir")) $("pickDir").addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); pickDir(); });   // it lives inside the save toggle's label — don't let its click flip the toggle
    $("html").addEventListener("click", exportHtml);
    $("xlsx").addEventListener("click", exportXlsx);
    $("raw").addEventListener("click", exportRaw);
    $("file").addEventListener("change", function (ev) { const f = ev.target.files && ev.target.files[0]; if (f) onImport(f); });
    /* Changing tab re-imports from the same file, so column detection, the swap probe, the
       de-duplication and the preview all run again — a different tab is a different sheet. */
    if ($("sheetSel")) $("sheetSel").addEventListener("change", function () { if (xlsxFile) loadXlsx(xlsxFile, this.value); });
    $("linkBtn").addEventListener("click", importFromLink);
    $("pasteBtn").addEventListener("click", importFromPaste);
    // Ctrl/Cmd+Enter runs it without reaching for the button
    $("paste").addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); importFromPaste(); }
    });
    [].slice.call(document.querySelectorAll("[data-f]")).forEach(function (b) {
      b.addEventListener("click", function (e) {
        if (e.target.closest && e.target.closest(".rr")) return;   // ⟳ চাপলে ফিল্টার বদলাবে না
        setFilter(b.getAttribute("data-f"));
      });
    });
    [].slice.call(document.querySelectorAll(".rr")).forEach(function (b) {
      b.addEventListener("click", function (e) { e.stopPropagation(); rerunStatus(b.getAttribute("data-rr")); });
    });
    // copy the ↗ URL to clipboard (event-delegated, since rows are added dynamically)
    /* Mark / Undo — event-delegated, since cards are added while the run is still going */
    $("list").addEventListener("click", function (e) {
      const b = e.target.closest ? e.target.closest(".mk") : null;
      if (!b) return;
      const stu = students.filter(function (x) { return String(x.reg) === b.getAttribute("data-reg"); })[0];
      if (stu) markStudent(stu, !!b.getAttribute("data-undo"));
    });
    /* opening a ↗ marks it: it joins the "seen" set (dimmed thereafter) and becomes the "last" one
       (highlighted), so a list of students to check reads back which are done and where you left off */
    $("list").addEventListener("click", function (e) {
      const a = e.target.closest ? e.target.closest("a.olnk") : null;
      if (!a) return;
      const k = a.getAttribute("data-lk"); if (k) { seenLinks.add(k); lastLink = k; }
      [].slice.call($("list").querySelectorAll("a.olnk.last")).forEach(function (x) { x.classList.remove("last"); });
      a.classList.add("seen", "last");
    });
    $("list").addEventListener("click", function (e) {
      const c = e.target.closest ? e.target.closest(".cpy") : null;
      if (!c) return;
      const url = c.getAttribute("data-copy") || c.getAttribute("data-url"); if (!url) return;
      const done = function () {
        const o = c.textContent; c.textContent = "✓"; c.classList.add("ok"); setTimeout(function () { c.textContent = o; c.classList.remove("ok"); }, 1000);
        /* keep a lasting mark of what was copied (green), and a pill on the last one — survives a
           re-render via copiedVals/lastCopy */
        copiedVals.add(url); lastCopy = url;
        [].slice.call($("list").querySelectorAll(".cpy.lastc")).forEach(function (x) { x.classList.remove("lastc"); });
        c.classList.add("copd", "lastc");
      };
      try { navigator.clipboard.writeText(url).then(done, function () {}); }
      catch (err) { const ta = document.createElement("textarea"); ta.value = url; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); done(); } catch (e2) {} ta.remove(); }
    });
    // warn before refresh/close while a run is in progress
    window.addEventListener("beforeunload", function (e) {
      if (isBusy()) { e.preventDefault(); e.returnValue = ""; return ""; }
    });
  }
  /* Paste straight out of Excel or the sheet: one line per student, Reg and StudentProgramId
     separated by a tab, comma or spaces. Feeds the same path as a file/sheet import, so column
     detection, de-duplication and the preview all behave identically. */
  function importFromPaste() {
    // Copying out of a rendered table (Google Sheets, the UMS page, Word) yields non-breaking
    // spaces and zero-width marks. Left in, a "line" looks non-empty but every cell trims to "".
    const txt = String($("paste").value || "")
      .replace(/ /g, " ")
      .replace(/[​-‍﻿]/g, "");
    if (!txt.trim()) { $("impNote").textContent = t("paste_empty"); return; }
    // Pick ONE separator per line, strongest first. Splitting on every kind at once would tear
    // "Student Reg" apart at its own space and wreck the header detection.
    const cut = function (l) {
      if (l.indexOf("\t") >= 0) return l.split("\t");
      if (/[,;|]/.test(l)) return l.split(/\s*[,;|]\s*/);
      if (/\s{2,}/.test(l)) return l.split(/\s{2,}/);
      return l.split(/\s+/);
    };
    const rows = txt.split(/\r?\n/)
      .map(function (l) { return l.trim(); })
      .filter(function (l) { return l && !/^[\s,;|]+$/.test(l); })
      .map(function (l) { return cut(l).map(function (c) { return c.trim(); }).filter(function (c) { return c !== ""; }); });
    if (!rows.length) { $("impNote").textContent = t("paste_empty"); return; }
    clearSheetPicker();
    setSource(t("src_paste"), "");
    applyImported(rows);
  }

  function importFromLink() {
    const link = $("link").value.trim();
    if (!link) { $("impNote").textContent = t("imp_badlink"); return; }
    // OneDrive / SharePoint share links carry an .xlsx, not a CSV endpoint — fetched a different way.
    if (/(?:^|\/\/)(?:1drv\.ms|onedrive\.live\.com|[\w-]+\.sharepoint\.com)\//i.test(link)) {
      importOneDrive(link); return;
    }
    const m = link.match(/\/spreadsheets\/d\/([a-zA-Z0-9\-_]+)/);
    if (!m) { $("impNote").textContent = t("imp_badlink"); return; }
    const g = link.match(/[#&?]gid=(\d+)/); const gid = g ? g[1] : "0";
    const url = "https://docs.google.com/spreadsheets/d/" + m[1] + "/export?format=csv&gid=" + gid;
    $("impNote").textContent = t("imp_sheet");
    /* A link is unreadable — nothing in it says which spreadsheet or which tab. Google does say:
       the CSV comes back as Content-Disposition: filename="<Spreadsheet> - <Tab>.csv". This page
       holds host permission for docs.google.com, so the header is readable here; where it is not,
       fall back to the ids out of the link rather than showing nothing at all. */
    let nm = "";
    // Google answers with a 307 to *.googleusercontent.com — that host must be in host_permissions
    // or the redirected request is blocked and lands in .catch() as a bare network failure.
    fetch(url, { credentials: "include" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      try {
        const cd = r.headers.get("content-disposition") || "";
        const mm = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd);
        if (mm) nm = decodeURIComponent(mm[1].trim()).replace(/\.csv$/i, "").trim();
      } catch (e) {}
      return r.text();
    }).then(function (txt) {
      if (/^\s*<(!doctype|html)/i.test(txt)) { $("impNote").textContent = t("imp_login"); return; }
      // the tab is the part after the last " - "; a title containing one is still shown whole
      const cut = nm.lastIndexOf(" - ");
      clearSheetPicker();
      if (nm && cut > 0) setSource("↧ " + nm.slice(0, cut), nm.slice(cut + 3));
      else setSource("↧ " + (nm || t("src_link")), nm ? "" : "gid " + gid);
      applyImported(parseCSV(txt));
    }).catch(function (e) {
      $("impNote").textContent = t("imp_fail") + " — " + String((e && e.message) || e);
    });
  }

  /* OneDrive / SharePoint: a share link has no CSV export, so fetch the file itself through
     Microsoft's public "shares" API — base64url(link), prefixed u!, then /root/content hands back
     the .xlsx (or a CSV). credentials:"include" lets a file scoped to the signed-in Microsoft
     account through; an "Anyone with the link" file needs no session. A link that is NOT public
     answers 401/403 (or a sign-in HTML page) — surfaced as "login/access needed", not a dead error. */
  function importOneDrive(link) {
    /* Use the CANONICAL share URL for the token, not the pasted browser URL. A onedrive.live.com
       link carries volatile query (?rtime=…&web=1&TeamsCID=…) that breaks the shares token (HTTP
       400), and it base64-encodes the real 1drv.ms share URL into ?redeem= — which the API accepts.
       So: if there's a redeem, decode it; then strip the query either way. */
    let share = link;
    try {
      const u = new URL(link);
      const redeem = u.searchParams.get("redeem");
      if (redeem) {
        try { share = decodeURIComponent(escape(atob(redeem.replace(/-/g, "+").replace(/_/g, "/")))); } catch (e) {}
      }
      const s = new URL(share); s.search = ""; s.hash = ""; share = s.toString();
    } catch (e) {}
    const b64 = btoa(unescape(encodeURIComponent(share)));
    const token = "u!" + b64.replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
    const url = "https://api.onedrive.com/v1.0/shares/" + token + "/root/content";
    $("impNote").textContent = t("imp_sheet");
    let fname = "OneDrive";
    fetch(url, { credentials: "include" }).then(function (r) {
      if (r.status === 401 || r.status === 403) throw new Error("__login__");
      if (!r.ok) throw new Error("HTTP " + r.status);
      try {
        const cd = r.headers.get("content-disposition") || "";
        const mm = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd);
        if (mm) fname = decodeURIComponent(mm[1].trim());
      } catch (e) {}
      return r.arrayBuffer();
    }).then(function (buf) {
      if (!buf) return;
      const u8 = new Uint8Array(buf);
      // an .xlsx is a zip (PK\x03\x04); anything else is either a CSV or a sign-in / error page
      const zip = u8.length > 3 && u8[0] === 0x50 && u8[1] === 0x4B && (u8[2] === 0x03 || u8[2] === 0x05 || u8[2] === 0x07);
      if (!zip) {
        const head = new TextDecoder("utf-8").decode(u8.slice(0, 256));
        if (/^\s*<(?:!doctype|html|\?xml)/i.test(head)) { $("impNote").textContent = t("imp_login"); return; }
        clearSheetPicker();
        setSource("↧ " + (fname || t("src_link")), "OneDrive");
        applyImported(parseCSV(new TextDecoder("utf-8").decode(u8)));
        return;
      }
      // hand the workbook to the same reader the Import-Excel button uses, so the tab picker works too
      loadXlsx(new File([buf], /\.(xlsx|xls|csv)$/i.test(fname) ? fname : fname + ".xlsx"));
    }).catch(function (e) {
      if (e && e.message === "__login__") { $("impNote").textContent = t("imp_login"); return; }
      $("impNote").textContent = t("imp_fail") + " — " + String((e && e.message) || e);
    });
  }

  /* Hand the split-out menus (js/adm.js, js/crm.js) the core helpers and state they read through
     self.APP. Runs before wire()/applyLang()/showPage() below, so every menu call resolves. */
  self.APP = self.APP || {};
  Object.assign(self.APP, {
    $: $, t: t, sleep: sleep, fetchHtml: fetchHtml, parseCSV: parseCSV, readXlsx: readXlsx,
    buildBook: buildBook,
    resolvePrograms: resolvePrograms,
    getLang: function () { return lang; }, getBaseUrl: function () { return baseUrl; }
  });

  /* The two franchise menus each saved the UMS address it was pointed at, under its own key. Those
     menus are gone and nothing reads the keys any more, so they would sit in the profile forever —
     litter, and litter that still names a removed feature. Cleared once, and harmless to anyone who
     never had them. Nothing else of theirs persisted: the open-section key self-heals, because
     showPage() falls back to "pay" for a name it no longer knows and writes that back. */
  try { chrome.storage.local.remove(["fvfrBase", "fvfeBase"]); } catch (e) {}
  try { chrome.storage.local.get(["baseUrl", "baseUrl2", "srvMode", "appConc", "appTol", "tolMigrated", "theme", "lang", "manualOk", "saveOnFinish", "saveDirName", "page", "crmBase", "admBase", "singleOn", "nightOn", "nightFrom", "nightTo", "nightConc", "nightConcMigrated"], function (o) { if (o.manualOk) manualOk = o.manualOk;
    /* night-window "Students at once" — restore the toggle, times and count */
    nightOn = o.nightOn === true; if (o.nightFrom != null) nightFrom = o.nightFrom; if (o.nightTo != null) nightTo = o.nightTo;
    // 100 was the old default; move anyone still on it to the new 25 once, but keep any other choice
    if (o.nightConc != null) { if (o.nightConc === 100 && !o.nightConcMigrated) { nightConc = 25; try { chrome.storage.local.set({ nightConc: 25, nightConcMigrated: true }); } catch (e) {} } else nightConc = o.nightConc; }
    (function () { const p = function (m) { return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };
      if ($("nightSw")) { $("nightSw").checked = nightOn; if ($("nightSw").parentNode) $("nightSw").parentNode.classList.toggle("on", nightOn); }
      if ($("nightFrom")) $("nightFrom").value = p(nightFrom); if ($("nightTo")) $("nightTo").value = p(nightTo);
      if ($("nightConc")) $("nightConc").value = nightConc; if ($("nightCfg")) $("nightCfg").style.display = nightOn ? "" : "none"; })();
    saveOnFinish = o.saveOnFinish === true; dirName = o.saveDirName || "";
    if ($("singleSw")) { const on = o.singleOn !== false; $("singleSw").checked = on; if ($("singleSw").parentNode) $("singleSw").parentNode.classList.toggle("on", on); }
    if (o.crmBase && $("crmBase")) $("crmBase").value = o.crmBase;
    if ($("admBase")) $("admBase").value = o.admBase || "https://ums-4.osl.team";
    self.APP.adm.setConn(null);
    self.APP.crm.setConn(null);
    /* The handle comes back from IndexedDB, but the permission on it may not have — dirUsable()
       decides that at the end of the run, when it matters. */
    idb(function (st) { return st.get("dir"); }).then(function (h) { if (h) dirHandle = h; paintSaveRow(); }).catch(function () { paintSaveRow(); }); if (o.baseUrl) baseUrl = o.baseUrl; if (o.baseUrl2) baseUrl2 = o.baseUrl2; srvMode = o.srvMode === true; if (o.appConc) conc = o.appConc;
    // 1 was the old default and it hides exactly the ৳1 mismatches — drop it once, keep any other choice
    if (o.appTol != null) { if (o.appTol === 1 && !o.tolMigrated) { tol = 0; try { chrome.storage.local.set({ appTol: 0, tolMigrated: true }); } catch (e) {} } else tol = o.appTol; } wire(); applyTheme(o.theme || "dark"); applyLang(o.lang || "en");
    /* The open section is restored LAST, after the language and the addresses. It used to be
       restored first, which meant a menu that builds its panel from JS built it before the stored
       language had been read — so it came up in the default, Bengali, and before baseUrl was
       restored, so it pointed at the wrong server. Any menu whose onShow() builds or loads
       something shows it (Admission and Course Cancel today). Language first, then the page, and
       there is nothing to repair. showPage() itself falls back to Payment for a name it does not
       know, so the list of pages lives there only. */
    showPage(o.page);
    testConn(); ckOffer(); }); }
  catch (e) { wire(); applyTheme("dark"); applyLang("en"); }
})();
