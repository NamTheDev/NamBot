import { MusicPolicy, bit } from "./policy/decisions";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";

export const INPUT_FORMATS: Readonly<Record<string, string>> = {
  ".m4a": "mov", ".mp3": "mp3", ".flac": "flac", ".ogg": "ogg",
  ".opus": "ogg", ".wav": "wav", ".aac": "aac",
};

type Tags = {
  title?: string; artist?: string; album?: string; albumArtist?: string; composer?: string; genre?: string;
  durationSeconds?: number; year?: number; disc?: number; trackNumber?: number;
  taggedDate?: string; releaseDate?: string; recordedDate?: string; originalReleaseDate?: string;
};
export type Track = Tags & { id: string; label: string; path: string; format: string; source?: "youtube" | "jellyfin"; videoId?: string };

function within(root: string, target: string) {
  const below = relative(root, target);
  return below !== "" && !isAbsolute(below) && below !== ".." && !below.startsWith(".." + sep);
}

export async function validateTrack(root: string, track: Track) {
  if (track.source === "youtube") throw new Error("track_unavailable");
  const file = await realpath(track.path);
  if (!within(await realpath(root), file) || !(await stat(file)).isFile()) throw new Error("track_unavailable");
  return file;
}

export function cleanMusicText(value: unknown, length: number) {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim()
    .slice(0, length).replace(/[\uD800-\uDBFF]$/u, "").trimEnd() : "";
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
      const parents = local.split(sep).slice(0, -1);
      const stem = basename(entry.name, extname(entry.name));
      const title = cleanMusicText(stem.replace(/^\d{1,3}\s*[-_.]\s*/, ""), 135) || "Untitled";
      const artist = cleanMusicText(parents.length >= 2 ? parents.at(-2) : parents[0], 135);
      const album = cleanMusicText(parents.length >= 2 ? parents.at(-1) : undefined, 135);
      const label = cleanMusicText([...parents, title].join(" / "), 135) || "Untitled";
      tracks.push({ id: createHash("sha256").update(local).digest("hex").slice(0, 12),
        label, path: target, format, title, ...(artist ? { artist } : {}), ...(album ? { album } : {}) });
    }
  }
  return tracks.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

function normalized(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/g, "d").trim();
}
const searchCache = new WeakMap<Track, { title: string; searchable: string }>();
function searchText(track: Track) {
  let cached = searchCache.get(track);
  if (!cached) {
    const title = normalized(track.title ?? track.label.split(" / ").at(-1) ?? "");
    cached = { title, searchable: normalized([track.label, track.title, track.artist, track.album].filter(Boolean).join(" ")) };
    searchCache.set(track, cached);
  }
  return cached;
}

export function findTracks(tracks: readonly Track[], query: string, limit = Infinity): Track[] {
  const term = normalized(query);
  if (!term || limit <= 0) return [];
  const byId = tracks.find(track => track.id === term);
  if (byId) return [byId];
  const words = term.split(/\s+/);
  const buckets = new Map<number, Track[]>();
  for (const track of tracks) {
    const { searchable, title } = searchText(track);
    if (!words.every(word => searchable.includes(word))) continue;
    const score = MusicPolicy.music_score(bit(title === term), bit(title.includes(term)), bit(searchable.includes(term)));
    const candidates = buckets.get(score) ?? [];
    if (candidates.length < limit) {
      candidates.push(track);
      buckets.set(score, candidates);
    }
  }
  const match: Track[] = [];
  for (const score of [...buckets.keys()].sort((a, b) => b - a)) {
    const added = buckets.get(score)!;
    for (const track of added) {
      match.push(track);
      if (match.length >= limit) return match;
    }
  }
  return match;
}

