import { Policy, bit } from "./policy/decisions";
import { ChannelType, escapeMarkdown, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { MusicLibrary } from "./music-library";
import type { Track } from "./music-library";
import { MusicVoice } from "./music-voice";
import { musicChoices } from "./music-autocomplete";
import type { VoiceControl } from "./voice-control";
import { log } from "./logger";

export const musicCommand = new SlashCommandBuilder()
  .setName("music").setDescription("Play local Jellyfin music in Discord voice")
  .addSubcommand(c => c.setName("search").setDescription("Find tracks in the local library")
    .addStringOption(o => o.setName("query").setDescription("Song, artist, or album").setRequired(true).setMinLength(1).setMaxLength(120).setAutocomplete(true)))
  .addSubcommand(c => c.setName("play").setDescription("Play or queue a local track")
    .addStringOption(o => o.setName("query").setDescription("Track ID from search, or a unique match").setRequired(true).setMinLength(1).setMaxLength(120).setAutocomplete(true)))
  .addSubcommand(c => c.setName("queue").setDescription("Show what is playing and what is next"))
  .addSubcommand(c => c.setName("skip").setDescription("Skip the current track"))
  .addSubcommand(c => c.setName("stop").setDescription("Stop playback, clear the queue, and leave voice"))
  .addSubcommand(c => c.setName("voice-control").setDescription("Opt in or out of local voice controls")
    .addStringOption(o=>o.setName("mode").setDescription("Choose Opt in, Opt out, or Status").addChoices(
      {name:"Opt in",value:"opt-in"},{name:"Opt out",value:"opt-out"},{name:"Status",value:"status"})));

const label = (track: Track) => escapeMarkdown(track.label).slice(0, 130);
const choices = (tracks: readonly Track[], count = 8) => tracks.slice(0, count).map(track =>
  "- " + label(track) + " (" + "`" + track.id + "`" + ")").join("\n");

export type MusicReply={content:string;visible:boolean};
const reply=(content:string,visible=false):MusicReply=>({content,visible});

export class MusicCommands {
  private readonly library: MusicLibrary;
  readonly voice: MusicVoice;
  constructor(root: string | undefined) {
    this.library = new MusicLibrary(root);
    this.voice = new MusicVoice(root);
    this.library.warm();
  }

  autocomplete(query:string){
    this.library.warm();
    return musicChoices(this.library.cachedTracks(),query);
  }

  async run(i:ChatInputCommandInteraction,allowedGuild:string,
    control:Pick<VoiceControl,"available"|"enabled"|"configure">):Promise<MusicReply>{
    const inGuild=i.inCachedGuild();
    const kind=i.options.getSubcommand();
    if(inGuild&&i.guildId===allowedGuild&&kind==="voice-control"){
      const mode=i.options.getString("mode")??"status";
      if(mode!=="opt-in"&&mode!=="opt-out"&&mode!=="status")return reply("Choose Opt in, Opt out, or Status.");
      return control.configure(mode);
    }
    const access=Policy.music_access(bit(inGuild&&i.guildId===allowedGuild),bit(!!this.library.root)).$;
    if(access==="NoLibrary")return reply("The local music library isn’t configured.");
    if(access!=="MusicReady"||!inGuild)return reply("Music is only available in the configured server.");
    if(kind==="queue"){
      const cur=this.voice.snapshot();
      if(!cur.current&&!cur.queue.length)return reply("Nothing is playing or queued.",true);
      return reply([
        cur.current?"**Playing:** "+label(cur.current):"Connecting to voice…",
        cur.queue.length?"**Up next:**\n"+choices(cur.queue):"The queue is empty.",
        cur.queue.length>8?"+"+(cur.queue.length-8)+" more in the queue.":"",
      ].filter(Boolean).join("\n"),true);
    }
    if(kind==="stop")return this.voice.stop()?reply("Playback stopped. I left the voice channel.",true):reply("Nothing to stop.");
    if(kind==="skip")return this.voice.skip()?reply("Skipped the current track.",true):reply("Nothing to skip.");
    if(kind!=="play"&&kind!=="search")return reply("Unknown music command.");
    const query=i.options.getString("query",true);
    let tracks:Track[];
    try{tracks=await this.library.search(query);}
    catch{log("warn","music_library_unavailable");return reply("The local music library is unavailable.");}
    const first=tracks[0];
    if(!first)return reply("No local tracks matched.");
    const listing=choices(tracks)+(tracks.length>8?"\n+"+(tracks.length-8)+" more. Try a narrower search.":"");
    if(kind==="search")return reply(listing,true);
    if(tracks.length>1)return reply("More than one match. Use a track ID with /music play:\n"+listing);
    const channel=i.guild.voiceStates.cache.get(i.user.id)?.channel;
    if(channel?.type!==ChannelType.GuildVoice)return reply("Join a regular voice channel first.");
    const me=i.guild.members.me??await i.guild.members.fetchMe();
    if(!channel.permissionsFor(me).has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak])){
      return reply("I need View Channel, Connect, and Speak in your voice channel.");
    }
    const origin=i.channel?.type===ChannelType.GuildText?{guild:i.guildId,channel:i.channelId}:undefined;
    const status=await this.voice.enqueue(channel,first,{host:i.user.id,receive:control.available,origin});
    if(status==="started"){
      const tip=control.available&&origin
        ?control.enabled?"\nVoice controls are on. Say “skip” while this track plays.":"\nUse /music voice-control to opt in to voice controls."
        :"";
      return reply("Starting: "+label(first)+tip,true);
    }
    if(status==="queued")return reply("Queued: "+label(first),true);
    if(status==="full")return reply("The queue is full (25 upcoming tracks).");
    if(status==="other-channel")return reply("I’m already playing in a different voice channel. Stop that session first.");
    return reply("Couldn’t start playback. Check that I can speak in the channel and try again.");
  }
}
