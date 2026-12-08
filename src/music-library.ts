import { Policy, bit } from "./policy/decisions";
import { createHash } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";

export const INPUT_FORMATS: Readonly<Record<string, string>> = {
  ".m4a": "mov", ".mp3": "mp3", ".flac": "flac", ".ogg": "ogg",
  ".opus": "ogg", ".wav": "wav", ".aac": "aac",
};

export type Track = { id: string; label: string; path: string; format: string };

function within(root: string, target: string) {
  const below = relative(root, target);
  return below !== "" && !isAbsolute(below) && below !== ".." && !below.startsWith(".." + sep);
}

export async function validateTrack(root: string, track: Track) {
  const file = await realpath(track.path);
  if (!within(await realpath(root), file) || !(await stat(file)).isFile()) throw new Error("track_unavailable");
  return file;
}

export async function scanMusic(directory: string): Promise<Track[]> {
  if (!isAbsolute(directory)) throw new Error("invalid_music_directory");
  const root = await realpath(directory);
  const tracks: Track[] = [];
  const directories = [{ path: root, depth: 0 }];
  let entriesSeen = 0;
  while (directories.length) {
    const { path, depth } = directories.pop()!;
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (++entriesSeen > 100_000) throw new Error("music_index_limit");
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const target = join(path, entry.name);
      if (entry.isDirectory() && depth < 16) directories.push({ path: target, depth: depth + 1 });
      const ext = extname(entry.name).toLowerCase();
      const format = INPUT_FORMATS[ext];
      if (!entry.isFile() || typeof format !== "string") continue;
      const local = relative(root, target);
      const segments = local.split(sep);
      const title = basename(entry.name, extname(entry.name)).replace(/^\d{1,3}\s*[-_.]\s*/, "");
      const label = [...segments.slice(0, -1), title].join(" / ").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 135);
      tracks.push({ id: createHash("sha256").update(local).digest("hex").slice(0, 12), label, path: target, format });
    }
  }
  return tracks.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

const normalized = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();

export function findTracks(tracks: readonly Track[], query: string): Track[] {
  const term = normalized(query);
  if (!term) return [];
  const byId = tracks.find(track => track.id === term);
  if (byId) return [byId];
  const words = term.split(/\s+/);
  const matched: {track: Track; score: number}[] = [];
  for (const track of tracks) {
    const label = normalized(track.label);
    if (!words.every(word=>label.includes(word))) continue;
    const title = label.split(" / ").at(-1);
    matched.push({track, score:Policy.music_score(bit(title===term),bit(title?.includes(term)??false),bit(label.includes(term)))});
  }
  return matched.sort((a, b) => b.score - a.score).map(item => item.track);
}

export class MusicLibrary {
  private cache?: { until: number; tracks: Track[] };
  private loading?: Promise<Track[]>;
  constructor(readonly root: string | undefined) {}
  async search(query: string) {
    if (!this.root) throw new Error("music_not_configured");
    if (this.cache && Date.now() < this.cache.until) return findTracks(this.cache.tracks, query);
    this.loading ??= scanMusic(this.root).then(tracks => {
      this.cache = { until: Date.now() + 60_000, tracks };
      return tracks;
    }).finally(() => { this.loading = undefined; });
    return findTracks(await this.loading, query);
  }
}
