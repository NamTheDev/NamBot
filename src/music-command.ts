import { MusicPolicy, bit } from "./policy/decisions";
import { ApplicationIntegrationType, ChannelType, escapeMarkdown, InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, ModalSubmitInteraction, StringSelectMenuInteraction, UserSelectMenuInteraction } from "discord.js";
import { MusicLibrary } from "./music-library";
import type { Track } from "./music-library";
import { MusicVoice, type VoiceOptions } from "./music-voice";
import { YouTubeMusicLibrary, type MusicSource } from "./music-youtube";
import type { MusicQueueStore } from "./music-queue-store";
import { musicChoices } from "./music-autocomplete";
import { log } from "./logger";
import { musicPresentation } from "./music-presentation";
import type { MusicReply } from "./music-reply";

export const musicCommand = new SlashCommandBuilder()
  .setName("music").setDescription("Open your private music dashboard");

const label = (track: Track) => escapeMarkdown(track.label).slice(0, 130);
const choices = (tracks: readonly Track[], count = 8) => tracks.slice(0, count).map(track =>
  "- " + label(track) + " (" + "`" + track.id + "`" + ")").join("\n");

export type { MusicReply } from "./music-reply";
export type MusicRequest =
  {action:"search"|"play";query:string}|
  {action:"queue"|"skip"|"stop"|"resume"}|
  {action:"transfer-host";target:string};
export type MusicAction=MusicRequest["action"]|"dashboard";
export type MusicScope=Readonly<{owner:string;guild:string;publicMusic?:true}>;
export type MusicSurface=ChatInputCommandInteraction|ButtonInteraction|ModalSubmitInteraction|StringSelectMenuInteraction|UserSelectMenuInteraction;
export function musicContextAllowed(i:MusicSurface,scope:MusicScope):boolean {
  return i.inCachedGuild()&&i.guildId===scope.guild&&i.context===InteractionContextType.Guild&&
    i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]===scope.guild&&!i.user.bot&&
    i.channel?.guildId===scope.guild&&i.channel.id===i.channelId&&
    (!i.isChatInputCommand()||i.commandGuildId===scope.guild||(scope.publicMusic===true&&i.commandGuildId===null));
}
export const JOIN_VOICE_PROMPT="Join a voice channel before using music controls.";
export function musicVoiceIssue(i:MusicSurface):string|undefined {
  if(!i.inCachedGuild()||i.guild.voiceStates.cache.get(i.user.id)?.channel?.type!==ChannelType.GuildVoice)
    return JOIN_VOICE_PROMPT;
}
type CommandOptions=VoiceOptions&{library?:MusicLibrary;youtube?:YouTubeMusicLibrary};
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
  return value!==null&&["search","play","resume","queue","skip","stop","transfer-host","dashboard"].includes(value);
}

export function isGuardedMusicAction(action:MusicAction):boolean{
  return action==="skip"||action==="stop"||action==="transfer-host";
}

export function musicAction(i:ChatInputCommandInteraction):MusicAction|null{
  const group=i.options.getSubcommandGroup(false), sub=i.options.getSubcommand(false);
  return group===null&&isMusicAction(sub)?sub:null;
}

function slashMusicRequest(i:ChatInputCommandInteraction):MusicRequest|undefined{
  const action=musicAction(i);
  if(action==="play")return {action,query:i.options.getString("query",true)};
  if(action==="queue"||action==="skip"||action==="stop"||action==="resume")return {action};
  if(action==="transfer-host")return {action,target:i.options.getUser("user",true).id};
}

export class MusicCommands {
  private readonly library: MusicLibrary;
  readonly voice: MusicVoice;
  readonly source:MusicSource;
  constructor(root: string | undefined, store?: MusicQueueStore, private readonly options:CommandOptions={}) {
    this.source=options.source??"jellyfin";
    this.library = options.library??new MusicLibrary(root);
    this.voice = new MusicVoice(root, store,options);
    if(this.source==="jellyfin"&&!options.library)this.library.warm();
  }
  private search(query:string) {
    if(this.source==="youtube"){
      if(!this.options.youtube)throw Error("youtube_not_configured");
      return this.options.youtube.search(query);
    }
    return this.library.search(query);
  }

  autocomplete(query:string){
    if(this.source==="youtube")return [];
    this.library.warm();
    return musicChoices(this.library.cachedTracks(),query);
  }

  async loadAlbums(i:MusicSurface,scope:MusicScope):Promise<readonly Track[]>{
    if(this.source!=="jellyfin"||!this.may(i,scope,"search"))return [];
    if(!this.library.cachedTracks().length)await this.library.search("");
    else this.library.warm();
    return this.cachedAlbums(i,scope);
  }

