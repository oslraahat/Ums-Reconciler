/* Exam Create (menus/exam) — the rules, run for real under node.
 *
 * menus/exam/exam-core.js decides everything that can be decided before a UMS page is opened. Many
 * checks below are pinned to a defect of the EXAM V5 Playwright script it ports
 * (qa.osl.team/PlaywrightScripts/Details/44): each such case shows the old outcome would now be
 * refused, or made exact.
 *
 *   node tests/exam-core.js
 */
"use strict";
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

const g = {};
new Function("self", read("menus/exam/exam-core.js"))(g);
const E = g.UMSEXAM;

let fail = 0;
const check = (name, ok, extra) => { if (!ok) fail++; console.log((ok ? "PASS  " : "FAIL  ") + name + (!ok && extra !== undefined ? "   " + extra : "")); };
const J = JSON.stringify;
const throws = (fn) => { try { fn(); return false; } catch (e) { return true; } };

/* ---- servers: only ums.osl.team / ums-N.osl.team ---- */
{
  const a = E.parseServers("2");
  check("server 2 → ums-2.osl.team", a.ok && a.list.length === 1 && a.list[0].base === "https://ums-2.osl.team", J(a));
  const b = E.parseServers("0");
  check("server 0 → ums.osl.team", b.ok && b.list[0].base === "https://ums.osl.team", J(b));
  const c = E.parseServers("1, 3 3");
  check("a list, spaces and commas, duplicates dropped", c.ok && J(c.list.map((x) => x.server)) === J(["1", "3"]), J(c));
  check("an array of numbers", E.parseServers([1, 41]).ok && E.parseServers([1, 41]).list[1].base === "https://ums-41.osl.team");
  check("blank is refused (EXAM V5 read it as server 0)", !E.parseServers("").ok && !E.parseServers(null).ok);
  check("a host-shaped value is refused (EXAM V5 built ums-x.example.com/#.osl.team from it)", !E.parseServers("x.example.com/#").ok);
  check("one bad entry refuses the whole list", !E.parseServers("2, 3a").ok);
  check("a negative or decimal number is refused", !E.parseServers("-1").ok && !E.parseServers("2.5").ok);
  check("an empty array entry is refused, not read as server 0", !E.parseServers([2, ""]).ok && !E.parseServers([null]).ok);

  /* 14.108.0: the address as typed, like New Admission's UMS Address */
  const u1 = E.parseServers("https://ums-4.osl.team");
  check("address: https://ums-4.osl.team → server 4", u1.ok && u1.list[0].base === "https://ums-4.osl.team" && u1.list[0].server === "4", J(u1));
  check("address: a trailing slash or path keeps only the origin", E.parseServers("https://ums-4.osl.team/Exam/Exams/CreateExam").list[0].base === "https://ums-4.osl.team" && E.parseServers("https://UMS-4.osl.team/").list[0].base === "https://ums-4.osl.team");
  check("address: https://ums.osl.team → server 0", E.parseServers("https://ums.osl.team").list[0].server === "0");
  check("address: several, comma-separated, duplicates dropped (an address and its number are the same server)", (function () { const r = E.parseServers("https://ums-4.osl.team, https://ums-41.osl.team, 4"); return r.ok && r.list.map((x) => x.server).join() === "4,41"; })());
  check("address: http, another host, a look-alike, orgbd.net and umsbd.net are refused",
    !E.parseServers("http://ums-4.osl.team").ok && !E.parseServers("https://qa.osl.team").ok && !E.parseServers("https://ums-4.osl.team.evil.com").ok &&
    !E.parseServers("https://orgbd.net").ok && !E.parseServers("https://umsbd.net").ok && !E.parseServers("ums-4.osl.team").ok);
  check("canWrite: ums-2.osl.team", E.canWrite("https://ums-2.osl.team"));
  check("canWrite: ums.osl.team", E.canWrite("https://ums.osl.team/Exam/Exams/CreateExam"));
  check("canWrite: not orgbd.net (Course Cancel may write there, exams may not)", !E.canWrite("https://orgbd.net"));
  check("canWrite: not umsbd.net", !E.canWrite("https://umsbd.net"));
  check("canWrite: not another osl.team app", !E.canWrite("https://qa.osl.team"));
  check("canWrite: not over http", !E.canWrite("http://ums-2.osl.team"));
  check("canWrite: not a look-alike host", !E.canWrite("https://ums-2.osl.team.example.com") && !E.canWrite("https://evil.com/ums-2.osl.team"));
  check("canWrite: not with a port or user info", !E.canWrite("https://ums-2.osl.team:8443") && !E.canWrite("https://a@ums-2.osl.team"));
  check("canWrite: ums-0 is not a server name", !E.canWrite("https://ums-0.osl.team"));
  check("isLogin", E.isLogin("https://ums-2.osl.team/Account/Login?ReturnUrl=%2F") && !E.isLogin("https://ums-2.osl.team/Exam/Exams/CreateExam"));
}

/* ---- subjects: matched exactly, never the first in the list ---- */
{
  const opts = [{ value: "", text: "Select Subject" }, { value: "11", text: "Physics" }, { value: "12", text: "Chemistry" }, { value: "13", text: "Higher Mathematics" }];
  check("by full name", E.matchSubject(opts, "Chemistry").ok && E.matchSubject(opts, "Chemistry").option.value === "12");
  check("case-blind", E.matchSubject(opts, "physics").ok);
  check("by short name in single mode too (EXAM V5 did this only in multiple)", E.matchSubject(opts, "HMath").ok && E.matchSubject(opts, "Phy").option.value === "11");
  const miss = E.matchSubject(opts, "Biology");
  check("no match is a refusal that lists what exists (EXAM V5 took the first subject)", !miss.ok && /Physics/.test(miss.why) && !/Select Subject/.test(miss.why), J(miss));
  check("the placeholder is never a match", !E.matchSubject(opts, "Select Subject").ok);
  const dup = E.matchSubject([{ value: "1", text: "Math" }, { value: "2", text: "Mathematics" }], "Math");
  check("two matches is a refusal", !dup.ok, J(dup));
  check("blank subject is a refusal", !E.matchSubject(opts, "").ok);
  check("short names", E.shortNameOf("Physics") === "Phy" && E.shortNameOf(" higher mathematics ") === "HMath" && E.shortNameOf("Odd Name") === "Odd Name");
}

/* ---- ranges ---- */
{
  check("ranges", J(E.subjectRanges("1-25,26-50", 2, "x")) === J([{ from: 1, to: 25, count: 25 }, { from: 26, to: 50, count: 25 }]));
  check("counts", J(E.subjectRanges("10, 5", 2, "x").map((r) => r.to)) === J([10, 15]));
  check("semicolon list", E.subjectRanges("1-3;4-6", 2, "x").length === 2);
  check("a gap is refused", throws(() => E.subjectRanges("1-25,27-50", 2, "x")));
  check("not starting at 1 is refused", throws(() => E.subjectRanges("2-25", 1, "x")));
  check("wrong number of ranges is refused", throws(() => E.subjectRanges("1-25", 2, "x")));
  check("junk is refused", throws(() => E.subjectRanges("abc,5", 2, "x")) && throws(() => E.subjectRanges("0,5", 2, "x")) && throws(() => E.subjectRanges("2.5,5", 2, "x")));
  check("even split, earlier subjects take the remainder", J(E.evenRanges(10, 3, "x").map((r) => r.count)) === J([4, 3, 3]));
  check("too few questions to split", throws(() => E.evenRanges(2, 3, "x")));
}

/* ---- marks: exact or refused ---- */
{
  check("50 over 5 = 10", E.perQuestionMark(50, 5, "x") === 10);
  check("20 over 8 = 2.5", E.perQuestionMark(20, 8, "x") === 2.5);
  check("1 over 4 = 0.25", E.perQuestionMark(1, 4, "x") === 0.25);
  check("50 over 3 is refused (EXAM V5 rounded to 17 × 3 = 51)", throws(() => E.perQuestionMark(50, 3, "x")));
  check("20 over 3 is refused (EXAM V5 wrote 6.67 × 3 = 20.01)", throws(() => E.perQuestionMark(20, 3, "x")));
  check("0 marks is refused", throws(() => E.perQuestionMark(0, 3, "x")));
  check("blankIfZero: 0 → empty (UMS: Value Can not be Zero)", E.blankIfZero(0) === "" && E.blankIfZero("0") === "" && E.blankIfZero(25) === "25");
  check("splitDuration", J(E.splitDuration(90)) === J({ h: 1, m: 30 }) && J(E.splitDuration(45)) === J({ h: 0, m: 45 }));
  check("splitDuration refuses 0 (EXAM V5 quietly made it 1 minute)", throws(() => E.splitDuration(0)));
}

