import { appendFileSync, mkdirSync, statSync, renameSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
type Level = "info" | "warn" | "error";
type Metadata = { command?: string; duration_ms?: number; scope?: string; signal?: string; kind?: string; activity?: string };
export function createLogger(dir = join(import.meta.dir, "../logs"), maxBytes = 5 * 1024 * 1024, output = console) {
return function log(level: Level, event: string, metadata: Metadata = {}) {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...Object.fromEntries(Object.entries(metadata).filter(([key])=>["command","duration_ms","scope","signal","kind"].includes(key) || (event === "presence_updated" && key === "activity"))) });
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "log.jsonl");
    if (existsSync(file) && statSync(file).size >= maxBytes) {
      for (let n = 3; n >= 1; n--) {
        const old = n === 1 ? file : file + "." + (n - 1);
        if (existsSync(old)) renameSync(old, file + "." + n);
      }
    }
    appendFileSync(file, line + "\n", { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch { output.error("NamBot log file write failed."); }
  output[level === "warn" ? "warn" : level === "error" ? "error" : "log"](line);
}
}
export const log = createLogger();
