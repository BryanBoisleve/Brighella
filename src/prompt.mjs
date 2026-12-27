// Line queue for questions: works with a keyboard and with piped input (rl.question drops early lines).
import { createInterface } from "node:readline";

export function prompter() {
  const rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY });
  const lines = [], waiters = [];
  let closed = false;
  rl.on("line", (l) => (waiters.length ? waiters.shift()(l) : lines.push(l)));
  rl.on("close", () => { closed = true; while (waiters.length) waiters.shift()(null); });
  return {
    question(q) {
      process.stdout.write(q);
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) return Promise.resolve(null);
      return new Promise((r) => waiters.push(r));
    },
    close: () => rl.close(),
  };
}
