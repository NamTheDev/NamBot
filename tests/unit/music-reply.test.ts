import { expect, test } from "bun:test";
import { AttachmentBuilder } from "discord.js";
import { deliverMusicReply, musicPayload, type MusicReply } from "../../src/music-reply";

const cover=new AttachmentBuilder(Buffer.from("fixture"),{name:"cover.jpg"});
const reply:MusicReply={content:"Now playing",visible:true,embeds:[
  {title:"Track",description:"**Artist:** Example",image:{url:"attachment://cover.jpg"}}
],files:[cover]};

test("a successful music result follows a private acknowledgement with a public interaction response",async()=>{
  const sent:unknown[]=[];
  const interaction={
    editReply:async(payload:unknown)=>{sent.push(payload);},
    followUp:async(payload:unknown)=>{sent.push(payload);},
    deleteReply:async()=>{sent.push("deleted");},
    channel:{send:async()=>{throw Error("No command result may use channel.send");}},
  } as unknown as Parameters<typeof deliverMusicReply>[0];
  await deliverMusicReply(interaction,reply);
  expect(sent).toEqual([{content:"Preparing channel response…",allowedMentions:{parse:[]}},{content:undefined,embeds:reply.embeds,files:[cover],allowedMentions:{parse:[]},flags:[]},"deleted"]);
});

test("a private error or non-public result edits the original response only",async()=>{
  const sent:unknown[]=[];
  const interaction={editReply:async(payload:unknown)=>{sent.push(payload);}} as unknown as Parameters<typeof deliverMusicReply>[0];
  await deliverMusicReply(interaction,{content:"",visible:false,embeds:[{title:"Album details"}]});
  expect(sent).toEqual([{embeds:[{title:"Album details"}],allowedMentions:{parse:[]}}]);
});

test("without upload permission a playback notice retains text details but strips attachment references",()=>{
  expect(musicPayload(reply,true,false)).toEqual({
    embeds:[{title:"Track",description:"**Artist:** Example"}],allowedMentions:{parse:[]},
  });
});

test("without embed permission a playback notice uses plain text and does not attach media",()=>{
  expect(musicPayload(reply,false,true)).toEqual({content:"Now playing",allowedMentions:{parse:[]}});
});
