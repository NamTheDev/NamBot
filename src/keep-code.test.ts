import {expect,test} from "bun:test";
import {createHmac} from "node:crypto";
import {MessageFlags} from "discord.js";
import {keepCodeCommand,keepCodeText,replyKeepCode,issueKeepCode} from "./keep-code";

const access={guildId:"guild",ownerId:"owner",friendId:"friend",file:"/local/key"};
const key="a".repeat(64);
const pattern=/kc_[A-Za-z0-9_-]{43}/;

test("only the two approved users in the configured guild can issue codes",async()=>{
  let reads=0;
  const read=async(path:string)=>{expect(path).toBe(access.file);reads++;return key+"\n";};
  const issued = await Promise.all(["owner","friend"].map(userId=>keepCodeText({guildId:"guild",userId},access,read)));
  expect(issued[0]?.match(pattern)?.[0]).toBeDefined();
  expect(issued[1]?.match(pattern)?.[0]).toBeDefined();
  expect(issued[0]?.match(pattern)?.[0]).not.toBe(issued[1]?.match(pattern)?.[0]);
  for(const context of [{guildId:"guild",userId:"stranger"},{guildId:"wrong",userId:"owner"},{guildId:null,userId:"friend"}]){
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
test("reply is ephemeral with mentions disabled and no Reveal",async()=>{
  let sent: unknown;
  const interaction={guildId:"guild",user:{id:"friend"},reply:async(value:unknown)=>{sent=value;}};
  await replyKeepCode(interaction,access,async()=>key);
  expect(sent).toEqual({content:expect.stringMatching(pattern),flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
  expect(keepCodeCommand.toJSON().name).toBe("keep-code");
});
