// The text of files that are not text: Word, Excel, PowerPoint, OpenDocument, PDF, archives. The first
// ones are zip files with XML inside, which Node opens by itself. A file is not trusted: every size is
// bounded, and what cannot be read gives null.
import { execFile } from "node:child_process";
import { inflateRawSync } from "node:zlib";
import { deniedName } from "./deny.mjs";

const MOST = 2_000_000, ENTRY = 30 * 1024 * 1024, ALL = 80 * 1024 * 1024, ENTRIES = 20_000, ARCHIVE_TEXT = 100_000, LISTED = 500, REPEAT = 1000;
const cut = (t) => (t.length > MOST ? `${t.slice(0, MOST)}\n[cut here: the file is longer]` : t);
const tidy = (t) => t.split("\n").map((l) => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "").trimEnd();

export function textOf(b) {
  const decode = (as) => { try { const t = new TextDecoder(as, { fatal: true }).decode(b); return t.includes("\0") ? null : t; } catch { return null; } };
  if (b[0] === 0xff && b[1] === 0xfe) return decode("utf-16le");
  if (b[0] === 0xfe && b[1] === 0xff) return decode("utf-16be");
  const t = decode("utf-8");
  if (t !== null) return t;
  // An older text (a CSV from Excel, say): no control character, and mostly plain letters.
  let plain = 0;
  for (const c of b) { if (c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12) return null; if (c < 127) plain++; }
  return plain > b.length * 0.7 ? decode("windows-1252") : null;
}

// ---------- zip ----------
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
const crc32 = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
// [{ name, size, read() }]; null: not a zip; "unreadable": a zip whose content cannot be listed.
// `named`: the file says it is one. A zip can also start with something else (a program that opens itself).
export function unzip(b, named = false) {
  const no = named || (b.length > 3 && b.readUInt32LE(0) === 0x04034b50) ? "unreadable" : null;
  let end = b.length - 22, left = ALL; // what may still be unpacked, all files together
  if (end < 0) return no;
  for (const stop = Math.max(0, end - 65_535); end > stop && b.readUInt32LE(end) !== 0x06054b50; end--);
  if (b.readUInt32LE(end) !== 0x06054b50) return no;
  const n = b.readUInt16LE(end + 10), out = [], before = end - b.readUInt32LE(end + 12) - b.readUInt32LE(end + 16);
  if (n > ENTRIES || before < 0) return no ?? (n > ENTRIES && before >= 0 && b.readUInt32LE(before + b.readUInt32LE(end + 16)) === 0x02014b50 ? "unreadable" : null);
  try {
    for (let i = 0, p = before + b.readUInt32LE(end + 16); i < n; i++) {
      if (b.readUInt32LE(p) !== 0x02014b50) return no;
      const locked = b.readUInt16LE(p + 8) & 1, how = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), full = b.readUInt32LE(p + 24), len = b.readUInt16LE(p + 28), at = before + b.readUInt32LE(p + 42), sum = b.readUInt32LE(p + 16);
      const name = b.toString("utf8", p + 46, p + 46 + len).replace(/\\/g, "/").replace(/[\x00-\x1f\x7f]/g, "_");
      out.push({ name, size: full, read: (most = ENTRY) => {
        most = Math.min(most, ENTRY, left);
        if (locked || full > most || size > most * 2 + 1000) return null;
        try {
          const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(from, from + size);
          const data = how === 0 && raw.length <= most ? raw : how === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, most) }) : null;
          left -= data?.length ?? 0;
          return data && data.length === full && crc32(data) === sum ? data : null;
        } catch { left -= most; return null; }
      } });
      p += 46 + len + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32);
    }
  } catch { return no; }
  return out;
}

