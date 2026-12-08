import { expect, test } from "bun:test";
import { AttachmentBuilder } from "discord.js";
import { deliverMusicReply, musicPayload, type MusicReply } from "../../src/music-reply";

const cover=new AttachmentBuilder(Buffer.from("fixture"),{name:"cover.jpg"});
const reply:MusicReply={content:"Now playing",visible:true,embeds:[
  {title:"Track",description:"**Artist:** Example",image:{url:"attachment://cover.jpg"}}
],files:[cover]};

test("a music result edits the original private response once, even when marked as a success",async()=>{
  const sent:unknown[]=[];
  const interaction={
    editReply:async(payload:unknown)=>{sent.push(payload);},
    channel:{send:async()=>{throw Error("No command result may use channel.send");}},
  } as unknown as Parameters<typeof deliverMusicReply>[0];
  await deliverMusicReply(interaction,reply);
  expect(sent).toEqual([{embeds:reply.embeds,files:[cover],allowedMentions:{parse:[]}}]);
});

test("a private settings result also edits the single original response",async()=>{
  const sent:unknown[]=[];
  const interaction={editReply:async(payload:unknown)=>{sent.push(payload);}} as unknown as Parameters<typeof deliverMusicReply>[0];
  await deliverMusicReply(interaction,{content:"",visible:false,embeds:[{title:"Voice control usage"}]});
  expect(sent).toEqual([{embeds:[{title:"Voice control usage"}],allowedMentions:{parse:[]}}]);
});

test("without upload permission a playback notice retains text details but strips attachment references",()=>{
  expect(musicPayload(reply,true,false)).toEqual({
    embeds:[{title:"Track",description:"**Artist:** Example"}],allowedMentions:{parse:[]},
  });
});

test("without embed permission a playback notice uses plain text and does not attach media",()=>{
  expect(musicPayload(reply,false,true)).toEqual({content:"Now playing",allowedMentions:{parse:[]}});
});
