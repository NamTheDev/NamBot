import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTracks, MusicLibrary, scanMusic, validateTrack } from "../../src/music-library";
import { musicAction, musicCommand, MusicCommands } from "../../src/music-command";
import { ApplicationCommandOptionType, ApplicationIntegrationType, ChannelType, InteractionContextType, type ChatInputCommandInteraction } from "discord.js";
import { AudioPlayerStatus, VoiceConnectionStatus } from "@discordjs/voice";
import { ffmpegArgs, MusicVoice } from "../../src/music-voice";

let folder: string;
let root: string;
async function track(path: string) {
  const target = join(root, path);
  const directory = target.slice(0, target.lastIndexOf("/"));
  await mkdir(directory, { recursive: true });
  await writeFile(target, "test");
  return target;
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "nambot-music-"));
  root = join(folder, "Music");
  await mkdir(root);
});
afterEach(() => rm(folder, { recursive: true, force: true }));

describe("Jellyfin music", () => {
  test("indexes artist/album titles, AAC and other common audio files, not artwork", async () => {
    await track("Artist/Album/01 - First Song.m4a");
    await track("Artist/Album/02 - Second Song.FLAC");
    await track("Artist/Album/folder.jpg");
    expect((await scanMusic(root)).map(t => [t.label, t.format])).toEqual([
      ["Artist / Album / First Song", "mov"], ["Artist / Album / Second Song", "flac"],
    ]);
  });
  test("ignores hidden files, directory symlinks, and audio file symlinks", async () => {
    const out = join(folder, "outside.m4a");
    await writeFile(out, "not allowed");
    await track(".private/hidden.mp3");
    await symlink(out, join(root, "wrong.m4a"));
    await symlink(folder, join(root, "outside"));
    expect(await scanMusic(root)).toEqual([]);
    await expect(validateTrack(root, { id: "1", label: "outside", path: out, format: "mov" })).rejects.toThrow("track_unavailable");
  });
  test("checks real containment again at playback after a file is replaced", async () => {
    const location = await track("normal.m4a");
    const entry = (await scanMusic(root))[0]!;
    expect(await validateTrack(root, entry)).toBe(location);
    await rm(location);
    const out = join(folder, "outside.m4a");
    await writeFile(out, "outside");
    await symlink(out, location);
    await expect(validateTrack(root, entry)).rejects.toThrow("track_unavailable");
  });
  test("ranks titles, matches artist words without accents, and supports stable exact IDs", async () => {
    await track("Tĩnh/Album/01 - Hello.m4a");
    await track("Other/Album/02 - Hello Live.m4a");
    const indexed = await scanMusic(root);
    const results = findTracks(indexed, "hello");
    expect(results[0]?.label).toBe("Tĩnh / Album / Hello");
    expect(findTracks(indexed, "tinh hello")).toEqual([results[0]!]);
    expect(findTracks(indexed, results[1]!.id)).toEqual([results[1]!]);
    expect(findTracks(indexed, "../../etc")).toEqual([]);
    expect(findTracks(indexed, " ")).toEqual([]);
    expect((await scanMusic(root)).map(t => t.id)).toEqual(indexed.map(t => t.id));
  });
  test("disables an unset library without probing the working directory", async () => {
    await expect(new MusicLibrary(undefined).search("hello")).rejects.toThrow("music_not_configured");
    await expect(scanMusic(".")).rejects.toThrow("invalid_music_directory");
  });
  test("exposes the intended subcommands and a harmless empty playback state", () => {
    expect(musicCommand.toJSON().options?.map(o => o.name)).toEqual(["search", "play", "queue", "skip", "stop", "voice-control", "transfer-host", "dashboard"]);
    const voice = new MusicVoice(root);
    expect(voice.snapshot()).toEqual({ current: undefined, queue: [] });
    expect(voice.skip()).toBe(false);
    expect(voice.stop()).toBe(false);
  });
  test("passes an absolute filename as an argument and configures local Opus output", () => {
    const file = "/Music/with spaces and 'quotes'.m4a";
    const argv = ffmpegArgs(file, "mov");
    expect(argv[argv.indexOf("-i") + 1]).toBe(file);
    expect(argv[argv.indexOf("-protocol_whitelist") + 1]).toBe("file,pipe");
    expect(argv.slice(-3)).toEqual(["-f", "opus", "pipe:1"]);
  });
});


