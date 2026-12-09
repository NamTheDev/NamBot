import {expect,test} from "bun:test";
import {createHmac} from "node:crypto";
import {ApplicationIntegrationType as Install,InteractionContextType as Context,MessageFlags,type InteractionReplyOptions} from "discord.js";
import {keepCodeText,replyKeepCode,issueKeepCode} from "../../src/keep-code";
import {replyOwnerControl,replyOwnerMenu,type Operations} from "../../src/owner-commands";

const access={guildId:"guild",ownerId:"owner",file:"/local/key"};
const key="a".repeat(64);
const pattern=/kc_[A-Za-z0-9_-]{43}/;

test("only the exact owner in the configured guild can issue codes",async()=>{
  let reads=0;
  const read=async(path:string)=>{expect(path).toBe(access.file);reads++;return key+"\n";};
  const issued = await Promise.all([1,2].map(()=>keepCodeText({guildId:"guild",userId:"owner"},access,read)));
  expect(issued[0]?.match(pattern)?.[0]).toBeDefined();
  expect(issued[1]?.match(pattern)?.[0]).toBeDefined();
  expect(issued[0]?.match(pattern)?.[0]).not.toBe(issued[1]?.match(pattern)?.[0]);
  for(const context of [{guildId:"guild",userId:"friend"},{guildId:"guild",userId:"stranger"},{guildId:"wrong",userId:"owner"},{guildId:null,userId:"friend"},{guildId:null,userId:"owner"}]){
    expect(await keepCodeText(context,access,read)).toBe("Not authorized.");
  }
  expect(await keepCodeText({guildId:"guild",userId:"owner"},null,read)).toBe("Not authorized.");
  expect(reads).toBe(2);
});
test("the issuance format encodes timestamp, fresh randomness, and a scoped MAC",()=>{
  const at=1_760_000_000, code=issueKeepCode(key,at);
  const token=Buffer.from(code.slice(3),"base64url");
  expect(token.length).toBe(32);
  expect(token.readUInt32BE()).toBe(at);
  expect(token.subarray(16)).toEqual(createHmac("sha256",Buffer.from(key,"hex"))
    .update("keep.workspace-creation.v1\0").update(token.subarray(0,16)).digest().subarray(0,16));
  expect(issueKeepCode(key,at)).not.toBe(code);
});
test("malformed or missing files never leak content",async()=>{
  const context={guildId:"guild",userId:"owner"};
  for(const read of [async()=> "not-a-signing-key",async()=>{throw new Error("private file");}]){
    expect(await keepCodeText(context,access,read)).toBe("Keep’s creation code is unavailable.");
  }
});
test("the owner-menu button issues one token-only code fence, ephemerally with no mentions or Reveal",async()=>{
  const replies:InteractionReplyOptions[]=[];
  const g={guildId:"guild",user:{id:"owner"},context:Context.Guild,commandGuildId:"guild",authorizingIntegrationOwners:{[Install.GuildInstall]:"guild"}};
  const dm={guildId:null,user:{id:"owner"},context:Context.BotDM,commandGuildId:null,authorizingIntegrationOwners:{[Install.UserInstall]:"owner"}};
  let reads=0;
  const operations:Operations={"keep-code":i=>replyKeepCode(i,access,async()=>{reads++;return key;})};
  const methods={
    reply:async(value:InteractionReplyOptions)=>{replies.push(value);},
    deferReply:async()=>{}, editReply:async()=>{}, followUp:async()=>{},
  };
  await replyOwnerMenu({...g,...methods},"owner","guild",operations);
  expect(JSON.stringify(replies.pop())).toContain("owner:keep-code");
  await replyOwnerMenu({...dm,...methods},"owner","guild",operations);
  expect(JSON.stringify(replies.pop())).not.toContain("owner:keep-code");
  await replyOwnerMenu({...g,...methods},"owner","guild",{});
  expect(JSON.stringify(replies.pop())).not.toContain("owner:keep-code");
  for(const ctx of [dm,{...dm,context:Context.PrivateChannel},
    {...g,user:{id:"other"}},{...g,authorizingIntegrationOwners:{[Install.UserInstall]:"owner"}}]){
    await replyOwnerControl({...ctx,...methods,customId:"owner:keep-code"},"owner","guild",operations);
    expect(replies.pop()).toMatchObject({content:expect.not.stringMatching(pattern),flags:MessageFlags.Ephemeral});
  }
  expect(reads).toBe(0);
  await replyOwnerControl({...g,...methods,customId:"owner:keep-code"},"owner","guild",operations);
  expect(reads).toBe(1);
  expect(replies).toHaveLength(1);
  const reply=replies[0]!;
  expect(reply).toEqual({content:expect.stringMatching(pattern),flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
  const content=reply.content!;
  const code=content.match(pattern)?.[0];
  if (!code) throw new Error("Expected a generated test code.");
  expect(content.match(/kc_[A-Za-z0-9_-]{43}/g)).toEqual([code]);
  expect(content.split("\n")).toEqual([
    "One-time Keep workspace creation code (expires in 10 minutes):",
    "",
    "```",
    code,
    "```",
    "",
    "Enter it in **Settings → Cloud Sync → Create a workspace** at <https://namthedev.github.io/keep/>.",
  ]);
});