const DATE_TAGS = {
  release: ["release_date", "releasedate", "date_released", "release_time"],
  recorded: ["recording_date", "recordingdate", "recorded_date", "recordeddate", "date_recorded", "recording_time"],
  original: ["originaldate", "original_date", "original_release_date", "originalreleasedate"],
};
const TAG_FIELDS = ["title", "artist", "album", "album_artist", "albumartist", "composer", "genre", "date", "year",
  ...Object.values(DATE_TAGS).flat(), "disc", "discnumber", "track", "tracknumber"];
const tagNumber = (value: string | undefined) => Number(value?.match(/^(\d{1,3})(?:\s*\/\s*\d{1,3})?$/)?.[1]) || undefined;

function tagDate(value: string | undefined): string | undefined {
  const match=value?.match(/^([1-9]\d{3})(?:([-/.])(\d{1,2})(?:\2(\d{1,2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?)?$/i);
  if(!match)return;
  const [,year,,month,day]=match;
  if(month&&(Number(month)<1||Number(month)>12))return;
  if(day&&(Number(day)<1||Number(day)>new Date(Date.UTC(Number(year),Number(month),0)).getUTCDate()))return;
  return [year,month?.padStart(2,"0"),day?.padStart(2,"0")].filter(Boolean).join("-");
}

export function parseProbeTags(stdout: string): Tags {
  const parsed = JSON.parse(stdout) as { format?: { tags?: unknown; duration?: unknown }; streams?: { tags?: unknown }[] };
  const fields = new Map<string, string>();
  const sources = [parsed?.format?.tags, ...(Array.isArray(parsed?.streams) ? parsed.streams.map(stream => stream?.tags) : [])];
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const [name, raw] of Object.entries(source)) {
      const key = name.toLowerCase();
      if (!TAG_FIELDS.includes(key) || fields.has(key)) continue;
      const value = cleanMusicText(raw, 135);
      if (value) fields.set(key, value);
    }
  }
  const albumArtist = fields.get("album_artist") ?? fields.get("albumartist");
  const title = fields.get("title"), artist = fields.get("artist") ?? albumArtist, album = fields.get("album");
  const composer = fields.get("composer"), genre = fields.get("genre");
  const firstDate = (keys: string[]) => keys.map(key => tagDate(fields.get(key))).find(Boolean);
  const taggedDate = tagDate(fields.get("date"));
  const releaseDate = firstDate(DATE_TAGS.release);
  const recordedDate = firstDate(DATE_TAGS.recorded);
  const originalReleaseDate = firstDate(DATE_TAGS.original);
  const rawDuration = parsed?.format?.duration;
  const duration = typeof rawDuration === "string" && /^\d+(?:\.\d+)?$/.test(rawDuration) ? Number(rawDuration) : NaN;
  const year = Number((releaseDate ?? taggedDate ?? tagDate(fields.get("year")) ?? originalReleaseDate)?.slice(0,4)) || undefined;
  const disc = tagNumber(fields.get("disc") ?? fields.get("discnumber"));
  const trackNumber = tagNumber(fields.get("track") ?? fields.get("tracknumber"));
  return { ...(title ? { title } : {}), ...(artist ? { artist } : {}), ...(album ? { album } : {}),
    ...(albumArtist ? { albumArtist } : {}), ...(composer ? { composer } : {}), ...(genre ? { genre } : {}),
    ...(taggedDate ? { taggedDate } : {}), ...(releaseDate ? { releaseDate } : {}), ...(recordedDate ? { recordedDate } : {}),
    ...(originalReleaseDate ? { originalReleaseDate } : {}),
    ...(Number.isFinite(duration) && duration > 0 && duration <= 86_400 ? { durationSeconds: duration } : {}),
    ...(year ? { year } : {}), ...(disc ? { disc } : {}), ...(trackNumber ? { trackNumber } : {}) };
}

async function readTags(file: string, format: string): Promise<Tags> {
  // Only give the parser one already-open audio file; no network or secondary local files.
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (await realpath("/proc/self/fd/" + handle.fd) !== file || !(await handle.stat()).isFile()) return {};
    const args = ["-v", "error", "-protocol_whitelist", "fd", "-probesize", "131072", "-analyzeduration", "200000",
      "-f", format, "-show_entries", "format=duration:format_tags=" + TAG_FIELDS.join(",") + ":stream_tags=" + TAG_FIELDS.join(","),
      "-of", "json", "-fd", "3", "-i", "fd:"];
    const output = await new Promise<string>(resolve => {
      const child = spawn("ffprobe", args, { stdio: ["ignore", "pipe", "ignore", handle.fd] });
      const chunks: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(() => child.kill("SIGKILL"), 2_500).unref();
      child.stdout!.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= 16 * 1024) chunks.push(chunk);
        else child.kill("SIGKILL");
      });
      child.once("error", () => { clearTimeout(timer); resolve(""); });
      child.once("close", code => {
        clearTimeout(timer);
        resolve(code === 0 && size <= 16 * 1024 ? Buffer.concat(chunks).toString("utf8") : "");
      });
    });
    return output ? parseProbeTags(output) : {};
  } catch { return {}; }
  finally { await handle.close(); }
}

