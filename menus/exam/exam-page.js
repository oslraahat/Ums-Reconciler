/* Exam Create — the steps that run INSIDE a UMS page (injected with exam-core.js by exam-run.js).
 *
 * Four steps, each answering { ok, why?, … } and never throwing:
 *   fill(msg)     on /Exam/Exams/CreateExam — the cascade, the MCQ settings, the name. Sends nothing.
 *   submit()      presses the form's own Submit once and reads UMS's answer. Writes the exam.
 *   find(msg)     on /Exam/Exams/ExamListForEdit — searches this run's name, picks the one row
 *                 that carries it (exam-core pickCreatedExam). Read only.
 *   importQuestions(msg) on the MCQ (/Exam/ExamMcqWordOnlineQuestion/ImportQuestion) or Online
 *                 Written (/Exam/OnlineWrittenQuestion/ImportQuestion) page — picks the exam by its [code],
 *                 attaches the checked .docx, Import (UMS's review), then Save once. Writes questions.
 *   importSaq(msg) on /Exam/WordImportSaqQuestion/Index — the SAQ .docx. Writes questions.
 *   importPdf(msg) on /Exam/ExamWrittenQuestion/ImportWrittenQuestion — the written PDFs. Writes.
 *   qset(msg)     on /Exam/ExamWordMcqQuestionSet/WordSetGenerate — one question set. Writes.
 *   permit(msg)   on /Exam/ExamMcqQuestionSetPrintPermission/OnlinePermission — online permission,
 *                 results "After Submit the Exam". Writes.
 *   examiner(msg) on /Exam/ExamPermission/Index — Online Written / SAQ: examiner permission for
 *                 the one row carrying this exam, stamped in Dhaka time. Writes.
 *   routine(msg)  on /Administration/ExamRoutine/Create — platform, window, the exam as a row,
 *                 Create & Publish once. Writes the routine students see.
 *
 * Selectors are EXAM V5's (qa.osl.team/PlaywrightScripts/Details/44), which runs against these
 * pages today. Where EXAM V5 guessed — the first option when a name did not match — this refuses:
 * every dropdown is picked by its text, exactly or by one unique partial match, and otherwise the
 * step stops and lists what the page offered.
 *
 * Runs in the page's MAIN world so the page's own jQuery handlers see every change, and so submit()
 * can hear the form's AJAX answer. 14.99.0 covers the MCQ section only. */
