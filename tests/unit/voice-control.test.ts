import { expect,test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChannelType } from "discord.js";
import type { Client } from "discord.js";
import { VoiceControl, resolveVoiceAck } from "../../src/voice-control";
import { voiceControlPreference } from "../../src/voice-control-preference";
import type { MusicVoice, VoiceTextOrigin } from "../../src/music-voice";
import { isVoiceSkip } from "../../src/voice-skip";

test("the spoken command is one word; only surrounding whitespace, case and terminal punctuation are ignored",()=>{
  for(const phrase of ["skip"," SKIP! ", "skip.", "Skip ?!"])expect(isVoiceSkip(phrase),phrase).toBe(true);
  for(const phrase of [
    "","escape","don't skip","skip this song","skip the song","skip this track","next track","skip skip",
    "skip this song no wait","I said skip this song","how do I skip?","skip, skip","maybe skip","please skip",
    "skip and stop","NamBot, skip",'"skip"',"s".repeat(81),
  ])expect(isVoiceSkip(phrase),phrase).toBe(false);
});

test("direct voice is default-off and only the private state controls restarts",()=>{
  const dir=mkdtempSync(join(tmpdir(),"nambot-voice-control-test-"));
  try{
    const file=join(dir,"voice-control");
    const setting=voiceControlPreference(file,"configured-owner");
    expect(setting.enabled()).toBe(false);
    expect(setting.setEnabled(true)).toBe(true);
    expect(statSync(file).mode&0o777).toBe(0o600);
    expect(voiceControlPreference(file,"configured-owner").enabled()).toBe(true);
    expect(voiceControlPreference(file,"different-owner").enabled()).toBe(false);
    expect(readFileSync(file,"utf8")).not.toContain("configured-owner");
    expect(setting.setEnabled(false)).toBe(true);
    expect(setting.enabled()).toBe(false);
    expect(voiceControlPreference(file,"configured-owner").enabled()).toBe(false);
    writeFileSync(file,"invalid\n");
    expect(voiceControlPreference(file,"configured-owner").enabled()).toBe(false);
  }finally{rmSync(dir,{recursive:true,force:true});}
});

function fixture(opts:{
  enabled?:boolean; text?:string; validOrigin?:boolean; host?:string;
  resolveOrigin?:()=>void;
  transcribe?:(signal:AbortSignal)=>Promise<string>;
}={}){
  const trackOrigin={guild:"configured-guild",channel:"track-text"} as const;
  const requested:VoiceTextOrigin[]=[];
  const notices:VoiceTextOrigin[]=[];
  const state={enabled:opts.enabled??true,inRoom:true,track:true,host:"owner",skips:0,captures:0,transcribed:0};
  let active:AbortController|undefined;
  const voice:Pick<MusicVoice,"onSpeaker"|"onHostChanged"|"prepareVoiceCommand"|"privacyChanged"|"hostId"|"channelId">={
    get hostId(){return state.host;},
    get channelId(){return "voice";},
    privacyChanged(){active?.abort();},
    prepareVoiceCommand(speaker,eligible){
      expect(speaker).toBe(state.host);
      if(!eligible())return;
      const token=new AbortController();
      active=token;
      const valid=()=>state.track&&!token.signal.aborted&&eligible();
      return {
        signal:token.signal,host:opts.host??state.host,origin:trackOrigin,valid,
        async capture(){
          state.captures++;
          return [Buffer.from([0xf8,0xff,0xfe])];
        },
        skip(){
          if(!valid())return false;
          state.skips++;
          state.track=false;
          return true;
        },
        close(){token.abort();active=undefined;},
      };
    },
  };
  const app=new VoiceControl(voice,"owner",{
    enabled:()=>state.enabled,
    setEnabled(value){state.enabled=value;return true;},
  },(_speaker,channel)=>state.inRoom&&channel==="voice",async origin=>{
    requested.push(origin);
    opts.resolveOrigin?.();
    return opts.validOrigin===false?undefined:async()=>{notices.push(origin);};
  },{
    available:true,
    async transcribe(_packets,signal){
      state.transcribed++;
      return opts.transcribe?await opts.transcribe(signal):(opts.text??"skip");
    },
  });
  const speak=(speaker="owner",channel="voice")=>voice.onSpeaker!(speaker,channel);
  const transfer=(target:string)=>{
    active?.abort();
    state.host=target;
    voice.onHostChanged?.();
  };
  return {app,speak,transfer,state,notices,requested,trackOrigin};
}

test("only the opted-in owner can skip and a single acknowledgement goes to that track's origin",async()=>{
  const f=fixture({enabled:false});
  expect(f.app.configure("status","owner").content).toContain("off");
  await f.speak();
  expect(f.state.captures).toBe(0);
  expect(f.app.configure("opt-in","owner").visible).toBe(false);
  await f.speak("guest");
  await f.speak("owner","different-voice-room");
  expect(f.state.captures).toBe(0);
  await f.speak();
  expect(f.state.transcribed).toBe(1);
  expect(f.state.skips).toBe(1);
  expect(f.notices).toEqual([f.trackOrigin]);
  await f.speak();
  expect(f.state.skips).toBe(1);
});

