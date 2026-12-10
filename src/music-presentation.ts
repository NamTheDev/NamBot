import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { AttachmentBuilder, escapeMarkdown } from "discord.js";
import type { APIEmbed } from "discord.js";
import { cleanMusicText, INPUT_FORMATS, validateTrack } from "./music-library";
import type { Track } from "./music-library";

type Action = "playing" | "queued" | "search" | "queue";
type PresentationOptions = { root?: string; position?: number; current?: Track; saved?: boolean };
export type MusicPresentation = { embeds: readonly APIEmbed[]; files?: readonly AttachmentBuilder[] };

const COLORS = { playing: 0x27834d, queued: 0x5268c5, search: 0x5268c5, queue: 0x5268c5 };
const ART_NAME = "music-cover.jpg";
const MAX_IMAGE = 512 * 1024;
const MAX_SOURCE_PIXELS = 4096 * 4096;
const MAX_LOCAL_SOURCE = 12 * 1024 * 1024;
const MAX_RESULTS = 8;
const ART_FILES = [
  ["cover.jpg", "mjpeg"], ["cover.jpeg", "mjpeg"], ["cover.png", "png"],
  ["folder.jpg", "mjpeg"], ["folder.jpeg", "mjpeg"], ["folder.png", "png"],
  ["front.jpg", "mjpeg"], ["front.png", "png"],
  ["Cover.jpg", "mjpeg"], ["Cover.png", "png"], ["Folder.jpg", "mjpeg"], ["Folder.png", "png"],
] as const;
let drawingCover: { key: string; pending: Promise<Buffer | undefined> } | undefined;

function display(value: unknown, max: number): string {
  const text = cleanMusicText(value, max);
  return /^(?:[\\/]|[a-z]:[\\/]|(?:file|https?):\/\/)/i.test(text) ? "" : cleanMusicText(escapeMarkdown(text), max);
}
function title(track: Track) {
  const filename = basename(track.path, extname(track.path));
  return display(track.title, 140) || display(filename, 140) || "Untitled track";
}
function minutes(seconds: number | undefined) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0.5 || seconds > 86_400) return "";
  const n = Math.round(seconds);
  const hours = Math.floor(n / 3600), mins = Math.floor(n / 60) % 60;
  return (hours > 0 ? hours + ":" + String(mins).padStart(2, "0") : String(mins)) + ":" + String(n % 60).padStart(2, "0");
}
function numeric(value: number | undefined, min: number, max: number) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? String(value) : "";
}
function opaqueId(track: Track) {
  return /^[a-f0-9]{12}$/.test(track.id) ? track.id : "";
}
function compact(track: Track): string {
  return [display(track.artist, 120), display(track.album, 120), minutes(track.durationSeconds)].filter(Boolean).join(" · ");
}
type Detail = [label: string, value: string];
function releaseDetails(track: Track, full = false): Detail[] {
  const released = display(track.releaseDate, 10), tagged = display(track.taggedDate, 10);
  const recorded = display(track.recordedDate, 10), original = display(track.originalReleaseDate, 10);
  const main: Detail[] = released ? [["Released", released]]
    : tagged.length > 4 ? [["Tagged date", tagged]] : [["Year", numeric(track.year, 1000, 9999)]];
  if (full) {
    if (released && tagged.length > 4 && tagged !== released && tagged !== recorded && tagged !== original) main.push(["Tagged date", tagged]);
    if (original && original !== released && original !== tagged) main.push(["Original release", original]);
    if (recorded) main.push(["Recorded", recorded]);
  }
  return [...main, ["Disc", numeric(track.disc, 1, 999)], ["Track", numeric(track.trackNumber, 1, 999)]];
}
function formatDetails(rows: readonly Detail[], separator: string): string {
  return rows.filter(([, value]) => value).map(([label, value]) => "**" + label + ":** " + value).join(separator);
}
function metadata(track: Track, position?: number): string {
  const artist = display(track.artist, 135), albumArtist = display(track.albumArtist, 135);
  return formatDetails([
    ["Artist", artist], ["Album", display(track.album, 135)],
    ["Album artist", albumArtist === artist ? "" : albumArtist],
    ["Duration", minutes(track.durationSeconds)], ...releaseDetails(track, true),
    ["Genre", display(track.genre, 135)], ["Composer", display(track.composer, 135)],
    ["Queue position", numeric(position, 1, 25)],
  ], "\n");
}
async function presentCover(embed: APIEmbed, track: Track | undefined, root: string | undefined, topMatch = false): Promise<MusicPresentation> {
  const cover = root && track ? await albumCover(root, track) : undefined;
  if (!cover) return { embeds: [embed] };
  embed.image = { url: "attachment://" + ART_NAME };
  if (topMatch) embed.description += "\n\n*Cover shown for the top match.*";
  return { embeds: [embed], files: [new AttachmentBuilder(cover, { name: ART_NAME, description: "Album cover" })] };
}