test("music enqueues in the current voice channel without binding notification to the request chat",async()=>{
  await track("Artist/Album/00 - My Song.m4a");
  const music=new MusicCommands(root);
  const joined:string[]=[];
  music.voice.enqueue=async (channel,_track,request)=>{
    expect(request).toEqual({host:"owner",receive:true});
    joined.push(channel.id);
    return joined.length===1?"started":"queued";
  };
  const control={
    available:true,enabled:true,
    configure:(_mode:unknown)=>({content:"Voice controls are on.",visible:true}),
  };
  function command(kind:string,id="text-a",query="my song"){
    return {inCachedGuild:()=>true,isChatInputCommand:()=>true,guildId:"guild",commandGuildId:"guild",context:InteractionContextType.Guild,
      authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:"guild"},
      channel:{type:ChannelType.GuildText,id,guildId:"guild"},channelId:id,user:{id:"owner"},
      options:{getSubcommandGroup:()=>null,getSubcommand:()=>kind,getString:()=>query},guild:{
        members:{me:{id:"bot"}},voiceStates:{cache:{get:()=>({channel:{
          id:"active-voice",type:ChannelType.GuildVoice,permissionsFor:()=>({has:()=>true}),
        }})}},
      },
    } as unknown as ChatInputCommandInteraction;
  }
  const play=await music.run(command("play"),{owner:"owner",guild:"guild"},control);
  expect(play.visible).toBe(true);
  expect(play.content).toContain("My Song");
  expect(play.content).not.toContain(root);
  expect((await music.run(command("play","text-b"),{owner:"owner",guild:"guild"},control)).visible).toBe(true);
  expect(joined).toEqual(["active-voice","active-voice"]);
  expect((await music.run(command("search"),{owner:"owner",guild:"guild"},control)).visible).toBe(false);
  expect((await music.run(command("queue"),{owner:"owner",guild:"guild"},control)).visible).toBe(true);
  expect((await music.run(command("play"),{owner:"owner",guild:"other-guild"},control)).visible).toBe(false);
});


test("voice attempts bind the exact playback host and generation without initiating audio",()=>{
  const voice=new MusicVoice(root);
  const session={host:"original-host",guild:"guild",channel:"voice",ready:true,generation:1,hostGuard:Symbol(),trackGuard:Symbol(),
    track:{id:"track"},
    connection:{joinConfig:{selfDeaf:false,channelId:"voice"},state:{status:VoiceConnectionStatus.Ready}},
    player:{state:{status:AudioPlayerStatus.Playing}}};
  (voice as unknown as {session:typeof session}).session=session;
  expect(voice.prepareVoiceCommand("another-speaker",()=>true)).toBeUndefined();
  expect(voice.prepareVoiceCommand("original-host",()=>false)).toBeUndefined();
  const attempt=voice.prepareVoiceCommand("original-host",()=>true)!;
  expect(attempt.host).toBe("original-host");
  expect(attempt.chat.channel).toBe("voice");
  expect(attempt.chat.valid()).toBe(true);
  expect(attempt.valid()).toBe(true);
  session.generation++;
  expect(attempt.valid()).toBe(false);
  expect(attempt.chat.valid()).toBe(true);
  session.connection.joinConfig.channelId="elsewhere";
  expect(attempt.chat.valid()).toBe(false);
  attempt.close();
});


test("transfer validity is session-scoped; old host leaving cannot end playback but new host leaving does",()=>{
  const voice=new MusicVoice(root);
  const session={host:"initial-owner",guild:"guild",channel:"voice",ready:true,generation:1,
    hostGuard:Symbol(),trackGuard:Symbol(),track:{id:"track"},
    connection:{joinConfig:{selfDeaf:false,channelId:"voice"},state:{status:VoiceConnectionStatus.Ready}},
    player:{state:{status:AudioPlayerStatus.Playing}}};
  (voice as unknown as {session:typeof session}).session=session;
  const oldTrack=voice.guard("skip"),oldHost=voice.guard("transfer-host");
  let changes=0,stops=0;
  voice.onHostChanged=()=>{changes++;};
  voice.stop=()=>{stops++;return true;};
  const attempt=voice.prepareVoiceCommand("initial-owner",()=>true)!;
  expect(voice.transferHost("stranger","new-host")).toBe(false);
  expect(voice.transferHost("initial-owner","initial-owner")).toBe(false);
  expect(voice.transferHost("initial-owner","new-host")).toBe(true);
  expect(voice.hostId).toBe("new-host");
  expect(voice.guard("skip")).not.toBe(oldTrack);
  expect(voice.guard("stop")).not.toBe(oldHost);
  expect(attempt.signal.aborted).toBe(true);
  expect(attempt.chat.valid()).toBe(false);
  expect(attempt.skip()).toBe(false);
  expect(changes).toBe(1);
  voice.voiceStateChanged("guild","initial-owner",null,"bot");
  expect(stops).toBe(0);
  voice.voiceStateChanged("guild","new-host",null,"bot");
  expect(stops).toBe(1);
});

