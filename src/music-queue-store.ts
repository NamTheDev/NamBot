import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { INPUT_FORMATS } from "./music-library";
import type { Track } from "./music-library";

export const MAX_QUEUE = 25;

// One ordered snapshot per configured owner, guild and library. No Discord
// connection or host privilege is persisted.
export class MusicQueueStore {
  private readonly db: Database;
  constructor(path: string, private readonly scope: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    chmodSync(path, 0o600);
    this.db.exec("PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; CREATE TABLE IF NOT EXISTS music_queue (scope TEXT PRIMARY KEY, tracks TEXT NOT NULL)");
  }
  load(): Track[] {
    const row = this.db.query<{ tracks: string }, [string]>("SELECT tracks FROM music_queue WHERE scope = ?").get(this.scope);
    if (!row) return [];
    const tracks: unknown = JSON.parse(row.tracks);
    if (!Array.isArray(tracks) || tracks.length > MAX_QUEUE || !tracks.every(t =>
      t && typeof t === "object" && typeof t.id === "string" && /^[a-f0-9]{12}$/.test(t.id) &&
      typeof t.label === "string" && typeof t.path === "string" &&
      (t.source === undefined || t.source === "jellyfin") && typeof t.format === "string" && Object.values(INPUT_FORMATS).includes(t.format))) {
      throw new Error("invalid_saved_music_queue");
    }
    return tracks as Track[];
  }
  save(tracks: readonly Track[]) {
    if (tracks.length > MAX_QUEUE) throw new Error("music_queue_limit");
    this.db.query("INSERT INTO music_queue (scope, tracks) VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET tracks = excluded.tracks")
      .run(this.scope, JSON.stringify(tracks));
  }
  close() { this.db.close(); }
}
