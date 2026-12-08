import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerVoicePreference, type OwnerVoicePreference } from "../../src/owner-voice-preference";
import { expect,test } from "bun:test";
import { prompts, suggestFromSpeech, VoiceConsent } from "../../src/voice-skip";
import { ChannelType, type ButtonInteraction, type Client } from "discord.js";
import { VoiceSuggestions, voiceSuggestionsCommand } from "../../src/voice-suggestions";
import type { MusicVoice } from "../../src/music-voice";
test("consent is per listener and current voice channel",()=>{
  const c=new VoiceConsent();
  expect(c.inChannel("a","vc")).toBe(false);
  c.enable("a","vc");c.enable("b","vc");c.move("a","vc");
  expect(c.inChannel("a","vc")).toBe(true);
  c.move("a","other");c.move("a","vc");
  expect(c.inChannel("a","vc")).toBe(false);
  expect(c.inChannel("b","vc")).toBe(true);
  c.revoke("b");expect(c.inChannel("b","vc")).toBe(false);
});
test("only exact skip phrases bypass the model",async()=>{
  let calls=0;const infer=async()=>{calls++;return "skip"};
  for(const text of ["skip this song","Hey NamBot, skip this song!","Nam bot, skip this song.","Skip this song. Skip this song."]){
    expect(await suggestFromSpeech(text,()=>true,infer)).toBe(true);
  }
  for(const text of ["skip","I said skip this song","don't skip this song","how do I skip this song?","skip this song no wait","skip this song, don’t skip this song"]){
    expect(await suggestFromSpeech(text,()=>true,infer)).toBe(false);
  }
  expect(calls).toBe(0);
});
test("named paraphrases get one suggestion and fail closed on opt-out",async()=>{
  let allowed=true,calls=0;
  expect(await suggestFromSpeech("NamBot, play the next track",()=>allowed,async()=>{calls++;return "skip"})).toBe(true);
  expect(await suggestFromSpeech("NamBot, play the next track",()=>allowed,async()=>{allowed=false;calls++;return "skip"})).toBe(false);
  expect(await suggestFromSpeech("skip this song",()=>false)).toBe(false);
  expect(await suggestFromSpeech("NamBot, don't skip this song",()=>true,async()=>{calls++;return "skip"})).toBe(false);
  expect(calls).toBe(2);
});
test("consent is reversible and every DM prompt is a question",()=>{
  expect(voiceSuggestionsCommand.toJSON().options?.map(x=>x.name)).toEqual(["opt-in","opt-out","status"]);
  expect(prompts).toContain("Did you want to skip the song?");
  expect(prompts).toContain("Skipping the song?");
  expect(prompts.every(x=>x.endsWith("?"))).toBe(true);
});

