import { escapeMarkdown, type Client, type VoiceChannel } from "discord.js";
import { MusicCommands, musicContextAllowed, isGuardedMusicAction, type MusicScope, type MusicSurface } from "./music-command";
import { MusicDashboard } from "./music-dashboard";
import { MusicAlbumSearch } from "./music-album-search";
import { MusicLibrary } from "./music-library";
import { MusicQueueStore } from "./music-queue-store";
import { YouTubeMusicLibrary, type MusicSource } from "./music-youtube";
import { postNowPlaying, resolveVoiceChat } from "./music-voice-chat";
import { musicPayload } from "./music-reply";

export function allowedPrivateListener(whitelist:readonly string[],user:string,bot:string|undefined) {
  return whitelist.includes(user)||(bot!==undefined&&user===bot);
}
export function allowedPrivateRoom(whitelist:readonly string[],room:VoiceChannel) {
  const bot=room.client.user?.id;
  return !!bot&&[...room.members.keys()].every(id=>allowedPrivateListener(whitelist,id,bot));
}

export class MusicSourcePreferences {
  private readonly jellyfin = new Set<string>();
  constructor(private readonly whitelist:readonly string[], private readonly configured:boolean){}
  source(user:string):MusicSource {
    return this.canSwitch(user)&&this.jellyfin.has(user)?"jellyfin":"youtube";
  }
  canSwitch(user:string):boolean { return this.configured&&this.whitelist.includes(user); }
  toggle(user:string):boolean {
    if(!this.canSwitch(user))return false;
    if(this.jellyfin.has(user))this.jellyfin.delete(user);else this.jellyfin.add(user);
    return true;
  }
}

type GuildMusic = {
  dashboard:MusicDashboard;
  albums:MusicAlbumSearch;
  youtube:MusicCommands;
  jellyfin:MusicCommands;
};
const MAX_STREAMS=4;
export class MusicRuntime {
  private readonly guilds=new Map<string,GuildMusic>();
  private readonly library:MusicLibrary;
  private readonly youtube=new YouTubeMusicLibrary();
  constructor(private readonly client:Client,private readonly owner:string,private readonly archiveGuild:string,
    private readonly whitelist:readonly string[],private readonly root:string|undefined,
    private readonly database:string){
    this.library=new MusicLibrary(root);
  }
  private capacity() {
    let active=0;
    for(const value of this.guilds.values()){
      if(value.youtube.voice.channelId)active++;
      if(value.jellyfin.voice.channelId)active++;
    }
    return active<MAX_STREAMS;
  }
  forGuild(guild:string):GuildMusic {
    const existing=this.guilds.get(guild);
    if(existing)return existing;
    const preferences=new MusicSourcePreferences(this.whitelist,!!this.root);
    const scope:MusicScope={owner:this.owner,guild,sourceUsers:this.whitelist,
      sourceSelected:(user,source)=>preferences.source(user)===source};
    let jellyfin:MusicCommands;
    const youtube:MusicCommands=new MusicCommands(undefined,undefined,{source:"youtube",youtube:this.youtube,
      blocked:()=>!!jellyfin.voice.channelId||(!youtube.voice.channelId&&!this.capacity())});
    // Retain the original Archive-only SQLite queue, never expose it to another guild or to YouTube.
    const store=this.root&&guild===this.archiveGuild
      ?new MusicQueueStore(this.database,JSON.stringify([this.owner,guild,this.root])):undefined;
    jellyfin=new MusicCommands(this.root,store,{source:"jellyfin",library:this.library,
      blocked:()=>!!youtube.voice.channelId||(!jellyfin.voice.channelId&&!this.capacity()),
      allowedRoom:room=>allowedPrivateRoom(this.whitelist,room),
      allowedListener:(id,bot)=>allowedPrivateListener(this.whitelist,id,bot)});
    const selected=(i:MusicSurface)=>preferences.source(i.user.id)==="jellyfin"?jellyfin:youtube;
    const mayBrowse=(i:MusicSurface)=>selected(i)===jellyfin&&jellyfin.may(i,scope,"search");
    const resolve=resolveVoiceChat(this.client,guild,musicPayload);
    youtube.voice.onTrackPlaying=async(track,chat)=>{await postNowPlaying(chat,resolve,()=>youtube.playingNotice(track));};
    // Never publish private-library metadata into persistent guild text/voice chat.
    const albums=new MusicAlbumSearch(guild,{
      may:mayBrowse,load:i=>jellyfin.loadAlbums(i,scope),cached:i=>jellyfin.cachedAlbums(i,scope),
      detail:(i,id)=>jellyfin.albumTrackDetail(i,scope,id),
      cover:async(i,id)=>{
        const card=await jellyfin.albumTrackDetail(i,scope,id);
        const image=card?.embeds?.[0]?.image;
        return image&&card?.files?.length?{image,files:card.files}:undefined;
      },
      queueGuard:i=>jellyfin.albumQueueGuard(i,scope),
      add:(i,id,expected,valid)=>jellyfin.addAlbumTrack(i,scope,id,expected,valid),
    });
    const maySwitch=(i:MusicSurface)=>musicContextAllowed(i,scope)&&preferences.canSwitch(i.user.id);
    const dashboard=new MusicDashboard(guild,{
      mayOpen:i=>selected(i).may(i,scope,"dashboard"),may:(i,action)=>selected(i).may(i,scope,action),
      mayBrowse,source:i=>preferences.source(i.user.id),maySwitch,
      switchSource:i=>{
        if(!maySwitch(i)||!preferences.toggle(i.user.id))return false;
        albums.invalidate(i.user.id);
        return true;
      },
      guard:(i,action)=>selected(i).guard(action),browse:i=>albums.show(i),
      status:i=>{
        const music=selected(i), other=music===youtube?jellyfin:youtube;
        if(other.voice.channelId)return "Another music session is active in this server.";
        const {current,queue}=music.voice.snapshot();
        return (current?"**Playing:** "+escapeMarkdown(current.label).slice(0,180):"**"+(music.voice.channelId?"Connecting / idle":"Not playing")+"**")+
          "\n**Upcoming:** "+queue.length+" track(s)";
      },
      find:(i,query)=>selected(i).find(i,scope,query),
      run:(i,request,expected)=>selected(i).execute(i,scope,request,isGuardedMusicAction(request.action)?{expected}:undefined),
    });
    const context={dashboard,albums,youtube,jellyfin};
    this.guilds.set(guild,context);
    return context;
  }
  voiceStateChanged(guild:string,user:string,channel:string|null,bot:string|undefined){
    const context=this.guilds.get(guild);
    if(!context)return;
    context.youtube.voice.voiceStateChanged(guild,user,channel,bot);
    context.jellyfin.voice.voiceStateChanged(guild,user,channel,bot);
  }
  removeGuild(guild:string){
    const context=this.guilds.get(guild);
    if(!context)return;
    context.youtube.voice.shutdown();context.jellyfin.voice.shutdown();this.guilds.delete(guild);
  }
  shutdown(){for(const guild of [...this.guilds.keys()])this.removeGuild(guild);}
}
