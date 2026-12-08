import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTracks, MusicLibrary, scanMusic, validateTrack } from "../../src/music-library";
import { musicCommand } from "../../src/music-command";
import { ffmpegArgs, MusicVoice } from "../../src/music-voice";

let folder: string;
let root: string;
async function track(path: string) {
  const target = join(root, path);
  const directory = target.slice(0, target.lastIndexOf("/"));
  await mkdir(directory, { recursive: true });
  await writeFile(target, "test");
  return target;
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "nambot-music-"));
  root = join(folder, "Music");
  await mkdir(root);
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe("Jellyfin music", () => {
  test("indexes artist/album titles, AAC and other common audio files, not artwork", async () => {
    await track("Artist/Album/01 - First Song.m4a");
    await track("Artist/Album/02 - Second Song.FLAC");
    await track("Artist/Album/folder.jpg");
    expect((await scanMusic(root)).map(t => [t.label, t.format])).toEqual([
      ["Artist / Album / First Song", "mov"], ["Artist / Album / Second Song", "flac"],
    ]);
  });
  test("ignores hidden files, directory symlinks, and audio file symlinks", async () => {
    const out = join(folder, "outside.m4a");
    await writeFile(out, "not allowed");
    await track(".private/hidden.mp3");
    await symlink(out, join(root, "wrong.m4a"));
    await symlink(folder, join(root, "outside"));
    expect(await scanMusic(root)).toEqual([]);
    await expect(validateTrack(root, { id: "1", label: "outside", path: out, format: "mov" })).rejects.toThrow("track_unavailable");
  });
  test("checks real containment again at playback after a file is replaced", async () => {
    const location = await track("normal.m4a");
    const entry = (await scanMusic(root))[0]!;
    expect(await validateTrack(root, entry)).toBe(location);
    await rm(location);
    const out = join(folder, "outside.m4a");
    await writeFile(out, "outside");
    await symlink(out, location);
    await expect(validateTrack(root, entry)).rejects.toThrow("track_unavailable");
  });
  test("ranks titles, matches artist words without accents, and supports stable exact IDs", async () => {
    await track("Tĩnh/Album/01 - Hello.m4a");
    await track("Other/Album/02 - Hello Live.m4a");
    const indexed = await scanMusic(root);
    const results = findTracks(indexed, "hello");
    expect(results[0]?.label).toBe("Tĩnh / Album / Hello");
    expect(findTracks(indexed, "tinh hello")).toEqual([results[0]!]);
    expect(findTracks(indexed, results[1]!.id)).toEqual([results[1]!]);
    expect(findTracks(indexed, "../../etc")).toEqual([]);
    expect(findTracks(indexed, " ")).toEqual([]);
    expect((await scanMusic(root)).map(t => t.id)).toEqual(indexed.map(t => t.id));
  });
  test("disables an unset library without probing the working directory", async () => {
    await expect(new MusicLibrary(undefined).search("hello")).rejects.toThrow("music_not_configured");
    await expect(scanMusic(".")).rejects.toThrow("invalid_music_directory");
  });
  test("exposes the intended subcommands and a harmless empty playback state", () => {
    expect(musicCommand.toJSON().options?.map(o => o.name)).toEqual(["search", "play", "queue", "skip", "listen", "stop"]);
    const voice = new MusicVoice(root);
    expect(voice.snapshot()).toEqual({ current: undefined, queue: [] });
    expect(voice.skip()).toBe(false);
    expect(voice.stop()).toBe(false);
  });
  test("passes an absolute filename as an argument and configures local Opus output", () => {
    const file = "/Music/with spaces and 'quotes'.m4a";
    const argv = ffmpegArgs(file, "mov");
    expect(argv[argv.indexOf("-i") + 1]).toBe(file);
    expect(argv[argv.indexOf("-protocol_whitelist") + 1]).toBe("file,pipe");
    expect(argv.slice(-3)).toEqual(["-f", "opus", "pipe:1"]);
  });
});
