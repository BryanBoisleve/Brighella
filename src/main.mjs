// Entry point, also started directly by the Claude Code plugin (claude.ai refuses plugins with a bin/ folder).
import { main } from "./cli.mjs";
main(process.argv.slice(2));