  cachedAlbums(i:MusicSurface,scope:MusicScope):readonly Track[]{
    return this.source==="jellyfin"&&this.may(i,scope,"search")?this.library.cachedTracks():[];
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

  async addAlbumTrack(i:MusicSurface,scope:MusicScope,id:string,expected:symbol|undefined,
    valid:()=>boolean=()=>true):Promise<PlayResult>{
    if(!this.may(i,scope,"play"))return playFailure("Not authorized.");
    const track=/^[a-f0-9]{12}$/.test(id)?this.library.cachedTracks().find(item=>item.id===id):undefined;
    if(!track)return playFailure("That track is no longer in the index.");
    return this.playTrack(i,scope,track,()=>valid()&&this.voice.guard("stop")===expected&&
      this.library.cachedTracks().some(item=>item.id===id&&item.path===track.path));
  }

  private async playTrack(i:MusicSurface,scope:MusicScope,track:Track,
    valid?:()=>boolean,resume=false):Promise<PlayResult>{
    if(scope.publicMusic&&this.may(i,scope,"dashboard")&&musicVoiceIssue(i))return playFailure(JOIN_VOICE_PROMPT);
    if(!this.may(i,scope,"play")||!i.inCachedGuild())return playFailure("Not authorized.");
    const stale=()=>playFailure("Playback changed. Reopen this track before adding it.");
    if(valid&&!valid())return stale();
    const channel=i.guild.voiceStates.cache.get(i.user.id)?.channel;
    if(channel?.type!==ChannelType.GuildVoice)return playFailure("Join a regular voice channel first.");
    const me=i.guild.members.me??await i.guild.members.fetchMe().catch(()=>null);
    if(scope.publicMusic&&musicVoiceIssue(i))return playFailure(JOIN_VOICE_PROMPT);
    if(!this.may(i,scope,"play"))return playFailure("Not authorized.");
    if(valid&&!valid())return stale();
    const current=i.guild.voiceStates.cache.get(i.user.id)?.channel;
    if(current?.type!==ChannelType.GuildVoice||current.id!==channel.id){
      return playFailure(valid?"Your voice channel changed. Try again.":"Your voice channel changed. Run Play again.");
    }
    if(!me||!current.permissionsFor(me).has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.Connect,PermissionFlagsBits.Speak])){
      return playFailure("I need View Channel, Connect, and Speak in your voice channel.");
    }
    if(this.options.blocked?.())return playFailure("Another music session is active or the stream limit was reached.");
    const status=await this.voice.enqueue(current,track,resume ? {host:i.user.id,resume:true} : {host:i.user.id});
    const root=this.source==="jellyfin"?this.library.root:undefined;
    if(status==="started")return {reply:await present("Now playing: "+label(track),!valid,"playing",[track],{root}),added:true};
    if(status==="queued"){
      const position=this.voice.snapshot().queue.lastIndexOf(track)+1;
      return {reply:await present("Queued: "+label(track),!valid,"queued",[track],{root,position}),added:true};
    }
    if(status==="full")return playFailure("The queue is full (25 tracks). Resume the saved queue or stop to clear it.");
    if(status==="other-channel")return playFailure(valid?"Join the active playback voice channel first.":
      "I’m already playing in a different voice channel. Stop that session first.");
    return playFailure("Couldn’t start playback. Check that I can speak in the channel and try again.");
  }

  playingNotice(track:Track):Promise<MusicReply>{
    const root=this.source==="jellyfin"?this.library.root:undefined;
    return present("Now playing: "+label(track),true,"playing",[track],root?{root}:{});
  }

  guard(action:MusicAction){return this.voice.guard(action);}

  captureGuard(action:MusicAction):Guarded|undefined{
    return isGuardedMusicAction(action)?{expected:this.guard(action)}:undefined;
  }

  may(i:MusicSurface,scope:MusicScope,action:MusicAction):boolean{
    if(!musicContextAllowed(i,scope)||!i.inCachedGuild())return false;
    const voiceChannel=this.voice.channelId;
    const actorChannel=i.guild.voiceStates.cache.get(i.user.id)?.channelId;
    const sameRoom=!!voiceChannel&&actorChannel===voiceChannel;
    const isHost=sameRoom&&this.voice.hostId===i.user.id;
    if(!scope.publicMusic){
      if(action==="transfer-host")return isHost;
      return i.user.id===scope.owner||(isHost&&action==="dashboard");
    }
    // A production guild scope is YouTube-only. The historical local implementation is not routable.
    if(this.source!=="youtube")return false;
    if(action==="dashboard"||action==="search")return true;
    if(action==="transfer-host"||action==="skip")return isHost;
    if(action==="stop")return voiceChannel?isHost:!!actorChannel;
    if(action==="queue")return !voiceChannel||sameRoom;
    if(action==="resume")return !voiceChannel&&!!actorChannel;
    return action==="play"&&(!voiceChannel||sameRoom);
  }

  async find(i:MusicSurface,scope:MusicScope,query:string){
    if(!this.may(i,scope,"search")||(scope.publicMusic&&musicVoiceIssue(i))||!query.trim()||query.length>120)return [];
    const tracks=await this.search(query);
    return this.may(i,scope,"search")&&(!scope.publicMusic||!musicVoiceIssue(i))?musicChoices(tracks,this.source==="youtube"?"":query):[];
  }

  async run(i:ChatInputCommandInteraction,scope:MusicScope,guarded?:Guarded):Promise<MusicReply>{
    const request=slashMusicRequest(i);
    return request?this.execute(i,scope,request,guarded):reply("Unknown music command.");
  }

  async execute(i:MusicSurface,scope:MusicScope,request:MusicRequest,guarded?:Guarded):Promise<MusicReply>{
    const kind=request.action;
    if(scope.publicMusic&&this.may(i,scope,"dashboard")&&musicVoiceIssue(i))return reply(JOIN_VOICE_PROMPT);
    if(!this.may(i,scope,kind)||!i.inCachedGuild())return reply("Not authorized.");
    const fresh=()=>!guarded||this.guard(kind)===guarded.expected;
    if(!fresh())return reply("Playback changed before the command ran. Try again.");
    if(kind==="transfer-host"){
      const channel=this.voice.channelId, id=request.target;
      if(!channel||!/^\d{17,20}$/.test(id)||id===i.user.id||i.guild.voiceStates.cache.get(id)?.channelId!==channel){
        return reply("Choose another person in the current voice channel.");
      }
      const selected=i.guild.members.cache.get(id)??await i.guild.members.fetch(id).catch(()=>undefined);
      if(!selected||selected.id!==id||selected.user.bot||selected.user.system){
        return reply("The target must be a member in the current voice channel.");
      }
      if(scope.publicMusic&&musicVoiceIssue(i))return reply(JOIN_VOICE_PROMPT);
      if(!fresh()||!this.may(i,scope,kind)||this.voice.channelId!==channel||
        i.guild.voiceStates.cache.get(id)?.channelId!==channel||!this.voice.transferHost(i.user.id,id)){
        return reply("The host, track, or voice channel changed. Try again.");
      }
      return reply("Playback host transferred to <@"+id+">.",true);
    }
    const access=MusicPolicy.music_access(bit(true),bit(this.source==="youtube"?!!this.options.youtube:!!this.library.root)).$;
    if(access==="NoLibrary")return reply(this.source==="youtube"?"YouTube Music isn’t configured.":"The local music library isn’t configured.");
    if(access!=="MusicReady")return reply("Music is only available in the configured server.");
    if(kind==="resume"){
      if(this.voice.channelId)return reply("A playback session is already active.");
      const track=this.voice.snapshot().queue[0];
      if(!track)return reply("No saved tracks to resume.");
      return (await this.playTrack(i,scope,track,()=>!this.voice.channelId&&this.voice.snapshot().queue[0]===track,true)).reply;
    }
    if(kind==="queue"){
      const cur=this.voice.snapshot();
      if(!cur.current&&!cur.queue.length)return present("Nothing is playing or queued.",true,"queue",[]);
      return present([
        cur.current?"**Playing:** "+label(cur.current):this.voice.channelId?"Connecting to voice…":"Saved queue — use Resume in /music.",
        cur.queue.length?"**Up next:**\n"+choices(cur.queue):"The queue is empty.",
        cur.queue.length>8?"+"+(cur.queue.length-8)+" more in the queue.":"",
      ].filter(Boolean).join("\n"),true,"queue",cur.queue,cur.current?{current:cur.current}:{saved:!this.voice.channelId});
    }
    if(kind==="stop"){
      const hadVoice=!!this.voice.channelId, hadQueue=this.voice.snapshot().queue.length>0;
      if(this.voice.stop())return reply(hadVoice?"Playback stopped. I left the voice channel.":"Saved queue cleared.",true);
      return reply(hadVoice||hadQueue?"Playback stopped, but the saved queue could not be cleared. Try Stop again.":"Nothing to stop.");
    }
    if(kind==="skip")return this.voice.skip()?reply("Skipped the current track.",true):reply("Nothing to skip.");
    if(kind!=="play"&&kind!=="search")return reply("Unknown music command.");
    const query=request.query.trim();
    if(!query||query.length>120)return reply("Enter a track title, artist, album, or track ID.");
    let tracks:Track[];
    try{tracks=await this.search(query);}
    catch{log("warn","music_library_unavailable");return reply(this.source==="youtube"?"YouTube Music is temporarily unavailable. Try again shortly.":"The local music library is unavailable.");}
    if(scope.publicMusic&&musicVoiceIssue(i))return reply(JOIN_VOICE_PROMPT);
    if(!this.may(i,scope,kind))return reply("Not authorized.");
    const first=tracks[0];
    if(!first)return reply(this.source==="youtube"?"No YouTube Music tracks matched, or the result expired.":"No local tracks matched.");
    const listing=choices(tracks)+(tracks.length>8?"\n+"+(tracks.length-8)+" more. Try a narrower search.":"");
    if(kind==="search")return present(listing,true,"search",tracks,{root:this.library.root});
    if(tracks.length>1)return reply("More than one match. Choose a track in the /music dashboard:\n"+listing);
    return (await this.playTrack(i,scope,first)).reply;
  }
}
