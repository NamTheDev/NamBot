import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

const MIN = 60_000, DAY = 1_440 * MIN;
const REPEAT = { once: 0, daily: DAY, weekly: 7 * DAY } as const;
type Frequency = keyof typeof REPEAT;
type Reminder = { id: string; message: string; next_due: number | null; first_due: number; repeat: Frequency; active: number };
type RunState = "sent" | "failed" | "uncertain" | "skipped";
export class DeliveryError extends Error {
  constructor(readonly outcome: "failed" | "uncertain", readonly reason: string) { super(reason); }
}

export function instant(value: unknown) {
  if (typeof value !== "string") throw new Error("An ISO 8601 timestamp with an offset is required.");
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts) throw new Error("An ISO 8601 timestamp with an offset is required.");
  const [, year, month, day, hour, minute, second = "00", , zone] = parts;
  const stamp = Date.parse(value);
  const local = year + "-" + month + "-" + day + "T" + hour + ":" + minute + ":" + second;
  const calendar = Date.parse(local + "Z");
  if (!Number.isFinite(stamp) || !Number.isFinite(calendar) ||
      new Date(calendar).toISOString().slice(0, 19) !== local ||
      (zone !== "Z" && (Number(zone?.slice(1, 3)) > 14 ||
       (Number(zone?.slice(1, 3)) === 14 && zone?.slice(4) !== "00")))) {
    throw new Error("Invalid calendar date, time, or offset.");
  }
  return stamp;
}

export function record(value: unknown, allowed: string[]) {
  if (value === null || Array.isArray(value) || typeof value !== "object") throw new Error("Expected a JSON object.");
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some(key => !allowed.includes(key))) throw new Error("Unexpected field in request.");
  return o;
}

export function dbPath() {
  return join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "nambot", "reminders.sqlite");
}

export function openReminderDb(path = dbPath()) {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
  }
  const db = new Database(path, { create: true, strict: true });
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(
    "CREATE TABLE IF NOT EXISTS reminder (id TEXT PRIMARY KEY, message TEXT NOT NULL, first_due INTEGER NOT NULL, next_due INTEGER, repeat TEXT NOT NULL CHECK(repeat IN ('once','daily','weekly')), active INTEGER NOT NULL DEFAULT 1);" +
    "CREATE INDEX IF NOT EXISTS reminder_due ON reminder(active,next_due);" +
    "CREATE TABLE IF NOT EXISTS reminder_run (reminder_id TEXT NOT NULL REFERENCES reminder(id), due INTEGER NOT NULL, claimed INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT, PRIMARY KEY(reminder_id,due));" +
    "CREATE TABLE IF NOT EXISTS reminder_pause (slot INTEGER PRIMARY KEY CHECK(slot=1), began INTEGER NOT NULL, until INTEGER NOT NULL);"
  );
  return db;
}

type Quiet = { began: number; until: number };
function quiet(db: Database) {
  return db.query<Quiet, []>("SELECT began,until FROM reminder_pause WHERE slot=1").get();
}
export function add(db: Database, value: unknown, now = Date.now()) {
  const o = record(value, ["id", "message", "at", "repeat"]);
  if (typeof o.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(o.id)) throw new Error("A stable reminder id is required.");
  if (typeof o.message !== "string" || !o.message.trim() || o.message.length > 1600 || o.message.includes("\0")) throw new Error("Message must contain 1–1600 characters.");
  const repeat = o.repeat ?? "once";
  if (repeat !== "once" && repeat !== "daily" && repeat !== "weekly") throw new Error("Repeat must be once, daily, or weekly.");
  const id = o.id, message = o.message.trim(), at = instant(o.at);
  return db.transaction(() => {
    const found = db.query<Reminder, [string]>("SELECT * FROM reminder WHERE id=?").get(id);
    if (found) {
      if (found.message !== message || found.repeat !== repeat || found.first_due !== at) throw new Error("Reminder id already exists with different content.");
      return {id, created: false, at: new Date(at).toISOString(), repeat, active: !!found.active};
    }
    if (at <= now) throw new Error("Reminder time must be in the future.");
    db.run("INSERT INTO reminder(id,message,first_due,next_due,repeat) VALUES (?,?,?,?,?)", [id, message, at, at, repeat]);
    return {id, created: true, at: new Date(at).toISOString(), repeat, active: true};
  }).immediate();
}
export function edit(db: Database, value: unknown, now = Date.now()) {
  const o = record(value, ["id", "message", "at", "repeat"]);
  if (typeof o.id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(o.id)) throw new Error("Invalid reminder id.");
  const id = o.id;
  return db.transaction(() => {
    const r = db.query<Reminder, [string]>("SELECT * FROM reminder WHERE id=? AND active=1").get(id);
    if (!r || r.next_due === null) throw new Error("Active reminder not found.");
    const message = o.message !== undefined ? o.message : r.message;
    if (typeof message !== "string" || !message.trim() || message.length > 1600 || message.includes("\0")) {
      throw new Error("Message must contain 1–1600 characters.");
    }
    const repeat = o.repeat !== undefined ? o.repeat : r.repeat;
    if (repeat !== "once" && repeat !== "daily" && repeat !== "weekly") throw new Error("Repeat must be once, daily, or weekly.");
    const at = o.at !== undefined ? instant(o.at) : r.next_due;
    if (at <= now) throw new Error("Reminder time must be in the future.");
    db.run("UPDATE reminder SET message=?,first_due=?,next_due=?,repeat=? WHERE id=?", [message.trim(), at, at, repeat, id]);
    return { id, at: new Date(at).toISOString(), repeat };
  }).immediate();
}