(function (root) {
  "use strict";
  const X = root.UMSEXAM;
  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  const q = function (sel) { return document.querySelector(sel); };
  const txt = function (el) { return String((el && el.textContent) || "").replace(/\s+/g, " ").trim(); };

  async function waitFor(fn, ms) {
    const end = Date.now() + (ms || 10000);
    for (;;) {
      let v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(120);
    }
  }
  function fire(el, types) {
    types.forEach(function (t) { el.dispatchEvent(new Event(t, { bubbles: true })); });
  }
  /* A text box: unlocked, set, and announced the way typing would be. */
  function setText(el, v) {
    el.removeAttribute("disabled"); el.removeAttribute("readonly");
    el.value = String(v);
    fire(el, ["input", "keyup", "change", "blur"]);
  }
  function setChecked(el, want) {
    if (!el) return false;
    el.removeAttribute("disabled");
    if (!!el.checked !== !!want) el.click();
    if (!!el.checked !== !!want) { el.checked = !!want; fire(el, ["change"]); }
    return true;
  }
  /* The real options, each value once: a page that appended its list twice must not make one
     option look like two. */
  function realOptions(sel) {
    const seen = {};
    return [].filter.call(sel.options, function (o) {
      if (o.value === "" || o.value === "0" || seen[o.value]) return false;
      seen[o.value] = 1; return true;
    }).map(function (o) { return { value: o.value, text: txt(o) }; });
  }
  /* An option by its text: exact (case-blind), else the ONE option that contains it. */
  function optionByText(sel, wanted) {
    const w = String(wanted).trim().toLowerCase(), opts = realOptions(sel);
    const exact = opts.filter(function (o) { return o.text.toLowerCase() === w; });
    if (exact.length === 1) return { ok: true, option: exact[0] };
    const part = opts.filter(function (o) { return o.text.toLowerCase().indexOf(w) >= 0; });
    if (exact.length === 0 && part.length === 1) return { ok: true, option: part[0] };
    return { ok: false, many: exact.length > 1 || part.length > 1, list: opts.map(function (o) { return o.text; }) };
  }
  /* ONE change event. A native event already reaches the page's jQuery handlers (jQuery listens with
     addEventListener); 14.99.0 also fired jQuery's trigger("change"), so every cascade loaded twice
     and each dropdown below came back with every option doubled — on ums-4 (01 Dec 2026) that made
     "Engineering Admission" match two Program options and the dry run refused. */
  function selectValue(sel, value) {
    sel.removeAttribute("disabled");
    sel.value = value;
    fire(sel, ["change"]);
  }
  /* Wait for the dropdown to offer the wanted text (the page loads it after the one above changes),
     then pick it. */
  async function pickCascade(selector, wanted, label) {
    const sel = await waitFor(function () { return q(selector); }, 10000);
    if (!sel) return { ok: false, why: label + " dropdown (" + selector + ") পাতায় নেই" };
    const got = await waitFor(function () { const r = optionByText(sel, wanted); return r.ok ? r : null; }, 15000);
    if (!got) {
      const r = optionByText(sel, wanted);
      return { ok: false, why: label + " \"" + wanted + "\" " + (r.many ? "একাধিক option-এর সাথে মেলে" : "পাওয়া যায়নি") + "। আছে: " + (r.list.join(" | ").slice(0, 400) || "(খালি)") };
    }
    selectValue(sel, got.option.value);
    await sleep(600);
    return { ok: true, picked: got.option.text };
  }

  /* The page's client-side complaints, field by field (EXAM V5 [3]). */
  function clientErrors() {
    const out = [];
    [].forEach.call(document.querySelectorAll(".notZero, .errmsg, .enmsg, .snmsg, .mfmmsg, .ecmsg, .mcqMaxSubVal, .saqMaxSubVal, .onlineWrittenMaxSubVal, .qfqtmsg, .invalidPassMark, .text-danger, .field-validation-error"), function (d) {
      const t = txt(d); if (!t || d.offsetParent === null) return;
      const box = d.parentElement && d.parentElement.querySelector("input, select");
      out.push((box ? (box.id || box.name || "?") : "?") + ": " + t);
    });
    [].forEach.call(document.querySelectorAll('input[style*="border-color: red"], select[style*="border-color: red"]'), function (b) {
      out.push((b.id || b.name || "?") + "=\"" + b.value + "\": লাল দাগ");
    });
    return out;
  }

  /* ───────── fill: CreateExam — MCQ and/or Online Written ───────── */

  /* Multiple-subject rows (EXAM V5 fillSubjectRows). Picking row i's subject copies row i-1's
     "To" + 1 into its "From"; typing "To" fills Total and the next row's From. The page's own
     From/To/Total are read back and must equal the plan. */
  async function fillRows(prefix, plan, perRow, label) {
    await waitFor(function () { return q("#" + prefix + "Subject"); }, 15000);
    setChecked(q(prefix === "mcq" ? "#multipleMcqSubType" : "#multipleOnlineWrittenSubType"), true);
    if (!(await waitFor(function () { return q("#" + prefix + "Subject0"); }, 15000))) return { ok: false, why: label + ": Multiple subject-এর সারি আসেনি (#" + prefix + "Subject0)" };
    await sleep(300);
    const rows = document.querySelectorAll('select[name="' + prefix + 'Subject"]').length;
    if (plan.length > rows) return { ok: false, why: label + ": " + plan.length + "টা subject দেওয়া, কিন্তু এই course-এ " + rows + "টা সারি" };
    const opts = realOptions(q("#" + prefix + "Subject0"));
    for (let i = 0; i < plan.length; i++) {
      const s = plan[i], m = X.matchSubject(opts, s.name);
      if (!m.ok) return { ok: false, why: label + " সারি " + (i + 1) + ": " + m.why };
      selectValue(q("#" + prefix + "Subject" + i), m.option.value); await sleep(200);
      setText(q("#" + prefix + "QuestionTo" + i), s.to);
      const extra = perRow(s);
      for (let k = 0; k < extra.length; k++) {
        const el = q("#" + extra[k][0] + i);
        if (!el) return { ok: false, why: label + " সারি " + (i + 1) + ": #" + extra[k][0] + i + " পাতায় নেই" };
        setText(el, extra[k][1]);
      }
      setChecked(q("#" + prefix + "Compulsory_" + i), !!s.compulsory);
      await sleep(150);
    }
    for (let i = 0; i < plan.length; i++) {
      const s = plan[i], f = q("#" + prefix + "QuestionFrom" + i), tt = q("#" + prefix + "QuestionTo" + i), tot = q("#" + prefix + "TotalQuestions" + i);
      if (!f || !tt || !tot || Number(f.value) !== s.from || Number(tt.value) !== s.to || Number(tot.value) !== s.count) {
        return { ok: false, why: label + " সারি " + (i + 1) + " (" + s.name + ") দেখাচ্ছে " + (f && f.value) + "–" + (tt && tt.value) + " মোট " + (tot && tot.value) + ", হওয়ার কথা " + s.from + "–" + s.to + " মোট " + s.count };
      }
    }
    return { ok: true };
  }
  async function pickSingle(sel, wanted, label) {
    const box = await waitFor(function () { const s = q(sel); return s && realOptions(s).length ? s : null; }, 15000);
    if (!box) return { ok: false, why: label + " Subject-এর তালিকা আসেনি (" + sel + ")" };
    const m = X.matchSubject(realOptions(box), wanted);
    if (!m.ok) return { ok: false, why: label + " " + m.why };
    selectValue(box, m.option.value); await sleep(300);
    return { ok: true, text: m.option.text };
  }

  async function fillMcq(p, log) {
    setChecked(q("#acceptPartialAnswer"), true);
    const ans = q("#AnswerOptionId");
    if (ans) { const ar = optionByText(ans, "4"); if (ar.ok) selectValue(ans, ar.option.value); }
    if (q("#mcqFullMarks")) setText(q("#mcqFullMarks"), p.mcq.fullMarks);
    if (!p.mcq.multi) {
      setChecked(q("#singleMcqSubType"), true);
      const r = await pickSingle("#mcqSubject", p.mcq.subject, "MCQ");
      if (!r.ok) return r;
      log.push("MCQ subject: " + r.text);
      const boxes = [["#mcqTotalQuestions", p.mcq.totalQuestions], ["#mcqMarksPerQuestion", p.mcq.marksPerQuestion], ["#mcqNegativeMark", p.mcq.negativeField]];
      for (let i = 0; i < boxes.length; i++) { const el = q(boxes[i][0]); if (!el) return { ok: false, why: boxes[i][0] + " পাতায় নেই" }; setText(el, boxes[i][1]); }
    } else {
      const r = await fillRows("mcq", p.mcq.plan, function () { return [["mcqMarksPerQuestion", p.mcq.marksPerQuestion], ["mcqNegativeMark", p.mcq.negativeField]]; }, "MCQ");
      if (!r.ok) return r;
      if (q("#mcqMaxSubCount")) setText(q("#mcqMaxSubCount"), p.mcq.maxSubjects);
      log.push("MCQ subjects: " + p.mcq.plan.map(function (s) { return s.name + " " + s.from + "-" + s.to; }).join(", "));
    }
    const d = X.splitDuration(p.durationMinutes);
    const rest = [["#totalUniqueSet", "1"], ["#durationHour", d.h], ["#durationMinute", d.m], ["#targetPage", "01"]];
    for (let i = 0; i < rest.length; i++) { const el = q(rest[i][0]); if (el) setText(el, rest[i][1]); else if (rest[i][0] === "#durationMinute") return { ok: false, why: "#durationMinute পাতায় নেই" }; }
    log.push("MCQ: " + p.mcq.totalQuestions + " প্রশ্ন · full " + p.mcq.fullMarks + " · " + d.h + "h " + d.m + "m");
    return { ok: true };
  }

  /* Online Written (EXAM V5 [3]). Its duration boxes are swept by the page's "Value Can not be
     Zero" check, so a zero hour or minute is left blank. */
  async function fillOw(p, log) {
    const o = p.ow;
    if (q("#onlineWrittenFullMarks")) setText(q("#onlineWrittenFullMarks"), o.fullMarks);
    if (o.multi) {
      const r = await fillRows("onlineWritten", o.plan, function (s) { return [["onlineWrittenMarksPerSubject", s.marks]]; }, "Online Written");
      if (!r.ok) return r;
      if (q("#onlineWrittenMaxSubCount")) setText(q("#onlineWrittenMaxSubCount"), o.maxSubjects);
      log.push("OW subjects: " + o.plan.map(function (s) { return s.name + " " + s.from + "-" + s.to + " (" + s.marks + ")"; }).join(", "));
    } else {
      const single = q("#singleOnlineWrittenSubType");
      if (!single) return { ok: false, why: "Online Written Single (#singleOnlineWrittenSubType) পাতায় নেই" };
      setChecked(single, true);
      const r = await pickSingle("#onlineWrittenSubject", o.subject, "Online Written");
      if (!r.ok) return r;
      const boxes = [["#onlineWrittenFullMark", o.fullMarks], ["#onlineWrittenTotalQuestions", o.totalQuestions], ["#onlineWrittenTotalMaxQToAns", o.totalQuestions]];
      setChecked(q("#onlineWrittenSinglePartTypeSingle"), true);
      for (let i = 0; i < boxes.length; i++) { const el = q(boxes[i][0]); if (!el) return { ok: false, why: boxes[i][0] + " পাতায় নেই" }; setText(el, boxes[i][1]); }
      log.push("OW subject: " + r.text);
    }
    const set = q("#totalOnlineWrittenUniqueSet");
    if (!set) return { ok: false, why: "#totalOnlineWrittenUniqueSet পাতায় নেই" };
    setText(set, "1");
    const d = X.splitDuration(o.durationMinutes);
    const dh = q("#onlineWrittenDurationHour"), dm = q("#onlineWrittenDurationMinute");
    if (!dh || !dm) return { ok: false, why: "Online Written-এর সময়ের ঘর পাতায় নেই" };
    setText(dh, X.blankIfZero(d.h)); setText(dm, X.blankIfZero(d.m));
    const radio = q('input[name="onlineWrittenScriptUploadType"][value="' + o.uploadType + '"]');
    if (!radio) return { ok: false, why: "Script Upload Type (" + o.uploadType + ") পাতায় নেই" };
    setChecked(radio, true);
    const up = q("#onlineWrittenTimeAllowedForUploadInMin");
    if (!up) return { ok: false, why: "Upload-এর সময়ের ঘর (#onlineWrittenTimeAllowedForUploadInMin) পাতায় নেই" };
    setText(up, o.uploadMinutes);
    log.push("OW: " + o.totalQuestions + " প্রশ্ন · full " + o.fullMarks + " · " + d.h + "h " + d.m + "m + upload " + o.uploadMinutes + "m · " + (o.uploadType === "20" ? "Full Script & Is Splitting" : "Question-wise"));
    return { ok: true };
  }

  /* SAQ — Templated Written (EXAM V5 [3]). One subject, its questions and one unique set; one minute
     per script to evaluate; priority 2; printed from the uploaded PDF. An SAQ-only exam carries the
     exam's own duration and target page; MCQ + SAQ prints with the "Split MCQ_10_SAQ_4_A4"
     template, refused if the page does not offer it (EXAM V5 took the first template instead). */
  async function fillSaq(p, log) {
    const s = p.saq, f = p.flags;
    const full = q("#saqFullMarks");
    if (!full) return { ok: false, why: "#saqFullMarks পাতায় নেই" };
    setText(full, s.fullMarks); await sleep(800);
    const single = q("#singleSaqSubType");
    if (!single) return { ok: false, why: "SAQ Single (#singleSaqSubType) পাতায় নেই" };
    setChecked(single, true);
    const r = await pickSingle("#saqSubject", s.subject, "SAQ");
    if (!r.ok) return r;
    const boxes = [["#saqTotalQuestions", s.totalQuestions], ["#saqTotalUniqueSet", "1"], ["#saqEvaluationMinute", "1"], ["#saqEvaluationSecond", "0"]];
    for (let i = 0; i < boxes.length; i++) { const el = q(boxes[i][0]); if (!el) return { ok: false, why: boxes[i][0] + " পাতায় নেই" }; setText(el, boxes[i][1]); }
    const pri = q("#saqPriority");
    if (!pri || ![].some.call(pri.options, function (o) { return o.value === "2"; })) return { ok: false, why: "SAQ Priority 2 (#saqPriority) পাতায় নেই" };
    selectValue(pri, "2");
    const pdf = q("#isPrintFromUploadedPdf");
    if (!pdf) return { ok: false, why: "\"Print from uploaded PDF\" (#isPrintFromUploadedPdf) পাতায় নেই" };
    setChecked(pdf, true);
    if (f.isSaqOnly) {
      const d = X.splitDuration(p.durationMinutes);
      const rest = [["#targetPage", "1"], ["#durationHour", d.h], ["#durationMinute", d.m]];
      for (let i = 0; i < rest.length; i++) { const el = q(rest[i][0]); if (!el) return { ok: false, why: rest[i][0] + " পাতায় নেই" }; setText(el, rest[i][1]); }
      log.push("SAQ সময়: " + d.h + "h " + d.m + "m");
    } else {
      const tpl = q("#QuestionPrintTemplate");
      if (!tpl) return { ok: false, why: "Question Print Template (#QuestionPrintTemplate) পাতায় নেই" };
      const pick = optionByText(tpl, "Split MCQ_10_SAQ_4_A4");
      if (!pick.ok) return { ok: false, why: "Print template \"Split MCQ_10_SAQ_4_A4\" পাওয়া যায়নি। আছে: " + pick.list.join(" | ") };
      selectValue(tpl, pick.option.value);
      log.push("Print template: " + pick.option.text);
    }
    log.push("SAQ: " + r.text + " · " + s.totalQuestions + " প্রশ্ন · full " + s.fullMarks + " (প্রতিটা " + s.perQuestion + ")");
    return { ok: true };
  }

  async function fill(msg) {
    try {
      const p = msg.p, name = msg.name, log = [], f = p.flags;
      if (!X.canWrite(location.origin)) return { ok: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      if (!/\/Exam\/Exams\/CreateExam/i.test(location.pathname)) return { ok: false, why: "Create Exam পাতা না: " + location.pathname };
      if (!f.isMcq && !f.isWritten && !f.isSaq) return { ok: false, why: "MCQ, Online Written বা SAQ কিছুই বাছা হয়নি" };

      // 1. where the exam lives
      const casc = [["#OrganizationId", p.cascade.org, "Organization"], ["#ProgramId", p.cascade.program, "Program"],
        ["#SessionId", p.cascade.session, "Session"], [q("#course") ? "#course" : "#CourseId", p.cascade.course, "Course"]];
      for (let i = 0; i < casc.length; i++) {
        const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
        if (!r.ok) return r;
        log.push(casc[i][2] + ": " + r.picked);
      }

      // 2. exam types: exactly the sections this exam has
      await waitFor(function () { const c = q("#mcqExamType"); return c && !c.disabled ? c : null; }, 10000);
      const types = { "#mcqExamType": f.isMcq, "#onlineWrittenExamType": f.isWritten, "#saqExamType": f.isSaq, "#writtenExamType": false };
      for (const s in types) { const el = q(s); if (el) { setChecked(el, types[s]); await sleep(400); } }
      if (f.isMcq && !(q("#mcqExamType") || {}).checked) return { ok: false, why: "MCQ exam type টিক দেওয়া গেল না" };
      if (f.isWritten && !(q("#onlineWrittenExamType") || {}).checked) return { ok: false, why: "Online Written exam type টিক দেওয়া গেল না" };
      if (f.isSaq && !(q("#saqExamType") || {}).checked) return { ok: false, why: "SAQ exam type টিক দেওয়া গেল না" };

      // 3. versions
      const bn = p.version !== "english", en = p.version !== "bangla";
      if (!setChecked(q("#isBanglaVersion"), bn) || !setChecked(q("#isEnglishVersion"), en)) return { ok: false, why: "Bangla/English version-এর ঘর পাতায় নেই" };
      log.push("Version: " + (bn ? "Bangla " : "") + (en ? "English" : ""));

      // 4. platform, template, switches
      const plat = q("#examPlatform");
      if (!plat) return { ok: false, why: "Exam Platform (#examPlatform) পাতায় নেই" };
      const platWant = f.isInBranch ? "In-Branch Exam" : (f.isPractice ? "Practice Exam" : "Live Exam");
      const pr = optionByText(plat, platWant);
      if (!pr.ok) return { ok: false, why: "Exam Platform \"" + platWant + "\" পাওয়া যায়নি। আছে: " + pr.list.join(" | ") };
      selectValue(plat, pr.option.value); await sleep(400);
      log.push("Platform: " + pr.option.text);
      const tmpl = q("#instructionTemplate");
      if (tmpl && tmpl.offsetParent !== null) {
        const tr = optionByText(tmpl, "HSC Standard Written + MCQ");
        const pick = tr.ok ? tr.option : realOptions(tmpl)[0];
        if (pick) { selectValue(tmpl, pick.value); log.push("Instruction template: " + pick.text + (tr.ok ? "" : " (HSC Standard Written + MCQ নেই, প্রথমটা নেওয়া হলো)")); }
      }
      if (q("#isMarksCalculation")) setChecked(q("#isMarksCalculation"), true);
      const word = q("#importFromWord");
      if (word && word.offsetParent !== null) setChecked(word, true);

      // 5. the sections
      if (f.isMcq) { const r = await fillMcq(p, log); if (!r.ok) return r; }
      if (f.isWritten) { const r = await fillOw(p, log); if (!r.ok) return r; }
      if (f.isSaq) { const r = await fillSaq(p, log); if (!r.ok) return r; }

      // 6. the name
      const rest = [["#noofexam", "1"], ["#examName", name], ["#shortName", name]];
      for (let i = 0; i < rest.length; i++) { const el = q(rest[i][0]); if (el) setText(el, rest[i][1]); else if (rest[i][0] === "#examName") return { ok: false, why: "#examName পাতায় নেই" }; }
      log.push("Name: " + name);

      await sleep(300);
      return { ok: true, log: log, warnings: clientErrors() };
    } catch (e) { return { ok: false, why: "পাতায় fill করতে গিয়ে সমস্যা: " + (e && e.message || e) }; }
  }

  /* Listen for one AJAX answer whose address matches, from jQuery or plain XHR/fetch. */
  /* Every XHR and fetch the page makes, heard at the source. 14.99.0 listened to jQuery's
     ajaxComplete only; on ums-4 (01 Dec 2026) Create Exam's request went out and the exam was made,
     but ajaxComplete never fired (a request sent with global:false, or not through jQuery), so a
     successful Submit read as "no answer". The hooks are installed once per page and pass each
     finished request to whoever is listening. */
  function hooks() {
    if (root.__umsExamHear) return root.__umsExamHear;
    const subs = [];
    const emit = function (url, status, text) {
      let j = null; try { j = JSON.parse(text); } catch (e) {}
      subs.slice().forEach(function (fn) { try { fn({ url: String(url || ""), status: status, json: j, text: String(text || "").slice(0, 300) }); } catch (e) {} });
    };
    const XO = root.XMLHttpRequest && root.XMLHttpRequest.prototype;
    if (XO && !XO.__umsHooked) {
      const open = XO.open, send = XO.send;
      XO.open = function (m, u) { this.__umsUrl = u; return open.apply(this, arguments); };
      XO.send = function () {
        const x = this;
        x.addEventListener("loadend", function () { let t = ""; try { t = x.responseType === "" || x.responseType === "text" ? x.responseText : ""; } catch (e) {} emit(x.responseURL || x.__umsUrl, x.status, t); });
        return send.apply(this, arguments);
      };
      XO.__umsHooked = true;
    }
    if (root.fetch && !root.fetch.__umsHooked) {
      const f0 = root.fetch;
      const f1 = function (input, init) {
        const url = typeof input === "string" ? input : (input && input.url) || "";
        return f0.apply(this, arguments).then(function (res) {
          try { res.clone().text().then(function (t) { emit(res.url || url, res.status, t); }, function () {}); } catch (e) {}
          return res;
        });
      };
      f1.__umsHooked = true;
      root.fetch = f1;
    }
    root.__umsExamHear = { subs: subs };
    return root.__umsExamHear;
  }
  hooks();
  /* One finished request whose address matches `re`, or null after `ms`. */
  function hear(re, ms) {
    const H = hooks();
    return new Promise(function (resolve) {
      let done = false;
      const on = function (r) { if (re.test(r.url)) fin(r); };
      const fin = function (v) { if (done) return; done = true; clearTimeout(t); const i = H.subs.indexOf(on); if (i >= 0) H.subs.splice(i, 1); resolve(v); };
      const t = setTimeout(function () { fin(null); }, ms);
      H.subs.push(on);
    });
  }

  /* ───────── submit: the one write ───────── */
  async function submit() {
    try {
      if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      const btn = q("#submit");
      if (!btn) return { ok: false, sent: false, why: "Submit বাটন (#submit) পাতায় নেই" };
      if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — UMS-এর উত্তর শোনা যাবে না, তাই Submit চাপা হয়নি" };
      const heard = hear(/\/Exam\/Exams\/CreateExam/i, 25000);
      btn.click();
      const r = await heard;
      if (!r) {
        const errs = clientErrors();
        return { ok: false, sent: errs.length ? false : null, why: errs.length ? "UMS form আপত্তি করেছে: " + errs.join(" | ") : "২৫ সেকেন্ডে UMS কোনো উত্তর দেয়নি — exam তৈরি হয়েছে কিনা exam list-এ দেখো" };
      }
      if (X.isSuccess(r.json)) return { ok: true, sent: true, message: (r.json && (r.json.Message || r.json.message)) || "" };
      return { ok: false, sent: true, why: "UMS: " + ((r.json && (r.json.Message || r.json.message)) || ("HTTP " + r.status + " " + r.text)) };
    } catch (e) { return { ok: false, sent: null, why: "Submit-এ সমস্যা: " + (e && e.message || e) }; }
  }

  /* ───────── find: ExamListForEdit ───────── */
  async function find(msg) {
    try {
      const p = msg.p;
      if (!/\/Exam\/Exams\/ExamListForEdit/i.test(location.pathname)) return { ok: false, why: "Exam list পাতা না: " + location.pathname };
      const casc = [["#Organization", p.cascade.org, "Organization"], ["#Program", p.cascade.program, "Program"],
        ["#Session", p.cascade.session, "Session"], ["#Course", p.cascade.course, "Course"]];
      for (let i = 0; i < casc.length; i++) {
        if (!q(casc[i][0])) continue;
        const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
        if (!r.ok) return r;
      }
      const nameBox = q("#Name"), btn = q("#search");
      if (!nameBox || !btn) return { ok: false, why: "Exam list-এর Name বা Search পাতায় নেই" };
      if (!root.jQuery) return { ok: false, why: "পাতার jQuery নেই" };
      setText(nameBox, msg.name);
      const heard = hear(/ExamListForEditResult/i, 15000);
      btn.click();
      const r = await heard;
      if (!r || !r.json) return { ok: false, why: "Exam list কোনো উত্তর দেয়নি" };
      const rows = (r.json.data || []).map(function (row) {
        return { examName: row[5], examCode: String(row[6] == null ? "" : row[6]).trim(), examId: String(row[7] == null ? "" : row[7]).trim() };
      });
      const pick = X.pickCreatedExam(rows, msg.name);
      return pick.ok ? { ok: true, exam: pick.exam, rows: rows.length } : { ok: false, why: pick.why, rows: rows.length };
    } catch (e) { return { ok: false, why: "Exam খুঁজতে গিয়ে সমস্যা: " + (e && e.message || e) }; }
  }

  /* ───────── importQuestions: MCQ or Online Written ───────── */
  const IMPORTS = {
    mcq: { page: /\/Exam\/ExamMcqWordOnlineQuestion\/ImportQuestion/i, review: /ReviewImportQuestion/i, save: /\/ExamMcqWordOnlineQuestion\/ImportQuestion(\?|$)/i, label: "MCQ" },
    ow: { page: /\/Exam\/OnlineWrittenQuestion\/ImportQuestion/i, review: /OnlineWrittenQuestion\/ReviewImportQuestion/i, save: /\/OnlineWrittenQuestion\/ImportQuestion(\?|$)/i, label: "Online Written" }
  };
  /* The exam is chosen through the page's own typeahead — its click is what sets #ExamId and loads
     #UniqueSet — and the row is picked by its "[code]" tag, never by a loose text match. Then the
     file goes in, Import (UMS's review) and, only if that passed, Save once. */
  async function pickExam(exam) {
    const box = q("#ExamCode");
    if (!box) return { ok: false, why: "Exam Code-এর ঘর (#ExamCode) পাতায় নেই" };
    const tag = "[" + String(exam.examCode).trim() + "]";
    /* The suggestions of THIS box's own menu (corejs-typeahead wraps the input in
       .twitter-typeahead with its .tt-menu; the old bootstrap plugin put a ul.typeahead beside it).
       Not filtered by visibility: building the widget takes focus away, so on ums-4 the right row
       was there but hidden. Picked only by its exact "[code]" lead, so a stale list cannot pass. */
    const visible = function () {
      const b = q("#ExamCode"), wrap = b && (b.closest(".twitter-typeahead") || b.parentElement);
      if (!wrap) return [];
      return [].slice.call(wrap.querySelectorAll(".tt-menu .tt-suggestion, ul.typeahead.dropdown-menu li a"));
    };
    /* The page binds its typeahead lazily, from its own "input" handler, and the widget takes the
       text in the box at that moment as its starting query — so one event only builds the widget
       and searches nothing (ums-4, 01 Dec 2026: real typing found the exam, a single event did
       not). First event: all but the last character, which builds it; then the whole name, a
       changed query, which searches. The box is looked up again: building it re-wraps the input. */
    const name = String(exam.examName);
    box.focus();
    box.value = name.slice(0, -1);
    fire(box, ["input", "keyup"]);
    await sleep(500);
    const box2 = q("#ExamCode") || box;
    box2.focus();
    box2.value = name;
    fire(box2, ["input", "keyup"]);
    const row = await waitFor(function () { return visible().find(function (el) { return txt(el).indexOf(tag) === 0; }) || null; }, 10000);
    if (!row) return { ok: false, why: "Exam typeahead-এ " + tag + " আসেনি। এসেছে: " + visible().map(txt).join(" | ").slice(0, 300) };
    row.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    row.click();
    const id = await waitFor(function () { const e = q("#ExamId"); return e && e.value === String(exam.examId) ? e.value : null; }, 8000);
    if (!id) return { ok: false, why: tag + " বাছার পরেও #ExamId = " + ((q("#ExamId") || {}).value || "(খালি)") + ", হওয়ার কথা " + exam.examId };
    return { ok: true };
  }
  async function importQuestions(msg) {
    try {
      if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      const K = IMPORTS[msg.kind];
      if (!K) return { ok: false, sent: false, why: "অচেনা import: " + msg.kind };
      if (!K.page.test(location.pathname)) return { ok: false, sent: false, why: K.label + " import পাতা না: " + location.pathname };
      if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — UMS-এর উত্তর শোনা যাবে না, তাই import করা হয়নি" };
      const p = msg.p;
      const casc = [["#OrganizationId", p.cascade.org, "Organization"], ["#ProgramId", p.cascade.program, "Program"],
        ["#SessionId", p.cascade.session, "Session"], ["#CourseId", p.cascade.course, "Course"]];
      for (let i = 0; i < casc.length; i++) {
        if (!q(casc[i][0])) continue;
        const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
        if (!r.ok) return Object.assign({ sent: false }, r);
      }
      const ex = await pickExam(msg.exam);
      if (!ex.ok) return Object.assign({ sent: false }, ex);
      const set = await waitFor(function () { const s = q("#UniqueSet"); return s && [].some.call(s.options, function (o) { return o.value === "1"; }) ? s : null; }, 10000);
      if (!set) return { ok: false, sent: false, why: "Unique Set 1 পাওয়া যায়নি (#UniqueSet)" };
      selectValue(set, "1");

      const input = q("#Docx");
      if (!input) return { ok: false, sent: false, why: "File-এর ঘর (#Docx) পাতায় নেই" };
      const bin = atob(msg.b64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], msg.fileName, { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      input.files = dt.files;
      fire(input, ["change"]);
      if (!input.files.length) return { ok: false, sent: false, why: "File ঘরে বসানো গেল না" };

      const imp = q("#Import");
      if (!imp) return { ok: false, sent: false, why: "Import বাটন (#Import) পাতায় নেই" };
      const reviewHeard = hear(K.review, msg.timeout || 180000);
      imp.click();
      const rv = await reviewHeard;
      if (!rv) return { ok: false, sent: false, why: "UMS-এর review কোনো উত্তর দেয়নি" };
      if (rv.status >= 400 || (rv.json && Object.prototype.hasOwnProperty.call(rv.json, "IsSuccess") && rv.json.IsSuccess !== true)) {
        return { ok: false, sent: false, why: "UMS review আপত্তি করেছে: " + ((rv.json && rv.json.Message) || ("HTTP " + rv.status + " " + rv.text)) };
      }
      const save = await waitFor(function () { const b = q("#SaveQuestion"); return b && b.offsetParent !== null ? b : null; }, msg.timeout || 180000);
      if (!save) return { ok: false, sent: false, why: "Review-এর পর Save বাটন আসেনি — review-এ ভুল আছে কিনা পাতায় দেখো" };
      await sleep(500);
      const saved = hear(K.save, msg.timeout || 180000);
      save.click();
      const sv = await saved;
      if (!sv) return { ok: false, sent: null, why: "Save-এর পর UMS উত্তর দেয়নি — question গেছে কিনা পাতায় দেখো" };
      if (X.isSuccess(sv.json)) return { ok: true, sent: true, message: (sv.json && sv.json.Message) || "" };
      return { ok: false, sent: true, why: "UMS: " + ((sv.json && sv.json.Message) || ("HTTP " + sv.status + " " + sv.text)) };
    } catch (e) { return { ok: false, sent: null, why: "Import-এ সমস্যা: " + (e && e.message || e) }; }
  }

  /* ───────── SAQ word import and written PDFs ───────── */
  function attach(input, b64, name, mime) {
    const bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], name, { type: mime }));
    input.files = dt.files;
    fire(input, ["change"]);
    return input.files.length === 1;
  }
  /* The page's button, named: the first of `ids` the page has; else the ONE visible submit button.
     EXAM V5 took querySelector('#import, … button[type=submit]') — the first in page order, which
     can be some other form's button — and on the PDF page fell back to any .btn-primary. */
  function theButton(ids) {
    for (let i = 0; i < ids.length; i++) { const b = q(ids[i]); if (b) return { ok: true, el: b }; }
    const subs = [].filter.call(document.querySelectorAll('button[type="submit"], input[type="submit"]'), function (b) { return b.offsetParent !== null; });
    if (subs.length === 1) return { ok: true, el: subs[0] };
    return { ok: false, why: "বাটন বোঝা গেল না: " + ids.join(", ") + " নেই, আর দেখা যাওয়া submit বাটন " + subs.length + "টা" };
  }
  /* Guard, the form-style cascade, the exam by [code], unique set 1 — the opening the SAQ word page
     and the written-PDF page share. */
  async function openImport(msg, pathRe, label) {
    if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
    if (!pathRe.test(location.pathname)) return { ok: false, sent: false, why: label + " পাতা না: " + location.pathname };
    if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — UMS-এর উত্তর শোনা যাবে না, তাই " + label + " করা হয়নি" };
    const p = msg.p;
    const casc = [["#OrganizationId", p.cascade.org, "Organization"], ["#ProgramId", p.cascade.program, "Program"],
      ["#SessionId", p.cascade.session, "Session"], ["#CourseId", p.cascade.course, "Course"]];
    for (let i = 0; i < casc.length; i++) {
      if (!q(casc[i][0])) continue;
      const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
      if (!r.ok) return Object.assign({ sent: false }, r);
    }
    const ex = await pickExam(msg.exam);
    if (!ex.ok) return Object.assign({ sent: false }, ex);
    const set = await waitFor(function () { const s = q("#UniqueSet"); return s && [].some.call(s.options, function (o) { return o.value === "1"; }) ? s : null; }, 10000);
    if (!set) return { ok: false, sent: false, why: label + ": Unique Set 1 পাওয়া যায়নি (#UniqueSet)" };
    selectValue(set, "1");
    return { ok: true };
  }
  /* A press whose answer must be JSON success. A page answer that is not JSON is "unsure" — EXAM V5
     counted any HTML under status 400 as success, error pages included. */
  async function pressForJson(btn, re, ms, label) {
    const heard = hear(re, ms);
    btn.click();
    const r = await heard;
    if (!r) return { ok: false, sent: null, why: label + "-এর পর UMS উত্তর দেয়নি — পাতায় দেখো হয়েছে কিনা" };
    if (!r.json) return { ok: false, sent: null, why: label + "-এর উত্তর JSON না (HTTP " + r.status + ") — পাতায় দেখো হয়েছে কিনা" };
    if (X.isSuccess(r.json) || r.json.success === true) return { ok: true, sent: true, message: r.json.Message || r.json.message || "" };
    return { ok: false, sent: true, why: label + " — UMS: " + (r.json.Message || r.json.message || ("HTTP " + r.status)) };
  }
  /* /Exam/WordImportSaqQuestion/Index — the SAQ questions (.docx). */
  async function importSaq(msg) {
    try {
      const o = await openImport(msg, /\/Exam\/WordImportSaqQuestion\/Index/i, "SAQ import");
      if (!o.ok) return o;
      const input = q("#Docx");
      if (!input) return { ok: false, sent: false, why: "SAQ file-এর ঘর (#Docx) পাতায় নেই" };
      if (!attach(input, msg.b64, msg.fileName, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")) return { ok: false, sent: false, why: "SAQ file ঘরে বসানো গেল না" };
      const b = theButton(["#Import", "#import", "#submit"]);
      if (!b.ok) return { ok: false, sent: false, why: "SAQ import: " + b.why };
      return await pressForJson(b.el, /WordImportSaqQuestion/i, msg.timeout || 180000, "SAQ import");
    } catch (e) { return { ok: false, sent: null, why: "SAQ import-এ সমস্যা: " + (e && e.message || e) }; }
  }
  /* /Exam/ExamWrittenQuestion/ImportWrittenQuestion — the student-facing PDFs (Bangla / English,
     and their solves when given). Every PDF handed in must find its box. */
  async function importPdf(msg) {
    try {
      const o = await openImport(msg, /\/Exam\/ExamWrittenQuestion\/ImportWrittenQuestion/i, "Written PDF");
      if (!o.ok) return o;
      const pdfs = msg.pdfs || [];
      if (!pdfs.length) return { ok: false, sent: false, why: "কোনো PDF দেওয়া হয়নি" };
      for (let i = 0; i < pdfs.length; i++) {
        const box = q(pdfs[i].sel);
        if (!box) return { ok: false, sent: false, why: "PDF-এর ঘর " + pdfs[i].sel + " পাতায় নেই" };
        if (!attach(box, pdfs[i].b64, pdfs[i].name, "application/pdf")) return { ok: false, sent: false, why: pdfs[i].sel + "-এ PDF বসানো গেল না" };
      }
      const b = theButton(["#submit", "#Import", "#import"]);
      if (!b.ok) return { ok: false, sent: false, why: "Written PDF: " + b.why };
      return await pressForJson(b.el, /ImportWrittenQuestion/i, msg.timeout || 180000, "Written PDF import");
    } catch (e) { return { ok: false, sent: null, why: "Written PDF import-এ সমস্যা: " + (e && e.message || e) }; }
  }

  /* ───────── the pages after import: same opening, one button each ───────── */
  /* Guard, the search-style cascade (#Organization…#Course, whichever the page has), and the exam
     picked by its [code] with #ExamId verified. */
  async function openFor(msg, pathRe, label) {
    if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
    if (!pathRe.test(location.pathname)) return { ok: false, sent: false, why: label + " পাতা না: " + location.pathname };
    if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — UMS-এর উত্তর শোনা যাবে না, তাই " + label + " করা হয়নি" };
    const p = msg.p;
    const casc = [["#Organization", p.cascade.org, "Organization"], ["#Program", p.cascade.program, "Program"],
      ["#Session", p.cascade.session, "Session"], ["#Course", p.cascade.course, "Course"]];
    for (let i = 0; i < casc.length; i++) {
      if (!q(casc[i][0])) continue;
      const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
      if (!r.ok) return Object.assign({ sent: false }, r);
    }
    const ex = await pickExam(msg.exam);
    return ex.ok ? { ok: true } : Object.assign({ sent: false }, ex);
  }
  /* Press one button and read UMS's JSON answer. */
  async function pressAndHear(btnSel, re, ms, label) {
    const btn = q(btnSel);
    if (!btn) return { ok: false, sent: false, why: label + "-এর বাটন (" + btnSel + ") পাতায় নেই" };
    const heard = hear(re, ms);
    btn.click();
    const r = await heard;
    if (!r) return { ok: false, sent: null, why: label + "-এর পর UMS উত্তর দেয়নি — পাতায় দেখো হয়েছে কিনা" };
    const j = r.json;
    if (X.isSuccess(j)) return { ok: true, sent: true, message: (j && (j.Message || j.returnResult)) || "" };
    return { ok: false, sent: true, why: label + " — UMS: " + ((j && (j.returnResult || j.Message)) || ("HTTP " + r.status + " " + r.text)) };
  }

  /* /Exam/ExamWordMcqQuestionSet/WordSetGenerate — one question set from unique set 1. */
  async function qset(msg) {
    try {
      const o = await openFor(msg, /\/Exam\/ExamWordMcqQuestionSet\/WordSetGenerate/i, "Question Set");
      if (!o.ok) return o;
      const one = function (sel) { return waitFor(function () { const s = q(sel); return s && [].some.call(s.options, function (x) { return x.value === "1"; }) ? s : null; }, 10000); };
      if (msg.p.flags.isMcq) {
        const set = await one("#UniqueSet");
        if (!set) return { ok: false, sent: false, why: "Question Set: MCQ Unique Set 1 পাওয়া যায়নি (#UniqueSet)" };
        selectValue(set, "1");
      }
      if (msg.p.flags.isWritten || msg.p.flags.isSaq) {
        const set = await one("#SaqOrOnlineWrittenUniqueSet");
        if (!set) return { ok: false, sent: false, why: "Question Set: Written Unique Set 1 পাওয়া যায়নি (#SaqOrOnlineWrittenUniqueSet)" };
        selectValue(set, "1");
      }
      const n = q("#NumberOfSet");
      if (!n) return { ok: false, sent: false, why: "Number of Set-এর ঘর (#NumberOfSet) পাতায় নেই" };
      setText(n, "1");
      return await pressAndHear("#wordSetGenerate", /WordSetGenerate/i, msg.timeout || 180000, "Question Set");
    } catch (e) { return { ok: false, sent: null, why: "Question Set-এ সমস্যা: " + (e && e.message || e) }; }
  }

  /* /Exam/ExamMcqQuestionSetPrintPermission/OnlinePermission — online permission (type 3), result
     shown "After Submit the Exam". */
  async function permit(msg) {
    try {
      const o = await openFor(msg, /\/Exam\/ExamMcqQuestionSetPrintPermission\/OnlinePermission/i, "Online Permission");
      if (!o.ok) return o;
      const pt = q("#PermissionType");
      if (!pt) return { ok: false, sent: false, why: "Permission Type (#PermissionType) পাতায় নেই" };
      if (pt.tagName === "SELECT" && ![].some.call(pt.options, function (x) { return x.value === "3"; })) return { ok: false, sent: false, why: "Permission Type-এ Online (3) নেই" };
      if (pt.tagName === "SELECT") selectValue(pt, "3"); else pt.value = "3";
      const ar = q("#AnalysisReportType");
      if (!ar) return { ok: false, sent: false, why: "Analysis Report Type (#AnalysisReportType) পাতায় নেই" };
      const pick = optionByText(ar, "After Submit the Exam");
      if (!pick.ok) return { ok: false, sent: false, why: "Analysis Report Type \"After Submit the Exam\" পাওয়া যায়নি। আছে: " + pick.list.join(" | ") };
      selectValue(ar, pick.option.value);
      return await pressAndHear("#printPermission", /\/OnlinePermission(\?|$)/i, 30000, "Online Permission");
    } catch (e) { return { ok: false, sent: null, why: "Online Permission-এ সমস্যা: " + (e && e.message || e) }; }
  }

  /* ───────── routine: /Administration/ExamRoutine/Create ───────── */
  /* Platform, the window (Dhaka time, worked out by the run at this very step), the exam added as a
     row through the page's own modal — picked by [code], every unique set ticked — then Create &
     Publish once. EXAM V5 read the publish answer as `Issuccess` only; exam-core isSuccess reads
     either spelling, and anything not literally true is not a success. */
  /* Shown on screen. Not offsetParent: a position:fixed element — a Bootstrap modal — has none even
     while open; on ums-4 the routine modal was open and this said it was not (01 Dec 2026). */
  function isShown(el) {
    if (!el) return false;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
  }
  /* The routine's table of rows (Program-Session, Course, Branch/Zone, Campus, Batch Type, Who Will
     Get It, Total Student, Exam, Unique Set, Action). The page adds each exam as tr.trRoutineDetails
     (and a running-total row under it, which is not one). Columns are found by their header text. */
  function routineTable() { return [].find.call(document.querySelectorAll("table"), function (t) { return /Total Student/i.test(txt(t.querySelector("thead") || t)); }) || null; }
  function routineRows() { const t = routineTable(); return t ? [].slice.call(t.querySelectorAll("tr.trRoutineDetails")) : []; }
  function readRoutineRow(tr) {
    const t = routineTable();
    const head = t ? [].map.call(t.querySelectorAll("thead th"), txt) : [];
    const cells = [].map.call(tr.children, txt);
    const col = function (name) { const i = head.findIndex(function (h) { return h.toLowerCase() === name.toLowerCase(); }); return i >= 0 ? (cells[i] || "") : ""; };
    const n = Number(String(col("Total Student")).replace(/[,\s]/g, ""));
    return { branches: col("Branch/Zone"), campuses: col("Campus"), batchType: col("Batch Type"), who: col("Who Will Get It"),
      students: col("Total Student") === "" ? NaN : n, examCell: col("Exam"), uniqueSet: col("Unique Set") };
  }
  async function routine(msg) {
    try {
      if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      if (!/\/Administration\/ExamRoutine\/Create/i.test(location.pathname)) return { ok: false, sent: false, why: "Routine পাতা না: " + location.pathname };
      if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — UMS-এর উত্তর শোনা যাবে না, তাই routine করা হয়নি" };
      const p = msg.p, w = msg.window;
      if (!w || !w.start || !w.end) return { ok: false, sent: false, why: "Routine-এর সময় দেওয়া হয়নি" };

      const plat = q("#ExamPlatform");
      if (!plat) return { ok: false, sent: false, why: "Exam Platform (#ExamPlatform) পাতায় নেই" };
      const pv = p.flags.isInBranch ? "1" : (p.flags.isPractice ? "3" : "2");
      if (![].some.call(plat.options, function (o) { return o.value === pv; })) return { ok: false, sent: false, why: "Routine-এর Exam Platform-এ " + pv + " নেই" };
      selectValue(plat, pv); await sleep(300);

      const st = q("#ExamStartTime"), en = q("#ExamEndDateTime");
      if (!st || !en) return { ok: false, sent: false, why: "Routine-এর সময়ের ঘর (#ExamStartTime / #ExamEndDateTime) পাতায় নেই" };
      [[st, w.start], [en, w.end]].forEach(function (x) {
        const ro = x[0].hasAttribute("readonly");
        x[0].removeAttribute("readonly"); x[0].value = x[1]; fire(x[0], ["input", "change"]);
        if (ro) x[0].setAttribute("readonly", "");
      });
      if (st.value !== w.start || en.value !== w.end) return { ok: false, sent: false, why: "Routine-এর সময় বসানো গেল না (দেখাচ্ছে " + st.value + " → " + en.value + ")" };

      const add = q("#addBatchBtn");
      if (!add) return { ok: false, sent: false, why: "Exam যোগ করার বাটন (#addBatchBtn) পাতায় নেই" };
      add.click();
      const modal = await waitFor(function () { const m = q("#modalRoutineDetails"); return isShown(m) ? m : null; }, 8000);
      if (!modal) return { ok: false, sent: false, why: "Exam যোগ করার modal খোলেনি" };
      await sleep(300);
      const casc = [["#OrganizationId", p.cascade.org, "Organization"], ["#ProgramId", p.cascade.program, "Program"],
        ["#SessionId", p.cascade.session, "Session"], ["#CourseId", p.cascade.course, "Course"]];
      for (let i = 0; i < casc.length; i++) {
        if (!q(casc[i][0])) continue;
        const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
        if (!r.ok) return Object.assign({ sent: false }, r);
      }
      const ex = await pickExam(msg.exam);
      if (!ex.ok) return Object.assign({ sent: false }, ex);
      const cls = ".uniqueSet_" + String(msg.exam.examId).replace(/[^\d]/g, "");
      const sets = await waitFor(function () { const c = document.querySelectorAll(cls); return c.length ? c : null; }, 10000);
      if (!sets) return { ok: false, sent: false, why: "Exam-এর unique set-এর টিক-ঘর আসেনি (" + cls + ")" };
      [].forEach.call(sets, function (cb) { setChecked(cb, true); });

      const addBtn = q("#btnAddRoutineDetails");
      if (!addBtn) return { ok: false, sent: false, why: "Modal-এর Add বাটন (#btnAddRoutineDetails) পাতায় নেই" };
      const rowsBefore = routineRows().length;
      const added = hear(/AddNewExamRoutineDetails/i, 30000);
      addBtn.click();
      const ad = await added;
      if (!ad) return { ok: false, sent: false, why: "Exam-এর সারি যোগ করার পর UMS উত্তর দেয়নি" };
      if (ad.status >= 400 || (ad.json && Object.prototype.hasOwnProperty.call(ad.json, "IsSuccess") && ad.json.IsSuccess !== true)) {
        return { ok: false, sent: false, why: "Exam-এর সারি যোগ হয়নি — UMS: " + ((ad.json && ad.json.Message) || ("HTTP " + ad.status + " " + ad.text)) };
      }
      /* The row must be in the table before anything is published. On ums-4 (02 Dec 2026) the
         answer took over four seconds; the old code waited only for the modal to close and could
         have published a routine with no row in it. Then: who gets it, and how many. */
      const row = await waitFor(function () { const r = routineRows(); return r.length > rowsBefore ? r[r.length - 1] : null; }, 20000);
      if (!row) return { ok: false, sent: false, why: "Exam-এর সারি routine-এর table-এ আসেনি — publish করা হয়নি" };
      const who = readRoutineRow(row);
      if (who.examCell.replace(/\s+/g, "").indexOf("[" + String(msg.exam.examCode).trim() + "]") !== 0) {
        return { ok: false, sent: false, why: "Table-এর নতুন সারি অন্য exam-এর (" + who.examCell + ") — publish করা হয়নি" };
      }
      if (!(who.students > 0)) {
        return { ok: false, sent: false, why: "এই routine কেউ পাবে না (Total Student " + (isNaN(who.students) ? "পড়া যায়নি" : who.students) + ") — publish করা হয়নি", who: who };
      }
      await waitFor(function () { return isShown(q("#modalRoutineDetails")) ? null : true; }, 8000);

      const pub = await pressAndHear("#btnCreateAndPublishRoutine", /CreateOrEdit/i, 30000, "Routine publish");
      return Object.assign(pub, { start: w.start, end: w.end, who: who });
    } catch (e) { return { ok: false, sent: null, why: "Routine-এ সমস্যা: " + (e && e.message || e) }; }
  }

  /* ───────── examiner: /Exam/ExamPermission/Index (Online Written / SAQ) ─────────
     EXAM V5 searched by the name prefix and clicked the FIRST examiner button of whatever rows came
     back, and stamped the permission time in the runner's own timezone. Here the button must sit
     in the one row that carries this exam's full name (or "[code]"), and the time is Dhaka time,
     handed in by the run (msg.stamp, "YYYY-MM-DD HH:mm"). Success is the row's button turning to
     "Yes" — the page gives no other answer. */
  async function examiner(msg) {
    try {
      if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      if (!/\/Exam\/ExamPermission\/Index/i.test(location.pathname)) return { ok: false, sent: false, why: "Examiner Permission পাতা না: " + location.pathname };
      if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — তাই Examiner Permission করা হয়নি" };
      if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(String(msg.stamp || ""))) return { ok: false, sent: false, why: "Permission-এর সময় দেওয়া হয়নি" };
      const nameBox = q("#ExamName"), go = q("#btnSubmit");
      if (!nameBox || !go) return { ok: false, sent: false, why: "Examiner Permission-এর Exam Name বা Search পাতায় নেই" };
      setText(nameBox, msg.exam.examName);
      const heard = hear(/ExamPermission/i, 20000);
      go.click();
      await heard;
      const SEL = 'input.on_exam_permission[data-purpose="1"]';
      const name = String(msg.exam.examName).replace(/\s+/g, " ").trim(), tag = "[" + String(msg.exam.examCode).trim() + "]";
      const mine = function () {
        return [].filter.call(document.querySelectorAll(SEL), function (b) {
          const tr = b.closest("tr"); const t = tr ? txt(tr) : "";
          return t.indexOf(name) >= 0 || t.indexOf(tag) >= 0;
        });
      };
      const found = await waitFor(function () { const m = mine(); return m.length ? m : null; }, 10000);
      if (!found) return { ok: false, sent: false, why: "Examiner Permission-এ এই exam-এর সারি পাওয়া যায়নি (" + name + ")" };
      if (found.length !== 1) return { ok: false, sent: false, why: "Examiner Permission-এ এই নামে " + found.length + "টা সারি — কোনটা বোঝা যাচ্ছে না" };
      const btn = found[0];
      if (btn.value === "Yes") return { ok: true, sent: false, message: "আগে থেকেই Yes" };
      btn.click();
      const sw = await waitFor(function () { return q("input.permissionSwitch"); }, 8000);
      if (!sw) return { ok: false, sent: false, why: "Examiner Permission-এর switch (input.permissionSwitch) আসেনি" };
      setChecked(sw, true);
      const when = q("input.evaluation-Permission_datetime");
      if (when) {
        try { const pk = root.jQuery(when).data("DateTimePicker"); if (pk && root.moment) pk.date(root.moment(msg.stamp, "YYYY-MM-DD HH:mm")); } catch (e) {}
        when.value = msg.stamp; fire(when, ["change"]);
      }
      const fd = q(".finalData");
      if (fd) fd.dataset.permissiondate = msg.stamp;
      const upd = q("button.updatePermissionSubmit");
      if (!upd) return { ok: false, sent: false, why: "Examiner Permission-এর Update বাটন পাতায় নেই" };
      upd.click();
      const yes = await waitFor(function () { return btn.isConnected && btn.value === "Yes" ? true : (mine()[0] && mine()[0].value === "Yes" ? true : null); }, 10000);
      if (!yes) return { ok: false, sent: null, why: "Examiner Permission পাঠানো হয়েছে, কিন্তু সারির বাটন \"Yes\" হয়নি — পাতায় দেখো" };
      return { ok: true, sent: true, message: "Yes · " + msg.stamp };
    } catch (e) { return { ok: false, sent: null, why: "Examiner Permission-এ সমস্যা: " + (e && e.message || e) }; }
  }

  root.UMSEXAMPAGE = { fill: fill, submit: submit, find: find, importQuestions: importQuestions, importSaq: importSaq, importPdf: importPdf, qset: qset, permit: permit, examiner: examiner, routine: routine, optionByText: optionByText };
})(self);
