import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { cleanMusicText, type Track } from "./music-library";

export type MusicSource = "youtube" | "jellyfin";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CACHE_MS = 15 * 60_000;
const MAX_TRACKS = 256;
export const youtubeTrackId = (videoId: string) =>
  createHash("sha256").update("youtube:" + videoId).digest("hex").slice(0, 12);
export function isYouTubeTrack(track: Track): boolean {
  return track.source === "youtube" && typeof track.videoId === "string" && VIDEO_ID.test(track.videoId)
    && track.id === youtubeTrackId(track.videoId) && track.format === "youtube" && track.path === "";
}
export function youtubeUrl(track: Track): string {
  if (!isYouTubeTrack(track)) throw Error("invalid_youtube_track");
  return "https://www.youtube.com/watch?v=" + track.videoId;
}

export function parseYouTubeSongs(value: unknown): Track[] {
  if (!Array.isArray(value)) throw Error("invalid_youtube_results");
  const found = new Map<string, Track>();
  for (const raw of value.slice(0, 6)) {
    if (!raw || typeof raw !== "object" || typeof raw.videoId !== "string" || !VIDEO_ID.test(raw.videoId)) continue;
    const title = cleanMusicText(raw.title, 135), artist = cleanMusicText(raw.artist, 135), album = cleanMusicText(raw.album, 135);
    if (!title) continue;
    const duration = raw.durationSeconds;
    // Bound playback; streamed live broadcasts and extraordinarily long tracks are not permitted.
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 || duration > 3600) continue;
    const id = youtubeTrackId(raw.videoId);
    found.set(id, { id, source: "youtube", videoId: raw.videoId, path: "", format: "youtube",
      title, artist, album, label: cleanMusicText([artist, title].filter(Boolean).join(" / "), 135), durationSeconds: duration });
  }
  return [...found.values()];
}

export function mediaEnvironment(): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/tmp", LANG: "C.UTF-8",
    PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1" };
}

async function searchSongs(query: string): Promise<unknown> {
  const python = process.env.YTMUSIC_PYTHON || "python3";
  const child = spawn(python, [fileURLToPath(new URL("./youtube-search.py", import.meta.url))],
    { env: mediaEnvironment(), stdio: ["pipe", "pipe", "ignore"] });
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0, done = false;
    const finish = (error?: Error, value?: unknown) => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (error) { child.kill("SIGKILL"); reject(error); } else resolve(value);
    };
    const timer = setTimeout(() => finish(Error("youtube_search_timeout")), 15_000).unref();
    child.stdout.on("data", (buf: Buffer) => {
      size += buf.length;
      if (size > 64 * 1024) finish(Error("youtube_search_limit")); else parts.push(buf);
    });
    child.stdin.on("error", () => finish(Error("youtube_search_unavailable")));
    child.once("error", () => finish(Error("youtube_search_unavailable")));
    child.once("close", code => {
      if (code !== 0) return finish(Error("youtube_search_unavailable"));
      try { finish(undefined, JSON.parse(Buffer.concat(parts).toString("utf8"))); }
      catch { finish(Error("invalid_youtube_results")); }
    });
    child.stdin.end(JSON.stringify(query));
  });
}

export class YouTubeMusicLibrary {
  private readonly tracks = new Map<string, { track: Track; expires: number }>();
  private readonly queries = new Map<string, { tracks: Track[]; expires: number }>();
  private readonly inFlight = new Map<string, Promise<Track[]>>();
  constructor(private readonly lookup = searchSongs, private readonly now = Date.now) {}

  async search(raw: string): Promise<Track[]> {
    const query = cleanMusicText(raw, 120);
    if (!query || raw.length > 120) return [];
    const now = this.now();
    if (/^[a-f0-9]{12}$/.test(query)) {
      const saved = this.tracks.get(query);
      return saved && saved.expires > now ? [saved.track] : [];
    }
    const key = query.toLowerCase();
    const cached = this.queries.get(key);
    if (cached && cached.expires > now) return cached.tracks;
    const running = this.inFlight.get(key);
    if (running) return running;
    if (this.inFlight.size >= 3) throw Error("youtube_search_busy");
    const task = this.lookup(query).then(parseYouTubeSongs).then(tracks => {
      const now = this.now();
      for (const track of tracks) {
        this.tracks.delete(track.id);
        this.tracks.set(track.id, { track, expires: now + CACHE_MS });
      }
      while (this.tracks.size > MAX_TRACKS) this.tracks.delete(this.tracks.keys().next().value!);
      this.queries.delete(key);
      this.queries.set(key, { tracks, expires: now + 30_000 });
      while (this.queries.size > 48) this.queries.delete(this.queries.keys().next().value!);
      return tracks;
    }).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, task);
    return task;
  }
}

export function youtubeDlArgs(track: Track): string[] {
  return ["--ignore-config", "--no-cache-dir", "--no-playlist", "--no-progress", "--no-warnings",
    "--socket-timeout", "10", "--retries", "1", "--fragment-retries", "1",
    "-f", "bestaudio", "-o", "-", "--", youtubeUrl(track)];
}