test("the exact current host can transfer only to a human in the same room, with no manual guest privilege",async()=>{
  const music=new MusicCommands(root);
  const owner="111111111111111111", guest="222222222222222222", bot="333333333333333333", outsider="444444444444444444";
  let host=owner;
  let guard=Symbol();
  Object.defineProperties(music.voice,{channelId:{get:()=>"voice"},hostId:{get:()=>host}});
  music.voice.guard=()=>guard;
  music.voice.transferHost=(actor,target)=>{
    if(actor!==host)return false;
    host=target;
    guard=Symbol();
    return true;
  };
  const scope={owner,guild:"guild"};
  const rooms=new Map([[owner,{channelId:"voice"}],[guest,{channelId:"voice"}],[bot,{channelId:"voice"}],[outsider,{channelId:"other"}]]);
  const people=new Map([owner,guest,bot,outsider].map(id=>[id,{id,user:{id,bot:id===bot}}]));
  const control={
    available:true,enabled:true,
    configure:(_mode:unknown,actor:string)=>({content:actor,visible:true}),
  };
  const i=(id:string,install="guild")=>({
    inCachedGuild:()=>true,isChatInputCommand:()=>false,context:InteractionContextType.Guild,
    guildId:"guild",channelId:"text",channel:{guildId:"guild",id:"text"},user:{id},
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:install},
    guild:{voiceStates:{cache:rooms},members:{cache:people}},
  }) as unknown as ChatInputCommandInteraction;
  expect((await music.execute(i(guest),scope,control,{action:"transfer-host",target:owner})).visible).toBe(false);
  expect((await music.execute(i(owner),scope,control,{action:"transfer-host",target:bot})).visible).toBe(false);
  expect((await music.execute(i(owner),scope,control,{action:"transfer-host",target:outsider})).visible).toBe(false);
  expect((await music.execute(i(owner),scope,control,{action:"transfer-host",target:guest},{expected:Symbol()})).visible).toBe(false);
  expect((await music.execute(i(owner),scope,control,{action:"transfer-host",target:guest},{expected:guard})).visible).toBe(true);
  expect(host).toBe(guest);
  expect(music.may(i(guest),scope,"dashboard")).toBe(true);
  expect(music.may(i(guest,"other"),scope,"dashboard")).toBe(false);
  for(const action of ["play","search","skip","stop","queue"] as const)expect(music.may(i(guest),scope,action)).toBe(false);
  expect((await music.execute(i(guest),scope,control,{action:"voice-control",mode:"opt-in"})).content).toBe(guest);
  expect(music.may(i(owner),scope,"transfer-host")).toBe(false);
  expect((await music.execute(i(guest),scope,control,{action:"transfer-host",target:owner})).visible).toBe(true);
  expect(host).toBe(owner);
});

test("slash actions retain pre-defer track and session guards, even when playback was absent",async()=>{
  const music=new MusicCommands(root);
  const owner="111111111111111111", guest="222222222222222222";
  const scope={owner,guild:"guild"};
  let token:symbol|undefined;
  const actions:string[]=[];
  const control={available:true,enabled:true,configure:()=>({content:"Ready",visible:true})};
  Object.defineProperties(music.voice,{channelId:{get:()=>"voice"},hostId:{get:()=>owner}});
  music.voice.guard=()=>token;
  music.voice.skip=()=>{actions.push("skip");return true;};
  music.voice.stop=()=>{actions.push("stop");return true;};
  music.voice.transferHost=()=>{actions.push("transfer-host");return true;};
  const member={id:guest,user:{id:guest,bot:false,system:false}};
  const voiceStates=new Map([[owner,{channelId:"voice"}],[guest,{channelId:"voice"}]]);
  const interaction=(kind:string)=>({
    inCachedGuild:()=>true,isChatInputCommand:()=>true,context:InteractionContextType.Guild,
    guildId:"guild",commandGuildId:"guild",channelId:"text",channel:{guildId:"guild",id:"text"},user:{id:owner},
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:"guild"},
    options:{getSubcommandGroup:()=>null,getSubcommand:()=>kind,getUser:()=>({id:guest})},
    guild:{voiceStates:{cache:voiceStates},members:{cache:new Map([[guest,member]])}},
  }) as unknown as ChatInputCommandInteraction;
  for(const action of ["skip","stop","transfer-host"] as const){
    const before=music.captureGuard(action);
    expect(before).toEqual({expected:token});
    await Promise.resolve(); // Discord defer yields while playback advances or is replaced.
    token=Symbol();
    const stale=await music.run(interaction(action),scope,control,before);
    expect(stale.visible).toBe(false);
    expect(stale.content).toContain("Playback changed");
  }
  expect(actions).toEqual([]);
  const current=music.captureGuard("skip");
  expect((await music.run(interaction("skip"),scope,control,current)).visible).toBe(true);
  expect(actions).toEqual(["skip"]);
});


