import { Policy, bit } from "./policy/decisions";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, ComponentType,
  escapeMarkdown, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { MusicLibrary } from "./music-library";
import type { Track } from "./music-library";
import { MusicVoice, privateVoice } from "./music-voice";
import { guildCommandAccess } from "./owner-commands";
import { VoiceInference } from "./voice-inference";
import { voiceSkip } from "./voice-skip";
import { log } from "./logger";

export const musicCommand = new SlashCommandBuilder()
  .setName("music").setDescription("Play local Jellyfin music in Discord voice")
  .addSubcommand(c => c.setName("search").setDescription("Find tracks in the local library")
    .addStringOption(o => o.setName("query").setDescription("Song, artist, or album").setRequired(true).setMinLength(1).setMaxLength(120)))
  .addSubcommand(c => c.setName("play").setDescription("Play or queue a local track")
    .addStringOption(o => o.setName("query").setDescription("Track ID from search, or a unique match").setRequired(true).setMinLength(1).setMaxLength(120)))
  .addSubcommand(c => c.setName("queue").setDescription("Show what is playing and what is next"))
  .addSubcommand(c => c.setName("skip").setDescription("Skip the current track"))
  .addSubcommand(c => c.setName("listen").setDescription("Listen once for your private voice skip command"))
  .addSubcommand(c => c.setName("stop").setDescription("Stop playback, clear the queue, and leave voice"));

const label = (track: Track) => escapeMarkdown(track.label).slice(0, 130);
const choices = (tracks: readonly Track[], count = 8) => tracks.slice(0, count).map(track =>
  "- " + label(track) + " (" + "`" + track.id + "`" + ")").join("\n");

export class MusicCommands {
  private readonly library: MusicLibrary;
  private readonly inference = new VoiceInference();
  readonly voice: MusicVoice;
  constructor(root: string | undefined) {
    this.library = new MusicLibrary(root);
    this.voice = new MusicVoice(root);
  }

  async run(i: ChatInputCommandInteraction, allowedGuild: string, owner: string): Promise<string> {
    const inGuild=i.inCachedGuild();
    const access=Policy.music_access(bit(inGuild && i.guildId===allowedGuild),bit(!!this.library.root)).$;
    if (access==="NoLibrary") return "The local music library isn’t configured.";
    if (access!=="MusicReady" || !inGuild) return "Music is only available in the configured server.";
    const kind = i.options.getSubcommand();
    if(kind==="listen"){
      if(!guildCommandAccess(i,owner,allowedGuild))return "Not authorized.";
      const channel=i.guild.voiceStates.cache.get(owner)?.channel;
      if(channel?.type!==ChannelType.GuildVoice)return "Join a voice channel and start a track first.";
      return await this.listen(i,channel,owner);
    }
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
    const canReceive=this.inference.available&&i.user.id===owner&&privateVoice(channel,owner,i.client.user.id);
    const status = await this.voice.enqueue(channel, first, canReceive);
    if (status === "started") return "Starting: " + label(first);
    if (status === "queued") return "Queued: " + label(first);
    if (status === "full") return "The queue is full (25 upcoming tracks).";
    if (status === "other-channel") return "I’m already playing in a different voice channel. Stop that session first.";
    return "Couldn’t start playback. Check that I can speak in the channel and try again.";
  }

  private async listen(i:ChatInputCommandInteraction,channel:import("discord.js").VoiceChannel,owner:string):Promise<string>{
    if(!this.inference.available)return "Local voice inference is unavailable. Use /music skip.";
    const attempt=this.voice.prepareSkip(channel,owner,i.client.user.id);
    if(attempt==="busy")return "Already handling one voice command.";
    if(attempt==="deaf")return "Start a new music session in a channel with only you and NamBot first.";
    if(attempt==="unavailable")return "Play a track in a channel with only you and NamBot first.";
    const armedUntil=Date.now()+62_000;
    const mentions={parse:[] as []};
    try{
      const capture=attempt.capture();
      const pending=[capture,i.editReply({content:"Listening once. Say **skip this song** now.",allowedMentions:mentions})] as const;
      const [clip]=await Promise.all(pending);
      if(!clip||!attempt.valid())return "No usable short phrase. Nothing skipped.";
      const transcript=await this.inference.transcribe(clip,attempt.signal);
      clip.length=0;
      if(!attempt.valid())return "The voice session or track changed. Nothing skipped.";
      const suggestion=this.inference.modelAvailable?async(text:string)=>{
        await i.editReply({content:"Checking the phrase locally. An unfamiliar phrase can take about 25 seconds.",allowedMentions:mentions});
        return this.inference.suggest(text,attempt.signal);
      }:undefined;
      const result=await voiceSkip(transcript,()=>({requesterId:i.user.id,ownerId:owner,
        channelId:attempt.valid()?channel.id:"",listeningChannelId:channel.id,
        trackGeneration:attempt.generation,armedUntil}),suggestion);
      if(result==="skip")return attempt.skip()?"Skipped the current track.":"The track changed. Nothing skipped.";
      if(result!=="confirm-skip"||!attempt.valid())return "No voice skip applied.";
      const id="voice-skip:"+i.id;
      const row=new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(id).setLabel("Skip this track").setStyle(ButtonStyle.Secondary));
      const message=await i.editReply({content:"Did you mean to skip the current track?",components:[row],allowedMentions:mentions});
      const confirm=await message.awaitMessageComponent({componentType:ComponentType.Button,
        filter:b=>b.customId===id&&b.user.id===owner,time:Math.min(15_000,Math.max(1,armedUntil-Date.now()))}).catch(()=>undefined);
      if(!confirm)return "Confirmation expired. Nothing skipped.";
      await confirm.deferUpdate();
      return Date.now()<armedUntil&&attempt.skip()?"Skipped the current track.":"The voice session or track changed. Nothing skipped.";
    } catch {
      if(attempt.signal.aborted)return "The voice session or track changed. Nothing skipped.";
      log("warn","voice_skip_unavailable");
      return "Local voice recognition was unavailable. Use /music skip.";
    } finally {
      attempt.close();
    }
  }
}
