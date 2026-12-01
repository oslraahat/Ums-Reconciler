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
  function stripEnglishXml(xml) {
    const ts = tables(xml);
    let out = "", at = 0;
    ts.forEach(function (t) {
      out += xml.slice(at, t.start);
      let tbl = xml.slice(t.start, t.end);
      const rows = rowsOf(tbl);
      for (let r = 1; r <= 6 && r < rows.length - 1; r++) {
        const cells = cellsOf(rows[r]);
        if (cells.length < 2) continue;
        const newRow = rows[r].replace(cells[1], emptyCell(cells[1]));
        tbl = tbl.replace(rows[r], newRow);
      }
      out += tbl; at = t.end;
    });
    return out + xml.slice(at);
  }
  async function stripEnglish(bytes) {
    const parts = await readZip(bytes);
    const doc = parts.find(function (x) { return x.name === DOC; });
    if (!doc) throw new Error("Word file-এ " + DOC + " নেই");
    doc.data = new TextEncoder().encode(stripEnglishXml(new TextDecoder().decode(doc.data)));
    return writeZip(parts);
  }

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
    checkMcq: checkMcq, stripEnglishXml: stripEnglishXml, stripEnglish: stripEnglish, mcqRequest: mcqRequest, toBase64: toBase64
  };
})(self);