test("slash and dashboard Play do not join a voice channel abandoned while checking permissions",async()=>{
  await track("Artist/Album/00 - My Song.m4a");
  const music=new MusicCommands(root);
  const owner="111111111111111111", scope={owner,guild:"guild"};
  const control={available:true,enabled:true,configure:()=>({content:"Ready",visible:true})};
  const channel=(id:string)=>({id,type:ChannelType.GuildVoice,permissionsFor:()=>({has:()=>true})});
  let requesterRoom:string|undefined;
  let nextRoom:string|undefined;
  const joined:string[]=[];
  music.voice.enqueue=async vc=>{joined.push(vc.id);return "started";};
  const interaction=(slash:boolean)=>({
    inCachedGuild:()=>true,isChatInputCommand:()=>slash,context:InteractionContextType.Guild,
    guildId:"guild",commandGuildId:"guild",channelId:"text",channel:{id:"text",guildId:"guild",type:ChannelType.GuildText},
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:"guild"},user:{id:owner},
    options:{getSubcommandGroup:()=>null,getSubcommand:()=>"play",getString:()=>"my song"},
    guild:{
      voiceStates:{cache:{get:()=>requesterRoom?{channel:channel(requesterRoom)}:undefined}},
      members:{fetchMe:async()=>{await Promise.resolve();requesterRoom=nextRoom;return {id:"bot"};}},
    },
  }) as unknown as ChatInputCommandInteraction;
  requesterRoom="initial";
  nextRoom="moved";
  expect(await music.run(interaction(true),scope,control)).toEqual({
    content:"Your voice channel changed. Run Play again.",visible:false,
  });
  requesterRoom="initial";
  nextRoom=undefined;
  expect(await music.execute(interaction(false),scope,control,{action:"play",query:"my song"})).toEqual({
    content:"Your voice channel changed. Run Play again.",visible:false,
  });
  expect(joined).toEqual([]);
  requesterRoom=nextRoom="stayed";
  expect((await music.run(interaction(true),scope,control)).visible).toBe(true);
  expect(joined).toEqual(["stayed"]);
});

test("voice control uses true subcommands and routes only supported group actions",()=>{
  const group=musicCommand.toJSON().options?.find(option=>option.name==="voice-control");
  expect(group?.type).toBe(ApplicationCommandOptionType.SubcommandGroup);
  if(group?.type!==ApplicationCommandOptionType.SubcommandGroup)throw new Error("Missing voice control group");
  expect(group.options?.map(option=>[option.name,option.type])).toEqual(
    ["opt-in","opt-out","status","usage"].map(mode=>[mode,ApplicationCommandOptionType.Subcommand]),
  );
  const interaction=(group:string|null,sub:string|null)=>({
    options:{getSubcommandGroup:()=>group,getSubcommand:()=>sub},
  }) as unknown as ChatInputCommandInteraction;
  for(const sub of ["opt-in","opt-out","status","usage"]){
    expect(musicAction(interaction("voice-control",sub))).toBe("voice-control");
  }
  expect(musicAction(interaction(null,"skip"))).toBe("skip");
  expect(musicAction(interaction(null,"dashboard"))).toBe("dashboard");
  expect(musicAction(interaction(null,"voice-control"))).toBeNull();
  expect(musicAction(interaction(null,"usage"))).toBeNull();
  expect(musicAction(interaction("other","opt-in"))).toBeNull();
  expect(musicAction(interaction("voice-control","play"))).toBeNull();
});

