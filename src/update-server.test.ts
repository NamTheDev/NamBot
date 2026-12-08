import { formatBootSummary, formatSystemOperation, updateCommand } from "./update-server";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { createServerUpdater, createStartupNotice, rebootNotice } from "./update-server";

test("maintenance requires explicit confirmation", async () => {
  const messages: string[] = [];
  const update = createServerUpdater(async () => { throw Error("must not run"); });
  await update({ confirmed: false, report: async m => { messages.push(m); }});
  expect(messages).toHaveLength(1);
  expect(messages[0]).toBe("No changes made.");
});

test("reboots only after successful updates and an accepted private notice", async () => {
  const order: string[] = [];
  expect(rebootNotice).toBe("rebooting server");
  const update = createServerUpdater(async phase => { order.push(phase); });
  await update({ confirmed: true, report: async () => { order.push("progress"); },
    announceReboot: async () => { order.push(rebootNotice); }});
  expect(order).toEqual(["progress", "update", "rebooting server", "reboot", "progress"]);
});

test("the exact pre-reboot text is also sent through the default reporter", async () => {
  const order: string[] = [];
  const update = createServerUpdater(async phase => { order.push(phase); });
  await update({ confirmed: true, report: async m => { order.push(m); }});
  expect(order.slice(1,4)).toEqual(["update", "rebooting server", "reboot"]);
  expect(order.at(-1)).toContain("scheduled");
});

test("does not reboot on an update or a notice failure, or expose worker errors", async () => {
  for (const failing of ["update", "notice"] as const) {
    const operations: string[] = [];
    const messages: string[] = [];
    const update = createServerUpdater(async phase => {
      operations.push(phase);
      if (failing === phase) throw Error("local details");
    });
    await update({ confirmed: true, report: async m => { messages.push(m); },
      announceReboot: async () => { throw Error("local details"); }});
    expect(operations).toEqual(["update"]);
    expect(messages.at(-1)?.toLowerCase()).toContain("no reboot");
    expect(messages.join()).not.toContain("local details");
  }
});

test("rejects concurrent requests while preserving the first request", async () => {
  const gotUpdate = deferred();
  const unlock = deferred();
  const operations: string[] = [];
  const messages: string[] = [];
  const update = createServerUpdater(async phase => {
    operations.push(phase);
    if (phase === "update") { gotUpdate.resolve(); await unlock.promise; }
  });
  const first = update({ confirmed: true, report: async m => { messages.push(m); }});
  await gotUpdate.promise;
  await update({ confirmed: true, report: async m => { messages.push(m); }});
  expect(messages.at(-1)).toContain("already in progress");
  unlock.resolve();
  await first;
  expect(operations).toEqual(["update", "reboot"]);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return {promise, resolve};
}

test("durable startup notice waits for a changed boot, retries with the same nonce, and clears after delivery", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nambot-startup-test-"));
  const path = join(dir, "reboot.json");
  let boot = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const marker = createStartupNotice({path, getBootId: async () => boot});
  const delivered: string[] = [];
  try {
    const nonce = await marker.prepare();
    expect(await marker.pending()).toBe(true);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await marker.consume(async () => { throw Error("same boot"); })).toBe(false);
    boot = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    await expect(marker.consume(async (msg, actualNonce) => {
      expect(msg).toBe("server is starting");
      expect(actualNonce).toBe(nonce);
      throw Error("Discord rejected");
    })).rejects.toThrow("Discord rejected");
    expect(await marker.consume(async (msg, actualNonce) => { delivered.push(msg, actualNonce); })).toBe(true);
    expect(delivered).toEqual(["server is starting", nonce]);
    expect(await marker.pending()).toBe(false);
    expect(await marker.consume(async () => { throw Error("must not send again"); })).toBe(false);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test("removes a reboot marker if request fails", async () => {
  const phases: string[] = [];
  const update = createServerUpdater(async operation => {
    phases.push(operation);
    if (operation === "reboot") throw Error("failed");
  }, {
    pending: async () => false,
    prepare: async () => { phases.push("prepare"); return "nonce"; },
    discard: async nonce => { phases.push("discard:" + nonce); },
  });
  await update({confirmed: true, report: async () => {}, announceReboot: async () => { phases.push("notice"); }});
  expect(phases).toEqual(["update", "notice", "prepare", "reboot", "discard:nonce"]);
});


test("scheduled shutdown and startup markers prevent a new update", async () => {
  for (const existingMarker of [false, true]) {
    const messages: string[] = [];
    const update = createServerUpdater(async () => { throw Error("must not run"); }, {
      pending: async () => existingMarker,
      prepare: async () => { throw Error("must not prepare"); },
      discard: async () => { throw Error("must not discard"); },
    }, async () => !existingMarker);
    await update({confirmed: true, report: async m => { messages.push(m); }});
    expect(messages).toEqual(["A server reboot or its startup notice is pending."]);
  }
});

test("reports a phase-specific but sanitized worker failure", async () => {
  const messages: string[] = [];
  const update = createServerUpdater(async () => {
    throw Object.assign(new Error("private output"), {code: 73});
  });
  await update({confirmed: true, report: async m => { messages.push(m); }});
  expect(messages.at(-1)).toStartWith("Docker update failed.");
  expect(messages.join()).not.toContain("private output");
});


test("required lifecycle notice fails closed before invoking the worker", async () => {
  const statuses: string[] = [];
  const replies: string[] = [];
  let called = false;
  const update = createServerUpdater(async () => { called = true; });
  await update({confirmed: true, report: async m => { replies.push(m); },
    announceStatus: async m => { statuses.push(m); throw Error("forbidden"); }});
  expect(called).toBe(false);
  expect(statuses).toHaveLength(1);
  expect(statuses[0]).toStartWith("Server is updating.");
  expect(replies.at(-1)).toContain("No changes made");
});

test("posts a genuine failure even when the original slash reply expired", async () => {
  const statuses: string[] = [];
  const update = createServerUpdater(async () => { throw Object.assign(Error(), {code: 74}); });
  await update({confirmed: true, report: async () => { throw Error("expired"); },
    announceStatus: async m => { statuses.push(m); }});
  expect(statuses).toHaveLength(2);
  expect(statuses[1]).toStartWith("Arch package upgrade failed.");
});



test("Discord exposes the owner-only updater without options", () => {
  const command = updateCommand.toJSON();
  expect(command.name).toBe("update-system");
  expect(command.options ?? []).toHaveLength(0);
  expect(command.description).toContain("reboot the homeserver");
});


test("formats lifecycle posts with the requested label and readable code lines", () => {
  const now = 1796655410999;
  const header = "**[SYSTEM OPERATION]**: <t:1796655410:f>";
  expect(formatSystemOperation("Server is updating.", now)).toBe(
    header + "\n`Server is updating.`");
  expect(formatSystemOperation("Server is updated.\r\n\r\nJellyfin: running healthy", now)).toBe(
    header + "\n`Server is updated.`\n`Jellyfin: running healthy`");
  expect(formatSystemOperation("escaped `input`", now)).toBe(
    header + "\n`escaped ’input’`");
});


test("post-reboot completion shows only the timestamp, result, and uptime", () => {
  expect(formatSystemOperation(formatBootSummary(59), 1796655410000)).toBe(
    "**[SYSTEM OPERATION]**: <t:1796655410:f>\n`Server is updated. NamBot is back online. Server uptime: under a minute.`");
  expect(formatBootSummary(180)).toEndWith("Server uptime: 3 min.");
});
