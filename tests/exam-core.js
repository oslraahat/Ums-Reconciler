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
  check("cascade defaults", a.p.cascade.org === "UDVASH" && a.p.cascade.course === "Engineering Full Course");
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
  const s = v({ examMode: "saq_only", saqSubject: "Chemistry", saqTotalQuestions: 4, saqFullMarks: 20 });
  check("SAQ only", s.ok && s.p.saq.perQuestion === 5 && s.p.saq.code === "Chem", J(s.errors));
  check("SAQ subject falls back to the MCQ subject", v({ examMode: "mcq_saq" }).p.saq.subject === "Physics");
  check("SAQ 20 over 3 refused", !v({ examMode: "saq_only", saqSubject: "Chemistry", saqTotalQuestions: 3, saqFullMarks: 20 }).ok);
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
  const ow = v({ examType: "practice", examMode: "written_only", onlineWrittenSubject: "Physics", onlineWrittenScriptUploadType: "20", routineDurationMinutes: 60 }).p;
  check("prefix: practice OW split", E.examPrefix(Date.UTC(2026, 11, 1, 9, 5, 7), ow) === "20261201 150507 Practice OW Split -");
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

console.log(fail ? "\n" + fail + " FAILED" : "\nসব ঠিক আছে");
process.exit(fail ? 1 : 0);
