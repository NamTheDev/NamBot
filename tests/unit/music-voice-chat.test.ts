import { expect,test } from "bun:test";
import { AudioPlayerStatus, VoiceConnectionStatus } from "@discordjs/voice";
import { ChannelType, PermissionsBitField, PermissionFlagsBits } from "discord.js";
import type { Client, MessageCreateOptions } from "discord.js";
import { MusicVoice } from "../../src/music-voice";
import type { VoiceChatTarget } from "../../src/music-voice";
import type { Track } from "../../src/music-library";
import { postNowPlaying, resolveVoiceChat } from "../../src/music-voice-chat";
import { resolveVoiceAck } from "../../src/voice-control";

const track=(id:string):Track=>({id,path:"music/"+id+".mp3",label:id,format:"mp3"});

test("announcements follow only actual current Playing generations, once per track including the next queued track",()=>{
  const voice=new MusicVoice(undefined);
  const one=track("one"), two=track("two");
  const state={status:AudioPlayerStatus.Buffering,resource:{metadata:1}};
  const session={
    guild:"guild",channel:"voice",ready:true,generation:1,track:one,announced:undefined as number|undefined,
    connection:{state:{status:VoiceConnectionStatus.Ready},joinConfig:{channelId:"voice"}},
    player:{state},
  };
  const fake=voice as unknown as {session:typeof session;trackPlaying(s:typeof session,metadata:unknown):void};
  fake.session=session;
  const seen:{track:Track;chat:VoiceChatTarget}[]=[];
  voice.onTrackPlaying=async (track,chat)=>{seen.push({track,chat});};

  fake.trackPlaying(session,1);
  expect(seen).toHaveLength(0);
  state.status=AudioPlayerStatus.Playing;
  fake.trackPlaying(session,0);
  expect(seen).toHaveLength(0);
  fake.trackPlaying(session,1);
  fake.trackPlaying(session,1);
  expect(seen.map(x=>x.track.id)).toEqual(["one"]);
  expect(seen[0]?.chat.channel).toBe("voice");
  expect(seen[0]?.chat.valid()).toBe(true);

  session.track=two;
  session.generation=2;
  state.resource.metadata=2;
  expect(seen[0]?.chat.valid()).toBe(false);
  fake.trackPlaying(session,1);
  fake.trackPlaying(session,2);
  fake.trackPlaying(session,2);
  expect(seen.map(x=>x.track.id)).toEqual(["one","two"]);
  session.connection.joinConfig.channelId="other";
  expect(seen[1]?.chat.valid()).toBe(false);
});

function fixture(){
  let live=true, botChannel="active", fetches=0, beforeFetch:()=>void=()=>{};
  const permissions=new PermissionsBitField([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages]);
  const sent:MessageCreateOptions[]=[];
  const flags:{embed:boolean;attach:boolean}[]=[];
  const room={
    id:"active",guildId:"guild",type:ChannelType.GuildVoice as ChannelType,
    guild:{voiceStates:{cache:{get:()=>({channelId:botChannel})}}},
    permissionsFor:()=>permissions,
    async send(payload:MessageCreateOptions){sent.push(payload);},
  };
  const client={user:{id:"bot"},channels:{fetch:async()=>{
    fetches++;
    await Promise.resolve();
    beforeFetch();
    return room;
  }}} as unknown as Client;
  const target={guild:"guild",channel:"active",valid:()=>live};
  const resolve=resolveVoiceChat(client,"guild",(result,embed,attach)=>{
    flags.push({embed,attach});
    return {content:result.content,allowedMentions:{parse:[]}};
  });
  return {
    room,client,target,resolve,permissions,sent,flags,fetches:()=>fetches,
    move:(id:string)=>{botChannel=id;},stale:()=>{live=false;},duringFetch:(f:()=>void)=>{beforeFetch=f;},
  };
}

test("voice chat is the exact active GuildVoice channel with view/send permissions and no fallback",async()=>{
  const f=fixture();
  expect(await f.resolve({...f.target,guild:"other"})).toBeUndefined();
  expect(f.fetches()).toBe(0);
  expect(await f.resolve({...f.target,channel:"other"})).toBeUndefined();
  f.room.type=ChannelType.GuildText;
  expect(await f.resolve(f.target)).toBeUndefined();
  f.room.type=ChannelType.GuildVoice;
  f.room.guildId="other";
  expect(await f.resolve(f.target)).toBeUndefined();
  f.room.guildId="guild";
  f.move("other");
  expect(await f.resolve(f.target)).toBeUndefined();
  f.move("active");
  f.permissions.remove(PermissionFlagsBits.SendMessages);
  expect(await f.resolve(f.target)).toBeUndefined();
  f.permissions.add(PermissionFlagsBits.SendMessages);
  f.permissions.remove(PermissionFlagsBits.ViewChannel);
  expect(await f.resolve(f.target)).toBeUndefined();
  expect(f.sent).toEqual([]);
});

test("the same voice route serves skip and Now Playing, and rechecks freshness and permissions after awaits",async()=>{
  const f=fixture();
  const ack=await resolveVoiceAck(f.resolve)(f.target);
  expect(await ack!()).toBe(true);
  expect(f.sent[0]?.content).toBe("Skipped the current track.");
  f.permissions.add(PermissionFlagsBits.EmbedLinks);
  expect(await postNowPlaying(f.target,f.resolve,async()=>({content:"Now playing: Song",visible:true}))).toBe(true);
  expect(f.sent[1]?.content).toBe("Now playing: Song");
  expect(f.flags).toEqual([{embed:false,attach:false},{embed:true,attach:false}]);

  const delayed=await resolveVoiceAck(f.resolve)(f.target);
  f.move("different");
  expect(await delayed!()).toBe(false);
  expect(f.sent).toHaveLength(2);

  const moveDuringFetch=fixture();
  moveDuringFetch.duringFetch(moveDuringFetch.stale);
  expect(await moveDuringFetch.resolve(moveDuringFetch.target)).toBeUndefined();

  const replaceDuringArt=fixture();
  expect(await postNowPlaying(replaceDuringArt.target,replaceDuringArt.resolve,async()=>{
    await Promise.resolve();
    replaceDuringArt.stale();
    return {content:"Old track",visible:true};
  })).toBe(false);
  expect(replaceDuringArt.sent).toEqual([]);
});
