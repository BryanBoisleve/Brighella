// What is inside an archive: its names, and the text of its files, documents and other archives included.
// Zip, tar and gzip are read here. The others (7z, rar, xz, bzip2...) are turned into a tar by the tar of
// macOS and Windows, or by bsdtar on Linux. Nothing is unpacked on the disk, but a PDF while it is read.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import * as zlib from "node:zlib";
import { deniedName } from "./deny.mjs";
import { cut, fromOffice, oldText, pdfText, textOf, unzip } from "./extract.mjs";
import { privateState, stateDir } from "./paths.mjs";

const ENTRIES = 20_000, ONE = 30 * 1024 * 1024, HELD = 120 * 1024 * 1024, PASSED = 2 * 1024 ** 3, DEEP = 3, LISTED = 500, TEXT = 100_000, PDFS = 30, WAIT_MS = 90_000;
const ZIP = /\.(zip|jar|war|apk|docx|xlsx|pptx|od[tsp]|epub)$/i, TAR = /\.tar$/i, SQUEEZED = /\.(gz|bz2|xz|zst)$/i;
const NAMED = /\.(zip|jar|war|apk|epub|tar|tgz|tbz2?|txz|tzst|gz|bz2|xz|zst|7z|rar|cab)$/i;
const START = { gz: "1f8b", bz2: "425a68", xz: "fd377a585a00", zst: "28b52ffd", "7z": "377abcaf271c", rar: "526172211a07", cab: "4d53434600000000" };

// ---------- tar ----------
class Bad extends Error {}
// Reads a stream piece by piece, and never holds more than what is asked.
function reader(stream, box) {
  const it = stream[Symbol.asyncIterator]();
  let cur = Buffer.alloc(0), passed = 0;
  return async (n, hold = true, short = false) => {
    const parts = [];
    while (n > 0) {
      if (!cur.length) {
        const r = await it.next();
        if (r.done) { if (short) break; throw new Bad("cut"); }
        cur = r.value;
        if ((passed += cur.length) > PASSED || Date.now() > box.until) throw new Bad("too much");
        continue;
      }
      const k = Math.min(n, cur.length);
      if (hold) parts.push(cur.subarray(0, k));
      cur = cur.subarray(k); n -= k;
    }
    return Buffer.concat(parts);
  };
}
const field = (h, from, to) => { const b = h.subarray(from, to), z = b.indexOf(0); return b.toString("utf8", 0, z < 0 ? b.length : z); };
const number = (h, from, to) => {
  if (h[from] & 0x80) { let n = h[from] & 0x7f; for (let i = from + 1; i < to; i++) n = n * 256 + h[i]; return n; }
  const n = parseInt(field(h, from, to).trim() || "0", 8);
  return n;
};
function isHeader(h) {
  if (h.length < 512) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
  return number(h, 148, 156) === sum;
}
const clean = (n) => n.replace(/\\/g, "/").replace(/[\x00-\x1f\x7f]/g, "_");
// [{ name, size, read() }] of a tar, or of the only file there is when it is not one (`alone`: its name).
async function untar(stream, box, alone) {
  const take = reader(stream, box), out = [];
  const hold = (name, size, data) => { if (data) box.left -= data.length; out.push({ name: clean(name), size, read: () => data }); };
  const wanted = (size) => size <= ONE && size <= box.left;
  let h = await take(512, true, true), long = null, first = true;
  while (true) {
    if (h.length === 512 && h.every((x) => x === 0) && (!first || !alone)) { // the end
      while ((await take(1 << 20, false, true), await take(1, true, true)).length);
      return out;
    }
    if (!isHeader(h)) {
      if (!first || !alone) throw new Bad("no tar");
      const room = Math.min(ONE, box.left), rest = await take(room, true, true);
      let more = 0;
      for (let b; (b = await take(1 << 16, true, true)).length;) more += b.length;
      const data = Buffer.concat([h, rest]);
      hold(alone, data.length + more, more ? null : data);
      return out;
    }
    first = false;
    const type = String.fromCharCode(h[156] || 48), size = number(h, 124, 136), pad = (512 - (size % 512)) % 512;
    if (!Number.isSafeInteger(size) || size < 0) throw new Bad("size");
    if (type === "x" || type === "L") {
      if (size > 1_000_000) throw new Bad("name");
      const b = await take(size);
      if (type === "L") long = field(b, 0, b.length);
      else for (let p = 0; p < b.length;) { // "<length> <key>=<value>\n"
        const sp = b.indexOf(32, p), n = Number(b.toString("latin1", p, sp));
        if (sp < 0 || !(n > 0)) break;
        const rec = b.toString("utf8", sp + 1, p + n - 1);
        if (rec.startsWith("path=")) long = rec.slice(5);
        p += n;
      }
    } else {
      if (type === "K" || type === "g") { await take(size + pad, false); h = await take(512, true, true); continue; }
      const prefix = field(h, 257, 262) === "ustar" && h[262] === 0 ? field(h, 345, 500) : "", name = long ?? (prefix ? `${prefix}/` : "") + field(h, 0, 100);
      long = null;
      const plain = type === "0" || type === "7";
      if (plain && !name.endsWith("/")) { const keep = wanted(size); const data = await take(size, keep); hold(name, size, keep ? data : null); }
      else { await take(size, false); if (type === "1" || type === "2") hold(name, 0, null); }
      if (out.length > ENTRIES) throw new Bad("too many");
    }
    await take(pad, false);
    h = await take(512, true, true);
    if (!h.length) return out;
  }
}

