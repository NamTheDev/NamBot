import { escapeMarkdown, type Client } from "discord.js";
import { MusicCommands, isGuardedMusicAction, musicVoiceIssue, type MusicScope } from "./music-command";
import { MusicDashboard } from "./music-dashboard";
import { YouTubeMusicLibrary } from "./music-youtube";
import { postNowPlaying, resolveVoiceChat } from "./music-voice-chat";
import { musicPayload } from "./music-reply";
import type { LastFm } from "./lastfm";

type GuildMusic = { dashboard:MusicDashboard; youtube:MusicCommands };
const MAX_STREAMS=4;

// No local library, Jellyfin configuration, persisted queue, or source switch is
// reachable from the production runtime. Old local files and queues are not read.
export class MusicRuntime {
  private readonly guilds=new Map<string,GuildMusic>();
  private readonly youtube=new YouTubeMusicLibrary();
  constructor(private readonly client:Client,private readonly owner:string,private readonly lastfm?:LastFm){}
  private capacity(){
    let active=0;
    for(const value of this.guilds.values())if(value.youtube.voice.channelId)active++;
    return active<MAX_STREAMS;
  }
  forGuild(guild:string):GuildMusic {
    const existing=this.guilds.get(guild);
    if(existing)return existing;
    const scope:MusicScope={owner:this.owner,guild,publicMusic:true};
    const youtube:MusicCommands=new MusicCommands(undefined,undefined,{source:"youtube",youtube:this.youtube,
      blocked:()=>!youtube.voice.channelId&&!this.capacity()});
    const resolve=resolveVoiceChat(this.client,guild,musicPayload);
    youtube.voice.onTrackPlaying=async(track,chat)=>{
      try{this.lastfm?.begin(track,chat,()=>youtube.voice.playbackMs(),()=>{
        const ids=new Set<string>();
        const g=this.client.guilds.cache.get(guild);
        if(g)for(const v of g.voiceStates.cache.values())if(v.channelId===chat.channel&&v.deaf===false&&v.member&&!v.member.user.bot)ids.add(v.id);
        return ids;
      });}catch{ /* Scrobbling must never interrupt playback. */ }
      await postNowPlaying(chat,resolve,()=>youtube.playingNotice(track));
    };
    const dashboard=new MusicDashboard(guild,{
      sourceLabel:"YouTube Music",
      lastfm:this.lastfm?i=>this.lastfm!.show(i):undefined,
      voiceIssue:musicVoiceIssue,
      mayOpen:i=>youtube.may(i,scope,"dashboard"),may:(i,action)=>youtube.may(i,scope,action),
      guard:(_i,action)=>youtube.guard(action),
      status:()=>{
        const {current,queue}=youtube.voice.snapshot();
        return (current?"**Playing:** "+escapeMarkdown(current.label).slice(0,180):"**"+(youtube.voice.channelId?"Connecting / idle":"Not playing")+"**")+
          "\n**Upcoming:** "+queue.length+" track(s)";
      },
      find:(i,query)=>youtube.find(i,scope,query),
      run:(i,request,expected)=>youtube.execute(i,scope,request,isGuardedMusicAction(request.action)?{expected}:undefined),
    });
    const context={dashboard,youtube};
    this.guilds.set(guild,context);
    return context;
  }
  voiceStateChanged(guild:string,user:string,channel:string|null,bot:string|undefined,deaf:boolean|null=null){
    this.lastfm?.voiceChanged(guild,user,channel,deaf);
    this.guilds.get(guild)?.youtube.voice.voiceStateChanged(guild,user,channel,bot);
  }
  removeGuild(guild:string){
    this.lastfm?.guildRemoved(guild);
    const context=this.guilds.get(guild);
    if(!context)return;
    context.youtube.voice.shutdown();this.guilds.delete(guild);
  }
  shutdown(){for(const guild of [...this.guilds.keys()])this.removeGuild(guild);}
}
