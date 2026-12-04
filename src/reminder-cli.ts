import { loadConfig } from "./config";
import { ownerDm } from "./reminder-dm";
import { add, cancel, edit, history, instant, list, openReminderDb, pause, resume, status, tick } from "./reminders";

const USAGE = "Use add|edit (JSON stdin), list, history, status, cancel ID, pause ISO_TIMESTAMP, resume, or tick.";
async function json() {
  const input = await Bun.stdin.text();
  if (input.length > 8_192) throw new Error("Reminder request is too large.");
  try { return JSON.parse(input) as unknown; } catch { throw new Error("Invalid reminder JSON."); }
}
async function main() {
  const [command, argument, ...rest] = Bun.argv.slice(2);
  if (rest.length || !command || !["add", "edit", "list", "history", "status", "cancel", "pause", "resume", "tick"].includes(command) ||
      ((command === "cancel" || command === "pause") !== (argument !== undefined))) throw new Error(USAGE);
  const db = openReminderDb();
  try {
    let result;
    switch (command) {
      case "add": result = add(db, await json()); break;
      case "edit": result = edit(db, await json()); break;
      case "list": result = list(db); break;
      case "history": result = history(db); break;
      case "status": result = status(db); break;
      case "cancel": result = cancel(db, argument!); break;
      case "pause": result = pause(db, instant(argument)); break;
      case "resume": result = resume(db); break;
      case "tick": {
        const { OWNER_ID } = await loadConfig();
        const sender = ownerDm(OWNER_ID, Bun.env.DISCORD_TOKEN ?? "");
        const outcome = await tick(db, sender);
        if (outcome.failed || outcome.uncertain) process.exitCode = 1;
        result = outcome;
        break;
      }
    }
    console.log(JSON.stringify(result));
  } finally { db.close(); }
}
if (import.meta.main) {
  try { await main(); }
  catch (err) {
    console.error(err instanceof Error && err.constructor === Error ? err.message : "Reminder command failed.");
    process.exitCode = 1;
  }
}
