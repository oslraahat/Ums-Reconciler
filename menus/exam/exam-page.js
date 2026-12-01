/* Exam Create — the steps that run INSIDE a UMS page (injected with exam-core.js by exam-run.js).
 *
 * Four steps, each answering { ok, why?, … } and never throwing:
 *   fill(msg)     on /Exam/Exams/CreateExam — the cascade, the MCQ settings, the name. Sends nothing.
 *   submit()      presses the form's own Submit once and reads UMS's answer. Writes the exam.
 *   find(msg)     on /Exam/Exams/ExamListForEdit — searches this run's name, picks the one row
 *                 that carries it (exam-core pickCreatedExam). Read only.
 *   importMcq(msg) on /Exam/ExamMcqWordOnlineQuestion/ImportQuestion — picks the exam by its [code],
 *                 attaches the checked .docx, Import (UMS's review), then Save once. Writes questions.
 *   qset(msg)     on /Exam/ExamWordMcqQuestionSet/WordSetGenerate — one question set. Writes.
 *   permit(msg)   on /Exam/ExamMcqQuestionSetPrintPermission/OnlinePermission — online permission,
 *                 results "After Submit the Exam". Writes.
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
  function realOptions(sel) {
    return [].filter.call(sel.options, function (o) { return o.value !== "" && o.value !== "0"; })
      .map(function (o) { return { value: o.value, text: txt(o) }; });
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
  function selectValue(sel, value) {
    sel.removeAttribute("disabled");
    sel.value = value;
    fire(sel, ["change"]);
    if (root.jQuery) { try { root.jQuery(sel).trigger("change"); } catch (e) {} }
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

  /* ───────── fill: CreateExam, MCQ ───────── */
  async function fill(msg) {
    try {
      const p = msg.p, name = msg.name, log = [];
      if (!X.canWrite(location.origin)) return { ok: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      if (!/\/Exam\/Exams\/CreateExam/i.test(location.pathname)) return { ok: false, why: "Create Exam পাতা না: " + location.pathname };
      if (!p.flags.isMcq || p.flags.isWritten || p.flags.isSaq) return { ok: false, why: "এই version শুধু MCQ exam বানায়" };

      // 1. where the exam lives
      const casc = [["#OrganizationId", p.cascade.org, "Organization"], ["#ProgramId", p.cascade.program, "Program"],
        ["#SessionId", p.cascade.session, "Session"], [q("#course") ? "#course" : "#CourseId", p.cascade.course, "Course"]];
      for (let i = 0; i < casc.length; i++) {
        const r = await pickCascade(casc[i][0], casc[i][1], casc[i][2]);
        if (!r.ok) return r;
        log.push(casc[i][2] + ": " + r.picked);
      }

      // 2. exam types: MCQ on, the rest off
      await waitFor(function () { const c = q("#mcqExamType"); return c && !c.disabled ? c : null; }, 10000);
      const types = { "#mcqExamType": true, "#onlineWrittenExamType": false, "#saqExamType": false, "#writtenExamType": false };
      for (const s in types) { const el = q(s); if (el) { setChecked(el, types[s]); await sleep(250); } }
      if (!q("#mcqExamType") || !q("#mcqExamType").checked) return { ok: false, why: "MCQ exam type টিক দেওয়া গেল না" };
      setChecked(q("#acceptPartialAnswer"), true);

      // 3. versions
      const bn = p.version !== "english", en = p.version !== "bangla";
      if (!setChecked(q("#isBanglaVersion"), bn) || !setChecked(q("#isEnglishVersion"), en)) return { ok: false, why: "Bangla/English version-এর ঘর পাতায় নেই" };
      log.push("Version: " + (bn ? "Bangla " : "") + (en ? "English" : ""));

      // 4. platform, template, switches
      const plat = q("#examPlatform");
      if (!plat) return { ok: false, why: "Exam Platform (#examPlatform) পাতায় নেই" };
      const platWant = p.flags.isPractice ? "Practice Exam" : "Live Exam";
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

      // 5. MCQ
      const ans = q("#AnswerOptionId");
      if (ans) { const ar = optionByText(ans, "4"); if (ar.ok) selectValue(ans, ar.option.value); }
      if (q("#mcqFullMarks")) setText(q("#mcqFullMarks"), p.mcq.fullMarks);
      if (!p.mcq.multi) {
        setChecked(q("#singleMcqSubType"), true);
        const sub = await waitFor(function () { const s = q("#mcqSubject"); return s && realOptions(s).length ? s : null; }, 15000);
        if (!sub) return { ok: false, why: "MCQ Subject-এর তালিকা আসেনি (#mcqSubject)" };
        const m = X.matchSubject(realOptions(sub), p.mcq.subject);
        if (!m.ok) return { ok: false, why: "MCQ " + m.why };
        selectValue(sub, m.option.value); await sleep(300);
        log.push("Subject: " + m.option.text);
        const boxes = [["#mcqTotalQuestions", p.mcq.totalQuestions], ["#mcqMarksPerQuestion", p.mcq.marksPerQuestion], ["#mcqNegativeMark", p.mcq.negativeField]];
        for (let i = 0; i < boxes.length; i++) { const el = q(boxes[i][0]); if (!el) return { ok: false, why: boxes[i][0] + " পাতায় নেই" }; setText(el, boxes[i][1]); }
      } else {
        await waitFor(function () { return q("#mcqSubject"); }, 15000);
        setChecked(q("#multipleMcqSubType"), true);
        if (!(await waitFor(function () { return q("#mcqSubject0"); }, 15000))) return { ok: false, why: "Multiple subject-এর সারি আসেনি (#mcqSubject0)" };
        await sleep(300);
        const rows = document.querySelectorAll('select[name="mcqSubject"]').length;
        if (p.mcq.plan.length > rows) return { ok: false, why: p.mcq.plan.length + "টা subject দেওয়া, কিন্তু এই course-এ " + rows + "টা সারি" };
        const opts = realOptions(q("#mcqSubject0"));
        for (let i = 0; i < p.mcq.plan.length; i++) {
          const s = p.mcq.plan[i];
          const m = X.matchSubject(opts, s.name);
          if (!m.ok) return { ok: false, why: "MCQ সারি " + (i + 1) + ": " + m.why };
          selectValue(q("#mcqSubject" + i), m.option.value); await sleep(200);
          setText(q("#mcqQuestionTo" + i), s.to);
          setText(q("#mcqMarksPerQuestion" + i), p.mcq.marksPerQuestion);
          setText(q("#mcqNegativeMark" + i), p.mcq.negativeField);
          setChecked(q("#mcqCompulsory_" + i), !!s.compulsory);
          await sleep(150);
        }
        for (let i = 0; i < p.mcq.plan.length; i++) {
          const s = p.mcq.plan[i];
          const f = q("#mcqQuestionFrom" + i), tt = q("#mcqQuestionTo" + i), tot = q("#mcqTotalQuestions" + i);
          if (!f || !tt || !tot || Number(f.value) !== s.from || Number(tt.value) !== s.to || Number(tot.value) !== s.count) {
            return { ok: false, why: "MCQ সারি " + (i + 1) + " (" + s.name + ") দেখাচ্ছে " + (f && f.value) + "–" + (tt && tt.value) + " মোট " + (tot && tot.value) + ", হওয়ার কথা " + s.from + "–" + s.to + " মোট " + s.count };
          }
        }
        if (q("#mcqMaxSubCount")) setText(q("#mcqMaxSubCount"), p.mcq.maxSubjects);
        log.push("Subjects: " + p.mcq.plan.map(function (s) { return s.name + " " + s.from + "-" + s.to; }).join(", "));
      }

      // 6. duration, sets, name
      const d = X.splitDuration(p.durationMinutes);
      const rest = [["#totalUniqueSet", "1"], ["#durationHour", d.h], ["#durationMinute", d.m], ["#targetPage", "01"], ["#noofexam", "1"], ["#examName", name], ["#shortName", name]];
      for (let i = 0; i < rest.length; i++) { const el = q(rest[i][0]); if (el) setText(el, rest[i][1]); else if (/examName|durationMinute/.test(rest[i][0])) return { ok: false, why: rest[i][0] + " পাতায় নেই" }; }
      log.push("Name: " + name + " · " + d.h + "h " + d.m + "m · full " + p.mcq.fullMarks);

      await sleep(300);
      const errs = clientErrors();
      return { ok: true, log: log, warnings: errs };
    } catch (e) { return { ok: false, why: "পাতায় fill করতে গিয়ে সমস্যা: " + (e && e.message || e) }; }
  }

  /* Listen for one AJAX answer whose address matches, from jQuery or plain XHR/fetch. */
  function hear(re, ms) {
    return new Promise(function (resolve) {
      let done = false;
      const fin = function (v) { if (done) return; done = true; clearTimeout(t); try { if (root.jQuery) root.jQuery(document).off("ajaxComplete", jq); } catch (e) {} resolve(v); };
      const t = setTimeout(function () { fin(null); }, ms);
      const jq = function (ev, xhr, settings) {
        if (!settings || !re.test(settings.url || "")) return;
        let j = null; try { j = xhr.responseJSON || JSON.parse(xhr.responseText); } catch (e) {}
        fin({ status: xhr.status, json: j, text: String(xhr.responseText || "").slice(0, 300) });
      };
      if (root.jQuery) root.jQuery(document).on("ajaxComplete", jq);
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

  /* ───────── importMcq: /Exam/ExamMcqWordOnlineQuestion/ImportQuestion ───────── */
  /* The exam is chosen through the page's own typeahead — its click is what sets #ExamId and loads
     #UniqueSet — and the row is picked by its "[code]" tag, never by a loose text match. Then the
     file goes in, Import (UMS's review) and, only if that passed, Save once. */
  async function pickExam(exam) {
    const box = q("#ExamCode");
    if (!box) return { ok: false, why: "Exam Code-এর ঘর (#ExamCode) পাতায় নেই" };
    const tag = "[" + String(exam.examCode).trim() + "]";
    const rowsSel = "ul.typeahead.dropdown-menu li a, .tt-menu .tt-suggestion";
    const visible = function () { return [].filter.call(document.querySelectorAll(rowsSel), function (el) { return el.offsetParent !== null; }); };
    box.focus();
    box.value = String(exam.examName);
    fire(box, ["input", "keyup"]);
    const row = await waitFor(function () { return visible().find(function (el) { return txt(el).indexOf(tag) === 0; }) || null; }, 10000);
    if (!row) return { ok: false, why: "Exam typeahead-এ " + tag + " আসেনি। এসেছে: " + visible().map(txt).join(" | ").slice(0, 300) };
    row.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    row.click();
    const id = await waitFor(function () { const e = q("#ExamId"); return e && e.value === String(exam.examId) ? e.value : null; }, 8000);
    if (!id) return { ok: false, why: tag + " বাছার পরেও #ExamId = " + ((q("#ExamId") || {}).value || "(খালি)") + ", হওয়ার কথা " + exam.examId };
    return { ok: true };
  }
  async function importMcq(msg) {
    try {
      if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      if (!/\/Exam\/ExamMcqWordOnlineQuestion\/ImportQuestion/i.test(location.pathname)) return { ok: false, sent: false, why: "MCQ import পাতা না: " + location.pathname };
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
      const reviewHeard = hear(/ReviewImportQuestion/i, msg.timeout || 180000);
      imp.click();
      const rv = await reviewHeard;
      if (!rv) return { ok: false, sent: false, why: "UMS-এর review কোনো উত্তর দেয়নি" };
      if (rv.status >= 400 || (rv.json && Object.prototype.hasOwnProperty.call(rv.json, "IsSuccess") && rv.json.IsSuccess !== true)) {
        return { ok: false, sent: false, why: "UMS review আপত্তি করেছে: " + ((rv.json && rv.json.Message) || ("HTTP " + rv.status + " " + rv.text)) };
      }
      const save = await waitFor(function () { const b = q("#SaveQuestion"); return b && b.offsetParent !== null ? b : null; }, msg.timeout || 180000);
      if (!save) return { ok: false, sent: false, why: "Review-এর পর Save বাটন আসেনি — review-এ ভুল আছে কিনা পাতায় দেখো" };
      await sleep(500);
      const saved = hear(/\/ExamMcqWordOnlineQuestion\/ImportQuestion/i, msg.timeout || 180000);
      save.click();
      const sv = await saved;
      if (!sv) return { ok: false, sent: null, why: "Save-এর পর UMS উত্তর দেয়নি — question গেছে কিনা পাতায় দেখো" };
      if (X.isSuccess(sv.json)) return { ok: true, sent: true, message: (sv.json && sv.json.Message) || "" };
      return { ok: false, sent: true, why: "UMS: " + ((sv.json && sv.json.Message) || ("HTTP " + sv.status + " " + sv.text)) };
    } catch (e) { return { ok: false, sent: null, why: "Import-এ সমস্যা: " + (e && e.message || e) }; }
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
      const set = await waitFor(function () { const s = q("#UniqueSet"); return s && [].some.call(s.options, function (x) { return x.value === "1"; }) ? s : null; }, 10000);
      if (!set) return { ok: false, sent: false, why: "Question Set: Unique Set 1 পাওয়া যায়নি (#UniqueSet)" };
      selectValue(set, "1");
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
  function isShown(el) { return !!el && el.offsetParent !== null && getComputedStyle(el).visibility !== "hidden"; }
  async function routine(msg) {
    try {
      if (!X.canWrite(location.origin)) return { ok: false, sent: false, why: "এই সার্ভারে লেখা চলে না: " + location.origin };
      if (!/\/Administration\/ExamRoutine\/Create/i.test(location.pathname)) return { ok: false, sent: false, why: "Routine পাতা না: " + location.pathname };
      if (!root.jQuery) return { ok: false, sent: false, why: "পাতার jQuery নেই — UMS-এর উত্তর শোনা যাবে না, তাই routine করা হয়নি" };
      const p = msg.p, w = msg.window;
      if (!w || !w.start || !w.end) return { ok: false, sent: false, why: "Routine-এর সময় দেওয়া হয়নি" };

      const plat = q("#ExamPlatform");
      if (!plat) return { ok: false, sent: false, why: "Exam Platform (#ExamPlatform) পাতায় নেই" };
      const pv = p.flags.isSaq ? "1" : (p.flags.isPractice ? "3" : "2");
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
      const added = hear(/AddNewExamRoutineDetails/i, 20000);
      addBtn.click();
      const ad = await added;
      if (!ad) return { ok: false, sent: false, why: "Exam-এর সারি যোগ করার পর UMS উত্তর দেয়নি" };
      if (ad.status >= 400 || (ad.json && Object.prototype.hasOwnProperty.call(ad.json, "IsSuccess") && ad.json.IsSuccess !== true)) {
        return { ok: false, sent: false, why: "Exam-এর সারি যোগ হয়নি — UMS: " + ((ad.json && ad.json.Message) || ("HTTP " + ad.status + " " + ad.text)) };
      }
      await waitFor(function () { return isShown(q("#modalRoutineDetails")) ? null : true; }, 8000);

      const pub = await pressAndHear("#btnCreateAndPublishRoutine", /CreateOrEdit/i, 30000, "Routine publish");
      return Object.assign(pub, { start: w.start, end: w.end });
    } catch (e) { return { ok: false, sent: null, why: "Routine-এ সমস্যা: " + (e && e.message || e) }; }
  }

  root.UMSEXAMPAGE = { fill: fill, submit: submit, find: find, importMcq: importMcq, qset: qset, permit: permit, routine: routine, optionByText: optionByText };
})(self);
