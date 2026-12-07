import { expect, test } from "bun:test";
import { deliverMaintenanceNotice, makeMaintenanceNotice } from "./maintenance-notice";

const args = ["meditord", "removed", "retire-meditord-20261207"];
const guild = "111111111111111111";
const channel = "222222222222222222";
const id = "333333333333333333";

test("uses only fixed text and a stable, mention-free payload", () => {
  const notice = makeMaintenanceNotice(args);
  expect(notice.content).toBe("Homeserver maintenance: MeditorD was removed from the homeserver.");
  expect(notice.allowed_mentions).toEqual({parse: []});
  expect(notice.enforce_nonce).toBe(true);
  expect(notice.nonce).toBe(makeMaintenanceNotice(args).nonce);
  expect(notice.nonce).not.toBe(makeMaintenanceNotice(["meditord","removed","different-event"]).nonce);
});
test("rejects arbitrary input and prototype keys", () => {
  for (const invalid of [["@everyone","removed","test"],["constructor","removed","test"],
    ["meditord","deleted","test"],["meditord","removed","@role"],[...args,"extra"]]) {
    expect(() => makeMaintenanceNotice(invalid)).toThrow();
  }
});
test("never posts to the wrong guild or channel type", async () => {
  for (const target of [{id:channel,guild_id:id,type:0},{id:channel,guild_id:guild,type:1},{id,guild_id:guild,type:0},null]) {
    let called = false;
    await expect(deliverMaintenanceNotice(makeMaintenanceNotice(args), guild, channel,
      async () => target, async () => { called=true; return { id, channel_id: channel }; })).rejects.toThrow();
    expect(called).toBe(false);
  }
});
test("checks Discord receipt and returns its message ID", async () => {
  const lookup = async () => ({id:channel,guild_id:guild,type:0});
  await expect(deliverMaintenanceNotice(makeMaintenanceNotice(args), guild, channel,
    lookup, async () => ({id, channel_id:channel}))).resolves.toBe(id);
  await expect(deliverMaintenanceNotice(makeMaintenanceNotice(args), guild, channel,
    lookup, async () => ({id, channel_id:id}))).rejects.toThrow();
});
