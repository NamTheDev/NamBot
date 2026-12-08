import { Policy, bit } from "./policy/decisions";
import { ChannelType, escapeMarkdown, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { MusicLibrary } from "./music-library";
import type { Track } from "./music-library";
import { MusicVoice } from "./music-voice";
import { log } from "./logger";

export const musicCommand = new SlashCommandBuilder()
  .setName("music").setDescription("Play local Jellyfin music in Discord voice")
  .addSubcommand(c => c.setName("search").setDescription("Find tracks in the local library")
    .addStringOption(o => o.setName("query").setDescription("Song, artist, or album").setRequired(true).setMinLength(1).setMaxLength(120)))
  .addSubcommand(c => c.setName("play").setDescription("Play or queue a local track")
    .addStringOption(o => o.setName("query").setDescription("Track ID from search, or a unique match").setRequired(true).setMinLength(1).setMaxLength(120)))
  .addSubcommand(c => c.setName("queue").setDescription("Show what is playing and what is next"))
  .addSubcommand(c => c.setName("skip").setDescription("Skip the current track"))
  .addSubcommand(c => c.setName("stop").setDescription("Stop playback, clear the queue, and leave voice"));

const label = (track: Track) => escapeMarkdown(track.label).slice(0, 130);
const choices = (tracks: readonly Track[], count = 8) => tracks.slice(0, count).map(track =>
  "- " + label(track) + " (" + "`" + track.id + "`" + ")").join("\n");

export class MusicCommands {
  private readonly library: MusicLibrary;
  readonly voice: MusicVoice;
  constructor(root: string | undefined) {
    this.library = new MusicLibrary(root);
    this.voice = new MusicVoice(root);
  }

  async run(i: ChatInputCommandInteraction, allowedGuild: string, receiveSuggestions=false): Promise<string> {
    const inGuild=i.inCachedGuild();
    const access=Policy.music_access(bit(inGuild && i.guildId===allowedGuild),bit(!!this.library.root)).$;
    if (access==="NoLibrary") return "The local music library isn’t configured.";
    if (access!=="MusicReady" || !inGuild) return "Music is only available in the configured server.";
    const kind = i.options.getSubcommand();
    if (kind === "queue") {
      const cur = this.voice.snapshot();
      if (!cur.current && !cur.queue.length) return "Nothing is playing or queued.";
      return [
        cur.current ? "**Playing:** " + label(cur.current) : "Connecting to voice…",
        cur.queue.length ? "**Up next:**\n" + choices(cur.queue) : "The queue is empty.",
        cur.queue.length > 8 ? "+" + (cur.queue.length - 8) + " more in the queue." : "",
      ].filter(Boolean).join("\n");
    }
    if (kind === "stop") return this.voice.stop() ? "Playback stopped. I left the voice channel." : "Nothing to stop.";
    if (kind === "skip") return this.voice.skip() ? "Skipped the current track." : "Nothing to skip.";
    if (kind !== "play" && kind !== "search") return "Unknown music command.";
    const query = i.options.getString("query", true);
    let tracks: Track[];
    try {
      tracks = await this.library.search(query);
    } catch {
      log("warn", "music_library_unavailable");
      return "The local music library is unavailable.";
    }
    const first = tracks[0];
    if (!first) return "No local tracks matched.";
    const listing = choices(tracks) + (tracks.length > 8 ? "\n+" + (tracks.length - 8) + " more. Try a narrower search." : "");
    if (kind === "search") return listing;
    if (tracks.length > 1) return "More than one match. Use a track ID with /music play:\n" + listing;
    const channel = i.guild.voiceStates.cache.get(i.user.id)?.channel;
    if (channel?.type !== ChannelType.GuildVoice) return "Join a regular voice channel first.";
    const me = i.guild.members.me ?? await i.guild.members.fetchMe();
    if (!channel.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
      return "I need View Channel, Connect, and Speak in your voice channel.";
    }
    const status = await this.voice.enqueue(channel, first, receiveSuggestions);
    if (status === "started") return "Starting: " + label(first);
    if (status === "queued") return "Queued: " + label(first);
    if (status === "full") return "The queue is full (25 upcoming tracks).";
    if (status === "other-channel") return "I’m already playing in a different voice channel. Stop that session first.";
    return "Couldn’t start playback. Check that I can speak in the channel and try again.";
  }
}