test("automatic owner voice needs local consent and respects the durable stop marker",()=>{
  const dir=mkdtempSync(join(tmpdir(),"nambot-voice-preference-"));
  try{
    const marker=join(dir,"owner-voice-suggestions.disabled");
    expect(ownerVoicePreference(false,marker).enabled()).toBe(false);
    const active=ownerVoicePreference(true,marker);
    expect(active.enabled()).toBe(true);
    expect(active.disable()).toBe(true);
    expect(active.enabled()).toBe(false);
    expect(ownerVoicePreference(true,marker).enabled()).toBe(false);
    expect(statSync(marker).mode&0o777).toBe(0o600);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

function voiceCardFixture(preference?:OwnerVoicePreference){
  const sent:{user:string;id:string;buttons:string[];body:string;mentions:object}[]=[];
  const channels=new Map([["owner","vc"],["guest","vc"],["other","vc"]]);
  const fakeClient={
    guilds:{cache:new Map([["guild",{voiceStates:{cache:{get:(id:string)=>{
      const channel=channels.get(id);
      return channel?{channel:{type:ChannelType.GuildVoice,id:channel}}:undefined;
    }}}}]])},
    users:{fetch:async(user:string)=>({
      createDM:async()=>({
        type:ChannelType.DM,recipient:{id:user},id:user+"-dm",
        send:async(p:{components:{components:{data:{custom_id:string}}[]}[];content:string;allowedMentions:object})=>{
          const id="card-"+sent.length;
          sent.push({user,id,buttons:p.components[0]!.components.map(b=>b.data.custom_id),
            body:p.content,mentions:p.allowedMentions});
          return {id,edit:async()=>{}};
        }
      })
    })}
  } as unknown as Client;
  let cancellations=0,skips=0;
  const voice={privacyChanged:()=>{cancellations++;}} as unknown as MusicVoice;
  const app=new VoiceSuggestions(fakeClient,voice,"guild","owner",preference);
  const internal=app as unknown as {
    consent:VoiceConsent;
    authorization:(speaker:string,channel:string)=>()=>boolean;
    prompt:(user:string,speaker:string,target:{valid:()=>boolean;skip:()=>boolean},body:string,valid:()=>boolean)=>Promise<boolean>;
  };
  const suggest=(user:string,stillPlaying=()=>true)=>{
    const authorized=internal.authorization(user,"vc");
    const valid=()=>stillPlaying()&&authorized();
    return internal.prompt(user,user,{valid,skip:()=>{if(!valid())return false;skips++;return true;}},"Skip?",authorized);
  };
  const click=(user:string,card:{user:string;id:string;buttons:string[]},index:number,opts?:{channel?:string;message?:string;guild?:string})=>app.button({
    user:{id:user},channelId:opts?.channel??card.user+"-dm",customId:card.buttons[index],
    message:{id:opts?.message??card.id},guildId:opts?.guild??null,reply:async()=>{},update:async()=>{},
    deferUpdate:async()=>{},editReply:async()=>{}
  } as unknown as ButtonInteraction);
  return {app,internal,channels,sent,suggest,click,skips:()=>skips,cancellations:()=>cancellations};
}

test("only the exact owner can approve a guest’s request for the same track once",async()=>{
  const f=voiceCardFixture();
  let stillPlaying=true;
  f.internal.consent.enable("guest","vc");
  await f.suggest("guest",()=>stillPlaying);
  const card=f.sent[0]!;
  await f.click("other",card,0);
  await f.click("guest",card,0,{guild:"guild"});
  await f.click("guest",card,0,{channel:"wrong"});
  await f.click("guest",card,0,{message:"wrong"});
  expect(f.sent).toHaveLength(1);
  await f.click("guest",card,0);
  expect(f.skips()).toBe(0);
  const forwarded=f.sent[1]!;
  expect(forwarded.body.startsWith("An opted-in listener")).toBe(true);
  expect(forwarded.mentions).toEqual({parse:[]});
  await f.click("guest",forwarded,0);
  expect(f.skips()).toBe(0);
  await f.click("owner",forwarded,0);
  await f.click("owner",forwarded,0);
  expect(f.skips()).toBe(1);
  await f.suggest("guest",()=>stillPlaying);
  await f.click("guest",f.sent[2]!,0);
  stillPlaying=false;
  await f.click("owner",f.sent[3]!,0);
  expect(f.skips()).toBe(1);

  stillPlaying=true;
  await f.suggest("guest",()=>stillPlaying);
  stillPlaying=false;
  await f.click("guest",f.sent[4]!,0);
  expect(f.sent).toHaveLength(5);
  expect(f.skips()).toBe(1);
});

test("only the configured owner gets automatic capture, and their button turns it off",async()=>{
  let automatic=true;
  const f=voiceCardFixture({enabled:()=>automatic,disable:()=>{automatic=false;return true;}});
  expect(f.internal.authorization("owner","different")()).toBe(false);
  expect(f.internal.authorization("owner","vc")()).toBe(true);
  expect(f.internal.authorization("guest","vc")()).toBe(false);
  expect(await f.suggest("guest")).toBeUndefined();
  expect(f.sent.length).toBe(0);
  expect(await f.suggest("owner")).toBe(true);
  const card=f.sent[0]!;
  expect(card.buttons).toHaveLength(2);
  await f.click("owner",card,1,{guild:"guild"});
  await f.click("owner",card,1,{message:"wrong"});
  await f.click("owner",card,1,{channel:"wrong"});
  await f.click("guest",card,1);
  expect(automatic).toBe(true);
  expect(f.cancellations()).toBe(0);
  await f.click("owner",card,1);
  expect(automatic).toBe(false);
  expect(f.internal.authorization("owner","vc")()).toBe(false);
  await f.click("owner",card,0);
  await f.click("owner",card,1);
  expect(f.skips()).toBe(0);
  expect(f.cancellations()).toBe(1);
});

test("speaker can mute after forwarding and invalidate only their pending owner approval",async()=>{
  const f=voiceCardFixture();
  f.internal.consent.enable("guest","vc");
  f.internal.consent.enable("other","vc");
  expect(await f.suggest("guest")).toBe(true);
  const original=f.sent[0]!;
  await f.click("guest",original,0);
  const forwarded=f.sent[1]!;
  expect(forwarded.user).toBe("owner");
  expect(forwarded.buttons).toHaveLength(1);
  await f.click("guest",original,1);
  expect(f.internal.authorization("guest","vc")()).toBe(false);
  expect(f.internal.authorization("other","vc")()).toBe(true);
  await f.click("owner",forwarded,0);
  expect(f.skips()).toBe(0);
});

test("an old consent card cannot revoke a later grant",async()=>{
  const f=voiceCardFixture();
  f.internal.consent.enable("guest","vc");
  await f.suggest("guest");
  const original=f.sent[0]!;
  f.channels.delete("guest");
  f.app.voiceStateChanged("guest",null);
  f.channels.set("guest","vc");
  f.internal.consent.enable("guest","vc");
  await f.click("guest",original,1);
  expect(f.internal.authorization("guest","vc")()).toBe(true);
});
