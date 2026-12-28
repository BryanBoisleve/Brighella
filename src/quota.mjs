// When a quota comes back, read from the CLI's message. null when it does not say.
const UNIT = { d: 86_400, h: 3600, m: 60, s: 1 };

export function resetDelayMs(text, now = new Date()) {
  const t = String(text || "");
  const span = t.match(/\b(?:in|after)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:[\s,]|and\b)*)+)/i);
  if (span) {
    let s = 0;
    for (const m of span[1].matchAll(/(\d+)\s*([a-z])/gi)) s += Number(m[1]) * (UNIT[m[2].toLowerCase()] || 0);
    if (s) return s * 1000;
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
