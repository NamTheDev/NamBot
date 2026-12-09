import { MusicPolicy, bit } from "./policy/decisions";
import { ApplicationIntegrationType, ChannelType, escapeMarkdown, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, ModalSubmitInteraction, StringSelectMenuInteraction, UserSelectMenuInteraction } from "discord.js";
import { MusicLibrary } from "./music-library";
import type { Track } from "./music-library";
import { MusicVoice } from "./music-voice";
import { musicChoices } from "./music-autocomplete";
import { isVoiceControlMode } from "./voice-control";
import type { VoiceControl, VoiceControlMode } from "./voice-control";
import { log } from "./logger";
import { musicPresentation } from "./music-presentation";
import type { MusicReply } from "./music-reply";

export const musicCommand = new SlashCommandBuilder()
  .setName("music").setDescription("Play local Jellyfin music in Discord voice")
  .addSubcommand(c => c.setName("search").setDescription("Browse albums and view track details"))
  .addSubcommand(c => c.setName("play").setDescription("Play or queue a local track")
    .addStringOption(o => o.setName("query").setDescription("Track ID from search, or a unique match").setRequired(true).setMinLength(1).setMaxLength(120).setAutocomplete(true)))
  .addSubcommand(c => c.setName("queue").setDescription("Show what is playing and what is next"))
  .addSubcommand(c => c.setName("skip").setDescription("Skip the current track"))
  .addSubcommand(c => c.setName("stop").setDescription("Stop playback, clear the queue, and leave voice"))
  .addSubcommandGroup(g=>g.setName("voice-control").setDescription("Manage local voice controls")
    .addSubcommand(c=>c.setName("opt-in").setDescription("Let NamBot hear your skip command when you host"))
    .addSubcommand(c=>c.setName("opt-out").setDescription("Stop processing your voice"))
    .addSubcommand(c=>c.setName("status").setDescription("Check your voice control setting privately"))
    .addSubcommand(c=>c.setName("usage").setDescription("Read how voice control works privately")))
  .addSubcommand(c=>c.setName("transfer-host").setDescription("Transfer playback hosting to a person in the current voice channel")
    .addUserOption(o=>o.setName("user").setDescription("New playback host").setRequired(true)))
  .addSubcommand(c=>c.setName("dashboard").setDescription("Open your private music controls"));

const label = (track: Track) => escapeMarkdown(track.label).slice(0, 130);
const choices = (tracks: readonly Track[], count = 8) => tracks.slice(0, count).map(track =>
  "- " + label(track) + " (" + "`" + track.id + "`" + ")").join("\n");

export type { MusicReply } from "./music-reply";
export type MusicRequest =
  {action:"search"|"play";query:string}|
  {action:"queue"|"skip"|"stop"}|
  {action:"voice-control";mode:VoiceControlMode}|
  {action:"transfer-host";target:string};
export type MusicAction=MusicRequest["action"]|"dashboard";
export type MusicScope=Readonly<{owner:string;guild:string}>;
export type MusicSurface=ChatInputCommandInteraction|ButtonInteraction|ModalSubmitInteraction|StringSelectMenuInteraction|UserSelectMenuInteraction;
type MusicControl=Pick<VoiceControl,"available"|"enabled"|"configure">;
type Guarded=Readonly<{expected:string|number|symbol|undefined}>;
const reply=(content:string,visible=false):MusicReply=>({content,visible});
type PlayResult={reply:MusicReply;added:boolean};
const playFailure=(content:string):PlayResult=>({reply:reply(content),added:false});
async function present(content:string,visible:boolean,action:Parameters<typeof musicPresentation>[0],
  tracks:readonly Track[],options?:Parameters<typeof musicPresentation>[2]):Promise<MusicReply>{
  try{return {content,visible,...await musicPresentation(action,tracks,options)};}
  catch{log("warn","music_presentation_unavailable");return reply(content,visible);}
}

export function isMusicAction(value:string|null):value is MusicAction {
  return value!==null&&["search","play","queue","skip","stop","voice-control","transfer-host","dashboard"].includes(value);
}

export function isGuardedMusicAction(action:MusicAction):boolean{
  return action==="skip"||action==="stop"||action==="transfer-host";
}

export function musicAction(i:ChatInputCommandInteraction):MusicAction|null{
  const group=i.options.getSubcommandGroup(false), sub=i.options.getSubcommand(false);
  if(group!==null)return group==="voice-control"&&isVoiceControlMode(sub)?"voice-control":null;
  return sub!=="voice-control"&&isMusicAction(sub)?sub:null;
}

