/* Exam Create (exam*) — the decisions, with no page and no network behind them.
 *
 * The menu builds a whole exam on a UMS test server: Create Exam, question import, question set,
 * permissions, and a published routine. It is a port of the QA Toolkit's EXAM V5 Playwright script
 * (qa.osl.team/PlaywrightScripts/Details/44). Everything that can be decided before a page is
 * touched lives here, so tests/exam-core.js runs every rule under node.
 *
 * This menu WRITES to UMS, and a published routine is seen by real students on that course. So
 * the rules lean one way: when a value is not exactly right, the answer is "refuse and say why",
 * never "guess and carry on". Several of EXAM V5's bugs were guesses of that kind:
 *   - a subject name that matched nothing silently took the first subject in the list;
 *   - a server value that was not a number was pasted into a host name;
 *   - marks that do not divide evenly were rounded, so the questions no longer added up;
 *   - a negative mark of 0 was typed as "0", which UMS rejects;
 *   - the exam found after Create was simply the first row of a prefix search;
 *   - routine times were built in whatever timezone the runner happened to be in.
 * Each of those is a refusal (or an exact rule) here.
 */
(function (root) {
  "use strict";

  /* ───────────────────────── small helpers ───────────────────────── */

  const str = function (v) { return String(v == null ? "" : v).trim(); };
  const isPosInt = function (n) { return Number.isInteger(n) && n > 0; };
  const toNum = function (v) { const s = str(v); return s === "" ? NaN : Number(s); };

  /* A comma list, or a semicolon list when a subject name itself holds a comma
     ("Economics (Bangladesh & International)" does not, but some UMS names do). */
  function splitList(v) {
    if (Array.isArray(v)) return v.map(str).filter(Boolean);
    const s = str(v);
    return s.split(s.indexOf(";") >= 0 ? ";" : ",").map(str).filter(Boolean);
  }

  /* UMS refuses 0 in several number boxes ("Value Can not be Zero") but accepts them empty. */
  function blankIfZero(v) { return Number(v) === 0 ? "" : String(v); }

  /* ───────────────────────── servers ───────────────────────── */

  /* Only the UMS test servers: ums.osl.team (server 0) and ums-N.osl.team. Never orgbd.net, never
     umsbd.net. Over https, on the default port. background.js checks the same line on its side. */
  const HOST_RE = /^ums(-[1-9]\d{0,2})?\.osl\.team$/i;
  function canWrite(base) {
    try {
      const u = new URL(base);
      return u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" && HOST_RE.test(u.hostname);
    } catch (e) { return false; }
  }

  /* "2", "1,3", "1 3", [1, 3] → the servers to run on. A value that is not a plain number is
     refused, whole list and all: EXAM V5 turned "x.example.com/#" into a host outside osl.team and
     typed the UMS password into it. Blank is refused too, rather than meaning server 0. */
  /* A UMS address as typed — "https://ums-4.osl.team", with or without a trailing path — or the bare
     server number the earlier versions took ("4", "0" = ums.osl.team). → { server, base } or null.
     An address must be https and pass canWrite as typed; only its origin is kept. */
  function serverOf(it) {
    if (/^\d{1,3}$/.test(it)) {
      const n = String(Number(it));
      return { server: n, base: n === "0" ? "https://ums.osl.team" : "https://ums-" + n + ".osl.team" };
    }
    if (!/^https:\/\//i.test(it)) return null;
    let u; try { u = new URL(it); } catch (e) { return null; }
    if (!canWrite(u.origin)) return null;
    const m = u.hostname.toLowerCase().match(/^ums(?:-(\d+))?\.osl\.team$/);
    return { server: m && m[1] ? String(Number(m[1])) : "0", base: u.origin.toLowerCase() };
  }
  function parseServers(input) {
    const items = Array.isArray(input) ? input.map(str) : str(input).split(/[\s,]+/).filter(Boolean);
    if (!items.length) return { ok: false, why: "UMS ঠিকানা লেখো — যেমন https://ums-4.osl.team (একাধিক হলে comma দিয়ে)" };
    const out = [], seen = {};
    for (let i = 0; i < items.length; i++) {
      const sv = serverOf(items[i]);
      if (!sv) return { ok: false, why: "\"" + items[i] + "\" চলবে না — শুধু https://ums.osl.team বা https://ums-N.osl.team (test server)" };
      if (seen[sv.base]) continue;
      seen[sv.base] = 1;
      out.push(sv);
    }
    return { ok: true, list: out };
  }

  function isLogin(url) { return /\/Account\/Login/i.test(String(url || "")); }

  /* ───────────────────────── subjects ───────────────────────── */

  /* UMS subject name → English short name (Administration › Manage Subject), as EXAM V5 lists it.
     The question generator writes this code into every question, so it must be UMS's short name.
     Names whose short name is the name itself are left out; "math" is a legacy alias. */
  const SHORT_NAMES = {
    "agricultural studies 1st paper": "Agri-I", "agricultural studies 2nd paper": "Agri-II",
    "agriculture studies": "Agri", "anatomy": "Ana", "aptitude and humanitarian qualities": "AHQ", "arabic": "Arbi",
    "architecture": "Archi", "art and crafts": "A&C", "bangla": "Ban", "bangla 1st paper": "Ban-I",
    "bangla 1st part-a": "Ban1st-A", "bangla 1st part-b": "Ban1st-B", "bangla 1st part-c": "Ban1st-C",
    "bangla 1st part-d": "Ban1st-D", "bangla 2nd paper": "Ban-II", "bangla written": "BW",
    "bengali language": "B-Language", "bengali literature": "B-Literature", "bgs / general science": "BGS / GS",
    "biology": "Bio", "biology / statistics / engineering drawing 1st paper": "Bio / Stat / ED-I",
    "biology / statistics / engineering drawing 2nd paper": "Bio / Stat / ED-II", "biology 1st paper": "Bio-I",
    "biology 2nd paper": "Bio-II", "biology+math": "BioMath", "buddhist religion and moral education": "BME",
    "c programming": "CPro", "career education": "CEdu", "chemistry": "Chem", "chemistry 1st paper": "Chem-I",
    "chemistry 2nd paper": "Chem-II", "christian religion and moral education": "CME",
    "computer 1st paper": "Com-I", "computer 2nd paper": "Com-II",
    "computer and information technology": "Computer", "computer study": "Com", "digital technology": "DT",
    "economics (bangladesh & international)": "Economics(B&I)",
    "engineering drawings and workshop practice 1st paper": "EDWP-I",
    "engineering drawings and workshop practice 2nd paper": "EDWP-II", "english": "Eng",
    "english 1st paper": "Eng-I", "english 2nd paper": "Eng-II", "english language": "E-Language",
    "english literature": "E-Literature", "english written": "E-Written",
    "ethics, values and good governance": "Ethics", "general knowledge": "GK", "general mathematics": "GMath",
    "general science": "G-Science", "geography, environment and disaster management": "Geography", "gk& iq": "gkiq",
    "higher math / biology": "HM / Bio", "higher math 1st paper / biology 1st paper": "HM-I / Bio-I",
    "higher math 2nd paper / biology 2nd paper": "HM-II / Bio-II", "higher mathematics": "HMath",
    "higher mathematics 1st paper": "HMath-I", "higher mathematics 2nd paper": "HMath-II",
    "higher maths / agriculture / home science": "HMath / Agri / Home",
    "higher maths /biology/ agriculture / home science": "HM/Bio/Agri/HS",
    "hindu religion and moral education": "HME", "home science": "HSc", "humanitarian qualities": "HQ",
    "ict + math": "ICTMath", "islam and moral education": "IME", "kormamukhi shikkha": "KS",
    "law & constitution (bangladesh & international)": "LC(B&I)", "mathematical chemistry": "CMath",
    "mathematical physics": "PMath", "mathematical reasoning": "Maths",
    "mathematical reasoning & mental ability": "MR & MA", "mathematics": "Math", "math": "Math", "medicine": "Medi",
    "medicine & pharmacology": "MediPharma", "model test solve class": "MT Solve Class",
    "obstetrics and gynaecology & forensic medicine & toxicology": "Obstetrics and Gynaecology",
    "pathology": "Path", "pathology, microbiology & biochemistry": "Pathology Microbiology Biochemistry",
    "physical education & health": "PEH", "physics": "Phy", "physics 1st paper": "Phy-I",
    "physics 2nd paper": "Phy-II", "physiology": "Phys", "question & answer": "Q&A",
    "religion and moral education": "RME", "science": "SCI", "secondary ict": "SICT", "secondary math": "SMath",
    "social science": "SSc", "statistics": "Stat", "statistics 1st paper": "Stat-I",
    "statistics 2nd paper": "Stat-II", "subjective gk": "SGK",
    "surgery & community medicine and public health": "SurgeryComMedi",
    "গাণিতিক পদার্থবিজ্ঞান ও রসায়ন ক্লাস (মেডিকেল ও ভার্সিটি স্ট্যান্ডার্ড)": "Phy-Che"
  };
  function shortNameOf(name) { const n = str(name); return SHORT_NAMES[n.toLowerCase()] || n; }

  /* Which option of a subject dropdown is the wanted subject: by its UMS name or its short name,
     whole and case-blind, in single and multiple mode alike. No match, or two, is a refusal —
     EXAM V5 fell back to the first subject in the list and built the exam on the wrong one.
     options: [{ value, text }], the placeholder (empty value) is ignored. */
  function matchSubject(options, wanted) {
    const w = str(wanted).toLowerCase();
    if (!w) return { ok: false, why: "subject দেওয়া হয়নি" };
    const real = (options || []).filter(function (o) { return o && str(o.value) !== "" && str(o.value) !== "0"; });
    const hits = real.filter(function (o) {
      const t = str(o.text);
      return t.toLowerCase() === w || shortNameOf(t).toLowerCase() === w;
    });
    if (hits.length === 1) return { ok: true, option: hits[0] };
    if (hits.length > 1) return { ok: false, why: "\"" + wanted + "\" একাধিক subject-এর সাথে মেলে: " + hits.map(function (o) { return str(o.text); }).join(", ") };
    return { ok: false, why: "\"" + wanted + "\" নামে কোনো subject নেই। আছে: " + real.map(function (o) { return str(o.text); }).join(", ") };
  }

  /* ───────────────────────── questions, ranges, marks ───────────────────────── */

  /* Ranges ("1-25,26-50") or counts ("25,25") for n subjects → [{ from, to, count }]. UMS chains the
     rows: row 1 starts at question 1 and every later row starts right after the one before. */
  function subjectRanges(spec, n, label) {
    const items = splitList(spec);
    if (items.length !== n) throw new Error(label + ": " + n + "টা subject-এর জন্য " + items.length + "টা range (\"" + str(spec) + "\")");
    let next = 1;
    return items.map(function (it) {
      const m = it.match(/^(\d+)\s*-\s*(\d+)$/);
      if (m && Number(m[1]) !== next) throw new Error(label + ": \"" + it + "\" শুরু হতে হবে " + next + " থেকে — UMS subject গুলো 1 থেকে পরপর গোনে");
      const count = m ? Number(m[2]) - Number(m[1]) + 1 : (/^\d+$/.test(it) ? Number(it) : NaN);
      if (!isPosInt(count)) throw new Error(label + ": \"" + it + "\" 1-25-এর মতো range বা 25-এর মতো সংখ্যা না");
      const r = { from: next, to: next + count - 1, count: count };
      next = r.to + 1;
      return r;
    });
  }

  /* A total split across n subjects as evenly as possible; earlier subjects take the remainder. */
  function evenRanges(total, n, label) {
    const t = Number(total);
    if (!isPosInt(t)) throw new Error(label + " একটা ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
    if (t < n) throw new Error(label + "=" + t + ", " + n + "টা subject-এর জন্য কম");
    const counts = [];
    for (let i = 0; i < n; i++) counts.push(Math.floor(t / n) + (i < t % n ? 1 : 0));
    return subjectRanges(counts.join(","), n, label);
  }

  /* Marks per question when `full` marks are shared by `count` questions — only if it comes out
     exact to two decimals, so count × mark is the full mark again. EXAM V5 rounded: 50 / 3 gave
     17 × 3 = 51, and 20 / 3 gave 6.67 × 3 = 20.01. Here that is a refusal that names the fix. */
  function perQuestionMark(full, count, label) {
    const f = Number(full), c = Number(count);
    if (!(f > 0)) throw new Error(label + ": full marks শূন্যের বেশি হতে হবে");
    if (!isPosInt(c)) throw new Error(label + ": প্রশ্নের সংখ্যা ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
    const cents = Math.round(f * 100);
    if (Math.abs(cents - f * 100) > 1e-6) throw new Error(label + ": full marks-এ দুই ঘরের বেশি দশমিক চলে না (" + f + ")");
    if (cents % c !== 0) {
      throw new Error(label + ": " + f + " নম্বর " + c + "টা প্রশ্নে সমান ভাগ হয় না (প্রতিটা " + (f / c).toFixed(4) + ") — full marks বা প্রশ্নের সংখ্যা বদলাও");
    }
    return cents / c / 100;
  }

  /* Compulsory subjects for one section: names or short names, or "all". */
  function compulsoryTest(spec) {
    if (/^\s*all\s*$/i.test(str(spec))) return function () { return true; };
    const keys = {};
    splitList(spec).forEach(function (x) { keys[x.toLowerCase()] = 1; });
    return function (name) { return !!(keys[str(name).toLowerCase()] || keys[shortNameOf(name).toLowerCase()]); };
  }
  /* Every compulsory name must be one of the listed subjects — a typo would otherwise tick nothing. */
  function checkCompulsory(spec, names, label) {
    if (/^\s*all\s*$/i.test(str(spec))) return;
    const known = {};
    names.forEach(function (n) { known[n.toLowerCase()] = 1; known[shortNameOf(n).toLowerCase()] = 1; });
    splitList(spec).forEach(function (x) {
      if (!known[x.toLowerCase()]) throw new Error(label + ": \"" + x + "\" তালিকার কোনো subject না");
    });
  }

  /* Max. Subject Count sits between the compulsory count and the subject count; 0 = all of them. */
  function maxSubjectsFor(plan, maxSpec, label) {
    const compulsory = plan.filter(function (s) { return s.compulsory; }).length;
    const m = Number(maxSpec) || 0;
    if (m !== 0 && !isPosInt(m)) throw new Error(label + " পূর্ণ সংখ্যা হতে হবে");
    const max = m > 0 ? m : plan.length;
    if (max > plan.length || max < compulsory) throw new Error(label + "=" + max + ", হতে হবে " + compulsory + " (compulsory) থেকে " + plan.length + " (subject)-এর মধ্যে");
    return max;
  }

  function assertUnique(plan, label) {
    const seen = {};
    plan.forEach(function (s) {
      const k = s.code.toLowerCase();
      if (seen[k]) throw new Error(label + "-এ " + s.name + " দুবার আছে");
      seen[k] = 1;
    });
  }

  /* UMS duration boxes take hours + minutes (minutes up to 59) and refuse 0h 0m. */
  function splitDuration(mins) {
    const t = Number(mins);
    if (!isPosInt(t)) throw new Error("সময় (মিনিট) ধনাত্মক পূর্ণ সংখ্যা হতে হবে: " + mins);
    return { h: Math.floor(t / 60), m: t % 60 };
  }

  /* ───────────────────────── time (Asia/Dhaka) ───────────────────────── */

  /* Bangladesh is UTC+6 all year (no daylight saving), so Dhaka wall time is plain arithmetic on
     the epoch — whatever timezone the computer running this is set to. */
  const DHAKA_MS = 6 * 3600 * 1000;
  function dhaka(ms) {
    const d = new Date(Number(ms) + DHAKA_MS);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
  }
  const pad = function (n) { return (n < 10 ? "0" : "") + n; };

  /* The routine form's format: "01/12/2026 03:05 PM". */
  function fmtRoutine(ms) {
    const t = dhaka(ms);
    const ap = t.h >= 12 ? "PM" : "AM", h12 = t.h % 12 || 12;
    return pad(t.d) + "/" + pad(t.mo) + "/" + t.y + " " + pad(h12) + ":" + pad(t.mi) + " " + ap;
  }

  /* The examiner-permission picker's format: "2026-12-01 15:05", Dhaka time. */
  function fmtStamp(ms) {
    const t = dhaka(ms);
    return t.y + "-" + pad(t.mo) + "-" + pad(t.d) + " " + pad(t.h) + ":" + pad(t.mi);
  }

  /* ───────────────────────── the exam ───────────────────────── */

  const TYPES = { live: 1, practice: 1, inbranch: 1 };
  const MODES = { mcq: 1, mcq_written: 1, written_only: 1, saq_only: 1, mcq_saq: 1 };
  const VERSIONS = { both: 1, bangla: 1, english: 1 };
  /* Which modes each exam type may have — the team's rule (02 Dec 2026), not the Create Exam page's:
     ums-4 lets every platform tick every exam type, so nothing there stops a Live SAQ.
       Live      MCQ, MCQ + Online Written, Online Written only
       Practice  MCQ only
       In-Branch SAQ, MCQ + SAQ */
  const MODES_BY_TYPE = { live: ["mcq", "mcq_written", "written_only"], practice: ["mcq"], inbranch: ["saq_only", "mcq_saq"] };
  function modesFor(type) { return (MODES_BY_TYPE[str(type).toLowerCase()] || []).slice(); }

  function flagsOf(mode, type) {
    return {
      isPractice: type === "practice",
      isInBranch: type === "inbranch",
      isMcq: mode === "mcq" || mode === "mcq_written" || mode === "mcq_saq",
      isWritten: mode === "mcq_written" || mode === "written_only",
      isWrittenOnly: mode === "written_only",
      isSaq: mode === "saq_only" || mode === "mcq_saq",
      isSaqOnly: mode === "saq_only"
    };
  }

  /* How long a student needs, start to finish, so the routine is never shorter than the exam. An
     Online Written section adds the upload window after its own clock. MCQ and Online Written are
     separate clocks, so both are counted. SAQ runs on the MCQ duration. */
  function minutesNeeded(p) {
    let need = 0;
    if (p.flags.isMcq || p.flags.isSaq) need += p.durationMinutes;
    if (p.flags.isWritten) need += p.ow.durationMinutes + p.ow.uploadMinutes;
    return need;
  }

  /* The name every exam of this run starts with: Dhaka date and time to the SECOND, then what it
     is. EXAM V5 stopped at the minute, so two runs in one minute shared a name. */
  function examPrefix(ms, p) {
    const t = dhaka(ms), f = p.flags;
    const kind = f.isSaqOnly ? "SAQ" : f.isSaq ? "MCQ SAQ" : f.isWrittenOnly ? "OW" : f.isWritten ? "MCQ Written" : "MCQ";
    const multi = (p.mcq && p.mcq.multi) || (p.ow && p.ow.multi) ? " Multi" : "";
    const upload = f.isWritten ? (p.ow.uploadType === "20" ? " Split" : " QWise") : "";
    return "" + t.y + pad(t.mo) + pad(t.d) + " " + pad(t.h) + pad(t.mi) + pad(t.s) + " " +
      (f.isInBranch ? "In-Branch " : f.isPractice ? "Practice " : "Live ") + kind + multi + upload + " -";
  }

  /* After Create, which row of the exam list is ours. Only rows whose name starts with this run's
     prefix count; one is the answer, none or more than one is a refusal. EXAM V5 took row 0 of the
     search, which can be an older exam left by a failed run. rows: [{ examId, examCode, examName }]. */
  function pickCreatedExam(rows, prefix) {
    const clean = function (s) { return String(s == null ? "" : s).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim(); };
    const pre = clean(prefix);
    const hits = (rows || []).filter(function (r) { return r && clean(r.examName).indexOf(pre) === 0 && /^\d+$/.test(str(r.examId)); });
    if (hits.length === 1) return { ok: true, exam: { examId: str(hits[0].examId), examCode: str(hits[0].examCode), examName: clean(hits[0].examName) } };
    if (!hits.length) return { ok: false, why: "\"" + pre + "\" নামে তৈরি হওয়া exam তালিকায় পাওয়া যায়নি" };
    return { ok: false, why: "\"" + pre + "\" নামে " + hits.length + "টা exam — কোনটা এই run-এর বোঝা যাচ্ছে না: " + hits.map(function (h) { return str(h.examId); }).join(", ") };
  }

  /* A UMS JSON answer's success flag. Most endpoints say IsSuccess; EXAM V5 read the routine
     publish answer as Issuccess. Both spellings are read, and anything that is not literally true
     is not a success. */
  function isSuccess(json) {
    if (!json || typeof json !== "object") return false;
    if (Object.prototype.hasOwnProperty.call(json, "IsSuccess")) return json.IsSuccess === true;
    if (Object.prototype.hasOwnProperty.call(json, "Issuccess")) return json.Issuccess === true;
    if (Object.prototype.hasOwnProperty.call(json, "isSuccess")) return json.isSuccess === true;
    return false;
  }

  /* One section's subject plan (MCQ or Online Written, multiple subject type). */
  function sectionPlan(names, seqSpec, total, compSpec, maxSpec, label) {
    if (!names.length) throw new Error(label + ": subject-এর তালিকা দাও — যেমন Physics, Chemistry");
    const ranges = str(seqSpec) ? subjectRanges(seqSpec, names.length, label + " sequence") : evenRanges(total, names.length, label + " total questions");
    checkCompulsory(compSpec, names, label + " compulsory");
    const isComp = compulsoryTest(compSpec);
    const plan = names.map(function (name, i) {
      return { name: name, code: shortNameOf(name), from: ranges[i].from, to: ranges[i].to, count: ranges[i].count, compulsory: isComp(name) };
    });
    assertUnique(plan, label);
    return { plan: plan, total: ranges[ranges.length - 1].to, maxSubjects: maxSubjectsFor(plan, maxSpec, label + " max subject count") };
  }

  /* Every form value checked and settled before anything is opened. Returns
     { ok: true, p, warnings } with p the normalized exam, or { ok: false, errors }.
     Field names follow EXAM V5's parameters, minus username/password: the menu runs on the user's
     own UMS session and never sees a password. */
  function validate(raw) {
    const r = raw || {}, errors = [], warnings = [];
    const tryDo = function (fn) { try { return fn(); } catch (e) { errors.push(e.message); return null; } };

    const servers = parseServers(r.servers);
    if (!servers.ok) errors.push(servers.why);

    const type = str(r.examType).toLowerCase();
    if (!TYPES[type]) errors.push("Exam type হবে live, practice বা inbranch");
    const mode = str(r.examMode).toLowerCase();
    if (!MODES[mode]) errors.push("Exam mode হবে mcq, mcq_written, written_only, saq_only বা mcq_saq");
    else if (TYPES[type] && modesFor(type).indexOf(mode) < 0) {
      errors.push({ live: "Live exam-এ শুধু MCQ, MCQ + Online Written বা শুধু Online Written — SAQ হয় In-Branch-এ",
        practice: "Practice exam-এ শুধু MCQ", inbranch: "In-Branch exam-এ শুধু SAQ বা MCQ + SAQ" }[type]);
    }
    const version = str(r.examVersion).toLowerCase() || "both";
    if (!VERSIONS[version]) errors.push("Version হবে both, bangla বা english");
    if (errors.length) return { ok: false, errors: errors };

    const flags = flagsOf(mode, type);
    const p = { servers: servers.list, type: type, mode: mode, version: version, flags: flags };

    p.cascade = {
      org: str(r.cascadeOrg) || "UDVASH", session: str(r.cascadeSession) || "2025",
      program: str(r.cascadeProgram) || "Engineering Admission Program", course: str(r.cascadeCourse) || "Engineering Full Course 2025 [Offline]"
    };

    const dur = toNum(r.durationMinutes);
    if ((flags.isMcq || flags.isSaq) && !isPosInt(dur)) errors.push("MCQ/SAQ-এর সময় (মিনিট) ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
    p.durationMinutes = isPosInt(dur) ? dur : 0;

    /* MCQ */
    if (flags.isMcq) {
      const mpq = str(r.marksPerQuestion) === "" ? 1 : toNum(r.marksPerQuestion);
      if (!(mpq > 0)) errors.push("প্রতি প্রশ্নের নম্বর শূন্যের বেশি হতে হবে");
      const neg = str(r.negativeMarkPct) === "" ? 25 : toNum(r.negativeMarkPct);
      if (!(neg >= 0 && neg <= 100)) errors.push("Negative mark 0 থেকে 100%-এর মধ্যে হতে হবে");
      const multi = /^multi/i.test(str(r.mcqSubjectType));
      const mcq = { multi: multi, marksPerQuestion: mpq, negativeMarkPct: neg, negativeField: blankIfZero(neg) };
      if (multi) {
        const sec = tryDo(function () { return sectionPlan(splitList(r.mcqSubjects), r.mcqSequenceList, r.totalQuestions, r.mcqCompulsorySubjects, r.mcqMaxSubjectCount, "MCQ"); });
        if (sec) {
          mcq.plan = sec.plan; mcq.totalQuestions = sec.total; mcq.maxSubjects = sec.maxSubjects;
          if (str(r.totalQuestions) && toNum(r.totalQuestions) !== sec.total && str(r.mcqSequenceList)) warnings.push("MCQ total questions " + r.totalQuestions + " বাদ — sequence থেকে " + sec.total);
        }
      } else {
        const tq = toNum(r.totalQuestions);
        if (!isPosInt(tq)) errors.push("MCQ-এর প্রশ্নের সংখ্যা ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
        if (!str(r.mcqSubject)) errors.push("MCQ-এর subject দাও (single subject)");
        mcq.subject = str(r.mcqSubject); mcq.code = shortNameOf(r.mcqSubject); mcq.totalQuestions = isPosInt(tq) ? tq : 0;
        mcq.sequence = str(r.sequenceList) || (isPosInt(tq) ? "1-" + tq : "");
      }
      /* Full marks: blank or 0 = questions × marks per question (UMS refuses 0, and EXAM V5 typed
         "undefined" when it was missing). A different number is kept, with a warning. */
      if (mcq.totalQuestions && mpq > 0) {
        const derived = Math.round(mcq.totalQuestions * mpq * 100) / 100;
        const given = toNum(r.mcqFullMarks);
        mcq.fullMarks = given > 0 ? given : derived;
        if (given > 0 && given !== derived) warnings.push("MCQ full marks " + given + ", কিন্তু " + mcq.totalQuestions + " × " + mpq + " = " + derived);
      }
      p.mcq = mcq;
    }

    /* Online Written */
    if (flags.isWritten) {
      const owDur = str(r.onlineWrittenDurationMinutes) === "" ? 30 : toNum(r.onlineWrittenDurationMinutes);
      const up = str(r.onlineWrittenUploadMinutes) === "" ? 10 : toNum(r.onlineWrittenUploadMinutes);
      if (!isPosInt(owDur)) errors.push("Online Written-এর সময় (মিনিট) ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
      if (!(Number.isInteger(up) && up >= 0)) errors.push("Upload-এর সময় (মিনিট) 0 বা তার বেশি পূর্ণ সংখ্যা হতে হবে");
      const ut = str(r.onlineWrittenScriptUploadType).toLowerCase();
      const ow = {
        durationMinutes: isPosInt(owDur) ? owDur : 0, uploadMinutes: Number.isInteger(up) && up >= 0 ? up : 0,
        uploadType: /full|split|^20$/.test(ut) ? "20" : "10",
        multi: /^multi/i.test(str(r.onlineWrittenSubjectType))
      };
      const full = str(r.onlineWrittenFullMarks) === "" ? 50 : toNum(r.onlineWrittenFullMarks);
      if (ow.multi) {
        const own = splitList(r.onlineWrittenSubjects);
        const names = own.length ? own : (p.mcq && p.mcq.plan ? p.mcq.plan.map(function (s) { return s.name; }) : splitList(r.mcqSubjects));
        const totalQ = str(r.onlineWrittenTotalQuestions) === "" ? 5 : r.onlineWrittenTotalQuestions;
        const sec = tryDo(function () { return sectionPlan(names, r.onlineWrittenSequenceList, totalQ, r.onlineWrittenCompulsorySubjects, r.onlineWrittenMaxSubjectCount, "Online Written"); });
        if (sec) {
          const marksIn = splitList(r.onlineWrittenMarksList).map(Number);
          if (marksIn.length && (marksIn.length !== sec.plan.length || marksIn.some(function (m) { return !(m > 0); }))) {
            errors.push("Online Written marks list-এ " + sec.plan.length + "টা ধনাত্মক সংখ্যা লাগবে");
          } else {
            /* Without a list each question is worth full / total — exact, or refused. */
            const each = marksIn.length ? null : tryDo(function () { return perQuestionMark(full, sec.total, "Online Written"); });
            sec.plan.forEach(function (s, i) {
              s.marks = marksIn.length ? marksIn[i] : (each == null ? 0 : Math.round(each * s.count * 100) / 100);
              s.perQuestion = tryDo(function () { return perQuestionMark(s.marks, s.count, "Online Written " + s.name); });
            });
            ow.plan = sec.plan; ow.totalQuestions = sec.total; ow.maxSubjects = sec.maxSubjects;
            ow.fullMarks = Math.round(sec.plan.reduce(function (a, s) { return a + s.marks * 100; }, 0)) / 100;
            if (marksIn.length && str(r.onlineWrittenFullMarks) && ow.fullMarks !== full) warnings.push("Online Written full marks = " + ow.fullMarks + " (marks list-এর যোগফল), " + full + " বাদ");
          }
        }
      } else {
        const tq = str(r.onlineWrittenTotalQuestions) === "" ? 5 : toNum(r.onlineWrittenTotalQuestions);
        if (!isPosInt(tq)) errors.push("Online Written-এর প্রশ্নের সংখ্যা ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
        const subj = str(r.onlineWrittenSubject) || (p.mcq && p.mcq.subject) || "";
        if (!subj) errors.push("Online Written-এর subject দাও");
        ow.subject = subj; ow.code = shortNameOf(subj); ow.totalQuestions = isPosInt(tq) ? tq : 0; ow.fullMarks = full;
        if (isPosInt(tq)) ow.perQuestion = tryDo(function () { return perQuestionMark(full, tq, "Online Written"); });
      }
      p.ow = ow;
    }

    /* SAQ (Templated Written) — runs on the MCQ duration */
    if (flags.isSaq) {
      const tq = str(r.saqTotalQuestions) === "" ? 4 : toNum(r.saqTotalQuestions);
      const full = str(r.saqFullMarks) === "" ? 20 : toNum(r.saqFullMarks);
      if (!isPosInt(tq)) errors.push("SAQ-এর প্রশ্নের সংখ্যা ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
      const subj = str(r.saqSubject) || (p.mcq && p.mcq.subject) || "";
      if (!subj) errors.push("SAQ-এর subject দাও");
      p.saq = { subject: subj, code: shortNameOf(subj), totalQuestions: isPosInt(tq) ? tq : 0, fullMarks: full };
      if (isPosInt(tq)) p.saq.perQuestion = tryDo(function () { return perQuestionMark(full, tq, "SAQ"); });
    }

    /* Routine: opens `startOffsetMinutes` from now, stays open long enough for the whole exam. */
    const off = str(r.startOffsetMinutes) === "" ? 10 : toNum(r.startOffsetMinutes);
    const rd = str(r.routineDurationMinutes) === "" ? 30 : toNum(r.routineDurationMinutes);
    if (!(Number.isInteger(off) && off >= 1)) errors.push("Routine শুরুর আগের সময় (মিনিট) অন্তত 1 হতে হবে");
    if (!isPosInt(rd)) errors.push("Routine-এর সময় (মিনিট) ধনাত্মক পূর্ণ সংখ্যা হতে হবে");
    p.routine = { startOffsetMinutes: off, durationMinutes: rd };

    if (!errors.length) {
      const need = minutesNeeded(p);
      if (rd < need) errors.push("Routine " + rd + " মিনিট, কিন্তু exam শেষ করতে লাগে " + need + " মিনিট — routine-এর সময় বাড়াও");
    }
    if (errors.length) return { ok: false, errors: errors };
    return { ok: true, p: p, warnings: warnings };
  }

  /* The routine's opening and closing time, in Dhaka time, for an exam settled by validate(). */
  function routineWindow(nowMs, p) {
    const start = Number(nowMs) + p.routine.startOffsetMinutes * 60000;
    const end = start + p.routine.durationMinutes * 60000;
    return { startMs: start, endMs: end, start: fmtRoutine(start), end: fmtRoutine(end) };
  }

  /* The form: every input of the Exam Create page (app.html, ids ex…) and the parameter it fills.
     `sec` says which part of the form it sits in, so the page can hide what the mode does not use:
     all = always, mcq / ow / saq = that section, mcqS / mcqM / owS / owM = single or multiple
     subject type inside it. validate() reads the same names. */
  const FIELDS = [
    { id: "exServers", key: "servers", sec: "all", def: "https://ums-4.osl.team" },
    { id: "exType", key: "examType", sec: "all", def: "live" },
    { id: "exMode", key: "examMode", sec: "all", def: "mcq" },
    { id: "exVersion", key: "examVersion", sec: "all", def: "both" },
    { id: "exOrg", key: "cascadeOrg", sec: "all", def: "UDVASH" },
    { id: "exSession", key: "cascadeSession", sec: "all", def: "2025" },
    { id: "exProgram", key: "cascadeProgram", sec: "all", def: "Engineering Admission Program" },
    { id: "exCourse", key: "cascadeCourse", sec: "all", def: "Engineering Full Course 2025 [Offline]" },
    { id: "exDuration", key: "durationMinutes", sec: "mcqsaq", def: "10" },
    { id: "exMcqType", key: "mcqSubjectType", sec: "mcq", def: "single" },
    { id: "exMcqSubject", key: "mcqSubject", sec: "mcqS" },
    { id: "exTotalQ", key: "totalQuestions", sec: "mcq", def: "10" },
    { id: "exSeq", key: "sequenceList", sec: "mcqS" },
    { id: "exMcqSubjects", key: "mcqSubjects", sec: "mcqM" },
    { id: "exMcqSeqList", key: "mcqSequenceList", sec: "mcqM" },
    { id: "exMcqComp", key: "mcqCompulsorySubjects", sec: "mcqM" },
    { id: "exMcqMax", key: "mcqMaxSubjectCount", sec: "mcqM", def: "0" },
    { id: "exMpq", key: "marksPerQuestion", sec: "mcq", def: "1" },
    { id: "exNeg", key: "negativeMarkPct", sec: "mcq", def: "25" },
    { id: "exFull", key: "mcqFullMarks", sec: "mcq", def: "0" },
    { id: "exOwType", key: "onlineWrittenSubjectType", sec: "ow", def: "single" },
    { id: "exOwSubject", key: "onlineWrittenSubject", sec: "owS" },
    { id: "exOwSubjects", key: "onlineWrittenSubjects", sec: "owM" },
    { id: "exOwSeqList", key: "onlineWrittenSequenceList", sec: "owM" },
    { id: "exOwMarksList", key: "onlineWrittenMarksList", sec: "owM" },
    { id: "exOwComp", key: "onlineWrittenCompulsorySubjects", sec: "owM" },
    { id: "exOwMax", key: "onlineWrittenMaxSubjectCount", sec: "owM", def: "0" },
    { id: "exOwTotalQ", key: "onlineWrittenTotalQuestions", sec: "ow", def: "5" },
    { id: "exOwFull", key: "onlineWrittenFullMarks", sec: "ow", def: "50" },
    { id: "exOwDuration", key: "onlineWrittenDurationMinutes", sec: "ow", def: "30" },
    { id: "exOwUploadType", key: "onlineWrittenScriptUploadType", sec: "ow", def: "10" },
    { id: "exOwUpload", key: "onlineWrittenUploadMinutes", sec: "ow", def: "10" },
    { id: "exSaqSubject", key: "saqSubject", sec: "saq" },
    { id: "exSaqTotalQ", key: "saqTotalQuestions", sec: "saq", def: "4" },
    { id: "exSaqFull", key: "saqFullMarks", sec: "saq", def: "20" },
    { id: "exStartOffset", key: "startOffsetMinutes", sec: "all", def: "10" },
    { id: "exRoutine", key: "routineDurationMinutes", sec: "all", def: "30" }
  ];

  /* Is a part of the form in use for these choices? (mode, MCQ subject type, OW subject type) */
  function sectionOn(sec, mode, mcqType, owType) {
    const f = flagsOf(str(mode).toLowerCase(), "live");
    const mcqMulti = /^multi/i.test(str(mcqType)), owMulti = /^multi/i.test(str(owType));
    switch (sec) {
      case "all": return true;
      case "mcq": return f.isMcq;
      case "mcqS": return f.isMcq && !mcqMulti;
      case "mcqM": return f.isMcq && mcqMulti;
      case "mcqsaq": return f.isMcq || f.isSaq;
      case "ow": return f.isWritten;
      case "owS": return f.isWritten && !owMulti;
      case "owM": return f.isWritten && owMulti;
      case "saq": return f.isSaq;
      default: return false;
    }
  }

  /* The form's values → validate()'s input. A hidden field is left out, so a value typed for
     another mode can never leak into this one. values: { id: text }. */
  function rawFromForm(values) {
    const v = values || {};
    const get = function (id) { return v[id] == null ? "" : String(v[id]); };
    const mode = get("exMode"), mt = get("exMcqType"), ot = get("exOwType");
    const raw = {};
    FIELDS.forEach(function (f) { if (sectionOn(f.sec, mode, mt, ot)) raw[f.key] = get(f.id).trim(); });
    return raw;
  }

  root.UMSEXAM = {
    FIELDS: FIELDS, sectionOn: sectionOn, rawFromForm: rawFromForm, modesFor: modesFor,
    splitList: splitList, blankIfZero: blankIfZero,
    canWrite: canWrite, parseServers: parseServers, isLogin: isLogin,
    shortNameOf: shortNameOf, matchSubject: matchSubject,
    subjectRanges: subjectRanges, evenRanges: evenRanges, perQuestionMark: perQuestionMark,
    compulsoryTest: compulsoryTest, maxSubjectsFor: maxSubjectsFor, splitDuration: splitDuration,
    dhaka: dhaka, fmtRoutine: fmtRoutine, fmtStamp: fmtStamp, minutesNeeded: minutesNeeded,
    examPrefix: examPrefix, pickCreatedExam: pickCreatedExam, isSuccess: isSuccess,
    validate: validate, routineWindow: routineWindow
  };
})(self);
