
import { expect, test } from "bun:test";
import { AttachmentBuilder, ChannelType, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { deliverMusicReply, type MusicReply } from "../../src/music-reply";

const view = PermissionFlagsBits.ViewChannel;
const send = PermissionFlagsBits.SendMessages;
const embed = PermissionFlagsBits.EmbedLinks;
const attach = PermissionFlagsBits.AttachFiles;
function surface(options: { guild?: string; channelId?: string; allowed?: bigint[]; failSend?: boolean; failDelete?: boolean } = {}) {
  const calls: { kind: string; value?: unknown }[] = [];
  const interaction = {
    guildId: "guild",
    channelId: "music",
    appPermissions: new PermissionsBitField(options.allowed ?? [view, send, embed, attach]),
    channel: { type: ChannelType.GuildText, guildId: options.guild ?? "guild", id: options.channelId ?? "music",
      send: async (value: unknown) => { calls.push({kind:"send",value}); if (options.failSend) throw Error("failed"); } },
    deleteReply: async () => { calls.push({kind:"delete"}); if(options.failDelete)throw Error("failed"); },
    editReply: async (value: unknown) => { calls.push({kind:"edit",value}); },
  } as unknown as Parameters<typeof deliverMusicReply>[0];
  return { interaction, calls };
}

const result:MusicReply = { content:"Now playing",visible:true,embeds:[{ title:"Track",thumbnail:{url:"attachment://cover.jpg"} }],
  files:[new AttachmentBuilder(Buffer.from("fixture"),{name:"cover.jpg"})] };

test("publishes one music result to the exact regular guild text channel and clears only the loading response",async()=>{
  const {interaction,calls}=surface();
  await deliverMusicReply(interaction,"guild",result);
  expect(calls.map(x=>x.kind)).toEqual(["send","delete"]);
  expect(calls[0]?.value).toMatchObject({ embeds:result.embeds, files:result.files, allowedMentions:{parse:[]} });
  expect(calls[0]?.value).not.toHaveProperty("content");
});

test("a private control result is edited once and never sent to the channel",async()=>{
  const {interaction,calls}=surface();
  await deliverMusicReply(interaction,"guild",{ content:"",visible:false,embeds:[{title:"Voice control usage"}] });
  expect(calls.map(x=>x.kind)).toEqual(["edit"]);
  expect(calls[0]?.value).toEqual({embeds:[{title:"Voice control usage"}],allowedMentions:{parse:[]}});
});

test("a mismatched guild/channel or missing Send Messages never publishes",async()=>{
  for (const options of [{guild:"other"},{channelId:"another-channel"},{allowed:[view]}]) {
    const {interaction,calls}=surface(options);
    await deliverMusicReply(interaction,"guild",result);
    expect(calls.map(x=>x.kind)).toEqual(["edit"]);
  }
});

test("without Attach Files the same embed is posted without artwork",async()=>{
  const {interaction,calls}=surface({allowed:[view,send,embed]});
  await deliverMusicReply(interaction,"guild",result);
  expect(calls.map(x=>x.kind)).toEqual(["send","delete"]);
  expect(calls[0]?.value).toEqual({embeds:[{title:"Track"}],allowedMentions:{parse:[]}});
});

test("without Embed Links it posts the plain text once instead",async()=>{
  const {interaction,calls}=surface({allowed:[view,send,attach]});
  await deliverMusicReply(interaction,"guild",result);
  expect(calls.map(x=>x.kind)).toEqual(["send","delete"]);
  expect(calls[0]?.value).toEqual({content:"Now playing",allowedMentions:{parse:[]}});
});

test("failed delivery or cleanup never sends a second public copy",async()=>{
  const first=surface({failSend:true});
  await deliverMusicReply(first.interaction,"guild",result);
  expect(first.calls.map(x=>x.kind)).toEqual(["send","edit"]);
  expect(first.calls[1]?.value).toMatchObject({content:"Couldn’t verify the public music reply."});
  const second=surface({failDelete:true});
  await deliverMusicReply(second.interaction,"guild",result);
  expect(second.calls.map(x=>x.kind)).toEqual(["send","delete"]);
});
