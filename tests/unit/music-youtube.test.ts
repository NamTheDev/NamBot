import { expect, test } from "bun:test";
import { ApplicationIntegrationType, ChannelType, InteractionContextType, type ChatInputCommandInteraction, type VoiceChannel, type Client } from "discord.js";
import { MusicCommands, musicContextAllowed, musicVoiceIssue, JOIN_VOICE_PROMPT } from "../../src/music-command";
import { MusicRuntime } from "../../src/music-runtime";
import { parseYouTubeSongs, YouTubeMusicLibrary, youtubeDlArgs, youtubeTrackId, isYouTubeTrack } from "../../src/music-youtube";
import { MusicVoice, streamFfmpegArgs } from "../../src/music-voice";

const owner="111111111111111111", friend="222222222222222222", guest="333333333333333333", bot="444444444444444444";
const scope={owner,guild:"guild",publicMusic:true as const};
const song={videoId:"aBcD_ef-123",title:"Song",artist:"Artist",album:"Album",durationSeconds:180};
const track=parseYouTubeSongs([song])[0]!;
function interaction(user:string,options:{guild?:string;install?:string;commandGuild?:string|null;voice?:string;stage?:boolean;bot?:boolean}={}){
  const guild=options.guild??"guild";
  return {inCachedGuild:()=>true,isChatInputCommand:()=>true,guildId:guild,
    commandGuildId:options.commandGuild===undefined?null:options.commandGuild,context:InteractionContextType.Guild,
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:options.install??guild},
    channel:{id:"text",guildId:guild,type:ChannelType.GuildText},channelId:"text",
    user:{id:user,bot:options.bot??false},guild:{
      voiceStates:{cache:new Map(options.voice?[[user,{channelId:options.voice,channel:{id:options.voice,type:options.stage?ChannelType.GuildStageVoice:ChannelType.GuildVoice}}]]:[])},
    }} as unknown as ChatInputCommandInteraction;
}
test("accepts global guild-installed music but rejects cross-guild, user-installed or bot actions",()=>{
  expect(musicContextAllowed(interaction(guest),scope)).toBe(true);
  expect(musicContextAllowed(interaction(guest,{commandGuild:"guild"}),scope)).toBe(true);
  expect(musicContextAllowed(interaction(guest,{guild:"other"}),scope)).toBe(false);
  expect(musicContextAllowed(interaction(guest,{install:"other"}),scope)).toBe(false);
  expect(musicContextAllowed(interaction(guest,{commandGuild:"other"}),scope)).toBe(false);
  expect(musicContextAllowed(interaction(guest,{bot:true}),scope)).toBe(false);
});
test("all users can search YouTube and local source is disabled even for owner and former whitelist",async()=>{
  const local=new MusicCommands(undefined,undefined,{source:"jellyfin"});
  for(const id of [owner,friend,guest]){
    for(const action of ["dashboard","search","play","queue","stop","skip","resume","transfer-host"] as const)
      expect(local.may(interaction(id,{voice:"voice"}),scope,action)).toBe(false);
    expect(await local.find(interaction(id),scope,"private")).toEqual([]);
    expect((await local.execute(interaction(id),scope,{action:"play",query:"private"})).content).toBe("Not authorized.");
  }
  const youtube=new MusicCommands(undefined,undefined,{source:"youtube",youtube:new YouTubeMusicLibrary(async()=>[song])});
  for(const id of [owner,friend,guest]){
    expect(youtube.may(interaction(id),scope,"search")).toBe(true);
    expect((await youtube.find(interaction(id,{voice:"voice"}),scope,"artist song"))[0]?.value).toBe(track.id);
  }
  expect(await youtube.loadAlbums(interaction(guest),scope)).toEqual([]);
});
test("during an active YouTube session only the host can skip, stop and transfer",()=>{
  const youtube=new MusicCommands(undefined,undefined,{source:"youtube",youtube:new YouTubeMusicLibrary(async()=>[song])});
  Object.defineProperties(youtube.voice,{channelId:{get:()=>"voice"},hostId:{get:()=>guest}});
  const host=interaction(guest,{voice:"voice"}), same=interaction(friend,{voice:"voice"}), outside=interaction(owner,{voice:"other"});
  for(const action of ["skip","stop","transfer-host"] as const){
    expect(youtube.may(host,scope,action)).toBe(true);
    expect(youtube.may(same,scope,action)).toBe(false);
    expect(youtube.may(outside,scope,action)).toBe(false);
  }
  expect(youtube.may(same,scope,"play")).toBe(true);
  expect(youtube.may(outside,scope,"play")).toBe(false);
  expect(youtube.may(outside,scope,"queue")).toBe(false);
});
test("strict video ID and track shape, bounded search result, no arbitrary URL",()=>{
  expect(track.source).toBe("youtube");
  expect(track.id).toBe(youtubeTrackId(song.videoId));
  expect(isYouTubeTrack(track)).toBe(true);
  expect(parseYouTubeSongs([{...song,videoId:"https://example.org"},{...song,videoId:"--exec"}, {...song,durationSeconds:7200}])).toEqual([]);
  const args=youtubeDlArgs(track);
  expect(args.at(-1)).toBe("https://www.youtube.com/watch?v="+song.videoId);
  expect(args).toContain("--ignore-config");expect(args).toContain("--no-cache-dir");
  expect(args[args.indexOf("-f")+1]).toBe("bestaudio");expect(args[args.indexOf("-o")+1]).toBe("-");
  expect(()=>youtubeDlArgs({...track,videoId:"--exec"})).toThrow();
  expect(()=>youtubeDlArgs({...track,path:"/etc/passwd"})).toThrow();
  const ff=streamFfmpegArgs();expect(ff[ff.indexOf("-i")+1]).toBe("pipe:0");
  expect(ff[ff.indexOf("-protocol_whitelist")+1]).toBe("pipe");
  expect(ff.slice(-3)).toEqual(["-f","opus","pipe:1"]);
});
test("YouTube metadata cache resolves only offered IDs without arbitrary lookups and expires",async()=>{
  let calls=0, now=0;
  const y=new YouTubeMusicLibrary(async()=>{calls++;return [song];},()=>now);
  expect(await y.search("ffffffffffff")).toEqual([]);expect(calls).toBe(0);
  expect(await y.search("song")).toEqual([track]);expect(await y.search("song")).toEqual([track]);
  expect(await y.search(track.id)).toEqual([track]);expect(calls).toBe(1);
  now=16*60_000;expect(await y.search(track.id)).toEqual([]);
});
test("each guild has distinct YouTube voice and queue objects; production has no local provider",()=>{
  const runtime=new MusicRuntime({} as Client,owner);
  const a=runtime.forGuild("one"), b=runtime.forGuild("two");
  expect(a.youtube.voice).not.toBe(b.youtube.voice);
  expect(Object.keys(a).sort()).toEqual(["dashboard","youtube"]);
  expect(runtime.forGuild("one")).toBe(a);
  runtime.shutdown();
});
test("cross-source voice gate denies before joining and rejects local track on network stream",async()=>{
  const v=new MusicVoice(undefined,undefined,{source:"youtube",blocked:()=>true});
  expect(await v.enqueue({} as VoiceChannel,track,{host:guest})).toBe("other-channel");
  expect(await v.enqueue({} as VoiceChannel,{id:"a",label:"file",path:"/etc/passwd",format:"mp3"},{host:guest})).toBe("unavailable");
});

test("production music requires a regular voice channel before doing any work",async()=>{
  let fetches=0;
  const youtube=new MusicCommands(undefined,undefined,{source:"youtube",youtube:new YouTubeMusicLibrary(async()=>{fetches++;return [song];})});
  for(const actor of [interaction(guest),interaction(guest,{voice:"stage",stage:true})]){
    expect(musicVoiceIssue(actor)).toBe(JOIN_VOICE_PROMPT);
    expect(youtube.may(actor,scope,"dashboard")).toBe(true);
    expect(await youtube.find(actor,scope,"song")).toEqual([]);
    for(const request of [{action:"play",query:"song"},{action:"search",query:"song"},{action:"resume"},{action:"queue"},{action:"skip"},{action:"stop"},{action:"transfer-host",target:friend}] as const)
      expect((await youtube.execute(actor,scope,request)).content).toBe(JOIN_VOICE_PROMPT);
  }
  expect(fetches).toBe(0);
  expect(musicVoiceIssue(interaction(guest,{voice:"voice"}))).toBeUndefined();
  expect((await youtube.find(interaction(guest,{voice:"voice"}),scope,"song"))[0]?.value).toBe(track.id);
});