test("an owner who did not start playback is not transcribed",async()=>{
  const f=fixture({host:"different-host"});
  await f.speak();
  expect(f.state.captures).toBe(0);
  expect(f.state.transcribed).toBe(0);
  expect(f.state.skips).toBe(0);
});

test("ordinary speech, unverified routes and a replaced track never execute a skip",async()=>{
  const speech=fixture({text:"I said skip this song"});
  await speech.speak();
  expect(speech.state.skips).toBe(0);
  expect(speech.requested).toEqual([]);

  const noRoute=fixture({validOrigin:false});
  await noRoute.speak();
  expect(noRoute.requested).toEqual([noRoute.trackOrigin]);
  expect(noRoute.state.skips).toBe(0);
  expect(noRoute.notices).toEqual([]);

  const replaced=fixture({resolveOrigin:()=>{replaced.state.track=false;}});
  await replaced.speak();
  expect(replaced.requested).toEqual([replaced.trackOrigin]);
  expect(replaced.state.skips).toBe(0);
  expect(replaced.notices).toEqual([]);
});

test("opt-out immediately aborts a clip and invalidates a resulting command",async()=>{
  let markStarted!:(signal:AbortSignal)=>void;
  let release!:(text:string)=>void;
  const started=new Promise<AbortSignal>(resolve=>{markStarted=resolve;});
  const f=fixture({transcribe:signal=>new Promise<string>(resolve=>{release=resolve;markStarted(signal);})});
  const pending=f.speak();
  const signal=await started;
  expect(signal.aborted).toBe(false);
  expect(f.app.configure("opt-out","owner").visible).toBe(false);
  expect(signal.aborted).toBe(true);
  release("skip");
  await pending;
  expect(f.requested).toEqual([]);
  expect(f.state.skips).toBe(0);
});

test("acknowledgement never falls back from the exact configured guild text route",async()=>{
  const emitted:{content:string;allowedMentions:object}[]=[];
  let permissions=true;
  const channel={
    id:"track-text",guildId:"guild",type:ChannelType.GuildText,
    permissionsFor:()=>({has:()=>permissions}),
    async send(body:{content:string;allowedMentions:object}){emitted.push(body);},
  };
  const client={user:{id:"bot"},channels:{fetch:async()=>channel}} as unknown as Client;
  const resolve=resolveVoiceAck(client,"guild");
  expect(await resolve({guild:"other",channel:"track-text"})).toBeUndefined();
  expect(await resolve({guild:"guild",channel:"wrong-text"})).toBeUndefined();
  channel.guildId="other";
  expect(await resolve({guild:"guild",channel:"track-text"})).toBeUndefined();
  channel.guildId="guild";
  channel.type=ChannelType.DM;
  expect(await resolve({guild:"guild",channel:"track-text"})).toBeUndefined();
  channel.type=ChannelType.GuildText;
  permissions=false;
  expect(await resolve({guild:"guild",channel:"track-text"})).toBeUndefined();
  expect(emitted).toEqual([]);
  permissions=true;
  await (await resolve({guild:"guild",channel:"track-text"}))!();
  expect(emitted).toEqual([{content:"Skipped the current track.",allowedMentions:{parse:[]}}]);
});


test("a transferred guest must opt in as host and loses that consent after another transfer",async()=>{
  const f=fixture();
  expect(f.app.configure("opt-in","guest").content).toContain("Only the configured owner or current playback host");
  f.transfer("guest");
  await f.speak("owner");
  await f.speak("guest");
  expect(f.state.captures).toBe(0);
  expect(f.app.configure("opt-in","guest").visible).toBe(false);
  expect(f.app.configure("status","guest").content).toContain("opted in");
  f.transfer("owner");
  f.transfer("guest");
  expect(f.app.configure("status","guest").content).toContain("off");
  await f.speak("guest");
  expect(f.state.captures).toBe(0);
  f.app.configure("opt-in","guest");
  await f.speak("guest");
  expect(f.state.captures).toBe(1);
  expect(f.state.skips).toBe(1);
});


test("usage, consent and status are private; usage is informative without opting in",()=>{
  const f=fixture({enabled:false});
  const denied=f.app.configure("usage","guest");
  expect(denied.visible).toBe(false);
  expect(denied.embeds).toBeUndefined();

  const usage=f.app.configure("usage","owner");
  expect(usage.visible).toBe(false);
  expect(usage.content).toBe("");
  expect(usage.embeds).toHaveLength(1);
  const document=JSON.stringify(usage.embeds?.[0]);
  for(const phrase of ["opt-in","opt-out","status","transfer-host","playback host","one word","original text channel"]){
    expect(document).toContain(phrase);
  }
  expect(f.state.enabled).toBe(false);
  expect(f.state.captures).toBe(0);
  expect(f.app.configure("status","owner").visible).toBe(false);
  expect(f.app.configure("opt-in","owner").visible).toBe(false);
  expect(f.state.enabled).toBe(true);
  expect(f.app.configure("opt-out","owner").visible).toBe(false);
  expect(f.state.enabled).toBe(false);
});
