import { expect, test } from "bun:test";
import { ChannelType, MessageFlags } from "discord.js";
import { add, cancel, edit, history, instant, list, openReminderDb, pause, resume, status, tick } from "./reminders";
import { ownerDm } from "./reminder-dm";

const NOW = instant("2026-12-05T05:00:00+07:00");
const MIN = 60_000;
const req = (id: string, when: number, repeat = "once") => ({ id, at: new Date(when).toISOString(), message: "Practice drums", repeat });
const testDb = () => openReminderDb(":memory:");

test("strict timestamps, request keys, and idempotent add", () => {
  const db = testDb();
  try {
    expect(instant("2026-12-05T11:00+07:00")).toBe(Date.parse("2026-12-05T04:00Z"));
    expect(() => instant("2026-02-30T11:00+07:00")).toThrow();
    expect(() => instant("2026-12-05T11:00")).toThrow();
    expect(() => add(db, {...req("one", NOW + MIN), recipient: "123"}, NOW)).toThrow();
    expect(add(db, req("one", NOW + MIN), NOW).created).toBe(true);
    expect(add(db, req("one", NOW + MIN), NOW + 2 * MIN).created).toBe(false);
    expect(() => add(db, req("one", NOW + 2 * MIN), NOW)).toThrow();
    expect(() => add(db, req("old", NOW - MIN), NOW)).toThrow();
  } finally { db.close(); }
});

test("edit and cancel never deliver a removed schedule", async () => {
  const db = testDb();
  try {
    add(db, req("one", NOW + MIN), NOW);
    edit(db, { id: "one", message: "Study" }, NOW);
    expect(list(db)[0]?.message).toBe("Study");
    expect(cancel(db, "one").canceled).toBe(true);
    expect(cancel(db, "one").canceled).toBe(false);
    expect((await tick(db, async () => { throw Error("unexpected"); }, NOW + MIN)).sent).toBe(0);
    expect(list(db)).toEqual([]);
  } finally { db.close(); }
});

test("pause suppresses DMs; one-offs wait and recurring occurrences skip", async () => {
  const db = testDb();
  try {
    add(db, req("once", NOW + MIN), NOW);
    add(db, req("daily", NOW + MIN, "daily"), NOW);
    const wake = NOW + 6 * 60 * MIN;
    pause(db, wake, NOW);
    let sends = 0;
    const send = async () => { sends++; };
    expect((await tick(db, send, NOW + MIN)).sent).toBe(0);
    expect(status(db, NOW + 2 * MIN).pausedUntil).toBe(new Date(wake).toISOString());
    expect(await tick(db, send, wake)).toEqual({ sent: 1, skipped: 1, failed: 0, uncertain: 0 });
    expect(sends).toBe(1);
    expect(history(db).find(r => r.id === "daily")?.reason).toBe("quiet_hours");
    expect(list(db)[0]?.at).toBe(new Date(NOW + MIN + 24 * 60 * MIN).toISOString());
  } finally { db.close(); }
});

test("pause can be manually resumed", () => {
  const db = testDb();
  try {
    pause(db, NOW + 60 * MIN, NOW);
    expect(resume(db, NOW + 2 * MIN).resumed).toBe(true);
    expect(status(db, NOW + 2 * MIN).pausedUntil).toBe(null);
  } finally { db.close(); }
});

test("concurrent ticks cannot claim a run twice", async () => {
  const db = testDb();
  try {
    add(db, req("once", NOW + MIN), NOW);
    let unblock!: () => void;
    let sends = 0;
    const send = async () => { sends++; await new Promise<void>(resolve => { unblock = resolve; }); };
    const first = tick(db, send, NOW + MIN);
    expect((await tick(db, send, NOW + MIN)).sent).toBe(0);
    unblock();
    expect((await first).sent).toBe(1);
    expect(sends).toBe(1);
  } finally { db.close(); }
});

test("missed routines are coalesced rather than replayed", async () => {
  const db = testDb();
  try {
    add(db, req("daily", NOW + MIN, "daily"), NOW);
    let sends = 0;
    const send = async () => { sends++; };
    const day = 24 * 60 * MIN;
    expect((await tick(db, send, NOW + 3 * day + 10 * MIN)).sent).toBe(1);
    expect(sends).toBe(1);
    expect(history(db).map(r => r.state)).toContain("skipped");
  } finally { db.close(); }
});

test("uncertain sends are not retried", async () => {
  const db = testDb();
  try {
    add(db, req("once", NOW + MIN), NOW);
    const down = async () => { throw Error("maybe delivered"); };
    expect((await tick(db, down, NOW + MIN)).uncertain).toBe(1);
    expect((await tick(db, down, NOW + 2 * MIN)).uncertain).toBe(0);
    expect(history(db)[0]?.state).toBe("uncertain");
  } finally { db.close(); }
});

test("owner DM uses verified DM channel and suppresses previews and mention pings", async () => {
  const owner = "123456789012345678", dm = "223456789012345678";
  const calls: { route: string; body?: unknown }[] = [];
  const send = ownerDm(owner, "fake-token", {
    post: async (route, options) => {
      calls.push({ route, body: options?.body });
      return calls.length === 1
        ? { id: dm, type: ChannelType.DM, recipients: [{ id: owner }] }
        : { id: "323456789012345678", channel_id: dm };
    },
  });
  await send("@everyone", "nonce");
  expect(calls).toEqual([
    { route: "/users/@me/channels", body: { recipient_id: owner } },
    { route: "/channels/" + dm + "/messages", body: { content: "Reminder: @everyone", allowed_mentions: { parse: [] }, nonce: "nonce", enforce_nonce: true, flags: MessageFlags.SuppressEmbeds } },
  ]);
});

test("wrong DM recipient fails closed without posting", async () => {
  let calls = 0;
  const send = ownerDm("123456789012345678", "fake-token", {
    post: async () => {
      calls++;
      return { id: "223456789012345678", type: ChannelType.DM, recipients: [{ id: "323456789012345678" }] };
    },
  });
  await expect(send("Never posted", "nonce")).rejects.toThrow("unexpected_dm_recipient");
  expect(calls).toBe(1);
});
