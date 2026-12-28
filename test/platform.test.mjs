// Windows behaviour, simulated on any platform (the CI also runs the whole suite on Windows).
import { test } from "node:test";
import assert from "node:assert/strict";
import { which, resolveLaunch, cmdQuote } from "../src/proc.mjs";
import { overlaps, inside } from "../src/lock.mjs";
import { defaultDirs } from "../src/paths.mjs";

const win = { platform: "win32" };

test("which: PATHEXT extensions, .cmd before the extensionless npm shell script", () => {
  const files = new Set(["/npm/codex", "/npm/codex.cmd", "/apps/claude.exe"]);
  const env = { PATH: "/npm;/apps", PATHEXT: ".COM;.EXE;.BAT;.CMD" };
  const exists = (p) => files.has(p.replace(/\\/g, "/"));
  assert.equal(which("codex", null, { ...win, env, exists }).replace(/\\/g, "/"), "/npm/codex.cmd");
  assert.equal(which("claude", null, { ...win, env, exists }).replace(/\\/g, "/"), "/apps/claude.exe");
  assert.equal(which("agy", null, { ...win, env, exists }), null);
  // explicit path without extension
  assert.equal(which("codex", "/npm/codex", { ...win, env, exists }).replace(/\\/g, "/"), "/npm/codex.cmd");
  // not Windows: no extension magic, ":" separator
  assert.equal(which("codex", null, { platform: "linux", env: { PATH: "/npm" }, exists }).replace(/\\/g, "/"), "/npm/codex");
});

test("resolveLaunch: an npm .cmd shim starts node on the script, without a shell", () => {
  const shim = [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', ")",
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  ].join("\r\n");
  const l = resolveLaunch("/npm/codex.cmd", ["exec", "say \"hi\" & more"], {
    ...win, read: () => shim, exists: (p) => p.replace(/\\/g, "/").endsWith("/npm/node_modules/@openai/codex/bin/codex.js"), node: "/node",
  });
  assert.equal(l.shell, false);
  assert.equal(l.cmd, "/node");
  assert.match(l.args[0].replace(/\\/g, "/"), /\/npm\/node_modules\/@openai\/codex\/bin\/codex\.js$/);
  assert.deepEqual(l.args.slice(1), ["exec", "say \"hi\" & more"], "arguments are passed untouched");
});

test("resolveLaunch: Brighella's test shims, .exe files, unreadable shims", () => {
  const l = resolveLaunch("/fakes/codex.cmd", ["x"], { ...win, read: () => '@echo off\r\nnode "%~dp0codex" %*\r\n', exists: () => true, node: "/node" });
  assert.equal(l.cmd, "/node");
  assert.match(l.args[0].replace(/\\/g, "/"), /\/fakes\/codex$/);
  assert.deepEqual(resolveLaunch("/a/claude.exe", ["x"], win), { cmd: "/a/claude.exe", args: ["x"], shell: false });
  const f = resolveLaunch("/a/tool.bat", ["a b", "x&y"], { ...win, read: () => { throw new Error("no"); } });
  assert.equal(f.shell, true);
  assert.deepEqual(f.args, ['"a b"', '"x&y"']);
  assert.deepEqual(resolveLaunch("/usr/bin/codex", ["x"], { platform: "darwin" }), { cmd: "/usr/bin/codex", args: ["x"], shell: false });
});

test("resolveLaunch: shims with a full path start the program itself", () => {
  const o = (text) => ({ platform: "win32", read: () => text, exists: () => true, node: "N" });
  assert.deepEqual(resolveLaunch("C:\\s\\codex.cmd", ['a "b" 50%'], o('@"C:\\Users\\Zo\u00e9 B\\scoop\\codex.exe" %*')), { cmd: "C:\\Users\\Zo\u00e9 B\\scoop\\codex.exe", args: ['a "b" 50%'], shell: false });
  assert.deepEqual(resolveLaunch("C:\\s\\codex.cmd", ["x"], o('@echo off\r\n"C:\\node\\node.exe" "C:\\cli\\codex.mjs" %*')), { cmd: "N", args: ["C:\\cli\\codex.mjs", "x"], shell: false });
});

test("a prompt never goes through cmd.exe", () => {
  const o = { platform: "win32", read: () => "@echo off\r\nsomething else", exists: () => false };
  for (const p of ["50%", 'say "hi"', "two\nlines"]) assert.throws(() => resolveLaunch("C:\\x\\tool.cmd", ["-p", p], o), /cannot start safely/);
  assert.equal(resolveLaunch("C:\\x\\tool.cmd", ["--version"], o).shell, true);
});

test("cmdQuote escapes quotes; the other signs are literal inside them", () => {
  assert.equal(cmdQuote('say "hi"'), '"say \\"hi\\""');
  assert.equal(cmdQuote("a&b|c<d>e^f"), '"a&b|c<d>e^f"');
  assert.equal(cmdQuote("C:\\dir\\"), '"C:\\dir\\\\"');
});

test("locks: Windows paths ignore case and accept both separators", () => {
  assert.ok(overlaps("C:\\Users\\Bob\\Proj", "c:\\users\\bob\\proj\\sub", "win32"));
  assert.ok(overlaps("C:/Users/Bob/Proj", "C:\\USERS\\BOB\\PROJ", "win32"));
  assert.ok(!overlaps("C:\\Users\\Bob\\Proj", "C:\\Users\\Bob\\Project", "win32"));
  assert.ok(inside("c:\\users\\bob\\proj\\a.txt", "C:\\Users\\Bob\\Proj", "win32"));
  assert.ok(!overlaps("/home/Bob/proj", "/home/bob/proj", "linux"), "case matters elsewhere");
});

test("default folders on Windows: %APPDATA% for settings, %LOCALAPPDATA% for state", () => {
  const d = defaultDirs({ platform: "win32", env: { APPDATA: "C:\\U\\AppData\\Roaming", LOCALAPPDATA: "C:\\U\\AppData\\Local" }, home: "C:\\U" });
  assert.match(d.config, /Roaming.brighella$/);
  assert.match(d.state, /Local.brighella.state$/);
  assert.match(d.data, /Local.brighella.versions$/);
  const l = defaultDirs({ platform: "linux", env: {}, home: "/home/u" });
  assert.equal(l.config.replace(/\\/g, "/"), "/home/u/.config/brighella");
});
