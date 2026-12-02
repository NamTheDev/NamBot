import { appendFileSync, mkdirSync, statSync, renameSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
type Level = "info" | "warn" | "error";
type Metadata = { command?: string; duration_ms?: number; scope?: string; signal?: string; kind?: string };
export function log(level: Level, event: string, metadata: Metadata = {}) {
  const line = JSON.stringify({ timestamp: new Date().toISOString(), level, event, ...metadata });
  try {
    const dir = join(import.meta.dir, "../logs");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "log.jsonl");
    if (existsSync(file) && statSync(file).size >= 5 * 1024 * 1024) {
      for (let n = 3; n >= 1; n--) {
        const old = n === 1 ? file : file + "." + (n - 1);
        if (existsSync(old)) renameSync(old, file + "." + n);
      }
    }
    appendFileSync(file, line + "\n", { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch { console.error("NamBot log file write failed."); }
  console[level === "warn" ? "warn" : level === "error" ? "error" : "log"](line);
}