/* ---- Dhaka time, whatever timezone this machine is in ---- */
{
  const ms = Date.UTC(2026, 11, 1, 9, 5, 7); // 09:05:07 UTC = 03:05:07 PM in Dhaka
  check("fmtRoutine is Dhaka time", E.fmtRoutine(ms) === "01/12/2026 03:05 PM", E.fmtRoutine(ms));
  check("midnight in Dhaka is 12 AM of the next day", E.fmtRoutine(Date.UTC(2026, 11, 1, 18, 0, 0)) === "02/12/2026 12:00 AM");
  check("noon in Dhaka is 12 PM", E.fmtRoutine(Date.UTC(2026, 11, 1, 6, 0, 0)) === "01/12/2026 12:00 PM");
  const src = read("menus/exam/exam-core.js");
  check("no local-time getters in the rules (getHours/getDate/toLocale…)", !/\.get(Hours|Minutes|Date|Month|FullYear|Day)\(|toLocale/.test(src));
}

/* ---- validate: a whole exam ---- */
const BASE = { servers: "2", examType: "live", examMode: "mcq", examVersion: "both", mcqSubject: "Physics", totalQuestions: 10, durationMinutes: 10 };
const v = (over) => E.validate(Object.assign({}, BASE, over));
{
  const a = v({});
  check("a plain single MCQ is accepted", a.ok, J(a.errors));
  check("full marks blank → questions × marks per question (EXAM V5 typed \"undefined\")", a.ok && a.p.mcq.fullMarks === 10);
  check("negative mark defaults to 25", a.ok && a.p.mcq.negativeMarkPct === 25 && a.p.mcq.negativeField === "25");
  check("negative mark 0 is allowed and sent blank (EXAM V5 typed 0, which UMS rejects)", v({ negativeMarkPct: 0 }).ok && v({ negativeMarkPct: 0 }).p.mcq.negativeField === "");
  check("full marks 0 is read as blank", v({ mcqFullMarks: 0 }).p.mcq.fullMarks === 10);
  check("a different full marks is kept, with a warning", v({ mcqFullMarks: 20 }).p.mcq.fullMarks === 20 && v({ mcqFullMarks: 20 }).warnings.length === 1);
  check("sequence defaults to 1-N", a.p.mcq.sequence === "1-10");
  check("no password field is read or needed", a.ok && !("password" in a.p) && !/password/i.test(J(a.p)));
  check("bad server refuses the exam", !v({ servers: "abc" }).ok);
  check("unknown type / mode / version refused", !v({ examType: "mock" }).ok && !v({ examMode: "essay" }).ok && !v({ examVersion: "hindi" }).ok);
  check("version blank = both", v({ examVersion: "" }).p.version === "both");
  check("missing subject refused", !v({ mcqSubject: "" }).ok);
  check("0 questions refused", !v({ totalQuestions: 0 }).ok);
  check("0 minutes refused", !v({ durationMinutes: 0 }).ok);
  check("negative mark over 100 refused", !v({ negativeMarkPct: 150 }).ok);
  /* Exact names: on ums-4 (01 Dec 2026, session 2025) "Engineering Full Course" matched four courses
     ([Offline], [Online], [Combo], [Lite Combo]) and the dry run rightly refused it. */
  check("cascade defaults are the exact names", a.p.cascade.org === "UDVASH" && a.p.cascade.program === "Engineering Admission Program" && a.p.cascade.course === "Engineering Full Course 2025 [Offline]");
}
{
  const m = v({ mcqSubjectType: "multiple", mcqSubjects: "Physics, Chemistry, Higher Mathematics", mcqSequenceList: "1-10,11-20,21-30", mcqCompulsorySubjects: "Phy", mcqMaxSubjectCount: 2, totalQuestions: "" });
  check("multiple MCQ plan", m.ok && m.p.mcq.plan.length === 3 && m.p.mcq.totalQuestions === 30 && m.p.mcq.fullMarks === 30, J(m.errors));
  check("compulsory by short name", m.ok && m.p.mcq.plan[0].compulsory && !m.p.mcq.plan[1].compulsory);
  check("max subject count kept", m.ok && m.p.mcq.maxSubjects === 2);
  check("a compulsory name not in the list is refused (it would tick nothing)", !v({ mcqSubjectType: "multiple", mcqSubjects: "Physics, Chemistry", mcqCompulsorySubjects: "Biology" }).ok);
  check("max below the compulsory count refused", !v({ mcqSubjectType: "multiple", mcqSubjects: "Physics, Chemistry", mcqCompulsorySubjects: "all", mcqMaxSubjectCount: 1 }).ok);
  check("a subject listed twice refused", !v({ mcqSubjectType: "multiple", mcqSubjects: "Physics, Phy" }).ok);
  check("no sequence → even split of total questions", v({ mcqSubjectType: "multiple", mcqSubjects: "Physics, Chemistry", totalQuestions: 9 }).p.mcq.plan[0].count === 5);
}
{
  const w = v({ examMode: "written_only", onlineWrittenSubject: "Physics", onlineWrittenTotalQuestions: 5, onlineWrittenFullMarks: 50, onlineWrittenDurationMinutes: 30, onlineWrittenUploadMinutes: 10, routineDurationMinutes: 40 });
  check("Online Written only", w.ok && w.p.ow.perQuestion === 10 && !w.p.mcq, J(w.errors));
  check("OW 50 marks over 3 questions refused", !v({ examMode: "written_only", onlineWrittenSubject: "Physics", onlineWrittenTotalQuestions: 3, onlineWrittenFullMarks: 50, routineDurationMinutes: 60 }).ok);
  check("upload type: Full Script & Is Splitting → 20, default → 10",
    v({ examMode: "written_only", onlineWrittenSubject: "Physics", onlineWrittenScriptUploadType: "Full Script & Is Splitting", routineDurationMinutes: 60 }).p.ow.uploadType === "20" &&
    w.p.ow.uploadType === "10");
  const mw = v({ examMode: "written_only", onlineWrittenSubjectType: "multiple", onlineWrittenSubjects: "Physics, Chemistry", onlineWrittenSequenceList: "1-2,3-4", onlineWrittenFullMarks: 40, routineDurationMinutes: 60 });
  check("multiple OW: marks follow the question count, exact", mw.ok && J(mw.p.ow.plan.map((s) => s.marks)) === J([20, 20]) && mw.p.ow.fullMarks === 40, J(mw.errors));
  check("multiple OW: an explicit marks list that does not divide is refused (20 over 3)",
    !v({ examMode: "written_only", onlineWrittenSubjectType: "multiple", onlineWrittenSubjects: "Physics, Chemistry", onlineWrittenSequenceList: "1-3,4-6", onlineWrittenMarksList: "20,30", routineDurationMinutes: 60 }).ok);
  const ml = v({ examMode: "written_only", onlineWrittenSubjectType: "multiple", onlineWrittenSubjects: "Physics, Chemistry", onlineWrittenSequenceList: "1-2,3-5", onlineWrittenMarksList: "10,30", routineDurationMinutes: 60 });
  check("multiple OW: explicit marks list that divides is kept, full = its sum", ml.ok && ml.p.ow.fullMarks === 40 && ml.p.ow.plan[1].perQuestion === 10, J(ml.errors));
  check("OW subjects fall back to the MCQ subjects", v({ examMode: "mcq_written", mcqSubjectType: "multiple", mcqSubjects: "Physics, Chemistry", totalQuestions: 10, onlineWrittenSubjectType: "multiple", onlineWrittenTotalQuestions: 4, onlineWrittenFullMarks: 40, routineDurationMinutes: 60 }).p.ow.plan.length === 2);
}
{
  const s = v({ examType: "inbranch", examMode: "saq_only", saqSubject: "Chemistry", saqTotalQuestions: 4, saqFullMarks: 20 });
  check("SAQ only", s.ok && s.p.saq.perQuestion === 5 && s.p.saq.code === "Chem", J(s.errors));
  check("SAQ subject falls back to the MCQ subject", v({ examType: "inbranch", examMode: "mcq_saq" }).p.saq.subject === "Physics");
  check("SAQ 20 over 3 refused", !v({ examType: "inbranch", examMode: "saq_only", saqSubject: "Chemistry", saqTotalQuestions: 3, saqFullMarks: 20 }).ok);
}

/* ---- the routine covers the whole exam ---- */
{
  check("OW 30 min + 10 min upload does not fit the default 30-minute routine (EXAM V5 published it anyway)",
    !v({ examMode: "written_only", onlineWrittenSubject: "Physics" }).ok);
  check("…and fits a 40-minute one", v({ examMode: "written_only", onlineWrittenSubject: "Physics", routineDurationMinutes: 40 }).ok);
  check("MCQ + OW count both clocks", E.minutesNeeded(v({ examMode: "mcq_written", durationMinutes: 20, onlineWrittenDurationMinutes: 30, onlineWrittenUploadMinutes: 10, routineDurationMinutes: 60 }).p) === 60);
  check("MCQ 45 min does not fit a 30-minute routine", !v({ durationMinutes: 45 }).ok);
  check("start offset below 1 minute refused", !v({ startOffsetMinutes: 0 }).ok);
  const p = v({ routineDurationMinutes: 30 }).p;
  const w = E.routineWindow(Date.UTC(2026, 11, 1, 9, 0, 0), p);
  check("routine window: now + 10 min → + 30 min, Dhaka time", w.start === "01/12/2026 03:10 PM" && w.end === "01/12/2026 03:40 PM", J(w));
}

/* ---- the exam name, and finding it again ---- */
{
  const p = v({}).p;
  const pre = E.examPrefix(Date.UTC(2026, 11, 1, 9, 5, 7), p);
  check("prefix: Dhaka date and time to the second", pre === "20261201 150507 Live MCQ -", pre);
  const ow = v({ examType: "live", examMode: "written_only", onlineWrittenSubject: "Physics", onlineWrittenScriptUploadType: "20", routineDurationMinutes: 60 }).p;
  check("prefix: live OW split", E.examPrefix(Date.UTC(2026, 11, 1, 9, 5, 7), ow) === "20261201 150507 Live OW Split -");
  check("prefix: practice MCQ", E.examPrefix(Date.UTC(2026, 11, 1, 9, 5, 7), v({ examType: "practice" }).p) === "20261201 150507 Practice MCQ -");
  check("prefix: in-branch SAQ", E.examPrefix(Date.UTC(2026, 11, 1, 9, 5, 7), v({ examType: "inbranch", examMode: "saq_only", saqSubject: "Chemistry", saqTotalQuestions: 4, saqFullMarks: 20 }).p) === "20261201 150507 In-Branch SAQ -");
  const rows = [
    { examId: "900", examCode: "E900", examName: "20261201 150400 Live MCQ - Physics" },
    { examId: "905", examCode: "E905", examName: "<b>20261201 150507 Live MCQ -</b> Physics" }
  ];
  const got = E.pickCreatedExam(rows, pre);
  check("picks the row with this run's name, not row 0", got.ok && got.exam.examId === "905" && got.exam.examName.indexOf("<") < 0, J(got));
  check("none with this name is a refusal", !E.pickCreatedExam(rows.slice(0, 1), pre).ok);
  check("two with this name is a refusal", !E.pickCreatedExam(rows.concat([{ examId: "906", examCode: "E906", examName: "20261201 150507 Live MCQ - again" }]), pre).ok);
  check("a row without a numeric id is ignored", !E.pickCreatedExam([{ examId: "", examName: pre }], pre).ok);
}

/* ---- UMS success flags ---- */
{
  check("IsSuccess true", E.isSuccess({ IsSuccess: true }));
  check("Issuccess true (the routine publish spelling EXAM V5 read)", E.isSuccess({ Issuccess: true, Message: "ok" }));
  check("IsSuccess false", !E.isSuccess({ IsSuccess: false }));
  check("a string \"true\" is not success", !E.isSuccess({ IsSuccess: "true" }));
  check("no flag is not success", !E.isSuccess({ Message: "done" }) && !E.isSuccess(null) && !E.isSuccess("<html>"));
}

/* ---- nothing is wired yet: this version is rules only ---- */
{
  const M = JSON.parse(read("manifest.json"));
  check("no new permission", J(M.permissions) === J(["storage", "downloads", "nativeMessaging", "declarativeNetRequestWithHostAccess", "scripting"]), J(M.permissions));
  const src = read("menus/exam/exam-core.js");
  check("the rules make no network call and touch no page", !/\bfetch\(|XMLHttpRequest|document\.|chrome\./.test(src));
  check("the rules never mention a password field to fill", !/\.fill\(|type=["']?password/i.test(src));
}

/* ---- 14.98.0: the form ---- */
const HTML = read("app.html");
const APPJS = read("app.js");
{
  const ids = E.FIELDS.map((f) => f.id);
  check("every form field is in app.html", ids.every((id) => new RegExp('id="' + id + '"').test(HTML)), ids.filter((id) => !new RegExp('id="' + id + '"').test(HTML)).join(","));
  const sec = HTML.slice(HTML.indexOf('<section id="pgExam"'), HTML.indexOf("</section>", HTML.indexOf('<section id="pgExam"')));
  const RUN_CONTROLS = ["exDry", "exMcqFile", "exOwFile", "exSaqFile", "exPdfBn", "exPdfBnSolve", "exPdfEn", "exPdfEnSolve"];   // the run's own switch and question files, not exam parameters
  const inPage = (sec.match(/<(?:input|select|textarea)[^>]*\sid="([^"]+)"/g) || []).map((m) => m.match(/id="([^"]+)"/)[1]).filter((id) => RUN_CONTROLS.indexOf(id) < 0);
  check("every input on the page is a known field (none is read by nobody)", inPage.length === ids.length && inPage.every((id) => ids.indexOf(id) >= 0), J(inPage.filter((id) => ids.indexOf(id) < 0)));
  check("every field fills a different parameter", new Set(E.FIELDS.map((f) => f.key)).size === E.FIELDS.length);
  check("no password field on the page", !/type="password"|password/i.test(sec));
  const keys = E.FIELDS.map((f) => f.key);
  ["servers", "examType", "examMode", "examVersion", "totalQuestions", "durationMinutes", "routineDurationMinutes", "onlineWrittenUploadMinutes", "saqFullMarks"]
    .forEach((k) => check("the form has a field for " + k, keys.indexOf(k) >= 0));

  check("sections: MCQ mode shows MCQ, hides OW and SAQ", E.sectionOn("mcq", "mcq") && !E.sectionOn("ow", "mcq") && !E.sectionOn("saq", "mcq"));
  check("sections: OW only hides the MCQ duration", !E.sectionOn("mcqsaq", "written_only") && E.sectionOn("ow", "written_only"));
  check("sections: single / multiple subject rows", E.sectionOn("mcqS", "mcq", "single") && !E.sectionOn("mcqM", "mcq", "single") && E.sectionOn("mcqM", "mcq", "multiple"));
  const raw = E.rawFromForm({ exServers: "2", exMode: "mcq", exMcqType: "single", exMcqSubject: "Physics", exMcqSubjects: "Physics, Chemistry", exOwSubject: "Biology", exSaqFull: "99" });
  check("a hidden field's value never reaches the exam", raw.mcqSubject === "Physics" && !("mcqSubjects" in raw) && !("onlineWrittenSubject" in raw) && !("saqFullMarks" in raw), J(raw));
  check("defaults in the form make a valid exam once a server and subject are given", (function () {
    const v = {}; E.FIELDS.forEach((f) => { v[f.id] = f.def || ""; }); v.exServers = "2"; v.exMcqSubject = "Physics";
    const r = E.validate(E.rawFromForm(v)); return r.ok;
  })());
  /* the four cascade dropdowns are filled from the UMS (data-cascade), not from the markup */
  const isCascade = (id) => new RegExp('<select id="' + id + '" data-cascade="1"').test(HTML);
  check("select defaults are options that exist", E.FIELDS.filter((f) => new RegExp('<select id="' + f.id + '"').test(HTML) && !isCascade(f.id)).every((f) => {
    const at = HTML.indexOf('<select id="' + f.id + '"'), body = HTML.slice(at, HTML.indexOf("</select>", at));
    return new RegExp('value="' + f.def + '"').test(body);
  }));
  check("Organization / Program / Session / Course are dropdowns filled from the UMS", ["exOrg", "exProgram", "exSession", "exCourse"].every(isCascade));
}

/* ---- 14.98.0: wiring ---- */
{
  check("nav button and page", /id="navExam"/.test(HTML) && /<section id="pgExam" class="page">/.test(HTML));
  check("scripts load after Course Cancel and before app.js",
    HTML.indexOf('src="menus/exam/exam-core.js"') > HTML.indexOf('src="menus/cc/cc.js"') &&
    HTML.indexOf('src="menus/exam/exam.js"') > HTML.indexOf('src="menus/exam/exam-core.js"') &&
    HTML.indexOf('src="app.js"') > HTML.indexOf('src="menus/exam/exam.js"'));
  check("showPage knows the page", /p === "exam"/.test(APPJS) && /set\("pgExam", page === "exam"\)/.test(APPJS) && /self\.APP\.exam\.onShow\(\)/.test(APPJS));
  check("the subtitle and the language switch reach it", /"ex_sub"/.test(APPJS) && /self\.APP\.exam\.relang\(\)/.test(APPJS));
  const M = JSON.parse(read("manifest.json"));
  const war = (M.web_accessible_resources || [])[0] || { resources: [] };
  check("manifest lists both scripts", war.resources.indexOf("menus/exam/exam-core.js") >= 0 && war.resources.indexOf("menus/exam/exam.js") >= 0);
  const ui = read("menus/exam/exam.js");
  /* The form page reads lists and nothing else: one GET of Create Exam and the three CommonAjax
     list POSTs, at the address parseServers allowed. No tab, no injection — the run is exam-run.js. */
  check("the form page opens no tab and injects nothing", !/new XMLHttpRequest|chrome\.(tabs|scripting|runtime)/.test(ui));
  check("…it fetches only Create Exam (GET) and the three CommonAjax lists",
    (ui.match(/\bfetch\(/g) || []).length === 2 &&
    /fetch\(base \+ "\/Exam\/Exams\/CreateExam", \{ credentials: "include", cache: "no-store" \}\)/.test(ui) &&
    (ui.match(/path: "\/Administration\/CommonAjax\/Load(Program|Session|Course)"/g) || []).length === 3 &&
    /fetch\(base \+ path, \{ method: "POST"/.test(ui));
  check("…from the first address parseServers allowed (only ums.osl.team / ums-N.osl.team)", /const r = X\(\)\.parseServers\(/.test(ui) && /return r\.ok \? r\.list\[0\]\.base : ""/.test(ui));
  check("the address is remembered on its own (examBase), like New Admission's", /chrome\.storage\.local\.set\(\{ examBase: this\.value \}\)/.test(ui) && /"examBase"\]/.test(ui));
  check("exam-run.js loads after the core and before exam.js",
    HTML.indexOf('src="menus/exam/exam-run.js"') > HTML.indexOf('src="menus/exam/exam-core.js"') &&
    HTML.indexOf('src="menus/exam/exam.js"') > HTML.indexOf('src="menus/exam/exam-run.js"') &&
    war.resources.indexOf("menus/exam/exam-run.js") >= 0);
}

/* ---- 14.99.0: the run cannot write where, or when, it should not ---- */
{
  const RUN = read("menus/exam/exam-run.js"), PAGE = read("menus/exam/exam-page.js"), UI = read("menus/exam/exam.js");
  const body = (src, fn) => { const a = src.indexOf("async function " + fn + "("); let d = 0, i = src.indexOf("{", a); const s = i; for (; i < src.length; i++) { if (src[i] === "{") d++; else if (src[i] === "}" && !--d) break; } return src.slice(s, i + 1); };

  /* Submit: one place in the page, one call in the run, after the dry-run return. */
  const clicks = (PAGE.match(/\.click\(\)/g) || []).length;
  check("the page presses #submit in exactly one place", (PAGE.match(/q\("#submit"\)/g) || []).length === 1, (PAGE.match(/q\("#submit"\)/g) || []).length);
  check("fill() never touches #submit or #search", !/#submit|#search/.test(body(PAGE, "fill")));
  const start = body(RUN, "start");
  check("the run asks for submit exactly once", (start.match(/"submit"/g) || []).length === 1);
  const iDry = start.indexOf("if (opts.dry)"), iSub = start.indexOf('"submit"'), iFill = start.indexOf('"fill"');
  check("…only after fill and after the dry run has returned", iFill > 0 && iDry > iFill && iSub > iDry && /if \(opts\.dry\) \{[\s\S]*?return row;/.test(start.slice(iDry, iSub)));
  check("…and never inside a retry loop (no while / second for around it)", !/while\s*\(/.test(start));
  check("the server is checked before the tab is moved", start.indexOf("canWrite(base)") > 0 && start.indexOf("canWrite(base)") < start.indexOf("go(tabId, base, CREATE)"));
  check("the page checks the server again before Submit", /canWrite\(location\.origin\)/.test(body(PAGE, "submit")));
  check("the page refuses to Submit when it cannot hear UMS's answer", /if \(!root\.jQuery\) return \{ ok: false, sent: false/.test(body(PAGE, "submit")));
  check("only the ten UMS pages of the flow are opened",
    (RUN.match(/"\/[A-Z][A-Za-z]+\/[A-Za-z]+\/[A-Za-z]+"/g) || []).sort().join() === ['"/Administration/ExamRoutine/Create"', '"/Exam/ExamMcqQuestionSetPrintPermission/OnlinePermission"', '"/Exam/ExamMcqWordOnlineQuestion/ImportQuestion"', '"/Exam/ExamPermission/Index"', '"/Exam/ExamWordMcqQuestionSet/WordSetGenerate"', '"/Exam/ExamWrittenQuestion/ImportWrittenQuestion"', '"/Exam/Exams/CreateExam"', '"/Exam/Exams/ExamListForEdit"', '"/Exam/OnlineWrittenQuestion/ImportQuestion"', '"/Exam/WordImportSaqQuestion/Index"'].join(),
    J(RUN.match(/"\/[A-Z][A-Za-z]+\/[A-Za-z]+\/[A-Za-z]+"/g)));
  check("only exam-core and exam-page are injected", /const FILES = \["menus\/exam\/exam-core\.js", "menus\/exam\/exam-page\.js"\]/.test(RUN));
  check("no answer from UMS is 'unsure', not 'failed' and not 'created'", /sent: errs\.length \? false : null/.test(PAGE) && /s\.sent === null \? "unsure"/.test(RUN));
  check("the exam is found by this run's name (pickCreatedExam), not row 0", /pickCreatedExam\(rows, msg\.name\)/.test(PAGE) && !/rows\[0\]|exams\[0\]/.test(PAGE));
  check("subjects go through matchSubject — no first-option fallback", (PAGE.match(/X\.matchSubject\(/g) || []).length >= 2 && !/opts\[1\]|subjectOpts\[1\]/.test(PAGE));
  check("no password is read or typed", !/password/i.test(RUN + PAGE + UI));

  /* The UI: dry run on at open, never remembered off; a live run asks first. */
  check("the dry-run switch is checked in the markup", /<input type="checkbox" id="exDry" checked>/.test(HTML));
  check("…and set on again every time the page opens", /\$\("exDry"\)\.checked = true/.test(UI));
  check("…and never saved", !/exDry[^;]*storage|storage[^;]*exDry/.test(UI) && E.FIELDS.every((f) => f.id !== "exDry"));
  check("a live run asks confirm() first", /if \(!d\) \{[\s\S]*?confirm\(/.test(body(UI, "runClick")));
  check("SAQ is no longer refused (UI and page)", !/ex_run_no_saq/.test(UI) && !/if \(f\.isSaq\) return \{ ok: false/.test(PAGE));
  check("clicks in the page are counted (submit, search, checkboxes)", clicks >= 3);
}

/* ---- 14.99.0: optionByText, run for real ---- */
{
  const g2 = { UMSEXAM: E };
  new Function("self", read("menus/exam/exam-page.js"))(g2);
  const P = g2.UMSEXAMPAGE;
  const sel = (texts) => ({ options: texts.map((t, i) => ({ value: t === "Select" ? "" : String(i + 1), textContent: t })) });
  check("exact text wins", P.optionByText(sel(["Select", "Engineering Admission", "Engineering Admission (Online)"]), "Engineering Admission").option.value === "2");
  check("one partial match is taken", P.optionByText(sel(["Select", "UDVASH", "UNMESH"]), "udv").ok);
  check("two partial matches are refused", !P.optionByText(sel(["Select", "Engineering Full Course", "Engineering Full Course (Online)"]), "Full Course").ok);
  check("no match is refused, with the list", (function () { const r = P.optionByText(sel(["Select", "2024", "2025"]), "2026"); return !r.ok && r.list.join() === "2024,2025"; })());
  /* ums-4, 01 Dec 2026: a dropdown whose list was appended twice (same value, same text) */
  const twice = { options: [{ value: "", textContent: "Select" }, { value: "68", textContent: "Engineering Admission Program" }, { value: "82", textContent: "Varsity 'KA' Admission Program" }, { value: "68", textContent: "Engineering Admission Program" }, { value: "82", textContent: "Varsity 'KA' Admission Program" }] };
  check("a list appended twice: one option per value, so 'Engineering Admission' is ONE match", P.optionByText(twice, "Engineering Admission").ok && P.optionByText(twice, "Engineering Admission").option.value === "68");
  check("selectValue fires ONE change (no extra jQuery trigger — it doubled every cascade on ums-4)", (function () {
    const src = read("menus/exam/exam-page.js"), b = src.slice(src.indexOf("function selectValue("), src.indexOf("}", src.indexOf("function selectValue(")) + 1);
    return /fire\(sel, \["change"\]\)/.test(b) && !/trigger\(/.test(b);
  })());
}

/* ---- 14.98.0: the page, run against a stand-in DOM ---- */
{
  const at = APPJS.indexOf("DICT = {"), open = APPJS.indexOf("{", at);
  let depth = 0, end = open;
  for (let i = open; i < APPJS.length; i++) { if (APPJS[i] === "{") depth++; else if (APPJS[i] === "}") { depth--; if (!depth) { end = i; break; } } }
  const DICT = eval("(" + APPJS.slice(open, end + 1) + ")");
  const used = (read("menus/exam/exam.js").match(/t\("(ex_[a-z_]+)"\)/g) || []).map((m) => m.slice(3, -2));
  const dyn = ["ex_type_live", "ex_type_practice", "ex_mode_mcq", "ex_ver_both"];
  check("every string exam.js asks for is in the dictionary", used.concat(dyn).every((k) => DICT[k]), used.concat(dyn).filter((k) => !DICT[k]).join(","));

  const run = function (lang, stored) {
    const els = {};
    E.FIELDS.forEach((f) => {
      const isSel = new RegExp('<select id="' + f.id + '"').test(HTML);
      const opts = []; if (isSel) { const a = HTML.indexOf('<select id="' + f.id + '"'); const body = HTML.slice(a, HTML.indexOf("</select>", a)); (body.match(/value="([^"]*)"/g) || []).forEach((m) => opts.push({ value: m.slice(7, -1) })); }
      els[f.id] = { id: f.id, value: "", tagName: isSel ? "SELECT" : "INPUT", options: opts, style: {}, addEventListener() {} };
    });
    ["exPreview", "exState", "exCheck", "exReset"].forEach((id) => { els[id] = { id, innerHTML: "", textContent: "", className: "", style: {}, addEventListener() {} }; });
    const ctx = {
      APP: { $: (id) => els[id] || null, t: (k) => { const e = DICT[k]; return e ? (e[lang] || e.bn) : k; } },
      document: { querySelectorAll: () => [] },
      chrome: { storage: { local: { get(keys, cb) { cb(stored ? { examForm: stored } : {}); }, set() {} } } }
    };
    new Function("self", "document", "chrome", read("menus/exam/exam.js"))(Object.assign(ctx, { UMSEXAM: E }), ctx.document, ctx.chrome);
    ctx.APP.exam.onShow();
    return { els, last: ctx.APP.exam.lastCheck() };
  };
  const blank = run("en", null);
  check("first open: defaults filled, no server yet → one thing to fix", blank.els.exType.value === "live" && blank.els.exTotalQ.value === "10" && !blank.last.ok && /to fix/.test(blank.els.exState.textContent), J(blank.last && blank.last.errors));
  const good = run("en", { exServers: "2, 41", exType: "live", exMode: "mcq", exVersion: "both", exMcqType: "single", exMcqSubject: "Physics", exTotalQ: "10", exMpq: "1", exNeg: "25", exFull: "0", exDuration: "10", exStartOffset: "10", exRoutine: "30" });
  const pv = good.els.exPreview.innerHTML;
  check("a stored form comes back and previews", good.last.ok && /ums-2\.osl\.team/.test(pv) && /ums-41\.osl\.team/.test(pv) && /Live MCQ -/.test(pv) && /Physics \(Phy\)/.test(pv), pv.slice(0, 300));
  check("the preview shows the routine in Dhaka time and what the exam needs", /\(Dhaka time\)/.test(pv) && /the exam needs 10 min/.test(pv));
  check("the preview escapes what was typed", (function () {
    const r = run("en", { exServers: "2", exMode: "mcq", exMcqType: "single", exMcqSubject: "<img src=x onerror=1>", exTotalQ: "10", exDuration: "10", exRoutine: "30" });
    return !/<img/.test(r.els.exPreview.innerHTML) && /&lt;img/.test(r.els.exPreview.innerHTML);
  })());
  const bn = run("bn", { exServers: "x" });
  check("Bengali interface: errors listed, badge in Bengali", !bn.last.ok && /ভুল/.test(bn.els.exState.textContent) && /<li>/.test(bn.els.exPreview.innerHTML));
  const multi = run("en", { exServers: "2", exMode: "written_only", exOwType: "multiple", exOwSubjects: "Physics, Chemistry", exOwSeqList: "1-2,3-4", exOwFull: "40", exOwDuration: "30", exOwUpload: "10", exRoutine: "60", exStartOffset: "10" });
  check("multiple Online Written shows its subject table", multi.last.ok && /Online Written subjects/.test(multi.els.exPreview.innerHTML) && /Chem/.test(multi.els.exPreview.innerHTML), J(multi.last.errors));
}

/* ---- 14.100.0: the question file, and its import ---- */
const g3 = { UMSEXAM: E };
new Function("self", read("menus/exam/exam-docx.js"))(g3);
const D = g3.UMSEXAMDOCX;
/* A generator-shaped document: one 8-row table per question, Bangla | English. */
function genDoc(codes, opts) {
  const o = opts || {};
  const cell = (t) => "<w:tc><w:tcPr/><w:p><w:r><w:t xml:space=\"preserve\">" + t + "</w:t></w:r></w:p></w:tc>";
  const row = (a, b) => "<w:tr>" + cell(a) + cell(b) + "</w:tr>";
  const body = codes.map((c, i) => "<w:tbl><w:tblPr/>" +
    row(String(o.numbers ? o.numbers[i] : i + 1), c) + row("প্রশ্ন " + (i + 1), "Question " + (i + 1)) +
    row("ক", "A") + row("খ", "B") + row("গ", "C") + row("ঘ", "D") + row("ব্যাখ্যা", "Explanation") + row("a", "1") +
    (o.rows === 7 ? "" : "") + "</w:tbl><w:p/>").join("");
  return "<?xml version=\"1.0\"?><w:document xmlns:w=\"x\"><w:body>" + body + "</w:body></w:document>";
}
async function docx(xml) {
  const enc = new TextEncoder();
  return D.writeZip([{ name: "[Content_Types].xml", data: enc.encode("<Types/>") }, { name: "word/document.xml", data: enc.encode(xml) }]);
}
const docxTests = (async function () {
  check("crc32 of \"123456789\" is the standard check value", D.crc32(new TextEncoder().encode("123456789")) === 0xCBF43926);
  const z = await docx("<a>হ্যালো</a>");
  const back = await D.readZip(z);
  check("zip round trip, Bengali intact", back.length === 2 && new TextDecoder().decode(back[1].data) === "<a>হ্যালো</a>" && back[1].name === "word/document.xml");
  check("zip: the file starts PK", z[0] === 0x50 && z[1] === 0x4b);
  let refused = false; try { await D.readZip(new TextEncoder().encode("not a zip at all, just text...")); } catch (e) { refused = true; }
  check("a file that is not a zip is refused", refused);

  const p3 = E.validate({ servers: "4", examType: "live", examMode: "mcq", mcqSubject: "Physics", totalQuestions: 3, durationMinutes: 10 }).p;
  const ok = await D.checkMcq(await docx(genDoc(["Phy", "Phy", "Phy"])), p3);
  check("a matching file passes", ok.ok && ok.count === 3, J(ok));
  check("too few questions refused", !(await D.checkMcq(await docx(genDoc(["Phy", "Phy"])), p3)).ok);
  check("wrong subject refused", !(await D.checkMcq(await docx(genDoc(["Phy", "Chem", "Phy"])), p3)).ok);
  check("out-of-order numbers refused", !(await D.checkMcq(await docx(genDoc(["Phy", "Phy", "Phy"], { numbers: [1, 3, 2] })), p3)).ok);
  const pSeq = E.validate({ servers: "4", examType: "live", examMode: "mcq", mcqSubject: "Physics", totalQuestions: 3, sequenceList: "1,3,5", durationMinutes: 10 }).p;
  check("a custom single sequence may number its own way", (await D.checkMcq(await docx(genDoc(["Phy", "Phy", "Phy"], { numbers: [1, 3, 5] })), pSeq)).ok);
  check("a broken file is refused, not thrown", !(await D.checkMcq(new Uint8Array([80, 75, 1, 2]), p3)).ok);

  const pm = E.validate({ servers: "4", examType: "live", examMode: "mcq", mcqSubjectType: "multiple", mcqSubjects: "Physics, Chemistry", mcqSequenceList: "1-2,3-4", durationMinutes: 10 }).p;
  check("multiple: each range carries its subject", (await D.checkMcq(await docx(genDoc(["Phy", "Phy", "Chem", "Chem"])), pm)).ok);
  check("multiple: a question in the wrong range refused", !(await D.checkMcq(await docx(genDoc(["Phy", "Chem", "Chem", "Chem"])), pm)).ok);
  check("generator request, single", J(D.mcqRequest(p3)) === J({ questionNumber: 3, subjectList: "Phy", sequenceList: "1-3", includeAnswerTags: false, multiSet: false, setCount: 2 }));
  check("generator request, multiple", D.mcqRequest(pm).subjectList === "Phy,Chem" && D.mcqRequest(pm).sequenceList === "1-2,3-4");

  const stripped = await D.stripEnglish(await docx(genDoc(["Phy", "Phy"])));
  const xml = new TextDecoder().decode((await D.readZip(stripped)).find((x) => x.name === "word/document.xml").data);
  check("strip: the English question, options and explanation are gone", !/Question 1|>A<|>B<|>C<|>D<|Explanation/.test(xml), xml.slice(0, 300));
  check("strip: Bangla, the number/subject row and the answer row stay", /প্রশ্ন 1/.test(xml) && />ক</.test(xml) && />Phy</.test(xml) && />a<\/w:t>[\s\S]*?>1</.test(xml));
  check("strip: the file still passes the check", (await D.checkMcq(stripped, E.validate({ servers: "4", examType: "live", examMode: "mcq", mcqSubject: "Physics", totalQuestions: 2, durationMinutes: 10 }).p)).ok);
  check("base64 round trip", Buffer.from(D.toBase64(z), "base64").equals(Buffer.from(z)));
})();

{
  const RUN = read("menus/exam/exam-run.js"), PAGE = read("menus/exam/exam-page.js"), UI = read("menus/exam/exam.js");
  const start = RUN.slice(RUN.indexOf("async function start("));
  check("the question file is settled before any server is touched", start.indexOf("questionFile(") > 0 && start.indexOf("questionFile(") < start.indexOf("openTab(") && start.indexOf("questionFile(") < start.indexOf("go(tabId"));
  check("…and a bad file stops the whole run", /const r = await questionFile\([\s\S]*?if \(!r\.ok\) \{[\s\S]*?return;/.test(start));
  check("import comes only after the exam was found", start.indexOf('step: "importQuestions"') > start.indexOf('"find"') && start.indexOf('"find"') > start.indexOf('"submit"'));
  check("the generator is reached only at its own address, without cookies", (RUN.match(/fetch\(/g) || []).length === 2 && (RUN.match(/credentials: "omit"/g) || []).length === 2 && /const GEN = "http:\/\/question\.tryasp\.net"/.test(RUN));
  check("the generator's file name is checked before it is used in a URL", /\^\[\\w\.-\]\+\\\.docx\$/.test(RUN));
  check("import checks the server and the page before anything", /canWrite\(location\.origin\)/.test(PAGE.slice(PAGE.indexOf("async function importQuestions"))) && /if \(!K\.page\.test\(location\.pathname\)\)/.test(PAGE));
  check("the exam is picked by its [code] tag and #ExamId is verified", /"\[" \+ String\(exam\.examCode\)/.test(PAGE) && /e\.value === String\(exam\.examId\)/.test(PAGE));
  check("Save is pressed once, only after UMS's review answered", (PAGE.match(/save\.click\(\)/g) || []).length === 1 && PAGE.indexOf("save.click()") > PAGE.indexOf("await reviewHeard"));
  const M = JSON.parse(read("manifest.json"));
  check("the generator is an OPTIONAL host permission, nothing else added", J(M.optional_host_permissions) === J(["http://question.tryasp.net/*"]) && !(M.host_permissions || []).some((h) => /tryasp/.test(h)));
  check("the permission is asked for inside the click, before anything is awaited", (function () {
    const b = UI.slice(UI.indexOf("async function runClick"));
    const iReq = b.indexOf("chrome.permissions.request"), iAwait = b.indexOf("await ");
    return iReq > 0 && iReq < iAwait;
  })());
  check("exam-docx.js loads before exam-run.js", HTML.indexOf('src="menus/exam/exam-docx.js"') > 0 && HTML.indexOf('src="menus/exam/exam-docx.js"') < HTML.indexOf('src="menus/exam/exam-run.js"'));
}

/* ---- 14.101.0: question set and online permission ---- */
{
  const RUN = read("menus/exam/exam-run.js"), PAGE = read("menus/exam/exam-page.js");
  const start = RUN.slice(RUN.indexOf("async function start("));
  check("question set and permission run only after the imports, in the same stop-on-failure loop",
    start.indexOf('step: "qset"') > start.lastIndexOf('step: "importQuestions"') && start.indexOf('step: "permit"') > start.indexOf('step: "qset"') &&
    start.indexOf('step: "importQuestions"') > start.indexOf("const after") && start.indexOf('step: "routine"') < start.indexOf("let stopped"));
  const loop = start.slice(start.indexOf("const after"), start.indexOf("if (stopped)"));
  check("a failed step ends that server's run (no step on top of a failed one)",
    (loop.match(/stopped = true; break;/g) || []).length === 3 && /if \(!g\.ok\) \{[^}]*stopped = true; break; \}/.test(loop) && /if \(!r\.ok\) \{[\s\S]*?stopped = true; break;\s*\}/.test(loop) && /if \(stopped\) \{[\s\S]*?return row; \}/.test(start));
  check("Stop is honoured between these steps", /if \(state\.stop\) \{ row\.status = "stop"/.test(start.slice(start.indexOf("const after"))));
  check("'done' only after the permission", start.lastIndexOf('row.status = "done"') > start.indexOf('step: "permit"'));
  const openFor = PAGE.slice(PAGE.indexOf("async function openFor"), PAGE.indexOf("async function pressAndHear"));
  check("both pages check the server, the address and jQuery before anything", /canWrite\(location\.origin\)/.test(openFor) && /pathRe\.test\(location\.pathname\)/.test(openFor) && /!root\.jQuery/.test(openFor));
  check("both pick the exam by [code] (pickExam)", /await pickExam\(msg\.exam\)/.test(openFor) && /await openFor\(msg, \/\\\/Exam\\\/ExamWordMcqQuestionSet/.test(PAGE) && /await openFor\(msg, \/\\\/Exam\\\/ExamMcqQuestionSetPrintPermission/.test(PAGE));
  check("question set: unique set 1, one set", /x\.value === "1"/.test(PAGE) && /setText\(n, "1"\)/.test(PAGE));
  check("permission: online (3), results after submit — refused if the page lacks them", /x\.value === "3"/.test(PAGE) && /optionByText\(ar, "After Submit the Exam"\)/.test(PAGE) && /if \(!pick\.ok\) return/.test(PAGE));
  check("each button is pressed in one place", (PAGE.match(/"#wordSetGenerate"/g) || []).length === 1 && (PAGE.match(/"#printPermission"/g) || []).length === 1);
}

/* ---- 14.102.0: the routine ---- */
{
  const RUN = read("menus/exam/exam-run.js"), PAGE = read("menus/exam/exam-page.js");
  const start = RUN.slice(RUN.indexOf("async function start("));
  const R = PAGE.slice(PAGE.indexOf("async function routine("), PAGE.indexOf("root.UMSEXAMPAGE ="));
  check("the routine is the last step, after the permission", start.indexOf('step: "routine"') > start.indexOf('step: "permit"') && start.indexOf('step: "routine"') < start.indexOf("let stopped"));
  check("its window is worked out AT that step, from Date.now(), by routineWindow (Dhaka)", /if \(a\.step === "routine"\) \{ msg\.window = X\(\)\.routineWindow\(Date\.now\(\), p\)/.test(start));
  check("the page itself computes no time (no new Date / getHours)", !/new Date|getHours|toLocale/.test(R));
  check("the page checks server, address and jQuery first", /canWrite\(location\.origin\)/.test(R) && /\\\/Administration\\\/ExamRoutine\\\/Create/.test(R) && /!root\.jQuery/.test(R));
  check("platform by value from the exam type (in-branch 1, live 2, practice 3), refused if the page lacks it", /p\.flags\.isInBranch \? "1" : \(p\.flags\.isPractice \? "3" : "2"\)/.test(R) && /Exam Platform-এ " \+ pv \+ " নেই/.test(R));
  check("the times are read back after they are set", /st\.value !== w\.start \|\| en\.value !== w\.end/.test(R));
  check("the exam row: picked by [code], every unique set of THAT exam ticked", /await pickExam\(msg\.exam\)/.test(R) && /"\.uniqueSet_" \+ String\(msg\.exam\.examId\)/.test(R) && /if \(!sets\) return/.test(R));
  check("a refused row stops before publish", R.indexOf("Exam-এর সারি যোগ হয়নি") > 0 && R.indexOf("Exam-এর সারি যোগ হয়নি") < R.indexOf("#btnCreateAndPublishRoutine"));
  check("…and a JSON 'IsSuccess: true' row answer is not taken for an error (EXAM V5 did)", /ad\.json\.IsSuccess !== true/.test(R));
  check("publish: one press, read by isSuccess (IsSuccess or Issuccess)", (PAGE.match(/"#btnCreateAndPublishRoutine"/g) || []).length === 1 && /pressAndHear\("#btnCreateAndPublishRoutine", \/CreateOrEdit\/i/.test(R) && /X\.isSuccess\(j\)/.test(PAGE));
  check("the routine's times (and how many students get it) are reported back", /row\.routine = \{ start: r\.start, end: r\.end, students: r\.who \? r\.who\.students : null \}/.test(start));
  const pp = E.validate({ servers: "4", examType: "live", examMode: "mcq", mcqSubject: "Physics", totalQuestions: 10, durationMinutes: 20, startOffsetMinutes: 10, routineDurationMinutes: 30 }).p;
  const w1 = E.routineWindow(Date.UTC(2026, 11, 1, 17, 55, 0), pp);
  check("a window across Dhaka midnight", w1.start === "02/12/2026 12:05 AM" && w1.end === "02/12/2026 12:35 AM", J(w1));
}

/* ---- 14.103.0: Online Written ---- */
/* A generator-shaped OW document: one 4-row table per question — [blank | code] · [serial | marks] ·
   [question bn | en] · [answer bn | en] — `per` questions for EVERY code, as the generator writes. */
function owDoc(codes, per, mark) {
  const cell = (t) => "<w:tc><w:p><w:r><w:t xml:space=\"preserve\">" + t + "</w:t></w:r></w:p></w:tc>";
  const row = (a, b) => "<w:tr>" + cell(a) + cell(b) + "</w:tr>";
  let body = "";
  codes.forEach((c) => { for (let i = 1; i <= per; i++) body += "<w:tbl>" + row("", c) + row(String(i), String(mark)) + row("প্রশ্ন " + c + i, "Question " + c + i) + row("উত্তর", "Answer") + "</w:tbl><w:p/>"; });
  return "<?xml version=\"1.0\"?><w:document xmlns:w=\"x\"><w:body>" + body + "</w:body></w:document>";
}
const owTests = docxTests.then(async function () {
  const vOw = (o) => E.validate(Object.assign({ servers: "4", examType: "live", examMode: "written_only", onlineWrittenSubject: "Physics", onlineWrittenTotalQuestions: 4, onlineWrittenFullMarks: 10, routineDurationMinutes: 60 }, o));
  const ps = vOw({}).p;
  check("OW single: 10 marks over 4 questions = 2.5 each", ps.ow.perQuestion === 2.5);
  check("OW generator request: a whole-number mark, at least 1", D.owRequest(ps).questionMark === 3 && D.owRequest(ps).subjectListEnglish === "Phy" && D.owRequest(ps).questionType === "OW");
  const raw = await docx(owDoc(["Phy"], 4, 3));
  check("OW: the generator's rounded marks (3) do not pass as they are", !(await D.checkOw(raw, ps)).ok);
  const fit = await D.fitOw(raw, ps);
  const fc = await D.checkOw(fit, ps);
  check("OW: after fitOw every question carries 2.5 and they add up to 10", fc.ok && fc.count === 4, J(fc));
  check("OW: too few questions for a subject is refused", await D.fitOw(await docx(owDoc(["Phy"], 3, 3)), ps).then(() => false, () => true));

  const pm = vOw({ onlineWrittenSubjectType: "multiple", onlineWrittenSubjects: "Physics, Chemistry", onlineWrittenSequenceList: "1-2,3-4", onlineWrittenFullMarks: 40 }).p;
  const fm = await D.fitOw(await docx(owDoc(["Phy", "Chem"], 4, 10)), pm);
  const mx = new TextDecoder().decode((await D.readZip(fm)).find((x) => x.name === "word/document.xml").data);
  check("OW multiple: 8 generated, 4 kept — the first 2 of each subject, in plan order", (await D.checkOw(fm, pm)).ok && (mx.match(/<w:tbl>/g) || []).length === 4 && mx.indexOf("Phy1") < mx.indexOf("Phy2") && mx.indexOf("Phy2") < mx.indexOf("Chem1") && !/Phy3|Chem3/.test(mx));
  check("OW multiple: serials run 1..4 across subjects", /<w:t xml:space="preserve">3<\/w:t>[\s\S]*?Chem1/.test(mx));
  check("OW: a subject the file lacks is refused", await D.fitOw(await docx(owDoc(["Phy"], 4, 10)), pm).then(() => false, () => true));

  const st = await D.stripEnglish(fm, "ow");
  const sx = new TextDecoder().decode((await D.readZip(st)).find((x) => x.name === "word/document.xml").data);
  check("OW strip: English question and answer gone, Bangla and the serial/marks row stay", !/Question Phy|>Answer</.test(sx) && /প্রশ্ন Phy1/.test(sx) && />উত্তর</.test(sx) && (await D.checkOw(st, pm)).ok);
  const mcqAfter = new TextDecoder().decode((await D.readZip(await D.stripEnglish(await docx(genDoc(["Phy"]))))).find((x) => x.name === "word/document.xml").data);
  check("MCQ strip unchanged by the OW work: answer row kept", />a<\/w:t>[\s\S]*?>1</.test(mcqAfter) && !/Explanation/.test(mcqAfter));
  /* The 14.100.0 bug: an option written the same in both columns ("6, 6", as the generator's own
     file has) emptied the BANGLA cell, because replace() hit the first equal cell. */
  const same = genDoc(["Phy"]).replace(/>ক<\/w:t>/, ">6, 6</w:t>").replace(/>A<\/w:t>/, ">6, 6</w:t>");
  const sameX = new TextDecoder().decode((await D.readZip(await D.stripEnglish(await docx(same)))).find((x) => x.name === "word/document.xml").data);
  const optRow = (sameX.match(/<w:tr>[\s\S]*?<\/w:tr>/g) || [])[2] || "";
  const optCells = optRow.match(/<w:tc>[\s\S]*?<\/w:tc>/g) || [];
  check("strip: an option equal in both columns keeps its Bangla cell, empties the English one", /6, 6/.test(optCells[0] || "") && !/6, 6/.test(optCells[1] || ""), optRow.slice(0, 200));
});
{
  const RUN = read("menus/exam/exam-run.js"), PAGE = read("menus/exam/exam-page.js"), UI = read("menus/exam/exam.js");
  const start = RUN.slice(RUN.indexOf("async function start("));
  check("fmtStamp: Dhaka time, the picker's format", E.fmtStamp(Date.UTC(2026, 11, 1, 18, 30, 0)) === "2026-12-02 00:30");
  check("OW file: fitted, then checked, then (Bangla) stripped and checked again", (function () {
    const q = RUN.slice(RUN.indexOf("async function questionFile"), RUN.indexOf("async function start("));
    const fit = q.indexOf("fitWritten(bytes, p, kind)");
    return fit > 0 && fit < q.indexOf("K.check(D, bytes, p)") && /if \(kind === "ow" \|\| kind === "saq"\)/.test(q) && /stripEnglish\(bytes, kind\)/.test(q);
  })());
  check("both files are settled before any server", start.indexOf("questionFile(") < start.indexOf("openTab("));
  check("OW import only for an OW exam; the examiner permission for OW or SAQ", /p\.flags\.isWritten \? \[\{ path: IMPORT_OW/.test(start) && /p\.flags\.isWritten \|\| p\.flags\.isSaq \? \[\{ path: EXAMINER/.test(start));
  check("examiner permission comes after the online permission and before the routine",
    start.indexOf("EXAMINER") > start.indexOf("PERMIT, step") && start.indexOf("EXAMINER") < start.indexOf("ROUTINE, step"));
  check("examiner time is Dhaka time, made by the run at that step", /if \(a\.step === "examiner"\) msg\.stamp = X\(\)\.fmtStamp\(Date\.now\(\)\)/.test(start));
  const EX = PAGE.slice(PAGE.indexOf("async function examiner("), PAGE.indexOf("root.UMSEXAMPAGE ="));
  check("examiner: server, address and jQuery first", /canWrite\(location\.origin\)/.test(EX) && /\\\/Exam\\\/ExamPermission\\\/Index/.test(EX) && /!root\.jQuery/.test(EX));
  check("examiner: only the row carrying this exam's name or [code], and exactly one (EXAM V5 took .first())", /found\.length !== 1/.test(EX) && /closest\("tr"\)/.test(EX) && !/\.first\(\)|\[0\]\.click|querySelector\('input\.on_exam_permission/.test(EX));
  check("examiner: no local time in the page", !/new Date|getHours|getFullYear/.test(EX));
  check("examiner: not turning 'Yes' is 'unsure', not success", /sent: null, why: "Examiner Permission পাঠানো হয়েছে/.test(EX));
  const FO = PAGE.slice(PAGE.indexOf("async function fillOw("), PAGE.indexOf("async function fill("));
  check("OW fill: a zero hour/minute is left blank", /setText\(dh, X\.blankIfZero\(d\.h\)\); setText\(dm, X\.blankIfZero\(d\.m\)\)/.test(FO));
  check("OW fill: upload type by its radio value, refused if absent", /input\[name="onlineWrittenScriptUploadType"\]\[value="' \+ o\.uploadType/.test(FO) && /if \(!radio\) return/.test(FO));
  check("OW fill: multiple rows carry each subject's marks", /onlineWrittenMarksPerSubject", s\.marks/.test(FO));
  check("fill ticks exactly the exam's sections", /"#mcqExamType": f\.isMcq, "#onlineWrittenExamType": f\.isWritten, "#saqExamType": f\.isSaq, "#writtenExamType": false/.test(PAGE));
  check("question set: the written unique set for an OW exam", /if \(msg\.p\.flags\.isWritten \|\| msg\.p\.flags\.isSaq\)[\s\S]*?#SaqOrOnlineWrittenUniqueSet/.test(PAGE));
  check("import: per-kind page and answers, unknown kind refused", /ow: \{ page: \/\\\/Exam\\\/OnlineWrittenQuestion\\\/ImportQuestion\/i/.test(PAGE) && /if \(!K\) return/.test(PAGE));
  check("the generator permission is asked when ANY section lacks its own file", /const needGen = \(f\.isMcq && !files\.mcq\) \|\| \(f\.isWritten && !files\.ow\) \|\| \(f\.isSaq && !files\.saq\)/.test(UI));
}

/* ---- 14.104.0: SAQ ---- */
/* An SAQ-shaped document: 4 rows per question, the subject in BOTH cells of row 1. */
function saqDoc(code, n, mark) {
  const cell = (t) => "<w:tc><w:p><w:r><w:t xml:space=\"preserve\">" + t + "</w:t></w:r></w:p></w:tc>";
  const row = (a, b) => "<w:tr>" + cell(a) + cell(b) + "</w:tr>";
  let body = "";
  for (let i = 1; i <= n; i++) body += "<w:tbl>" + row(code, code) + row(String(i), String(mark)) + row("প্রশ্ন " + i, "Question " + i) + row("উত্তর " + i, "Answer " + i) + "</w:tbl><w:p/>";
  return "<?xml version=\"1.0\"?><w:document xmlns:w=\"x\"><w:body>" + body + "</w:body></w:document>";
}
const saqTests = owTests.then(async function () {
  const vS = (o) => E.validate(Object.assign({ servers: "4", examType: "inbranch", examMode: "saq_only", saqSubject: "Chemistry", saqTotalQuestions: 2, saqFullMarks: 9, durationMinutes: 20 }, o));
  const p = vS({}).p;
  check("SAQ: 9 marks over 2 = 4.5 each", p.saq.perQuestion === 4.5);
  const req = D.writtenRequest(p, "saq");
  check("SAQ generator request: subject in both lists, type SAQ, a whole-number mark", req.subjectListBangla === "Chem" && req.subjectListEnglish === "Chem" && req.questionType === "SAQ" && req.questionMark === 5);
  const fit = await D.fitWritten(await docx(saqDoc("Chem", 2, 5)), p, "saq");
  check("SAQ: fitted to 4.5 each, adding up to 9", (await D.checkWritten(fit, p, "saq")).ok);
  check("SAQ: the generator's 5s do not pass unfitted", !(await D.checkWritten(await docx(saqDoc("Chem", 2, 5)), p, "saq")).ok);
  check("SAQ: wrong subject refused", await D.fitWritten(await docx(saqDoc("Phy", 2, 5)), p, "saq").then(() => false, () => true));
  const st = await D.stripEnglish(fit, "saq");
  const x = new TextDecoder().decode((await D.readZip(st)).find((e) => e.name === "word/document.xml").data);
  check("SAQ strip: English question AND answer gone (the last row too), Bangla kept", !/Question 1|Answer 1/.test(x) && /প্রশ্ন 1/.test(x) && /উত্তর 1/.test(x) && (await D.checkWritten(st, p, "saq")).ok);
  check("isPdf: by the %PDF- header", D.isPdf(new TextEncoder().encode("%PDF-1.7\n...")) && !D.isPdf(new TextEncoder().encode("<html>")) && !D.isPdf(new Uint8Array([80, 75, 3, 4, 0, 0])));
});
{
  const RUN = read("menus/exam/exam-run.js"), PAGE = read("menus/exam/exam-page.js"), UI = read("menus/exam/exam.js");
  const start = RUN.slice(RUN.indexOf("async function start("));
  check("SAQ: its file and its PDFs are settled before any server", start.indexOf("writtenPdfs(") > 0 && start.indexOf("writtenPdfs(") < start.indexOf("openTab(") && /p\.flags\.isSaq \? \["saq"\]/.test(start));
  check("SAQ: a missing or non-PDF file stops the whole run", /const pr = await writtenPdfs\([\s\S]*?if \(!pr\.ok\) \{[\s\S]*?return;/.test(start) && /if \(!D\.isPdf\(bytes\)\) return \{ ok: false/.test(RUN));
  check("SAQ: the question PDF of every version the exam has is required, solves optional",
    /key: "bn", sel: "#BanglaDocx"[^}]*need: function \(p\) \{ return p\.version !== "english"; \}/.test(RUN) &&
    /key: "en", sel: "#EnglishDocx"[^}]*need: function \(p\) \{ return p\.version !== "bangla"; \}/.test(RUN) &&
    /key: "bnSolve"[^}]*return false/.test(RUN) && /key: "enSolve"[^}]*return false/.test(RUN));
  check("SAQ steps: word import, then the PDFs, both before the question set", start.indexOf("IMPORT_SAQ, step") > 0 && start.indexOf("IMPORT_PDF, step") > start.indexOf("IMPORT_SAQ, step") && start.indexOf("QSET, step") > start.indexOf("IMPORT_PDF, step"));
  check("a page that goes away mid-step is 'unsure', not a crash of the whole run", /catch \(e\) \{\s*return \{ ok: false, sent: null, why: "পাতা মাঝপথে বদলে গেছে/.test(RUN));
  const FS = PAGE.slice(PAGE.indexOf("async function fillSaq("), PAGE.indexOf("async function fill(msg)"));
  check("fill: the platform follows the exam type (In-Branch / Practice / Live)", /const platWant = f\.isInBranch \? "In-Branch Exam" : \(f\.isPractice \? "Practice Exam" : "Live Exam"\)/.test(PAGE));
  check("SAQ fill: print from uploaded PDF, priority 2 — refused if the page lacks them", /#isPrintFromUploadedPdf/.test(FS) && /if \(!pdf\) return/.test(FS) && /o\.value === "2"/.test(FS));
  check("SAQ fill: MCQ + SAQ needs its print template, no first-option fallback", /optionByText\(tpl, "Split MCQ_10_SAQ_4_A4"\)/.test(FS) && /if \(!pick\.ok\) return/.test(FS) && !/realOptions\(tpl\)\[0\]|tplOpts\[1\]/.test(FS));
  check("SAQ fill: SAQ-only carries its own duration and target page", /if \(f\.isSaqOnly\) \{[\s\S]*?#targetPage[\s\S]*?#durationHour/.test(FS));
  const IMP = PAGE.slice(PAGE.indexOf("function theButton("), PAGE.indexOf("/* ───────── the pages after import"));
  check("SAQ / PDF pages: the button is named, or the ONE visible submit — no .btn-primary, no first-in-page", /if \(subs\.length === 1\)/.test(IMP) && !/btn-primary/.test(IMP) && !/querySelector\('#import, #Import/.test(IMP));
  check("SAQ / PDF answers: non-JSON is 'unsure' (EXAM V5 took HTML under 400 as success)", /if \(!r\.json\) return \{ ok: false, sent: null/.test(IMP));
  check("PDF page: every PDF handed in must find its box", /if \(!box\) return \{ ok: false, sent: false, why: "PDF-এর ঘর "/.test(IMP));
  check("both pages check server, address and jQuery first (openImport)", /canWrite\(location\.origin\)/.test(IMP) && /pathRe\.test\(location\.pathname\)/.test(IMP) && /!root\.jQuery/.test(IMP) && /await pickExam\(msg\.exam\)/.test(IMP));
  check("the UI hands the PDFs to the run", /pdfs: pdfs/.test(UI) && /bn: pick\("exPdfBn"\)/.test(UI));
}

/* ---- 14.105.0: several servers, run for real against stand-in Chrome APIs ----
   exam-run.js is executed with fake chrome.tabs / windows / scripting. Each tab "loads" a URL a
   moment after it is asked to (server 9 is not logged in), and every page step answers success
   after a short wait, so overlapping steps show whether servers really run at once. */
function runSim(o) {
  const opt = o || {};
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const tabs = {}, listeners = [], calls = [], windows = [];
  let nextId = 1, creates = 0, active = 0, maxActive = 0;
  const chrome = {
    runtime: { lastError: null },
    tabs: {
      create: async function () { creates++; if (opt.failCreateAt === creates) throw new Error("no more tabs"); const id = nextId++; tabs[id] = { id: id, url: "about:blank" }; return { id: id }; },
      get: function (id, cb) { cb(tabs[id] ? { id: id, url: tabs[id].url } : undefined); },
      update: function (id, u, cb) {
        const url = /ums-9\./.test(u.url) ? "https://ums-9.osl.team/Account/Login?ReturnUrl=x" : u.url;
        cb && cb();
        setTimeout(function () { tabs[id].url = url; listeners.forEach((h) => h(id, { status: "loading" })); setTimeout(() => listeners.forEach((h) => h(id, { status: "complete" })), 5); }, 5);
      },
      onUpdated: { addListener: (h) => listeners.push(h), removeListener: (h) => { const i = listeners.indexOf(h); if (i >= 0) listeners.splice(i, 1); } }
    },
    windows: {
      create: async function () { const id = nextId++; tabs[id] = { id: id, url: "about:blank" }; windows.push(id); return { id: 1000 + id, tabs: [{ id: id }] }; },
      update: async function () {}, remove: async function (wid) { opt.removed = (opt.removed || []).concat(wid); }
    },
    scripting: {
      executeScript: async function (d) {
        if (d.files) return [];
        const name = d.args[0], msg = d.args[1], url = tabs[d.target.tabId].url;
        calls.push({ name: name, url: url });
        active++; maxActive = Math.max(maxActive, active);
        await sleepMs(30);
        active--;
        const r = name === "find" ? { ok: true, exam: { examId: "77", examCode: "E77", examName: msg.name } }
          : name === "routine" ? { ok: true, sent: true, start: msg.window.start, end: msg.window.end }
          : name === "fill" ? { ok: true, log: ["filled"] } : { ok: true, sent: true };
        return [{ result: r }];
      }
    }
  };
  const self = { APP: {}, UMSEXAM: E, UMSEXAMDOCX: D };
  new Function("self", "chrome", read("menus/exam/exam-run.js"))(self, chrome);
  return { R: self.APP.examRun, calls: calls, stats: function () { return { maxActive: maxActive, creates: creates, windows: windows.length }; } };
}
const multiTests = saqTests.then(async function () {
  const bytes = await docx(genDoc(["Phy", "Phy"]));
  const file = { name: "q.docx", size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
  const vp = (servers) => E.validate({ servers: servers, examType: "live", examMode: "mcq", mcqSubject: "Physics", totalQuestions: 2, durationMinutes: 10 }).p;
  const go = async (sim, p, dry, show) => { const rows = [], logs = []; await sim.R.start({ p: p, dry: dry, show: show, files: { mcq: file }, log: (k, t) => logs.push(t), result: (r) => rows.push(r) }); return { rows: rows, logs: logs }; };

  let sim = runSim();
  let out = await go(sim, vp("2, 3"), true, true);
  check("dry run on two servers: both 'dry', nothing submitted", out.rows.length === 2 && out.rows.every((r) => r.status === "dry") && !sim.calls.some((c) => c.name === "submit"), J(out.rows));
  check("…and the two ran at the same time (their page steps overlapped)", sim.stats().maxActive === 2, J(sim.stats()));
  check("…each in its own tab", sim.stats().creates === 2);

  sim = runSim();
  out = await go(sim, vp("2, 3, 9"), false, true);
  const by = {}; out.rows.forEach((r) => { by[r.server] = r; });
  check("live on three servers: 2 and 3 done, 9 (not logged in) failed — and did not stop the others", by["2"] && by["2"].status === "done" && by["3"].status === "done" && by["9"].status === "fail" && /login/.test(by["9"].why), J(out.rows));
  check("…Submit pressed once per server that got that far (2), never on 9", sim.calls.filter((c) => c.name === "submit").length === 2 && !sim.calls.some((c) => c.name === "submit" && /ums-9/.test(c.url)));
  check("…each server's steps ran on its own server's pages", sim.calls.filter((c) => c.name === "routine").map((c) => (c.url.match(/ums-\d+/) || [""])[0]).sort().join() === "ums-2,ums-3");
  check("…every log line of a server names that server", out.logs.filter((l) => /filled|Submit$/.test(l)).every((l) => /^https:\/\/ums-\d+\.osl\.team · /.test(l)), J(out.logs.slice(0, 6)));

  sim = runSim({ failCreateAt: 2 });
  out = await go(sim, vp("2, 3"), true, true);
  check("tabs cannot all be opened → one after another, still both servers", out.rows.length === 2 && out.rows.every((r) => r.status === "dry") && out.logs.some((l) => /একটার পর একটা/.test(l)) && sim.stats().maxActive === 1, J(out.rows));

  const hopt = {};
  sim = runSim(hopt);
  out = await go(sim, vp("2, 3"), true, false);
  check("Headless: one off-screen window per server, all closed at the end", sim.stats().windows === 2 && (hopt.removed || []).length === 2 && out.rows.every((r) => r.status === "dry"), J({ s: sim.stats(), removed: hopt.removed }));

  sim = runSim();
  const pr = sim.R.start({ p: vp("2, 3"), dry: false, show: true, files: { mcq: file }, log: () => {}, result: (r) => out.rows.push(r) });
  out.rows = []; sim.R.stop(); await pr;
  check("Stop before the servers start: nothing submitted", !sim.calls.some((c) => c.name === "submit"));
  check("a second Run while one runs is ignored", (function () { const s2 = runSim(); const a = s2.R.start({ p: vp("2"), dry: true, show: true, files: { mcq: file }, log: () => {}, result: () => {} }); const b = s2.R.start({ p: vp("2"), dry: true, show: true, files: { mcq: file }, log: () => {}, result: () => {} }); return s2.R.isRunning() && a && b; })());
});

/* ---- 14.107.0: what the first live run on ums-4 (01 Dec 2026) found ---- */
const liveTests = multiTests.then(async function () {
  const PAGE = read("menus/exam/exam-page.js");
  /* 1. Submit's answer was never heard: ajaxComplete did not fire. hear() now hooks XHR and fetch. */
  {
    class FakeXHR {
      constructor() { this.l = {}; this.status = 0; this.responseText = ""; this.responseType = ""; }
      open(m, u) { this.u = u; }
      addEventListener(t, f) { this.l[t] = f; }
      send() { setTimeout(() => { this.status = 200; this.responseText = JSON.stringify({ IsSuccess: true, Message: "Exam created" }); this.responseURL = "https://ums-4.osl.team" + this.u; this.l.loadend && this.l.loadend(); }, 5); }
    }
    const fetched = [];
    const root = { XMLHttpRequest: FakeXHR, fetch: async (u) => ({ url: "https://ums-4.osl.team" + u, status: 200, clone() { return { text: async () => JSON.stringify({ IsSuccess: true, from: "fetch" }) }; } }) };
    root.UMSEXAM = E;
    const doc = { querySelector: () => null, querySelectorAll: () => [] };
    new Function("self", "document", "location", "getComputedStyle", PAGE)(root, doc, { origin: "https://ums-4.osl.team", pathname: "/" }, () => ({}));
    check("hear() is installed on XHR and fetch, without jQuery", root.XMLHttpRequest.prototype.__umsHooked === true && root.fetch.__umsHooked === true && !root.jQuery);
    /* reach hear() through a fresh copy that exposes it */
    const r2 = { XMLHttpRequest: root.XMLHttpRequest, fetch: root.fetch, UMSEXAM: E, __umsExamHear: root.__umsExamHear };
    new Function("self", "document", "location", "getComputedStyle", PAGE.replace("root.UMSEXAMPAGE = {", "root.UMSEXAMPAGE = { _hear: hear,"))(r2, doc, { origin: "https://ums-4.osl.team", pathname: "/" }, () => ({}));
    const H = r2.UMSEXAMPAGE._hear;
    const p1 = H(/\/Exam\/Exams\/CreateExam/i, 2000);
    const x = new root.XMLHttpRequest(); x.open("POST", "/Exam/Exams/CreateExam"); x.send();
    const got = await p1;
    check("…a jQuery-less XHR answer to CreateExam is heard, JSON and all", got && got.status === 200 && E.isSuccess(got.json), J(got));
    const p2 = H(/LoadSomething/i, 2000);
    await root.fetch("/Exam/LoadSomething");
    const got2 = await p2;
    check("…and a fetch answer too", got2 && got2.json && got2.json.from === "fetch", J(got2));
    const p3 = H(/NeverCalled/i, 50);
    check("…and silence is null after the wait", (await p3) === null);
  }
  /* 2. The typeahead builds itself on the first input event and searches nothing until the text
        changes. 3. Its menu stays hidden because building it takes focus away. */
  const PE = PAGE.slice(PAGE.indexOf("async function pickExam("), PAGE.indexOf("async function importQuestions("));
  check("typeahead: two events — all but the last character, then the whole name", /box\.value = name\.slice\(0, -1\)/.test(PE) && /box2\.value = name;/.test(PE) && PE.indexOf("name.slice(0, -1)") < PE.indexOf("box2.value = name"));
  check("typeahead: the box is looked up again after the widget is built", /const box2 = q\("#ExamCode"\) \|\| box/.test(PE));
  check("typeahead: suggestions from THIS box's own menu, hidden or not, picked by the exact [code] lead",
    /b\.closest\("\.twitter-typeahead"\)/.test(PE) && !/offsetParent/.test(PE) && /txt\(el\)\.indexOf\(tag\) === 0/.test(PE));
  check("typeahead: #ExamId must then equal the exam's id", /e\.value === String\(exam\.examId\)/.test(PE));
  /* 4. The routine modal is position:fixed: offsetParent is null while it is open. */
  const IS = PAGE.slice(PAGE.indexOf("function isShown("), PAGE.indexOf("async function routine("));
  check("isShown: by display, visibility and size — not offsetParent", !/offsetParent/.test(IS) && /cs\.display !== "none"/.test(IS) && /r\.width > 0 && r\.height > 0/.test(IS));
});

/* ---- 14.110.0: the routine is checked for who gets it before it is published ----
   ums-4, 02 Dec 2026: with no Branch picked the UMS takes ALL branches — 39 branches, 42 campuses,
   275 batches, 17,162 students — and the Add answer took over four seconds, while the old code
   waited only for the modal to close before pressing Create & Publish. */
const routineTests = liveTests.then(async function () {
  const PAGE = read("menus/exam/exam-page.js"), RUN = read("menus/exam/exam-run.js");
  const R = PAGE.slice(PAGE.indexOf("async function routine("), PAGE.indexOf("root.UMSEXAMPAGE ="));
  const iRow = R.indexOf("routineRows(); return r.length > rowsBefore"), iPub = R.indexOf("#btnCreateAndPublishRoutine");
  check("routine: waits for the NEW row in the table before anything else", R.indexOf("const rowsBefore = routineRows().length") > 0 && iRow > 0 && iRow < iPub);
  check("routine: no row → no publish", /if \(!row\) return \{ ok: false, sent: false/.test(R) && R.indexOf("if (!row) return") < iPub);
  check("routine: the row must be this exam's ([code] lead)", /who\.examCell\.replace\(\/\\s\+\/g, ""\)\.indexOf\("\[" \+ String\(msg\.exam\.examCode\)\.trim\(\) \+ "\]"\) !== 0/.test(R) && R.indexOf("who.examCell") < iPub);
  check("routine: Total Student 0 or unreadable → no publish", /if \(!\(who\.students > 0\)\) \{/.test(R) && R.indexOf("who.students > 0") < iPub);
  check("routine: who gets it is reported with the result", /Object\.assign\(pub, \{ start: w\.start, end: w\.end, who: who \}\)/.test(R) && /routine পাবে: /.test(RUN));

  /* readRoutineRow, run against a stand-in of the table ums-4 produced */
  const g4 = { UMSEXAM: E };
  const head = ["Program-Session", "Course", "Branch/Zone", "Campus", "Batch Type", "Who Will Get It", "Total Student", "Exam", "Unique Set", "Action"];
  const cells = ["EAP-2025", "Engineering Full Course 2025 [Offline]", "39 Branches", "42 Campuses", "3 Days", "275 Batches", "17,162", "[104 ] 20261201 150033 Live MCQ -01", "MCQ 1 (1)", ""];
  const el = (t) => ({ textContent: t });
  const tr = { children: cells.map(el) };
  const table = { querySelector: (s) => (s === "thead" ? el(head.join(" ")) : null), querySelectorAll: (s) => (s === "thead th" ? head.map(el) : s === "tr.trRoutineDetails" ? [tr] : []) };
  const doc = { querySelector: () => null, querySelectorAll: (s) => (s === "table" ? [table] : []) };
  new Function("self", "document", "location", "getComputedStyle", PAGE.replace("root.UMSEXAMPAGE = {", "root.UMSEXAMPAGE = { _read: readRoutineRow, _rows: routineRows,"))(g4, doc, { origin: "https://ums-4.osl.team", pathname: "/" }, () => ({}));
  const who = g4.UMSEXAMPAGE._read(tr);
  check("readRoutineRow: columns by header — 39 Branches · 42 Campuses · 275 Batches · 17162 students", who.branches === "39 Branches" && who.campuses === "42 Campuses" && who.who === "275 Batches" && who.students === 17162 && /^\[104 \]/.test(who.examCell), J(who));
  check("routineRows: only tr.trRoutineDetails (not the running-total row)", g4.UMSEXAMPAGE._rows().length === 1);
  const empty = g4.UMSEXAMPAGE._read({ children: cells.map((c, i) => el(i === 6 ? "" : c)) });
  check("readRoutineRow: an empty Total Student is NaN, which blocks the publish", isNaN(empty.students));
});

/* ---- 14.111.0: which modes each exam type may have (the team's rule, 02 Dec 2026) ---- */
{
  const base = { servers: "https://ums-4.osl.team", mcqSubject: "Physics", totalQuestions: 10, durationMinutes: 10, onlineWrittenSubject: "Physics", saqSubject: "Chemistry", saqTotalQuestions: 4, saqFullMarks: 20, routineDurationMinutes: 60 };
  const ok = (type, mode) => E.validate(Object.assign({}, base, { examType: type, examMode: mode })).ok;
  check("Live: MCQ, MCQ + OW, OW only — yes; SAQ, MCQ + SAQ — no",
    ok("live", "mcq") && ok("live", "mcq_written") && ok("live", "written_only") && !ok("live", "saq_only") && !ok("live", "mcq_saq"));
  check("Practice: MCQ only", ok("practice", "mcq") && !ok("practice", "mcq_written") && !ok("practice", "written_only") && !ok("practice", "saq_only") && !ok("practice", "mcq_saq"));
  check("In-Branch: SAQ and MCQ + SAQ only", ok("inbranch", "saq_only") && ok("inbranch", "mcq_saq") && !ok("inbranch", "mcq") && !ok("inbranch", "mcq_written") && !ok("inbranch", "written_only"));
  check("a refused pair says what the type allows", /SAQ হয় In-Branch-এ/.test(E.validate(Object.assign({}, base, { examType: "live", examMode: "saq_only" })).errors.join()));
  check("modesFor", J(E.modesFor("practice")) === J(["mcq"]) && J(E.modesFor("inbranch")) === J(["saq_only", "mcq_saq"]) && J(E.modesFor("x")) === J([]));
  check("the type dropdown has In-Branch", /<option value="inbranch" data-i18n="ex_type_inbranch">/.test(HTML));
  const UI = read("menus/exam/exam.js");
  check("the mode dropdown offers only the type's modes, and falls back to the first", /o\.hidden = !allowed; o\.disabled = !allowed;/.test(UI) && /if \(ok\.length && ok\.indexOf\(mo\.value\) < 0\) mo\.value = ok\[0\]/.test(UI) && /function paintSections\(\) \{\s*paintModes\(\);/.test(UI));
}

routineTests.then(function () {
  console.log(fail ? "\n" + fail + " FAILED" : "\nসব ঠিক আছে");
  process.exit(fail ? 1 : 0);
}, function (e) { console.log("FAIL  the docx tests threw: " + ((e && e.stack) || e)); process.exit(1); });