async function decodeCover(file: string, input: string, decoder?: string): Promise<Buffer | undefined> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!handle) return;
  try {
    // Reject a replaced/symlink target; ffmpeg can see only the checked read-only descriptor.
    const info = await handle.stat();
    if (await realpath("/proc/self/fd/" + handle.fd) !== file || !info.isFile() ||
      (decoder && info.size > MAX_LOCAL_SOURCE)) return;
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-max_alloc", "33554432", "-filter_threads", "1",
      "-threads", "1", "-max_pixels", String(MAX_SOURCE_PIXELS), "-protocol_whitelist", "fd", "-probesize", "262144",
      "-analyzeduration", "200000", "-f", input, ...(decoder ? ["-c:v", decoder] : []), "-fd", "3", "-i", "fd:",
      "-map", decoder ? "0:v:0" : "0:v:disp:attached_pic:0", "-an", "-sn", "-dn", "-frames:v", "1",
      "-vf", "scale=w='min(512,iw)':h='min(512,ih)':force_original_aspect_ratio=decrease",
      "-map_metadata", "-1", "-c:v", "mjpeg", "-q:v", "4", "-threads", "1",
      "-f", "image2pipe", "pipe:1"];
    return await new Promise<Buffer | undefined>(resolve => {
      const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore", handle.fd] });
      const chunks: Buffer[] = [];
      let size = 0;
      const timeout = setTimeout(() => child.kill("SIGKILL"), 1_800).unref();
      child.stdout!.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_IMAGE) chunks.push(chunk);
        else child.kill("SIGKILL");
      });
      child.once("error", () => { clearTimeout(timeout); resolve(undefined); });
      child.once("close", code => {
        clearTimeout(timeout);
        if (code !== 0 || size < 4 || size > MAX_IMAGE) return resolve(undefined);
        const image = Buffer.concat(chunks);
        resolve(image[0] === 0xff && image[1] === 0xd8 && image.at(-2) === 0xff && image.at(-1) === 0xd9 ? image : undefined);
      });
    });
  } catch { return; }
  finally { await handle.close().catch(() => {}); }
}

async function albumCover(root: string, track: Track): Promise<Buffer | undefined> {
  if (!Object.values(INPUT_FORMATS).includes(track.format)) return;
  // A private reply and its voice-chat notice can share one checked decode.
  const key = JSON.stringify([root, track.path, track.format]);
  if (drawingCover) return drawingCover.key === key ? drawingCover.pending : undefined;
  const active = { key, pending: readAlbumCover(root, track) };
  drawingCover = active;
  try { return await active.pending; }
  finally { if (drawingCover === active) drawingCover = undefined; }
}

async function readAlbumCover(root: string, track: Track): Promise<Buffer | undefined> {
  try {
    const file = await validateTrack(root, track);
    if (file !== track.path || INPUT_FORMATS[extname(file).toLowerCase()] !== track.format) return;
    const embedded = await decodeCover(file, track.format);
    if (embedded) return embedded;
    // Same album only, fixed filenames, no walking or following links out of the library.
    for (const [name, decoder] of ART_FILES) {
      const art = join(dirname(file), name);
      const canonical = await realpath(art).catch(() => undefined);
      if (canonical !== art) continue;
      return await decodeCover(art, "image2pipe", decoder);
    }
  } catch { return; }
}

export async function musicPresentation(action: Action, tracks: readonly Track[], options: PresentationOptions = {}): Promise<MusicPresentation> {
  const color = COLORS[action], first = tracks[0];
  if (first && (action === "playing" || action === "queued" || (action === "search" && tracks.length === 1))) {
    const description = metadata(first, action === "queued" ? options.position : undefined);
    const id = opaqueId(first);
    return presentCover({
      author: { name: action === "search" ? "Search result" : action === "playing" ? "Now playing" : "Added to queue" },
      title: title(first), color,
      ...(description ? { description } : {}),
      ...(id ? { footer: { text: "Track ID: " + id } } : {}),
    }, first, options.root);
  }
  if (action === "search" || action === "queue") {
    const search = action === "search", current = options.current, total = tracks.length;
    const noun = search ? total === 1 ? "match" : "matches" : "queued";
    const count = total + " " + noun + (total > MAX_RESULTS ? " · showing first " + MAX_RESULTS : "");
    const blocks: string[] = [];
    if (search) blocks.push("**" + count + "**\nChoose a result in `/music play`, or use its track ID.");
    else {
      if (current) blocks.push(["**Now playing**", title(current), compact(current)].filter(Boolean).join("\n"));
      if (total) blocks.push(options.saved ? "**Saved queue · " + count + "**\nUse `/music resume` to continue." : "**Up next · " + count + "**");
      else blocks.push(current ? "Nothing queued." : "Nothing is playing or queued.");
    }
    for (const [index, track] of tracks.slice(0, MAX_RESULTS).entries()) {
      const id = search ? opaqueId(track) : "";
      const detail = compact(track);
      const release = search ? formatDetails(releaseDetails(track), " · ") : "";
      blocks.push(["**" + (index + 1) + ". " + title(track) + "**", detail, release,
        id ? "Track ID: `" + id + "`" : ""].filter(Boolean).join("\n"));
    }
    const embed: APIEmbed = { title: search ? "Music search results" : "Music queue", color, description: blocks.join("\n\n") };
    // Decode at most one cover for a search response; the note identifies it in multi-result lists.
    return search ? presentCover(embed, first, options.root, total > 1) : { embeds: [embed] };
  }
  return { embeds: [] };
}
