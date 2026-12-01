/* Exam Create — question files (.docx), read and checked in memory, no library.
 *
 * A .docx is a zip. This reads and writes one with the platform's own deflate (DecompressionStream /
 * CompressionStream "deflate-raw", in Chrome and in node 22), so nothing is vendored.
 *
 * The question generator (question.tryasp.net) writes one Word table per question:
 *   row 1  number | subject short name        (e.g. "1 | Phy")
 *   row 2  question, Bangla | English
 *   rows 3–6  the four options, Bangla | English
 *   row 7  explanation, Bangla | English
 *   row 8  answer letter | 1/0
 * checkMcq() reads those tables back and holds the file to the exam: as many questions as the
 * exam has, numbered 1..N in order, each tagged with the subject its range belongs to. EXAM V5
 * uploaded whatever file was on disk; here a file that does not match the exam is refused before
 * UMS sees it.
 *
 * stripEnglish() is for a Bangla-only exam: the English column of the question, option and
 * explanation rows is emptied; rows 1 and 8 are left as they are. EXAM V5 did this with a Python
 * script that is not available, so this rule was read off the generator's file (01 Dec 2026) and
 * still has to be confirmed by UMS's own import review on a live run. */
(function (root) {
  "use strict";

  /* ───────── zip ───────── */
  const CRC = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

  async function pipe(bytes, stream) {
    const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
  }
  const inflate = function (b) { return pipe(b, new DecompressionStream("deflate-raw")); };
  const deflate = function (b) { return pipe(b, new CompressionStream("deflate-raw")); };

  /* bytes → [{ name, data (Uint8Array, uncompressed) }] in the archive's order. */
  async function readZip(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 22 || v.getUint32(0, true) !== 0x04034b50) throw new Error("Word (.docx) file না — zip-এর চিহ্ন নেই");
    let e = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) { if (v.getUint32(i, true) === 0x06054b50) { e = i; break; } }
    if (e < 0) throw new Error("zip-এর শেষ অংশ পাওয়া যায়নি — file ভাঙা");
    const count = v.getUint16(e + 10, true);
    let p = v.getUint32(e + 16, true);
    const out = [];
    for (let k = 0; k < count; k++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error("zip-এর তালিকা ভাঙা");
      const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true), usize = v.getUint32(p + 24, true);
      const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
      const local = v.getUint32(p + 42, true);
      const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen));
      const lstart = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const raw = b.subarray(lstart, lstart + csize);
      let data;
      if (method === 0) data = raw.slice();
      else if (method === 8) data = await inflate(raw);
      else throw new Error("zip-এর অচেনা compression (" + method + "): " + name);
      if (data.length !== usize) throw new Error("zip-এর অংশের মাপ মেলে না: " + name);
      out.push({ name: name, data: data });
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }

  /* [{ name, data }] → bytes (deflated, UTF-8 names). */
  async function writeZip(entries) {
    const enc = new TextEncoder(), locals = [], centrals = [];
    let offset = 0;
    for (const en of entries) {
      const name = enc.encode(en.name), data = en.data, crc = crc32(data), comp = await deflate(data);
      const lh = new Uint8Array(30 + name.length), lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 8, true);
      lv.setUint32(14, crc, true); lv.setUint32(18, comp.length, true); lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true); lh.set(name, 30);
      const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 8, true);
      cv.setUint32(16, crc, true); cv.setUint32(20, comp.length, true); cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true); ch.set(name, 46);
      locals.push(lh, comp); centrals.push(ch);
      offset += lh.length + comp.length;
    }
    const csize = centrals.reduce(function (a, c) { return a + c.length; }, 0);
    const end = new Uint8Array(22), ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
    ev.setUint32(12, csize, true); ev.setUint32(16, offset, true);
    const parts = locals.concat(centrals, [end]);
    const all = new Uint8Array(parts.reduce(function (a, c) { return a + c.length; }, 0));
    let at = 0; parts.forEach(function (x) { all.set(x, at); at += x.length; });
    return all;
  }

  /* ───────── the question tables ───────── */
  const DOC = "word/document.xml";
  function cellText(tc) {
    return (tc.match(/<w:t(?:\s[^>]*)?>[^<]*<\/w:t>/g) || []).map(function (s) { return s.replace(/<[^>]+>/g, ""); }).join("")
      .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  }
  /* Top-level tables only — a table nested inside a cell belongs to its question. */
  function tables(xml) {
    const out = []; let depth = 0, start = -1;
    const re = /<w:tbl>|<\/w:tbl>/g; let m;
    while ((m = re.exec(xml))) {
      if (m[0] === "<w:tbl>") { if (depth++ === 0) start = m.index; }
      else if (--depth === 0) out.push({ start: start, end: m.index + m[0].length });
    }
    return out;
  }
  function rowsOf(tbl) { return tbl.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) || []; }
  function cellsOf(tr) { return tr.match(/<w:tc>[\s\S]*?<\/w:tc>/g) || []; }
  /* Rewrite the n-th match BY POSITION. String.replace(text, …) hits the first equal text, and two
     cells often are equal — a serial "3" beside a mark "3", an option "6, 6" in both columns — so
     the wrong cell changed (caught by tests/exam-core.js, 14.103.0). */
  function mapEach(src, re, fn) {
    let out = "", at = 0, i = 0, m;
    const r = new RegExp(re.source, "g");
    while ((m = r.exec(src))) { out += src.slice(at, m.index) + fn(m[0], i++); at = m.index + m[0].length; }
    return out + src.slice(at);
  }
  const ROW_RE = /<w:tr[ >][\s\S]*?<\/w:tr>/, CELL_RE = /<w:tc>[\s\S]*?<\/w:tc>/;
  function mapRows(tbl, fn) { return mapEach(tbl, ROW_RE, fn); }
  function mapCells(tr, fn) { return mapEach(tr, CELL_RE, fn); }

  /* The questions in a document.xml: [{ number, code, rows }]. */
  function questions(xml) {
    return tables(xml).map(function (t) {
      const rows = rowsOf(xml.slice(t.start, t.end));
      const head = rows.length ? cellsOf(rows[0]) : [];
      return { number: head[0] ? cellText(head[0]) : "", code: head[1] ? cellText(head[1]) : "", rows: rows.length };
    });
  }

  /* Hold a generated MCQ file to the exam (validate().p). → { ok, count, why?, codes } */
  async function checkMcq(bytes, p) {
    let parts;
    try { parts = await readZip(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const doc = parts.find(function (x) { return x.name === DOC; });
    if (!doc) return { ok: false, why: "Word file-এ " + DOC + " নেই" };
    const qs = questions(new TextDecoder().decode(doc.data));
    const m = p.mcq, want = m.totalQuestions;
    if (qs.length !== want) return { ok: false, count: qs.length, why: "File-এ " + qs.length + "টা প্রশ্ন, exam-এ " + want + "টা" };
    const codeAt = function (n) {
      if (!m.multi) return m.code;
      const s = m.plan.find(function (x) { return n >= x.from && n <= x.to; });
      return s ? s.code : "";
    };
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i], n = i + 1;
      if (q.rows < 8) return { ok: false, count: qs.length, why: "প্রশ্ন " + n + "-এর table-এ " + q.rows + "টা সারি, লাগে 8টা" };
      const numbered = m.multi || m.sequence === "1-" + want;   // a custom single sequence may number otherwise
      if (numbered && String(q.number) !== String(n)) return { ok: false, count: qs.length, why: "প্রশ্ন " + n + "-এর জায়গায় নম্বর \"" + q.number + "\"" };
      if (q.code.toLowerCase() !== String(codeAt(n)).toLowerCase()) return { ok: false, count: qs.length, why: "প্রশ্ন " + n + "-এর subject \"" + q.code + "\", হওয়ার কথা \"" + codeAt(n) + "\"" };
    }
    return { ok: true, count: qs.length, codes: qs.map(function (q) { return q.code; }) };
  }

  /* Empty the text runs of a cell, keep its paragraphs and properties (Word needs a <w:p> per cell). */
  function emptyCell(tc) { return tc.replace(/(<w:t(?:\s[^>]*)?>)[^<]*(<\/w:t>)/g, "$1$2"); }
  /* Set a cell's text: the first run carries it, the others are emptied. */
  function setCell(tc, text) {
    let first = true;
    const esc = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return tc.replace(/(<w:t(?:\s[^>]*)?>)[^<]*(<\/w:t>)/g, function (_, o, c) { const v = first ? esc : ""; first = false; return o + v + c; });
  }
  /* The English column of rows `from`..`to` (0-based) emptied in every question table.
     MCQ: rows 1–6 (question, options, explanation). Online Written: rows 2–3 (question, answer). */
  const STRIP = { mcq: [1, 6], ow: [2, 3], saq: [2, 3] };
  function stripEnglishXml(xml, kind) {
    const span = STRIP[kind || "mcq"];
    const ts = tables(xml);
    let out = "", at = 0;
    ts.forEach(function (t) {
      out += xml.slice(at, t.start);
      const tbl = xml.slice(t.start, t.end), n = rowsOf(tbl).length;
      out += mapRows(tbl, function (tr, r) {
        if (r < span[0] || r > span[1]) return tr;
        if ((kind || "mcq") === "mcq" && r >= n - 1) return tr;   // MCQ: never the answer row
        return mapCells(tr, function (tc, c) { return c === 1 ? emptyCell(tc) : tc; });
      });
      at = t.end;
    });
    return out + xml.slice(at);
  }
  async function rewriteDoc(bytes, fn) {
    const parts = await readZip(bytes);
    const doc = parts.find(function (x) { return x.name === DOC; });
    if (!doc) throw new Error("Word file-এ " + DOC + " নেই");
    doc.data = new TextEncoder().encode(fn(new TextDecoder().decode(doc.data)));
    return writeZip(parts);
  }
  function stripEnglish(bytes, kind) { return rewriteDoc(bytes, function (x) { return stripEnglishXml(x, kind); }); }

  /* ───────── written sections: Online Written ("ow") and SAQ ("saq") ─────────
     One table per question, 4 rows: [subject (OW: blank | code, SAQ: code | code)] · [serial |
     marks] · [question, Bangla | English] · [answer, Bangla | English]. For a multiple-subject OW
     exam the generator writes (last range end) questions for EVERY subject; fitWritten keeps the
     first `count` of each subject in plan order. Either way it rewrites every serial (from..to) and
     every question's marks to the exam's exact marks per question — EXAM V5 asked the generator
     for a rounded mark and left it. */
  const WLABEL = { ow: "Online Written", saq: "SAQ" };
  function writtenPlan(p, kind) {
    if (kind === "saq") return [{ code: p.saq.code, from: 1, to: p.saq.totalQuestions, count: p.saq.totalQuestions, perQuestion: p.saq.perQuestion }];
    const o = p.ow;
    return o.multi ? o.plan.map(function (s) { return { code: s.code, from: s.from, to: s.to, count: s.count, perQuestion: s.perQuestion }; })
      : [{ code: o.code, from: 1, to: o.totalQuestions, count: o.totalQuestions, perQuestion: o.perQuestion }];
  }
  function writtenFull(p, kind) { return kind === "saq" ? p.saq.fullMarks : p.ow.fullMarks; }
  function qCode(tbl) {
    const r = rowsOf(tbl)[0];
    return r ? (cellsOf(r).map(cellText).filter(Boolean)[0] || "") : "";
  }
  function fitWrittenXml(xml, plan, label) {
    const L = label || "Online Written";
    const ts = tables(xml);
    if (!ts.length) throw new Error(L + " file-এ কোনো প্রশ্নের table নেই");
    const head = xml.slice(0, ts[0].start), tail = xml.slice(ts[ts.length - 1].end);
    const sep = ts.length > 1 ? xml.slice(ts[0].end, ts[1].start) : "<w:p/>";
    const by = {};
    ts.forEach(function (t) {
      const tbl = xml.slice(t.start, t.end), k = qCode(tbl).toLowerCase();
      (by[k] = by[k] || []).push(tbl);
    });
    const kept = [];
    plan.forEach(function (s) {
      const pool = by[String(s.code).toLowerCase()] || [];
      if (pool.length < s.count) throw new Error(L + " file-এ " + s.code + "-এর " + pool.length + "টা প্রশ্ন, লাগে " + s.count + "টা");
      pool.slice(0, s.count).forEach(function (tbl, k) {
        const rows = rowsOf(tbl);
        if (rows.length < 4) throw new Error(L + " প্রশ্নের table-এ " + rows.length + "টা সারি, লাগে 4টা");
        if (cellsOf(rows[1]).length < 2) throw new Error(L + " প্রশ্নের দ্বিতীয় সারিতে ক্রমিক আর নম্বরের ঘর নেই");
        kept.push(mapRows(tbl, function (tr, r) {
          if (r !== 1) return tr;
          return mapCells(tr, function (tc, c) { return c === 0 ? setCell(tc, s.from + k) : c === 1 ? setCell(tc, s.perQuestion) : tc; });
        }));
      });
    });
    return head + kept.join(sep) + tail;
  }
  /* Hold a written file (already fitted) to the exam. → { ok, count, why? } */
  async function checkWritten(bytes, p, kind) {
    const L = WLABEL[kind];
    let parts;
    try { parts = await readZip(bytes); } catch (e) { return { ok: false, why: e.message }; }
    const doc = parts.find(function (x) { return x.name === DOC; });
    if (!doc) return { ok: false, why: "Word file-এ " + DOC + " নেই" };
    const xml = new TextDecoder().decode(doc.data), plan = writtenPlan(p, kind), full = writtenFull(p, kind);
    const ts = tables(xml).map(function (t) { return xml.slice(t.start, t.end); });
    const want = plan[plan.length - 1].to;
    if (ts.length !== want) return { ok: false, count: ts.length, why: L + " file-এ " + ts.length + "টা প্রশ্ন, exam-এ " + want + "টা" };
    let sum = 0;
    for (let i = 0; i < ts.length; i++) {
      const n = i + 1, s = plan.find(function (x) { return n >= x.from && n <= x.to; });
      const rows = rowsOf(ts[i]);
      if (rows.length < 4) return { ok: false, count: ts.length, why: L + " প্রশ্ন " + n + "-এর table-এ " + rows.length + "টা সারি" };
      const c2 = cellsOf(rows[1]).map(cellText);
      if (qCode(ts[i]).toLowerCase() !== String(s.code).toLowerCase()) return { ok: false, count: ts.length, why: L + " প্রশ্ন " + n + "-এর subject \"" + qCode(ts[i]) + "\", হওয়ার কথা \"" + s.code + "\"" };
      if (c2[0] !== String(n)) return { ok: false, count: ts.length, why: L + " প্রশ্ন " + n + "-এর ক্রমিক \"" + c2[0] + "\"" };
      if (Number(c2[1]) !== Number(s.perQuestion)) return { ok: false, count: ts.length, why: L + " প্রশ্ন " + n + "-এর নম্বর " + c2[1] + ", হওয়ার কথা " + s.perQuestion };
      sum += Math.round(Number(c2[1]) * 100);
    }
    if (sum !== Math.round(full * 100)) return { ok: false, count: ts.length, why: L + "-এর নম্বরের যোগফল " + sum / 100 + ", full marks " + full };
    return { ok: true, count: ts.length };
  }
  function fitWritten(bytes, p, kind) { const plan = writtenPlan(p, kind); return rewriteDoc(bytes, function (x) { return fitWrittenXml(x, plan, WLABEL[kind]); }); }
  /* What the generator is asked for. Its questionMark is a whole number at least 1; fitWritten
     writes the exact mark afterwards. SAQ gives the subject in both lists, as EXAM V5 did. */
  function writtenRequest(p, kind) {
    const plan = writtenPlan(p, kind), last = plan[plan.length - 1].to;
    const codes = plan.map(function (s) { return s.code; }).join(",");
    return { questionNumber: last, questionMark: Math.max(1, Math.round(plan[0].perQuestion)),
      subjectListBangla: kind === "saq" ? codes : "", subjectListEnglish: codes,
      sequenceList: plan.map(function (s) { return s.from + "-" + s.to; }).join(","),
      multiSet: false, setCount: 2, questionType: kind === "saq" ? "SAQ" : "OW" };
  }
  /* the Online Written names the earlier versions used */
  function owPlan(p) { return writtenPlan(p, "ow"); }
  function fitOwXml(xml, plan) { return fitWrittenXml(xml, plan, "Online Written"); }
  function fitOw(bytes, p) { return fitWritten(bytes, p, "ow"); }
  function checkOw(bytes, p) { return checkWritten(bytes, p, "ow"); }
  function owRequest(p) { return writtenRequest(p, "ow"); }

  /* A PDF for the written-question page: by its header, and not over the size cap. */
  function isPdf(bytes) { return bytes && bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2D; }

  /* What the generator is asked for, for an exam settled by validate(). */
  function mcqRequest(p) {
    const m = p.mcq;
    return m.multi
      ? { questionNumber: m.totalQuestions, subjectList: m.plan.map(function (s) { return s.code; }).join(","), sequenceList: m.plan.map(function (s) { return s.from + "-" + s.to; }).join(","), includeAnswerTags: false, multiSet: false, setCount: 2 }
      : { questionNumber: m.totalQuestions, subjectList: m.code, sequenceList: m.sequence, includeAnswerTags: false, multiSet: false, setCount: 2 };
  }

  function toBase64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); }

  root.UMSEXAMDOCX = {
    crc32: crc32, readZip: readZip, writeZip: writeZip, questions: questions, cellText: cellText,
    checkMcq: checkMcq, stripEnglishXml: stripEnglishXml, stripEnglish: stripEnglish, mcqRequest: mcqRequest, toBase64: toBase64,
    owPlan: owPlan, fitOwXml: fitOwXml, fitOw: fitOw, checkOw: checkOw, owRequest: owRequest,
    writtenPlan: writtenPlan, fitWrittenXml: fitWrittenXml, fitWritten: fitWritten, checkWritten: checkWritten, writtenRequest: writtenRequest, isPdf: isPdf
  };
})(self);