// ---------- XML ----------
const FULL = Symbol("enough text");
const SIGNS = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (s) => s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (all, hex, dec, sign) => {
  if (sign) return SIGNS[sign.toLowerCase()];
  const c = hex ? parseInt(hex, 16) : Number(dec);
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : all;
});
const attr = (tag, name) => { const m = tag.match(new RegExp(`[\\s:]${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)); return plain(m?.[1] ?? m?.[2] ?? ""); };
// on.open(name, tag), on.close(name), on.text(text). Names come without their prefix. Read once, from
// the start to the end: a damaged file costs no more than a good one.
function walk(xml, on) {
  for (let p = 0; p < xml.length;) {
    const lt = xml.indexOf("<", p), stop = lt < 0 ? xml.length : lt;
    if (stop > p) on.text?.(plain(xml.slice(p, stop)));
    if (lt < 0) return;
    if (xml.startsWith("<![CDATA[", lt)) { const e = xml.indexOf("]]>", lt); if (e < 0) return; on.text?.(xml.slice(lt + 9, e)); p = e + 3; continue; }
    if (xml.startsWith("<!--", lt)) { const e = xml.indexOf("-->", lt); if (e < 0) return; p = e + 3; continue; }
    let e = lt + 1, quote = 0;
    for (; e < xml.length; e++) { const c = xml.charCodeAt(e); if (quote) { if (c === quote) quote = 0; } else if (c === 34 || c === 39) quote = c; else if (c === 62) break; }
    if (e >= xml.length) return;
    p = e + 1;
    const c = xml.charCodeAt(lt + 1), from = c === 47 ? lt + 2 : lt + 1;
    if (c === 33 || c === 63) continue;
    const name = xml.slice(from, Math.min(e, from + 200)).match(/^[^\s/>]+/)?.[0].replace(/^.*:/, "");
    if (!name) continue;
    if (c === 47) on.close?.(name);
    else { on.open?.(name, xml.slice(lt + 1, e)); if (xml.charCodeAt(e - 1) === 47) on.close?.(name); }
  }
}
const upTo = (f) => { try { f(); return false; } catch (e) { if (e !== FULL) throw e; return true; } };
// Text documents: `only` names the elements that hold text, `skip` those to leave out. state.cut: too long.
function words(xml, { only, skip = [], para = ["p"], line = ["br", "cr"], cell = ["tc"], row = ["tr"], odf = false }, state) {
  const out = [], frames = []; // pieces; and where each open cell or row starts
  let left = 0, inside = 0, size = 0;
  const add = (s) => { if (left || !s) return; s = s.slice(0, MOST + 1 - size); out.push(s); size += s.length; if (size > MOST) throw FULL; };
  const back = (f) => { const s = out.splice(f.at).join(""); size -= s.length; return s; };
  const often = (tag, name) => Math.max(1, Number(attr(tag, name)) || 1);
  const cut = upTo(() => walk(xml, {
    open: (n, tag) => {
      if (skip.includes(n)) left++;
      else if (only.includes(n)) inside++;
      else if (n === "tab") add("\t");
      else if (line.includes(n)) add("\n");
      else if (n === "noBreakHyphen") add("-");
      else if (odf && n === "s") add(" ".repeat(Math.min(REPEAT, often(tag, "c"))));
      else if (!left && (cell.includes(n) || row.includes(n))) frames.push({ at: out.length, row: row.includes(n), empty: 0, times: often(tag, row.includes(n) ? "number-rows-repeated" : "number-columns-repeated"), deep: frames.length > 40 });
    },
    close: (n) => {
      if (skip.includes(n)) { left--; return; }
      if (only.includes(n)) inside--;
      if (left) return;
      if (para.includes(n)) add("\n");
      else if (cell.includes(n)) {
        const f = frames.pop(), r = frames.at(-1);
        if (!f || f.deep) return add("\t");
        const s = back(f).trim();
        if (!s) { if (r?.row) r.empty += f.times; return; }
        if (r?.empty) { add(r.empty > 30 ? `[${r.empty} empty cells]\t` : "\t".repeat(r.empty)); r.empty = 0; }
        for (let i = 0; i < Math.min(f.times, REPEAT); i++) add(`${s}\t`);
      } else if (row.includes(n)) {
        const f = frames.pop();
        if (!f || f.deep) return add("\n");
        const s = back(f).trimEnd();
        for (let i = 0; i < (s ? Math.min(f.times, REPEAT) : 1); i++) add(`${s}\n`);
      }
    },
    text: (t) => { if (inside) add(odf ? t.replace(/\s+/g, " ") : t); },
  }));
  if (cut && state) state.cut = true;
  return tidy(out.join(""));
}

// ---------- Excel ----------
const column = (ref) => [...(ref.match(/^[A-Z]{1,3}/)?.[0] || "")].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
// Excel writes a date as a number of days: only the style says it is one ("date"), an hour ("clock"), or a
// length of time ("time").
function dateStyles(xml) {
  const own = new Map(), dates = new Map(), known = (id) => (id === "46" ? "time" : (id >= 18 && id <= 21) || id === "45" || id === "47" ? "clock" : id >= 14 && id <= 22 ? "date" : "");
  let inside = false, i = 0;
  walk(xml, {
    open: (n, tag) => {
      if (n === "numFmt") {
        const code = attr(tag, "formatCode").replace(/"[^"]*"|\\./g, "").split(";")[0], c = code.replace(/\[[^\]]*\]|general|am\/pm|a\/p/gi, "");
        own.set(attr(tag, "numFmtId"), /\[[hms]+\]/i.test(code) ? "time" : /[yd]/i.test(c) || (/m/i.test(c) && !/[hs]/i.test(c)) ? "date" : /[hs]/i.test(c) ? "clock" : "");
      } else if (n === "cellXfs") inside = !tag.endsWith("/");
      else if (n === "xf" && inside) { const id = attr(tag, "numFmtId"), k = own.get(id) ?? known(id); if (k) dates.set(String(i), k); i++; }
    },
    close: (n) => { if (n === "cellXfs") inside = false; },
  });
  return dates;
}
function day(v, kind, from1904) {
  const x = Number(v), secs = Math.round(x * 86_400), two = (n) => String(n).padStart(2, "0");
  if (!kind || !Number.isFinite(x) || x < 0) return v;
  const clock = (s) => `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  if (kind === "time") return clock(secs);
  if (kind === "clock" || (x < 1 && !from1904)) return clock(secs % 86_400);
  if (!from1904 && Math.floor(x) === 60) return "1900-02-29"; // a day that never was, which Excel counts
  const d = new Date((secs + (from1904 ? 1462 : x < 60 ? 1 : 0) * 86_400) * 1000 + Date.UTC(1899, 11, 30));
  if (Number.isNaN(d.getTime())) return v;
  return `${d.toISOString().slice(0, 10)}${secs % 86_400 ? ` ${clock(secs % 86_400)}` : ""}`;
}
const targets = (xml, folder) => { const m = new Map(); walk(xml, { open: (n, tag) => { if (n === "Relationship") { const t = attr(tag, "Target"); m.set(attr(tag, "Id"), t.startsWith("/") ? t.slice(1) : folder + t); } } }); return m; };
const relation = (tag) => { const m = tag.match(/\s[\w.-]+:id\s*=\s*(?:"([^"]*)"|'([^']*)')/); return m?.[1] ?? m?.[2]; };

function sheets(get, state) {
  const shared = [], out = [], list = [], files = targets(get("xl/_rels/workbook.xml.rels"), "xl/");
  let on = false, skip = 0, from1904 = false, size = 0;
  walk(get("xl/sharedStrings.xml"), {
    open: (n) => { if (n === "si") shared.push(""); else if (n === "t") on = true; else if (n === "rPh") skip++; },
    close: (n) => { if (n === "t") on = false; else if (n === "rPh") skip--; },
    text: (t) => { if (on && !skip && shared.length) shared[shared.length - 1] += t; },
  });
  const flat = (t) => t.replace(/[\t\r\n]+/g, " ");
  for (let i = 0; i < shared.length; i++) shared[i] = flat(shared[i]); // once: many cells may name the same one
  const dates = dateStyles(get("xl/styles.xml"));
  walk(get("xl/workbook.xml"), { open: (n, tag) => {
    if (n === "workbookPr") from1904 = /^(1|true)$/.test(attr(tag, "date1904"));
    if (n === "sheet") list.push({ name: attr(tag, "name"), file: files.get(relation(tag)), hidden: /hidden/i.test(attr(tag, "state")) });
  } });
  const add = (s) => { s = s.slice(0, MOST + 1 - size); out.push(s); size += s.length; if (size > MOST) throw FULL; };
  const valueOf = (c) => {
    if (c.v === "") return c.f && flat(`=${c.f}`); // never calculated
    if (c.t === "s") return shared[Number(c.v)] ?? "";
    if (c.t === "b") return c.v === "1" ? "TRUE" : "FALSE";
    return !c.t || c.t === "n" ? day(c.v, dates.get(c.s), from1904) : flat(c.v);
  };
  state.cut = upTo(() => { for (const s of list) {
    if (!s.file) continue;
    add(`\n## Sheet: ${s.name}${s.hidden ? " (hidden)" : ""}\n\n`);
    let at = 0, last = 0, c = null, take = false, formula = false; // the column of this cell, and of the last one with something in it
    walk(get(s.file), {
      open: (n, tag) => { if (n === "row") at = last = 0; else if (n === "c") c = { ref: attr(tag, "r"), t: attr(tag, "t"), s: attr(tag, "s"), v: "", f: "" }; else if (n === "v" || n === "t") take = true; else if (n === "f") formula = true; else if (n === "rPh") skip++; },
      text: (t) => { if (!c || skip) return; if (take) c.v += t; else if (formula) c.f += t; },
      close: (n) => {
        if (n === "v" || n === "t") take = false;
        else if (n === "f") formula = false;
        else if (n === "rPh") skip--;
        else if (n === "row") { if (last) add("\n"); }
        else if (n === "c" && c) {
          const v = valueOf(c), gap = (at = column(c.ref) || at + 1) - last - 1;
          if (v !== "") { add((gap > 30 ? `\t${c.ref}: ` : "\t".repeat(Math.max(0, gap + (last ? 1 : 0)))) + v); last = at; }
          c = null;
        }
      },
    });
  } });
  return tidy(out.join(""));
}

// ---------- archives ----------
function archive(entries, denyPaths) {
  const files = entries.filter((e) => !e.name.endsWith("/") && !/(^|\/)(__MACOSX\/|\.DS_Store$)/.test(e.name)), kept = files.filter((e) => !deniedName(e.name, denyPaths)), texts = [];
  let room = ARCHIVE_TEXT;
  for (const e of kept) {
    if (e.size > room) continue;
    const b = e.read(room), t = b?.length ? textOf(b) : null;
    if (t !== null) { texts.push(`--- ${e.name} ---\n${t}`); room -= b.length; }
  }
  const hidden = files.length - kept.length, left = kept.length - texts.length;
  return [`${files.length} files in this archive${hidden ? `, ${hidden} of them left out: protected by the user's settings` : ""}. The text of ${texts.length} is below${left ? `; ${left} are only named: not text, or too long` : ""}.`,
    kept.slice(0, LISTED).map((e) => `- ${e.name} (${e.size} bytes)`).join("\n") + (kept.length > LISTED ? `\n(and ${kept.length - LISTED} more, not named here)` : ""), ...texts].join("\n\n");
}

// Of a zip-based file: { text, archive, names, hidden }. `names`: the files in it that may be shown;
// `hidden`: how many others are protected. "unreadable": a zip that cannot be looked into. null: not a zip.
export function fromZip(bytes, denyPaths, named) {
  const all = unzip(bytes, named);
  if (!Array.isArray(all)) return all;
  const entries = all.filter((e) => !deniedName(e.name, denyPaths)), names = entries.map((e) => e.name), missed = [], state = { cut: false };
  const by = new Map(entries.map((e) => [e.name, e])), has = (n) => by.has(n);
  const get = (n) => { const e = by.get(n); if (!e) return ""; const b = e.read(); if (!b) { missed.push(n); return ""; } return (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff) ? textOf(b) || "" : b.toString("utf8"); };
  const found = (text, more) => ({ names, hidden: all.length - entries.length, archive: false, text: cut(text) + (state.cut && text.length <= MOST ? "\n[cut here: the file is longer]" : "") + (missed.length ? `\n\n[These parts are too large or damaged, and are not here: ${missed.slice(0, 20).join(", ")}]` : ""), ...more });
  const office = { only: ["t"], skip: ["Fallback", "del", "moveFrom", "tabs"] };
  // Pieces under a title, as long as there is room.
  const join = (list) => { const out = []; let size = 0; for (const [title, make] of list) { if (size > MOST) { state.cut = true; break; } const t = make(); if (t || title.startsWith("## Slide")) { out.push(title ? `${title}\n${t}`.trimEnd() : t); size += t.length; } } return out.join("\n\n"); };
  const office2007 = has("[Content_Types].xml"); // without it, only a folder that looks like one
  if (office2007 && has("word/document.xml")) {
    const files = targets(get("word/_rels/document.xml.rels"), "word/"), used = new Set(); // not every header in the file is still in the document
    walk(get("word/document.xml"), { open: (n, tag) => { if (n === "headerReference" || n === "footerReference") used.add(files.get(relation(tag))); } });
    const edges = () => [...new Set([...used].filter(Boolean).slice(0, 100).map((n) => words(get(n), office, state)).filter(Boolean))].join("\n");
    return found(join([["", () => words(get("word/document.xml"), office, state)], ["## Headers and footers", edges], ...[["footnotes", "Footnotes"], ["endnotes", "Endnotes"], ["comments", "Comments"]].map(([f, t]) => [`## ${t}`, () => words(get(`word/${f}.xml`), office, state)])]));
  }
  if (office2007 && has("xl/workbook.xml")) { const text = sheets(get, state); return found(text); }
  if (office2007 && has("ppt/presentation.xml")) {
    const files = targets(get("ppt/_rels/presentation.xml.rels"), "ppt/"), slides = []; // in the order they are shown
    walk(get("ppt/presentation.xml"), { open: (n, tag) => { if (n === "sldId" && files.has(relation(tag))) slides.push(files.get(relation(tag))); } });
    return found(join(slides.map((n, i) => [`## Slide ${i + 1}`, () => {
      const xml = get(n), notes = [...targets(get(n.replace(/([^/]+)$/, "_rels/$1.rels")), "ppt/slides/").values()].find((x) => /notesSlides\//.test(x))?.replace("slides/../", "");
      const said = notes ? words(get(notes), { ...office, skip: [...office.skip, "fld"] }, state) : "", hidden = /<[\w:]*sld\s[^>]*show\s*=\s*["'](0|false)/.test(xml.slice(0, 5000));
      return (hidden ? "(hidden)\n" : "") + words(xml, office, state) + (said ? `\nNotes: ${said}` : "");
    }])));
  }
  if (has("content.xml") && /opendocument/.test(get("mimetype"))) { const text = words(get("content.xml"), { odf: true, only: ["p", "h"], skip: ["tracked-changes", "automatic-styles", "font-face-decls", "scripts"], para: ["p", "h"], line: ["line-break"], cell: ["table-cell", "covered-table-cell"], row: ["table-row"] }, state); return found(text); }
  return found(archive(all, denyPaths), { archive: true });
}

// ---------- the programs of the computer ----------
export const run = (bin, args) => new Promise((done) => {
  execFile(bin, args, { timeout: 30_000, maxBuffer: 20 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (e, out) => done(e ? null : out)).stdin?.end();
});
const PDF_MAC = 'ObjC.import("Quartz"); function run(a) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(a[0])); return d.isNil() ? "" : d.string.js || ""; }';
// The text of a PDF: poppler where it is installed, or what macOS has. null: none, or a scanned document.
export async function pdfText(path) {
  const made = (t) => (t ? tidy(t.slice(0, MOST * 2).replace(/\f/g, "\n")) : "");
  const t = made(await run("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"])) || (process.platform === "darwin" ? made(await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", PDF_MAC, path])) : "");
  return t ? cut(t) : null;
}
// Older Word files and RTF, with what macOS has.
export const oldText = async (path) => { const t = process.platform === "darwin" ? tidy((await run("/usr/bin/textutil", ["-convert", "txt", "-stdout", "--", path])) || "") : ""; return t ? cut(t) : null; };
export const toJpeg = async (from, to) => process.platform === "darwin" && (await run("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", "3000", from, "--out", to])) !== null;
