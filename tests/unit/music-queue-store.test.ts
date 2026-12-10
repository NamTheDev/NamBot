import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MusicQueueStore, MAX_QUEUE } from "../../src/music-queue-store";
import { MusicVoice } from "../../src/music-voice";
const a = { id: "aaaaaaaaaaaa", label: "A", path: "/Music/a.mp3", format: "mp3" };
const b = { id: "bbbbbbbbbbbb", label: "B", path: "/Music/b.flac", format: "flac" };
test("SQLite preserves order and duplicates across reopen, isolates scopes, and clears explicitly", () => {
  const dir = mkdtempSync(join(tmpdir(), "nambot-queue-"));
  const path = join(dir, "queue.sqlite");
  try {
    const first = new MusicQueueStore(path, "owner/guild/root");
    first.save([a,b,a]);
    expect(() => first.save(Array(MAX_QUEUE+1).fill(a))).toThrow();
    first.close();
    const other = new MusicQueueStore(path, "other");
    expect(other.load()).toEqual([]);
    other.close();
    const second = new MusicQueueStore(path, "owner/guild/root");
    const voice = new MusicVoice("/Music", second);
    expect(voice.snapshot()).toEqual({ current: undefined, queue: [a,b,a] });
    voice.shutdown();
    const third = new MusicQueueStore(path, "owner/guild/root");
    expect(third.load()).toEqual([a,b,a]);
    const restored = new MusicVoice("/Music", third);
    expect(restored.stop()).toBe(true);
    restored.shutdown();
    const last = new MusicQueueStore(path, "owner/guild/root");
    expect(last.load()).toEqual([]);
    last.close();
  } finally { rmSync(dir, {recursive:true,force:true}); }
});

test("active queue mutations persist and an unexpected disconnect preserves them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nambot-queue-"));
  const path = join(dir, "queue.sqlite");
  try {
    const store = new MusicQueueStore(path, "scope");
    const voice = new MusicVoice("/Music", store);
    const session = {
      channel:"voice", guild:"guild", host:"owner", hostGuard:Symbol(),
      ready:true, generation:1, track:a, queue:[] as typeof a[],
      player:{stop:()=>true}, connection:{state:{status:"destroyed"}},
    };
    (voice as unknown as {session:typeof session}).session=session;
    const channel={id:"voice"} as Parameters<MusicVoice["enqueue"]>[0];
    expect(await voice.enqueue(channel,b,{host:"owner"})).toBe("queued");
    expect(await voice.enqueue(channel,b,{host:"owner"})).toBe("queued");
    expect(store.load()).toEqual([b,b]);
    expect(await voice.enqueue({id:"other"} as typeof channel,a,{host:"owner"})).toBe("other-channel");
    voice.voiceStateChanged("guild","bot",null,"bot");
    expect(voice.snapshot()).toEqual({current:undefined,queue:[b,b]});
    expect(store.load()).toEqual([b,b]);
    expect(voice.stop()).toBe(true);
    expect(store.load()).toEqual([]);
    voice.shutdown();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("a full saved queue refuses new Play without dropping existing entries", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nambot-queue-"));
  try {
    const store = new MusicQueueStore(join(dir,"queue.sqlite"),"scope");
    store.save(Array(MAX_QUEUE).fill(a));
    const voice=new MusicVoice("/Music",store);
    const channel={id:"voice"} as Parameters<MusicVoice["enqueue"]>[0];
    expect(await voice.enqueue(channel,b,{host:"owner"})).toBe("full");
    expect(store.load()).toHaveLength(MAX_QUEUE);
    expect(voice.guard("stop")).toBeDefined();
    voice.shutdown();
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
