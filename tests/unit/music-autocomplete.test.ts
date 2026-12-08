import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { MusicLibrary, parseProbeTags, scanMusic, type Track } from "../../src/music-library";
import { musicChoices } from "../../src/music-autocomplete";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "nambot-index-fixture-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function waitUntil(ok: () => boolean) {
  const deadline = performance.now() + 1_500;
  while (!ok() && performance.now() < deadline) await Bun.sleep(5);
  expect(ok()).toBe(true);
}

test("serves filename choices without waiting for tags, then finds tags by title, album, or artist", async () => {
  const albumDirectory = join(root, "Path Artist", "Path Album");
  await mkdir(albumDirectory, { recursive: true });
  await writeFile(join(albumDirectory, "01 - Path Song.flac"), "fixture");
  const [raw] = await scanMusic(root);
  let started = 0, allowTags!: () => void;
  const paused = new Promise<void>(resolve => { allowTags = resolve; });
  const library = new MusicLibrary(root, async () => {
    started++;
    await paused;
    return { title: "Đường Về", artist: "Thanh Tĩnh", album: "Tuyển Tập" };
  });
  expect(musicChoices(library.cachedTracks(), "")).toEqual([]);
  library.warm();
  library.warm();
  try {
    expect((await library.search("path song"))[0]?.id).toBe(raw!.id);
    await waitUntil(() => started === 1);
    expect(musicChoices(library.cachedTracks(), "path song")).toEqual([
      { name: "Path Song — Path Artist · Path Album", value: raw!.id },
    ]);
  } finally {
    allowTags();
  }
  await waitUntil(() => library.cachedTracks()[0]?.title === "Đường Về");
  const expected = [{ name: "Đường Về — Thanh Tĩnh · Tuyển Tập", value: raw!.id }];
  expect(musicChoices(library.cachedTracks(), "duong ve")).toEqual(expected);
  expect(musicChoices(library.cachedTracks(), "thanh tinh")).toEqual(expected);
  expect(musicChoices(library.cachedTracks(), "tuyen tap")).toEqual(expected);
  expect((await library.search(raw!.id)).map(track => track.title)).toEqual(["Đường Về"]);
});

test("re-probes only changed files and removes deleted tracks on refresh", async () => {
  const old = join(root, "old.mp3"), changed = join(root, "changed.mp3"), removed = join(root, "removed.mp3");
  for (const file of [old, changed, removed]) await writeFile(file, "old");
  const probes = new Map<string, number>();
  let time = 0;
  const library = new MusicLibrary(root, async file => {
    const name = basename(file);
    const count = (probes.get(name) ?? 0) + 1;
    probes.set(name, count);
    return { title: name + "-" + count };
  }, () => time);
  library.warm();
  await waitUntil(() => library.cachedTracks().every(track => track.title?.endsWith("-1")) && library.cachedTracks().length === 3);
  await writeFile(changed, "different size");
  await rm(removed);
  time += 61_000;
  library.warm();
  await waitUntil(() => library.cachedTracks().some(track => track.title === "changed.mp3-2"));
  expect(probes.get("old.mp3")).toBe(1);
  expect(probes.get("removed.mp3")).toBe(1);
  expect(library.cachedTracks().map(track => track.title).sort()).toEqual(["changed.mp3-2", "old.mp3-1"]);
});

test("autocomplete ranks an exact title, uses only opaque IDs, and bounds the choices and their names", () => {
  const tracks: Track[] = Array.from({ length: 40 }, (_, ix) => ({
    id: ix.toString(16).padStart(12, "0"), label: "match recording " + ix, title: "match recording " + ix,
    album: "Test album", artist: "Synthetic Artist", path: "/do not expose/" + ix, format: "mp3",
  }));
  tracks.push({ id: "abcdef123456", label: "match", path: "/never expose/path", format: "mp3",
    title: "match", artist: "👩".repeat(100) + "\nprivate" });
  const choices = musicChoices(tracks, "match");
  expect(choices).toHaveLength(25);
  expect(choices[0]?.value).toBe("abcdef123456");
  expect(choices.every(choice => choice.name.length <= 100 && /^[a-f0-9]{12}$/.test(choice.value))).toBe(true);
  expect(choices.every(choice => !/[\uD800-\uDBFF]$/u.test(choice.name))).toBe(true);
  expect(JSON.stringify(choices)).not.toContain("/never expose/path");
  expect(musicChoices(tracks, "")).toHaveLength(25);
  expect(musicChoices(tracks, "x".repeat(121))).toEqual([]);
});

test("reads the precise tags without using a file or encoder creation timestamp", () => {
  const parsed=parseProbeTags(JSON.stringify({format:{duration:"491.2",tags:{
    TITLE:"Title", ARTIST:"Band", ALBUM:"Album", ALBUM_ARTIST:"Different credits",
    COMPOSER:"Composer", GENRE:"Genre", DATE:"1993-4-20", RELEASE_DATE:"1993-04-22",
    recording_date:"1992-11-04T12:00:00Z", originaldate:"1992", creation_time:"2026-12-09T01:00:00Z",
  }}}));
  expect(parsed).toMatchObject({title:"Title",artist:"Band",album:"Album",albumArtist:"Different credits",
    composer:"Composer",genre:"Genre",durationSeconds:491.2,taggedDate:"1993-04-20",releaseDate:"1993-04-22",
    recordedDate:"1992-11-04",originalReleaseDate:"1992",year:1993});
  expect(parseProbeTags(JSON.stringify({format:{tags:{release_date:"2023-02-29",recorded_date:"2024-04-31",creation_time:"2026-12-09",date:"1993"}}})))
    .toEqual({taggedDate:"1993",year:1993});
  expect(parseProbeTags(JSON.stringify({format:{tags:{date:"1993-04",recorded_date:"2024-02-29"}}})))
    .toEqual({taggedDate:"1993-04",recordedDate:"2024-02-29",year:1993});
});