// ---------- the others ----------
async function outOf(bin, args, box, alone) {
  const p = spawn(bin, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true, detached: process.platform !== "win32" }); // detached: it cannot ask for a password
  const ended = new Promise((done) => { p.once("error", () => done(-1)); p.once("close", done); });
  const late = setTimeout(() => p.kill("SIGKILL"), Math.max(1, box.until - Date.now()));
  try {
    const all = await untar(p.stdout, box, alone);
    return (await ended) === 0 ? all : null;
  } catch { return null; } finally { clearTimeout(late); p.kill("SIGKILL"); }
}
const TARS = { darwin: "/usr/bin/tar", win32: join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") };
async function onDisk(bytes, ext, use) {
  privateState();
  const at = join(stateDir(), "chats", "files");
  mkdirSync(at, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(at, "look-"));
  try { const f = join(dir, `file${ext}`); writeFileSync(f, bytes, { mode: 0o600 }); return await use(f); } finally { rmSync(dir, { recursive: true, force: true }); }
}
function typeOf(b, name) {
  const start = b.toString("latin1", 0, 8), hex = Buffer.from(start, "latin1").toString("hex");
  for (const [k, v] of Object.entries(START)) if (hex.startsWith(v)) return k;
  return isHeader(b.subarray(0, 512)) ? "tar" : NAMED.test(name) || TAR.test(name) ? "unknown" : null;
}
async function entriesOf(b, name, type, box) {
  const alone = SQUEEZED.test(name) ? name.replace(SQUEEZED, "") : name.replace(/\.(tgz|tbz2?|txz|tzst)$/i, "") === name ? `${name} (unpacked)` : null;
  const through = async (z) => { try { return await untar(z ? Readable.from([b]).pipe(z) : Readable.from([b]), box, z ? alone : null); } catch { return null; } };
  if (type === "tar") return through(null);
  if (type === "gz") return through(zlib.createGunzip());
  if (type === "zst" && zlib.createZstdDecompress) return through(zlib.createZstdDecompress());
  if (type === "unknown") return null;
  return onDisk(b, `.${type}`, async (f) => {
    const left = box.left, all = await outOf(TARS[process.platform] || "bsdtar", ["--format=pax", "-cf", "-", `@${f}`], box);
    if (all) return all;
    box.left = left;
    const bin = { bz2: "bzip2", xz: "xz", zst: "zstd" }[type]; // a file on its own
    return bin ? outOf(bin, ["-dc", f], box, alone) : null;
  });
}

// ---------- the text ----------
const looksInto = (name) => NAMED.test(name) || ZIP.test(name);
async function describe(all, deny, box, deep) {
  const files = all.filter((e) => !e.name.endsWith("/") && !/(^|\/)(__MACOSX\/|\.DS_Store$|\._[^/]*$)/.test(e.name)), kept = files.filter((e) => !deniedName(e.name, deny));
  const names = kept.map((e) => e.name), texts = [], inside = new Map(), notes = [];
  let hidden = all.filter((e) => deniedName(e.name, deny)).length, unsure = 0, room = TEXT;
  // The archives in it first, even when there is no room for their text: they may hold protected files.
  for (const e of kept.filter((x) => looksInto(x.name))) {
    const b = e.read(), r = b && deep < DEEP ? await look(b, e.name, deny, box, deep + 1) : "unreadable";
    if (r === null) continue;
    if (r === "unreadable") { unsure++; notes.push(e.name); continue; }
    inside.set(e, r); hidden += r.hidden; unsure += r.unsure || 0;
    if (r.archive) for (const n of r.names) names.push(`${e.name}/${n}`);
  }
  // The short ones first: one long file must not take the place of all the others.
  for (const e of [...kept].sort((x, y) => x.size - y.size)) {
    if (room < 200) break;
    let t = inside.get(e)?.text ?? null;
    if (t === null && !notes.includes(e.name)) {
      const b = e.read();
      if (!b?.length) continue;
      if (/\.pdf$/i.test(e.name)) { if (box.pdfs-- > 0 && Date.now() < box.until) t = await onDisk(b, ".pdf", pdfText); }
      else if (/\.(doc|rtf)$/i.test(e.name) && box.pdfs-- > 0) t = await onDisk(b, e.name.slice(-4).toLowerCase(), oldText);
      t ??= textOf(b);
    }
    if (!t) continue;
    const size = Buffer.byteLength(t);
    if (size > room) t = `${Buffer.from(t).subarray(0, room).toString("utf8").replace(/\uFFFD+$/, "")}\n[cut here: this file is longer]`;
    texts.push(`--- ${e.name} ---\n${t}`); room -= size;
  }
  const left = kept.length - texts.length, away = files.length - kept.length;
  const text = [`${files.length} files in this archive${away ? `, ${away} of them left out: protected by the user's settings` : ""}. The text of ${texts.length} is below${left ? `; ${left} are only named: no text in them, or no room for it` : ""}.`,
    ...(notes.length ? [`Not looked into: ${notes.slice(0, 20).join(", ")}.`] : []),
    kept.slice(0, LISTED).map((e) => `- ${e.name} (${e.size} bytes)`).join("\n") + (kept.length > LISTED ? `\n(and ${kept.length - LISTED} more, not named here)` : ""), ...texts].join("\n\n");
  return { text, archive: true, names, hidden, unsure };
}

// Of an archive or an Office file: { text, archive, names, hidden, unsure }. `names`: the files in it that may
// be shown; `hidden`: how many others are protected; `unsure`: how many archives in it could not be opened.
// "unreadable": an archive that cannot be looked into. null: something else.
export async function look(bytes, name, deny, box = { left: HELD, until: Date.now() + WAIT_MS, pdfs: PDFS }, deep = 0) {
  if (Date.now() > box.until) return "unreadable";
  const zip = unzip(bytes, ZIP.test(name), box);
  if (zip) return Array.isArray(zip) ? fromOffice(zip, deny) || describe(zip, deny, box, deep) : zip;
  const type = typeOf(bytes, name);
  if (!type) return null;
  const all = await entriesOf(bytes, name, type, box);
  return all ? describe(all, deny, box, deep) : "unreadable";
}