function slashMusicRequest(i:ChatInputCommandInteraction):MusicRequest|undefined{
  const action=musicAction(i);
  if(action==="play")return {action,query:i.options.getString("query",true)};
  if(action==="queue"||action==="skip"||action==="stop")return {action};
  if(action==="transfer-host")return {action,target:i.options.getUser("user",true).id};
  if(action==="voice-control"){
    const mode=i.options.getSubcommand(false);
    if(isVoiceControlMode(mode))return {action,mode};
  }
}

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

  async loadAlbums(i:MusicSurface,scope:MusicScope):Promise<readonly Track[]>{
    if(!this.may(i,scope,"search"))return [];
    if(!this.library.cachedTracks().length)await this.library.search("");
    else this.library.warm();
    return this.cachedAlbums(i,scope);
  }

  cachedAlbums(i:MusicSurface,scope:MusicScope):readonly Track[]{
    return this.may(i,scope,"search")?this.library.cachedTracks():[];
  }

  async albumTrackDetail(i:MusicSurface,scope:MusicScope,id:string):Promise<MusicReply|undefined>{
    const track=this.cachedAlbums(i,scope).find(item=>item.id===id);
    if(!track||!/^[a-f0-9]{12}$/.test(id))return;
    const result=await present(label(track),false,"search",[track],{root:this.library.root});
    if(this.cachedAlbums(i,scope).some(item=>item.id===id&&item.path===track.path))return result;
  }

  albumQueueGuard(i:MusicSurface,scope:MusicScope):symbol|undefined{
    return this.may(i,scope,"play")?this.voice.guard("stop"):undefined;
  }

  async addAlbumTrack(i:MusicSurface,scope:MusicScope,id:string,expected:symbol|undefined,receive:boolean,
    valid:()=>boolean=()=>true):Promise<PlayResult>{
    if(!this.may(i,scope,"play"))return playFailure("Not authorized.");
    const track=/^[a-f0-9]{12}$/.test(id)?this.library.cachedTracks().find(item=>item.id===id):undefined;
    if(!track)return playFailure("That track is no longer in the index.");
    return this.playTrack(i,scope,track,receive,()=>valid()&&this.voice.guard("stop")===expected&&
      this.library.cachedTracks().some(item=>item.id===id&&item.path===track.path));
  }

  private async playTrack(i:MusicSurface,scope:MusicScope,track:Track,receive:boolean,
    valid?:()=>boolean):Promise<PlayResult>{
    if(!this.may(i,scope,"play")||!i.inCachedGuild())return playFailure("Not authorized.");
    const stale=()=>playFailure("Playback changed. Reopen this track before adding it.");
    if(valid&&!valid())return stale();
    const channel=i.guild.voiceStates.cache.get(i.user.id)?.channel;
    if(channel?.type!==ChannelType.GuildVoice)return playFailure("Join a regular voice channel first.");
    const me=i.guild.members.me??await i.guild.members.fetchMe().catch(()=>null);
    if(!this.may(i,scope,"play"))return playFailure("Not authorized.");
    if(valid&&!valid())return stale();
    const current=i.guild.voiceStates.cache.get(i.user.id)?.channel;
    if(current?.type!==ChannelType.GuildVoice||current.id!==channel.id){
      return playFailure(valid?"Your voice channel changed. Try again.":"Your voice channel changed. Run Play again.");
    }
    if(!me||!current.permissionsFor(me).has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak])){
      return playFailure("I need View Channel, Connect, and Speak in your voice channel.");
    }
    const status=await this.voice.enqueue(current,track,{host:i.user.id,receive});
    const root=this.library.root;
    if(status==="started")return {reply:await present("Now playing: "+label(track),!valid,"playing",[track],{root}),added:true};
    if(status==="queued"){
      const position=this.voice.snapshot().queue.lastIndexOf(track)+1;
      return {reply:await present("Queued: "+label(track),!valid,"queued",[track],{root,position}),added:true};
    }
    if(status==="full")return playFailure("The queue is full (25 upcoming tracks).");
    if(status==="other-channel")return playFailure(valid?"Join the active playback voice channel first.":
      "I’m already playing in a different voice channel. Stop that session first.");
    return playFailure("Couldn’t start playback. Check that I can speak in the channel and try again.");
  }

  playingNotice(track:Track):Promise<MusicReply>{
    const root=this.library.root;
    return present("Now playing: "+label(track),true,"playing",[track],root?{root}:{});
  }

  guard(action:MusicAction){return this.voice.guard(action);}

  captureGuard(action:MusicAction):Guarded|undefined{
    return isGuardedMusicAction(action)?{expected:this.guard(action)}:undefined;
  }

  may(i:MusicSurface,scope:MusicScope,action:MusicAction):boolean{
    if(!i.inCachedGuild()||i.guildId!==scope.guild||i.context!==InteractionContextType.Guild||
      i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]!==scope.guild||i.user.bot||
      i.channel?.guildId!==scope.guild||i.channel.id!==i.channelId||
      (i.isChatInputCommand()&&i.commandGuildId!==scope.guild))return false;
    const voiceChannel=this.voice.channelId;
    const isHost=!!voiceChannel&&this.voice.hostId===i.user.id&&
      i.guild.voiceStates.cache.get(i.user.id)?.channelId===voiceChannel;
    if(action==="transfer-host")return isHost;
    return i.user.id===scope.owner||(isHost&&(action==="dashboard"||action==="voice-control"));
  }

  async find(i:MusicSurface,scope:MusicScope,query:string){
    if(!this.may(i,scope,"search")||!query.trim()||query.length>120)return [];
    const tracks=await this.library.search(query);
    return this.may(i,scope,"search")?musicChoices(tracks,query):[];
  }

  async run(i:ChatInputCommandInteraction,scope:MusicScope,control:MusicControl,guarded?:Guarded):Promise<MusicReply>{
    const request=slashMusicRequest(i);
    return request?this.execute(i,scope,control,request,guarded):reply("Unknown music command.");
  }

  async execute(i:MusicSurface,scope:MusicScope,control:MusicControl,request:MusicRequest,guarded?:Guarded):Promise<MusicReply>{
    const kind=request.action;
    if(!this.may(i,scope,kind)||!i.inCachedGuild())return reply("Not authorized.");
    const fresh=()=>!guarded||this.guard(kind)===guarded.expected;
    if(!fresh())return reply("Playback changed before the command ran. Try again.");
    if(kind==="voice-control")return {...control.configure(request.mode,i.user.id),visible:false};
    if(kind==="transfer-host"){
      const channel=this.voice.channelId, id=request.target;
      if(!channel||!/^\d{17,20}$/.test(id)||id===i.user.id||i.guild.voiceStates.cache.get(id)?.channelId!==channel){
        return reply("Choose another person in the current voice channel.");
      }
      const selected=i.guild.members.cache.get(id)??await i.guild.members.fetch(id).catch(()=>undefined);
      if(!selected||selected.id!==id||selected.user.bot||selected.user.system){
        return reply("The target must be a member in the current voice channel.");
      }
      if(!fresh()||!this.may(i,scope,kind)||this.voice.channelId!==channel||
        i.guild.voiceStates.cache.get(id)?.channelId!==channel||!this.voice.transferHost(i.user.id,id)){
        return reply("The host, track, or voice channel changed. Try again.");
      }
      return reply("Playback host transferred to <@"+id+">. The new host can use /music voice-control opt-in.",true);
    }
    const access=MusicPolicy.music_access(bit(true),bit(!!this.library.root)).$;
    if(access==="NoLibrary")return reply("The local music library isn’t configured.");
    if(access!=="MusicReady")return reply("Music is only available in the configured server.");
    if(kind==="queue"){
      const cur=this.voice.snapshot();
      if(!cur.current&&!cur.queue.length)return present("Nothing is playing or queued.",true,"queue",[]);
      return present([
        cur.current?"**Playing:** "+label(cur.current):"Connecting to voice…",
        cur.queue.length?"**Up next:**\n"+choices(cur.queue):"The queue is empty.",
        cur.queue.length>8?"+"+(cur.queue.length-8)+" more in the queue.":"",
      ].filter(Boolean).join("\n"),true,"queue",cur.queue,cur.current?{current:cur.current}:{});
    }
    if(kind==="stop")return this.voice.stop()?reply("Playback stopped. I left the voice channel.",true):reply("Nothing to stop.");
    if(kind==="skip")return this.voice.skip()?reply("Skipped the current track.",true):reply("Nothing to skip.");
    if(kind!=="play"&&kind!=="search")return reply("Unknown music command.");
    const query=request.query.trim();
    if(!query||query.length>120)return reply("Enter a track title, artist, album, or track ID.");
    let tracks:Track[];
    try{tracks=await this.library.search(query);}
    catch{log("warn","music_library_unavailable");return reply("The local music library is unavailable.");}
    const first=tracks[0];
    if(!first)return reply("No local tracks matched.");
    const listing=choices(tracks)+(tracks.length>8?"\n+"+(tracks.length-8)+" more. Try a narrower search.":"");
    if(kind==="search")return present(listing,true,"search",tracks,{root:this.library.root});
    if(tracks.length>1)return reply("More than one match. Use a track ID with /music play:\n"+listing);
    return (await this.playTrack(i,scope,first,control.available)).reply;
  }
}
