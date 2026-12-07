import { SlashCommandBuilder } from "discord.js";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { readProgress } from "./update-progress";

type Operation = "update" | "reboot";
type Run = (operation: Operation, progress?: Report) => Promise<void>;
type Report = (message: string) => Promise<void>;
interface UpdateOptions {
  confirmed: boolean;
  report: Report;
  announceStatus?: Report;
  announceReboot?: () => Promise<void>;
}

const exec = promisify(execFile);
export const updateCommand = new SlashCommandBuilder().setName("update-system")
  .setDescription("Update managed Docker services and Arch Linux, then reboot")
  .addBooleanOption(o=>o.setName("confirm").setDescription("Confirm updates and a homeserver reboot").setRequired(true));

export const rebootNotice = "rebooting server";

const runWorker: Run = async (operation, report) => {
  const unit = "nambot-server-" + operation;
  const token = randomBytes(10).toString("hex");
  const seen = new Set<string>();
  let poll: Promise<void> | undefined;
  const check = () => poll ??= (async () => {
    try {
      const {stdout} = await exec("/usr/bin/journalctl", [
        "--user", "--user-unit=" + unit + ".service", "--no-pager", "--output=cat",
        "--grep=^NAMBOT_PROGRESS " + token + " ", "--lines=30",
      ], {timeout:3500,maxBuffer:8192});
      const lines = readProgress(stdout,token,seen);
      if (lines.length) await report?.(lines.join("\n"));
    } catch { /* A journal or Discord error must not interrupt the worker. */ }
  })().finally(()=>{poll=undefined;});
  const timer = report && operation === "update" ? setInterval(()=>void check(),5000) : undefined;
  timer?.unref();
  try {
    // systemd owns the worker. The journal keeps raw package and Docker output local.
    await exec("/usr/bin/systemd-run", [
      "--user", "--wait", "--collect", "--quiet",
      "--unit=" + unit, "--property=Type=exec",
      "--setenv=NAMBOT_PROGRESS_ID=" + token,
      "/usr/local/libexec/nambot-update-server", operation,
    ], {maxBuffer:16_384});
  } finally {
    if (timer) {
      clearInterval(timer);
      await poll;
      await check();
    }
  }
};

interface RebootMarker {
  bootId: string;
  nonce: string;
  timestamp: number;
}

const bootIdFormat = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const markerLifetime = 2 * 60 * 60 * 1000;

