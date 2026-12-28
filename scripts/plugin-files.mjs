// Writes what the Claude Code plugin repeats from the code: commands/*.md, from src/commands.mjs,
// and the version, from package.json. test/plugin.test.mjs fails when they differ.
// With a folder: also puts the plugin alone there, for the `plugin` branch that Anthropic's
// directory follows. Only what the plugin runs, its README and its license.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COMMANDS, commandText } from "../src/commands.mjs";

const root = join(import.meta.dirname, ".."), dir = join(root, "commands"), manifest = join(root, ".claude-plugin", "plugin.json");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir);
for (const [name, c] of Object.entries(COMMANDS)) writeFileSync(join(dir, `${name}.md`), commandText(c, ""));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/"version": "[^"]*"/, `"version": "${version}"`));

const out = process.argv[2];
if (out) for (const f of [".claude-plugin/plugin.json", ".claude-plugin/icon.png", ".mcp.json", "commands", "src", "package.json", "docs", "README.md", "README.fr.md", "SECURITY.md", "CHANGELOG.md", "LICENSE"]) cpSync(join(root, f), join(out, f), { recursive: true });