test("grouped slash actions pass the exact selected voice mode to shared controls",async()=>{
  const owner="111111111111111111", scope={owner,guild:"guild"};
  const music=new MusicCommands(root);
  const seen:unknown[]=[];
  const control={available:true,enabled:false,configure:(mode:string,actor:string)=>{
    seen.push({mode,actor});
    return {content:"Private",visible:true};
  }};
  for(const sub of ["opt-in","opt-out","status","usage"]){
    const interaction={
      inCachedGuild:()=>true,isChatInputCommand:()=>true,context:InteractionContextType.Guild,
      guildId:"guild",commandGuildId:"guild",channelId:"text",channel:{guildId:"guild",id:"text"},user:{id:owner},
      authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:"guild"},
      options:{getSubcommandGroup:()=>"voice-control",getSubcommand:()=>sub},
      guild:{voiceStates:{cache:new Map()}},
    } as unknown as ChatInputCommandInteraction;
    expect(await music.run(interaction,scope,control)).toEqual({content:"Private",visible:false});
  }
  expect(seen).toEqual(["opt-in","opt-out","status","usage"].map(mode=>({mode,actor:owner})));
});

test("slash search has no query option, while slash play keeps autocomplete",()=>{
  const options=musicCommand.toJSON().options??[];
  const byName=(name:string)=>options.find(option=>option.name===name);
  expect(byName("search")).toMatchObject({type:ApplicationCommandOptionType.Subcommand});
  expect((byName("search") as {options?:unknown[]}).options??[]).toEqual([]);
  expect(byName("play")).toMatchObject({options:[{name:"query",autocomplete:true}]});
});

test("Add to queue starts idle playback only in permitted voice and never moves an active session",async()=>{
  await track("Artist/Album/00 - Chosen Song.m4a");
  const music=new MusicCommands(root);
  const owner="111111111111111111", scope={owner,guild:"guild"};
  let voiceId:string|undefined,allowed=true,live=true;
  const members:{me?:object;fetchMe:()=>Promise<object>}={me:{},fetchMe:async()=>{live=false;return {};}};
  const i={
    inCachedGuild:()=>true,isChatInputCommand:()=>false,context:InteractionContextType.Guild,
    guildId:"guild",channelId:"text",channel:{guildId:"guild",id:"text"},user:{id:owner},
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:"guild"},
    guild:{members,voiceStates:{cache:{get:()=>voiceId?{channel:{type:ChannelType.GuildVoice,id:voiceId,
      permissionsFor:()=>({has:()=>allowed})}}:undefined}}},
  } as unknown as ChatInputCommandInteraction;
  const [chosen]=await music.loadAlbums(i,scope);
  expect(chosen?.title).toBe("Chosen Song");
  const start:unknown[]=[];
  const enqueue=music.voice.enqueue.bind(music.voice);
  music.voice.enqueue=async(channel,song,request)=>{
    if(music.voice.channelId)return enqueue(channel,song,request);
    start.push([channel.id,song.id,request]);return "started";
  };
  const add=(expected?:symbol,id=chosen!.id)=>music.addAlbumTrack(i,scope,id,expected,true,()=>live);
  expect((await add()).reply.content).toContain("Join a regular voice channel");
  voiceId="active";
  allowed=false;
  expect((await add()).reply.content).toContain("View Channel, Connect, and Speak");
  allowed=true;
  delete members.me;
  expect((await add()).reply.content).toContain("Playback changed");
  expect(start).toEqual([]);
  live=true;
  members.me={};
  const started=await add();
  expect(started.added).toBe(true);
  expect(started.reply.visible).toBe(false);
  expect(started.reply.embeds?.[0]?.author?.name).toBe("Now playing");
  expect(start).toEqual([["active",chosen!.id,{host:owner,receive:true}]]);
  const session={channel:"active",track:{...chosen!,id:"000000000000"},ready:true,hostGuard:Symbol(),
    connection:{state:{status:VoiceConnectionStatus.Ready},joinConfig:{channelId:"active"}},queue:[] as typeof chosen[]};
  (music.voice as unknown as {session:typeof session}).session=session;
  expect((await add()).added).toBe(false);
  const expected=music.albumQueueGuard(i,scope);
  expect(expected).toBe(session.hostGuard);
  voiceId="other";
  expect((await add(expected)).reply.content).toContain("Join the active");
  voiceId="active";
  expect((await add(expected,"000000000099")).added).toBe(false);
  const queued=await add(expected);
  expect(queued.added).toBe(true);
  expect(queued.reply.visible).toBe(false);
  expect(queued.reply.embeds?.[0]?.description).toContain("**Queue position:** 1");
  expect(session.queue.map(item=>item?.id)).toEqual([chosen!.id]);
  expect(start).toHaveLength(1);
});