export function createStartupNotice({
  path = resolve("state/server-reboot.json"),
  getBootId = async () => (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim(),
  now = Date.now,
} = {}) {
  let consuming = false;

  async function currentBoot(): Promise<string> {
    const id = await getBootId();
    if (!bootIdFormat.test(id)) throw Error("Invalid boot ID");
    return id;
  }

  async function readMarker(): Promise<RebootMarker | null> {
    let raw: string;
    try { raw = await readFile(path, "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    const m = JSON.parse(raw) as Partial<RebootMarker> | null;
    if (!m?.bootId || !bootIdFormat.test(m.bootId) ||
        !m.nonce || !/^[0-9a-f]{20}$/.test(m.nonce) ||
        typeof m.timestamp !== "number" || !Number.isSafeInteger(m.timestamp)) {
      throw Error("Invalid reboot marker");
    }
    return {bootId: m.bootId, nonce: m.nonce, timestamp: m.timestamp};
  }

  function expired(mark: RebootMarker): boolean {
    return now() - mark.timestamp > markerLifetime;
  }

  async function discard(nonce: string): Promise<void> {
    const previous = await readMarker();
    if (previous?.nonce === nonce) await rm(path, {force: true});
  }

  async function prepare(): Promise<string> {
    const mark: RebootMarker = {
      bootId: await currentBoot(), nonce: randomBytes(10).toString("hex"), timestamp: now(),
    };
    const temp = path + "." + mark.nonce + ".tmp";
    await mkdir(dirname(path), {recursive: true, mode: 0o700});
    try {
      await writeFile(temp, JSON.stringify(mark) + "\n", {flag: "wx", mode: 0o600, flush: true});
      await rename(temp, path);
    } finally {
      await rm(temp, {force: true});
    }
    return mark.nonce;
  }

  async function pending(): Promise<boolean> {
    const mark = await readMarker();
    return mark !== null && !expired(mark);
  }

  async function consume(send: (message: string, nonce: string) => Promise<void>): Promise<boolean> {
    if (consuming) return false;
    consuming = true;
    try {
      const mark = await readMarker();
      if (!mark) return false;
      if (expired(mark)) { await discard(mark.nonce); return false; }
      if (mark.bootId === await currentBoot()) return false;
      await send("server is starting", mark.nonce);
      await discard(mark.nonce);
      return true;
    } finally {
      consuming = false;
    }
  }

  return { prepare, pending, discard, consume };
}

const startupNotice = createStartupNotice();
export const consumeStartupNotice = startupNotice.consume;

async function shutdownScheduled(): Promise<boolean> {
  try {
    await access("/run/systemd/shutdown/scheduled");
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function phaseFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (Number(code) === 72) return "Maintenance preflight failed.";
  if (Number(code) === 73) return "Docker update failed.";
  if (Number(code) === 74) return "Arch package upgrade failed.";
  return "Server maintenance failed.";
}

export function createServerUpdater(
  run: Run = runWorker,
  marker?: Pick<ReturnType<typeof createStartupNotice>, "pending" | "prepare" | "discard">,
  hasScheduledShutdown: () => Promise<boolean> = async () => false,
) {
  let busy = false;

  return async ({confirmed, report, announceReboot, announceStatus}: UpdateOptions): Promise<void> => {
    // A slash interaction expires after 15 minutes; durable command work can outlast it.
    const feedback: Report = async message => { try { await report(message); } catch {} };
    const failure: Report = async message => {
      if (announceStatus) { try { await announceStatus(message); } catch {} }
      await feedback(message);
    };
    if (!confirmed) {
      await feedback("No changes made. Use `/update-system confirm:True` to update running, unpinned Docker services, upgrade Arch, and reboot.");
      return;
    }
    if (busy) {
      await feedback("A server update is already in progress.");
      return;
    }
    busy = true;
    try {
      try {
        if (await marker?.pending() || await hasScheduledShutdown()) {
          await feedback("A server reboot or its startup notice is pending.");
          return;
        }
      } catch {
        await feedback("Cannot verify the prior reboot state. No changes made.");
        return;
      }
      const start = "Server is updating. Pulling updates for running Docker services and upgrading Arch packages. Services may briefly go offline.";
      if (announceStatus) {
        try { await announceStatus(start); } catch {
          await feedback("Could not post the maintenance notice to the server log channel. No changes made.");
          return;
        }
        await feedback(start);
      } else {
        await report(start);
      }
      try {
        await run("update", feedback);
      } catch (error) {
        await failure(phaseFailure(error) + " Some updates may have applied; no reboot was requested. Check the homeserver journal before retrying.");
        return;
      }
      try {
        if (announceReboot) await announceReboot();
        else await report(rebootNotice);
      } catch {
        await failure("Updates finished, but I couldn’t send the reboot notice. No reboot was requested.");
        return;
      }
      let nonce: string | undefined;
      try {
        nonce = await marker?.prepare();
      } catch {
        await failure("Updates finished, but I couldn’t save the reboot state. No reboot was requested.");
        return;
      }
      try {
        await run("reboot");
        await feedback("Updates finished. Reboot is scheduled for one minute from now.");
      } catch {
        if (nonce) await marker?.discard(nonce).catch(() => {});
        await failure("The reboot command did not return successfully. Check the server’s state before retrying.");
      }
    } finally {
      busy = false;
    }
  };
}

export const runServerUpdate = createServerUpdater(runWorker, startupNotice, shutdownScheduled);
