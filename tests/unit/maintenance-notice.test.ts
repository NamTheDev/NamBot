import { expect, test } from "bun:test";
import { deliverMaintenanceNotice, makeMaintenanceNotice } from "../../src/maintenance-notice";

const makeNotice = (input: string[]) => makeMaintenanceNotice(input, 90123);
const args = ["meditord", "removed", "retire-meditord-20261207"];
const guild = "111111111111111111";
const channel = "222222222222222222";
const id = "333333333333333333";

test("uses only fixed text and a stable, mention-free payload", () => {
  const notice = makeNotice(args);
  expect(notice.content).toBe("**Homeserver maintenance**\nOperation: MeditorD was removed from the homeserver.\nResult: Verified complete\nServer uptime: 1d 1h 2m");
  expect(notice.content).not.toContain("Error:");
  expect(notice.allowed_mentions).toEqual({parse: []});
  expect(notice.enforce_nonce).toBe(true);
  expect(notice.nonce).toBe(makeNotice(args).nonce);
  expect(notice.nonce).not.toBe(makeNotice(["meditord","removed","different-event"]).nonce);
});
test("rejects arbitrary input and prototype keys", () => {
  for (const invalid of [["@everyone","removed","test"],["constructor","removed","test"],
    ["meditord","deleted","test"],["meditord","removed","@role"],[...args,"extra"]]) {
    expect(() => makeNotice(invalid)).toThrow();
  }
});
test("never posts to the wrong guild or channel type", async () => {
  for (const target of [{id:channel,guild_id:id,type:0},{id:channel,guild_id:guild,type:1},{id,guild_id:guild,type:0},null]) {
    let called = false;
    await expect(deliverMaintenanceNotice(makeNotice(args), guild, channel,
      async () => target, async () => { called=true; return { id, channel_id: channel }; })).rejects.toThrow();
    expect(called).toBe(false);
  }
});
test("checks Discord receipt and returns its message ID", async () => {
  const lookup = async () => ({id:channel,guild_id:guild,type:0});
  await expect(deliverMaintenanceNotice(makeNotice(args), guild, channel,
    lookup, async () => ({id, channel_id:channel}))).resolves.toBe(id);
  await expect(deliverMaintenanceNotice(makeNotice(args), guild, channel,
    lookup, async () => ({id, channel_id:id}))).rejects.toThrow();
});


test("failed operations include a safe error category but never raw logs", () => {
  const base = ["jellyfin", "failed", "update-jellyfin"];
  const timedOut = makeNotice([...base, "timeout"]);
  expect(timedOut.content).toContain("Result: Failed");
  expect(timedOut.content).toContain("Error: The operation timed out.");
  expect(makeNotice(base).content).toContain("No specific error reason was supplied.");
  expect(timedOut.nonce).toBe(makeNotice(base).nonce);
  expect(() => makeNotice([...base, "password=secret"])).toThrow();
  expect(makeMaintenanceNotice(base, 58).content).toContain("Server uptime: under 1m");
  expect(makeMaintenanceNotice(base, NaN).content).toContain("Server uptime: unavailable");
});
