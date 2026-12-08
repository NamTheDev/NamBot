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
  for(const text of ["skip this song","Hey NamBot, skip this song!","Nam bot, skip this song."]){
    expect(await suggestFromSpeech(text,()=>true,infer)).toBe(true);
  }
  for(const text of ["skip","I said skip this song","don't skip this song","how do I skip this song?"]){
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

test("forwarded buttons cannot skip; an opted-in listener needs separate owner approval", async()=>{
  const sent: {body:string;mentions:object}[]=[];
  const fakeClient={
    users:{fetch:async(id:string)=>({
      createDM:async()=>({
        type:ChannelType.DM,recipient:{id},id:id+"-dm",
        send:async(p:{content:string;allowedMentions:object})=>{
          sent.push({body:p.content,mentions:p.allowedMentions});return {id:"owner-card",edit:async()=>{}};
        }
      })
    })}
  } as unknown as Client;
  const fakeVoice={} as MusicVoice;
  const app=new VoiceSuggestions(fakeClient,fakeVoice,"guild","owner");
  let skips=0, available=true;
  const state=app as unknown as {pending?:{token:string;user:string;speaker:string;channel:string;message:string;expires:number;target:{valid:()=>boolean;skip:()=>boolean}}};
  const install=()=>{state.pending={
    token:"music-suggest:speaker",user:"member",speaker:"member",channel:"member-dm",message:"card",
    expires:Date.now()+30_000,target:{valid:()=>available,skip:()=>{skips++;return true;}}
  };};
  const button=(user:string,channel:string,token:string,message:string,guildId:string|null=null)=>({
    user:{id:user},channelId:channel,customId:token,message:{id:message},guildId,
    reply:async()=>{},update:async()=>{},editReply:async()=>{},deferUpdate:async()=>{}
  } as unknown as ButtonInteraction);
  install();
  await app.button(button("someone-else","member-dm","music-suggest:speaker","card"));
  await app.button(button("member","guild-chat","music-suggest:speaker","card","guild"));
  expect(skips).toBe(0);
  expect(sent.length).toBe(0);
  await app.button(button("member","member-dm","music-suggest:speaker","card"));
  expect(skips).toBe(0);
  expect(sent.length).toBe(1);
  expect(sent[0]?.body.startsWith("An opted-in listener")).toBe(true);
  expect(sent[0]?.mentions).toEqual({parse:[]});
  const ownerToken=state.pending!.token;
  await app.button(button("owner","owner-dm",ownerToken,"owner-card"));
  await app.button(button("owner","owner-dm",ownerToken,"owner-card"));
  expect(skips).toBe(1);
  install();available=false;
  await app.button(button("member","member-dm","music-suggest:speaker","card"));
  expect(sent.length).toBe(1);
  expect(skips).toBe(1);
});