type TagCache = { track: Track; stamp?: string };
const CACHE_MS = 60_000;

export class MusicLibrary {
  private tracks?: Track[];
  private tags = new Map<string, TagCache>();
  private nextScan = 0;
  private loading?: Promise<Track[]>;
  private enriching?: Promise<void>;
  constructor(readonly root: string | undefined,
    private readonly probe: (file: string, format: string) => Promise<Tags> = readTags,
    private readonly now: () => number = Date.now) {}

  cachedTracks(): readonly Track[] { return this.tracks ?? []; }

  warm(): void { void this.refresh()?.catch(() => {}); }

  async search(query: string) {
    if (!this.root) throw new Error("music_not_configured");
    if (this.tracks) {
      this.warm();
      return findTracks(this.tracks, query);
    }
    const loading = this.refresh();
    if (!loading) throw new Error("music_library_unavailable");
    return findTracks(await loading, query);
  }

  private refresh() {
    if (this.loading || this.enriching || !this.root || this.now() < this.nextScan) return this.loading;
    this.nextScan = this.now() + CACHE_MS;
    const root = this.root;
    this.loading = scanMusic(root).then(async scanned => {
      // Publish usable filename choices first; carry forward tags until their stamps are checked.
      const tracks = scanned.map(track => {
        const old = this.tags.get(track.id);
        return old?.track.path === track.path ? old.track : track;
      });
      this.tracks = tracks;
      this.enriching = this.enrich(await realpath(root), scanned, tracks)
        .catch(() => {}).finally(() => { this.enriching = undefined; });
      return tracks;
    }).finally(() => { this.loading = undefined; });
    return this.loading;
  }

  private async enrich(root: string, scanned: Track[], tracks: Track[]) {
    const nextTags = new Map<string, TagCache>();
    for (const [index, initial] of scanned.entries()) {
      try {
        const file = await realpath(initial.path);
        if (!within(root, file) || file !== initial.path) throw new Error("track_unavailable");
        const info = await stat(file);
        if (!info.isFile()) throw new Error("track_unavailable");
        const stamp = [info.size, info.mtimeMs, info.ctimeMs].join(":");
        const previous = this.tags.get(initial.id);
        if (previous?.stamp === stamp && previous.track.path === initial.path) {
          nextTags.set(initial.id, previous);
          continue;
        }
        const tags = await this.probe(file, initial.format);
        const track = { ...initial, ...tags };
        if (tags.title || tags.artist || tags.album) {
          track.label = cleanMusicText([track.artist, track.album, track.title].filter(Boolean).join(" / "), 135) || initial.label;
        }
        tracks[index] = track;
        nextTags.set(initial.id, { track, stamp });
      } catch {
        tracks[index] = initial;
      }
    }
    this.tags = nextTags;
  }
}
