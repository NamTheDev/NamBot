import { createHash } from "node:crypto";

export const checks = ["connection", "backup", "verify", "replica"] as const;
export type Check = typeof checks[number];
type Result = { attempt: number; success: number; result: "success" | "failed" | "unknown" };
export type Status = { version: 1; time: number; usb: boolean; backup: Result; verify: Result; backup_timer: boolean; verify_timer: boolean };
const reasons = {
  unreachable: "Authenticated status unavailable. Check power and private network.",
  usb: "Recovery USB unavailable. Check its connection.",
  timer: "Recovery timer inactive. Check the service configuration.",
  unexpected_timer: "An automatic recovery timer is active in manual-only mode.",
  invalid_status: "Recovery operation status is missing or invalid. Check the local recorder.",
  failed: "Latest recovery operation failed. Check the local service result.",
  overdue: "No recent successful recovery operation. Check the schedule.",
  recovered: "Condition returned to normal.",
} as const;
export type Reason = keyof typeof reasons;
export type Observation = Partial<Record<Check, Reason | null>>;
export type Entry = { count: number; alerted: boolean; pending?: { id: string; reason: Reason } };
export type State = Partial<Record<Check, Entry>>;
const titles: Record<Check,string> = { connection: "Connectivity", backup: "USB backup", verify: "USB integrity check", replica: "Off-device replica" };

export function parseStatus(raw: string, now: number): Status {
  if (raw.length > 4096) throw Error("Invalid status");
  const s=JSON.parse(raw);
  const integer=(v: unknown)=>typeof v==="number" && Number.isSafeInteger(v) && v>=0 && v<=now+300;
  const result=(v: any)=>v && integer(v.attempt) && integer(v.success) && v.success<=v.attempt &&
    ["success","failed","unknown"].includes(v.result);
  if (!s || s.version!==1 || !integer(s.time) || Math.abs(s.time-now)>300 ||
    typeof s.usb!=="boolean" || typeof s.backup_timer!=="boolean" || typeof s.verify_timer!=="boolean" ||
    !result(s.backup) || !result(s.verify)) throw Error("Invalid status");
  return s;
}
export function observe(s: Status | null, now: number, manualOnly = false): Observation {
  if (!s) return {connection:"unreachable"};
  function op(r: Result, timer: boolean, limit: number): Reason|null {
    if (manualOnly && timer) return "unexpected_timer";
    if (!manualOnly && !timer) return "timer";
    if (r.result==="failed") return "failed";
    if (manualOnly) return r.result === "unknown" || !r.success ? "invalid_status" : null;
    if (!r.success || now-r.success>limit) return "overdue";
    return null;
  }
  return {connection:null, backup:!manualOnly && !s.usb?"usb":op(s.backup,s.backup_timer,30*3600),
    verify:op(s.verify,s.verify_timer,8*86400)};
}
// The local replica recorder survives systemd unit garbage collection and reboots.
export function observeReplica(raw: string | null, timerActive: boolean, now: number, manualOnly = false): Reason | null {
  if (manualOnly && timerActive) return "unexpected_timer";
  if (!manualOnly && !timerActive) return "timer";
  const invalid = manualOnly ? "invalid_status" : "overdue";
  if (!raw || raw.length > 4096) return invalid;
  try {
    const r=JSON.parse(raw);
    const stamp=(n: unknown)=>typeof n==="number" && Number.isSafeInteger(n) && n>=0 && n<=now+300;
    if (!r || !stamp(r.attempt) || !stamp(r.success) || r.success>r.attempt ||
        !["success","failed"].includes(r.result)) return invalid;
    if (r.result==="failed") return "failed";
    if (manualOnly) return r.success ? null : invalid;
    return !r.success || now-r.success>30*3600 ? "overdue" : null;
  } catch { return invalid; }
}
export function advance(state: State, obs: Observation, now: number): State {
  const next=structuredClone(state);
  for (const check of checks) {
    if (!Object.hasOwn(obs,check)) continue;
    const reason=obs[check]??null;
    const e=next[check]??{count:0,alerted:false};
    // Retain undelivered transitions across process restarts. Re-evaluate after receipt.
    if (e.pending) continue;
    e.count=reason?Math.min(e.count+1,3):0;
    if (reason && e.count>=3 && !e.alerted) e.pending={id:`hs2-${check}-${now}-failure`,reason};
    else if (!reason && e.alerted) e.pending={id:`hs2-${check}-${now}-recovery`,reason:"recovered"};
    next[check]=e;
  }
  return next;
}
export function acknowledge(state: State, check: Check): void {
  const e=state[check];
  if (!e?.pending) throw Error("No pending transition");
  e.alerted=e.pending.reason!=="recovered";
  delete e.pending;
}
export function makeHs2Notice(check: Check, reason: Reason, id: string) {
  if (!checks.includes(check) || !Object.hasOwn(reasons,reason) || !/^hs2-[a-z]+-[0-9]+-(failure|recovery|test)$/.test(id)) throw Error("Invalid event");
  return {
    content: [`**HomeServer ${check==="replica"?"1":"2"} — ${titles[check]} ${reason==="recovered"?"recovered":"alert"}**`,
      reasons[reason], "Event-driven recovery monitoring; no private data included."].join("\n"),
    nonce:createHash("sha256").update(id).digest("hex").slice(0,24),
    enforce_nonce:true as const,allowed_mentions:{parse:[] as []},
  };
}
