// When a quota comes back, read from the CLI's message. null when it does not say.
const UNITS = [[/^d(ays?)?$/i, 86_400], [/^h(ours?|rs?)?$/i, 3600], [/^m(in(ute)?s?)?$/i, 60], [/^s(ec(ond)?s?)?$/i, 1], [/^(ms|milliseconds?)$/i, 0.001]];

export function resetDelayMs(text, now = new Date()) {
  const t = String(text || "");
  const span = t.match(/\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*[a-z]+(?:[\s,]+(?:and\s+)?)?)+)/i);
  if (span) {
    let s = 0;
    for (const m of span[1].matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
      const unit = UNITS.find(([re]) => re.test(m[2]));
      if (!unit) { s = 0; break; } // "1 month", "3 tries": not a delay we can read
      s += Number(m[1]) * unit[1];
    }
    if (s) return Math.ceil(s * 1000);
  }
  const retry = t.match(/retry-after:?\s*(\d+)/i);
  if (retry) return Number(retry[1]) * 1000;
  const at = t.match(/\b(?:resets?|again)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (at && (at[2] || at[3])) {
    const h = (Number(at[1]) % (at[3] ? 12 : 24)) + (/pm/i.test(at[3] || "") ? 12 : 0);
    const d = new Date(now);
    d.setHours(h, Number(at[2] || 0), 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d - now;
  }
  return null;
}
