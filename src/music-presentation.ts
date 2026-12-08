import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { AttachmentBuilder, escapeMarkdown } from "discord.js";
import type { APIEmbed } from "discord.js";
import { cleanMusicText, INPUT_FORMATS, validateTrack } from "./music-library";
import type { Track } from "./music-library";

type Action = "playing" | "queued" | "search" | "queue";
type PresentationOptions = { root?: string; position?: number; current?: Track };
export type MusicPresentation = { embeds: readonly APIEmbed[]; files?: readonly AttachmentBuilder[] };

const COLORS = { playing: 0x27834d, queued: 0x5268c5, search: 0x5268c5, queue: 0x5268c5 };
const ART_NAME = "music-cover.jpg";
const MAX_IMAGE = 512 * 1024;
const MAX_LOCAL_SOURCE = 12 * 1024 * 1024;
const MAX_RESULTS = 8;
const ART_FILES = [
  ["cover.jpg", "mjpeg"], ["cover.jpeg", "mjpeg"], ["cover.png", "png"],
  ["folder.jpg", "mjpeg"], ["folder.jpeg", "mjpeg"], ["folder.png", "png"],
  ["front.jpg", "mjpeg"], ["front.png", "png"],
  ["Cover.jpg", "mjpeg"], ["Cover.png", "png"], ["Folder.jpg", "mjpeg"], ["Folder.png", "png"],
] as const;
let drawingCover = false;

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
function compact(track: Track, separator = " · "): string {
  return [display(track.artist, 120), display(track.album, 120), minutes(track.durationSeconds)].filter(Boolean).join(separator);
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
      "-threads", "1", "-max_pixels", "4194304", "-protocol_whitelist", "fd", "-probesize", "262144",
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
  if (drawingCover || !Object.values(INPUT_FORMATS).includes(track.format)) return;
  drawingCover = true;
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
  finally { drawingCover = false; }
}

export async function musicPresentation(action: Action, tracks: readonly Track[], options: PresentationOptions = {}): Promise<MusicPresentation> {
  const color = COLORS[action];
  const first = tracks[0];
  if ((action === "playing" || action === "queued") && first) {
    const fields: NonNullable<APIEmbed["fields"]> = [];
    const add = (name: string, value: string) => { if (value) fields.push({ name, value, inline: true }); };
    add("Artist", display(first.artist, 135));
    add("Album", display(first.album, 135));
    add("Duration", minutes(first.durationSeconds));
    add("Year", numeric(first.year, 1000, 9999));
    add("Disc", numeric(first.disc, 1, 999));
    add("Track", numeric(first.trackNumber, 1, 999));
    if (action === "queued") add("Queue position", numeric(options.position, 1, 25));
    const id = opaqueId(first);
    const embed: APIEmbed = {
      author: { name: action === "playing" ? "Now playing" : "Added to queue" },
      title: title(first), color,
      ...(id ? { footer: { text: "Track ID: " + id } } : {}),
      ...(fields.length ? { fields } : {}),
    };
    const cover = options.root ? await albumCover(options.root, first) : undefined;
    if (!cover) return { embeds: [embed] };
    embed.thumbnail = { url: "attachment://" + ART_NAME };
    return { embeds: [embed], files: [new AttachmentBuilder(cover, { name: ART_NAME, description: "Album cover" })] };
  }
  if (action === "search" || action === "queue") {
    const fields: NonNullable<APIEmbed["fields"]> = [];
    if (action === "queue" && options.current) {
      const current = options.current;
      fields.push({ name: "Now playing", value: [title(current), compact(current)].filter(Boolean).join("\n"), inline: false });
    }
    for (const [index, track] of tracks.slice(0, MAX_RESULTS).entries()) {
      const id = action === "search" ? opaqueId(track) : "";
      fields.push({
        name: (index + 1) + ". " + title(track),
        value: [compact(track, "\n"), id ? "Track ID: " + "`" + id + "`" : ""].filter(Boolean).join("\n") || "—",
        inline: true,
      });
    }
    const total = tracks.length;
    const noun = action === "queue" ? "queued" : total === 1 ? "match" : "matches";
    const count = total + " " + noun + (total > MAX_RESULTS ? " · showing first " + MAX_RESULTS : "");
    return { embeds: [{
      title: action === "queue" ? "Music queue" : "Music search results", color,
      description: action === "search" ? count + "\nChoose a result in `/music play`, or use its track ID."
        : !options.current && !total ? "Nothing is playing or queued." : count,
      ...(fields.length ? { fields } : {}),
    }] };
  }
  return { embeds: [] };
}