export function cancel(db: Database, id: string) {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error("Invalid reminder id.");
  const change = db.run("UPDATE reminder SET active=0,next_due=NULL WHERE id=? AND active=1", [id]);
  return { id, canceled: change.changes > 0 };
}
export function pause(db: Database, until: number, now = Date.now()) {
  if (until <= now) throw new Error("Pause end must be in the future.");
  db.run("INSERT INTO reminder_pause(slot,began,until) VALUES(1,?,?) ON CONFLICT(slot) DO UPDATE SET began=CASE WHEN reminder_pause.until>excluded.began THEN reminder_pause.began ELSE excluded.began END,until=excluded.until", [now, until]);
  return { pausedUntil: new Date(until).toISOString() };
}
export function resume(db: Database, now = Date.now()) {
  const change = db.run("UPDATE reminder_pause SET until=? WHERE slot=1 AND until>?", [now, now]);
  return { resumed: change.changes > 0 };
}
export function status(db: Database, now = Date.now()) {
  const q = quiet(db);
  const next = db.query<{ next_due: number }, []>("SELECT next_due FROM reminder WHERE active=1 ORDER BY next_due LIMIT 1").get();
  return { pausedUntil: q && q.until > now ? new Date(q.until).toISOString() : null, nextDue: next ? new Date(next.next_due).toISOString() : null };
}
export function list(db: Database) {
  return db.query<Reminder, []>("SELECT * FROM reminder WHERE active=1 ORDER BY next_due LIMIT 100").all()
    .map(r => ({ id: r.id, message: r.message, at: r.next_due === null ? null : new Date(r.next_due).toISOString(), repeat: r.repeat }));
}
export function history(db: Database) {
  return db.query<{ reminder_id: string; due: number; state: string; reason: string | null }, []>("SELECT reminder_id,due,state,reason FROM reminder_run ORDER BY claimed DESC,due DESC LIMIT 100").all()
    .map(r => ({ id:r.reminder_id, at:new Date(r.due).toISOString(), state:r.state, reason:r.reason }));
}
function claim(db: Database, now: number) {
  return db.transaction(() => {
    const q = quiet(db);
    if (q && q.until > now) return null;
    db.run("UPDATE reminder_run SET state='uncertain',reason='interrupted' WHERE state='sending' AND claimed < ?", [now - 5 * MIN]);
    const r = db.query<Reminder, [number]>("SELECT * FROM reminder WHERE active=1 AND next_due<=? ORDER BY next_due,id LIMIT 1").get(now);
    if (!r || r.next_due === null) return null;
    const first = r.next_due;
    const period = REPEAT[r.repeat];
    const skippedEarlier = period ? Math.floor((now - first) / period) : 0;
    const due = first + period * skippedEarlier;
    const inPause = !!q && due >= q.began && due < q.until;
    const effective = !period && inPause ? q!.until : due;
    const reason = period && inPause ? "quiet_hours" : now - effective > (period ? 10 : 60) * MIN ? "expired" : null;
    if (skippedEarlier) db.run("INSERT INTO reminder_run VALUES (?,?,?,'skipped','missed_previous_occurrences')", [r.id, first, now]);
    db.run("INSERT INTO reminder_run VALUES (?,?,?,?,?)", [r.id, due, now, reason ? "skipped" : "sending", reason]);
    db.run("UPDATE reminder SET next_due=?,active=? WHERE id=?", [period ? due + period : null, period ? 1 : 0, r.id]);
    const nonce = createHash("sha256").update(r.id + ":" + due).digest("hex").slice(0, 24);
    return { id: r.id, message: r.message, due, nonce, skip: !!reason };
  }).immediate();
}
export async function tick(db: Database, send: (message: string, nonce: string) => Promise<void>, now = Date.now()) {
  const result = { sent: 0, skipped: 0, failed: 0, uncertain: 0 };
  for (let i = 0; i < 5; i++) {
    const r = claim(db, now);
    if (!r) break;
    if (r.skip) { result.skipped++; continue; }
    let state: RunState = "sent", reason: string | null = null;
    try { await send(r.message, r.nonce); }
    catch (err) {
      state = err instanceof DeliveryError ? err.outcome : "uncertain";
      reason = err instanceof DeliveryError ? err.reason : "unverified_delivery";
    }
    db.run("UPDATE reminder_run SET state=?,reason=? WHERE reminder_id=? AND due=? AND state='sending'", [state, reason, r.id, r.due]);
    result[state]++;
  }
  return result;
}
