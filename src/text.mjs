// Cutting texts so that a prompt stays under the limit of a command line, counted in bytes.
const SECRET = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{20,}|AIza[0-9A-Za-z_-]{30,})/;
export const looksSecret = (t) => SECRET.test(String(t));

const bytes = (t) => Buffer.byteLength(t);

export function cutBytes(text, max, note = "\n[cut here]") {
  if (bytes(text) <= max) return text;
  const room = Math.max(0, max - bytes(note));
  // A character cut in two becomes U+FFFD: dropped.
  return Buffer.from(text).subarray(0, room).toString("utf8").replace(/\uFFFD+$/, "") + note;
}

// Shares `room` bytes between texts: the short ones stay whole, the long ones get the same part.
export function fit(texts, room, note) {
  const size = texts.map((t) => bytes(t || "")), part = new Array(texts.length).fill(0);
  let left = Math.max(0, room), open = texts.map((_, i) => i).sort((a, b) => size[a] - size[b]);
  while (open.length) {
    const i = open.shift();
    part[i] = Math.min(size[i], Math.floor(left / (open.length + 1)));
    left -= part[i];
  }
  return texts.map((t, i) => (t ? cutBytes(t, part[i], note) : t));
}
