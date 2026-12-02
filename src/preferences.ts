import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
export const preferencePath = join(import.meta.dir, "../state/preferences.json");
export function readEphemeral(path = preferencePath): boolean {
  try { return JSON.parse(readFileSync(path, "utf8")).ephemeral !== false; }
  catch { return true; }
}
export function toggleEphemeral(path = preferencePath): boolean {
  const ephemeral = !readEphemeral(path);
  mkdirSync(dirname(path), {recursive:true, mode:0o700});
  writeFileSync(path+".tmp", JSON.stringify({ephemeral})+"\n", {mode:0o600});
  renameSync(path+".tmp", path);
  return ephemeral;
}
