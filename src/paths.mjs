// Where brighella keeps its files. Never inside the package: the npx cache is ephemeral.
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

export const NAME = "brighella";
export const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VERSION = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")).version;

export function configDir() {
  return process.env.BRIGHELLA_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), NAME);
}
export function stateDir() {
  return process.env.BRIGHELLA_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), NAME);
}
export function dataDir() {
  return process.env.BRIGHELLA_DATA_DIR || join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), NAME);
}
export const configFile = () => join(configDir(), "config.json");
export const lockDir = () => join(stateDir(), "locks");
export const jobsDir = () => join(stateDir(), "jobs");
export const logFile = () => join(stateDir(), "brighella.log");
export const spawnedDir = () => join(stateDir(), "spawned");
export const callsFile = () => join(stateDir(), "calls.log");
