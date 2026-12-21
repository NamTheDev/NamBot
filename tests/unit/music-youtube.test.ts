import { expect, test } from "bun:test";
import { ApplicationIntegrationType, ChannelType, InteractionContextType, type ChatInputCommandInteraction, type VoiceChannel, type Client } from "discord.js";
import { MusicCommands, musicContextAllowed } from "../../src/music-command";
import { MusicRuntime, MusicSourcePreferences, allowedPrivateListener, allowedPrivateRoom } from "../../src/music-runtime";
import { parseYouTubeSongs, YouTubeMusicLibrary, youtubeDlArgs, youtubeTrackId, isYouTubeTrack } from "../../src/music-youtube";
import { MusicVoice, streamFfmpegArgs } from "../../src/music-voice";

const owner="111111111111111111", friend="222222222222222222", guest="333333333333333333", bot="444444444444444444";
const scope={owner,guild:"guild",sourceUsers:[owner,friend]};
const song={videoId:"aBcD_ef-123",title:"Song",artist:"Artist",album:"Album",durationSeconds:180};
const track=parseYouTubeSongs([song])[0]!;
function interaction(user:string,options:{guild?:string;install?:string;commandGuild?:string|null;voice?:string;bot?:boolean}={}){
  const guild=options.guild??"guild";
  return {inCachedGuild:()=>true,isChatInputCommand:()=>true,guildId:guild,
    commandGuildId:options.commandGuild===undefined?null:options.commandGuild,context:InteractionContextType.Guild,
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:options.install??guild},
    channel:{id:"text",guildId:guild,type:ChannelType.GuildText},channelId:"text",
    user:{id:user,bot:options.bot??false},guild:{
      voiceStates:{cache:new Map(options.voice?[[user,{channelId:options.voice}]]:[])},
    }} as unknown as ChatInputCommandInteraction;
}
test("YouTube Music is the default everywhere and only the explicit whitelist can switch",()=>{
  const a=new MusicSourcePreferences([owner,friend],true), b=new MusicSourcePreferences([owner,friend],true);
  expect(a.source(owner)).toBe("youtube");expect(a.source(friend)).toBe("youtube");expect(a.source(guest)).toBe("youtube");
  expect(a.toggle(guest)).toBe(false);expect(a.toggle(owner)).toBe(true);
  expect(a.source(owner)).toBe("jellyfin");expect(a.source(friend)).toBe("youtube");expect(b.source(owner)).toBe("youtube");
  expect(a.toggle(friend)).toBe(true);expect(a.toggle(owner)).toBe(true);
  expect(a.source(owner)).toBe("youtube");expect(a.source(friend)).toBe("jellyfin");
  expect(new MusicSourcePreferences([owner],false).toggle(owner)).toBe(false);
});
test("accepts global guild-installed music but rejects cross-guild, user-installed or bot actions",()=>{
  expect(musicContextAllowed(interaction(guest),scope)).toBe(true);
  expect(musicContextAllowed(interaction(guest,{commandGuild:"guild"}),scope)).toBe(true);
  expect(musicContextAllowed(interaction(guest,{guild:"other"}),scope)).toBe(false);
  expect(musicContextAllowed(interaction(guest,{install:"other"}),scope)).toBe(false);
  expect(musicContextAllowed(interaction(guest,{commandGuild:"other"}),scope)).toBe(false);
  expect(musicContextAllowed(interaction(guest,{bot:true}),scope)).toBe(false);
});
test("ordinary users cannot directly call private library actions; whitelist is not dependent on Discord roles",async()=>{
  const library=new MusicCommands(undefined,undefined,{source:"jellyfin"});
  for(const action of ["dashboard","search","play","queue","stop","skip","resume","transfer-host"] as const)
    expect(library.may(interaction(guest,{voice:"voice"}),scope,action)).toBe(false);
  expect(await library.find(interaction(guest),scope,"private")).toEqual([]);
  expect((await library.execute(interaction(guest),scope,{action:"play",query:"private"})).content).toBe("Not authorized.");
  expect(library.may(interaction(owner),scope,"search")).toBe(true);
  expect(library.may(interaction(friend),scope,"search")).toBe(true);
  expect(library.may(interaction(friend),{...scope,sourceSelected:()=>false},"search")).toBe(false);
  const youtube=new MusicCommands(undefined,undefined,{source:"youtube",youtube:new YouTubeMusicLibrary(async()=>[song])});
  expect(youtube.may(interaction(guest),scope,"search")).toBe(true);
  expect((await youtube.find(interaction(guest),scope,"artist song"))[0]?.value).toBe(track.id);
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
test("private music room excludes non-whitelisted users and other bots, stops when they join",()=>{
  expect(allowedPrivateListener([owner,friend],bot,bot)).toBe(true);
  expect(allowedPrivateListener([owner,friend],guest,bot)).toBe(false);
  const room=(ids:string[])=>({client:{user:{id:bot}},members:new Map(ids.map(id=>[id,{}]))}) as unknown as VoiceChannel;
  expect(allowedPrivateRoom([owner,friend],room([owner,friend,bot]))).toBe(true);
  expect(allowedPrivateRoom([owner,friend],room([owner,guest,bot]))).toBe(false);
  const voice=new MusicVoice("/unused",undefined,{allowedListener:(id,b)=>allowedPrivateListener([owner,friend],id,b)});
  (voice as unknown as {session:unknown}).session={guild:"guild",channel:"voice",host:owner};
  let stopped=0;voice.stop=()=>{stopped++;return true;};
  voice.voiceStateChanged("guild",friend,"voice",bot);expect(stopped).toBe(0);
  voice.voiceStateChanged("other",guest,"voice",bot);expect(stopped).toBe(0);
  voice.voiceStateChanged("guild",guest,"voice",bot);expect(stopped).toBe(1);
});
test("each guild has distinct YouTube and Jellyfin voice and queue objects",()=>{
  const runtime=new MusicRuntime({} as Client,owner,"archive",[owner,friend],undefined,"unused");
  const a=runtime.forGuild("one"), b=runtime.forGuild("two");
  expect(a.youtube.voice).not.toBe(b.youtube.voice);
  expect(a.youtube.voice).not.toBe(a.jellyfin.voice);
  expect(runtime.forGuild("one")).toBe(a);
  runtime.shutdown();
});
test("cross-source voice gate denies before joining and rejects local track on network stream",async()=>{
  const v=new MusicVoice(undefined,undefined,{source:"youtube",blocked:()=>true});
  expect(await v.enqueue({} as VoiceChannel,track,{host:guest})).toBe("other-channel");
  expect(await v.enqueue({} as VoiceChannel,{id:"a",label:"file",path:"/etc/passwd",format:"mp3"},{host:guest})).toBe("unavailable");
});
