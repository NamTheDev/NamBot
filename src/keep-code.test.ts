import {expect,test} from "bun:test";
import {MessageFlags} from "discord.js";
import {keepCodeCommand,keepCodeText,replyKeepCode} from "./keep-code";

const access={guildId:"guild",ownerId:"owner",friendId:"friend",file:"/local/code"};
const code="kc_"+"a".repeat(43);
test("only the two approved users in the configured guild can read the code",async()=>{
  let reads=0;
  const read=async(path:string)=>{expect(path).toBe(access.file);reads++;return code+"\n";};
  for(const userId of ["owner","friend"]) expect(await keepCodeText({guildId:"guild",userId},access,read)).toContain(code);
  for(const context of [{guildId:"guild",userId:"stranger"},{guildId:"wrong",userId:"owner"},{guildId:null,userId:"friend"}]){
    expect(await keepCodeText(context,access,read)).toBe("Not authorized.");
  }
  expect(await keepCodeText({guildId:"guild",userId:"owner"},null,read)).toBe("Not authorized.");
  expect(reads).toBe(2);
});
test("malformed or missing files never leak content",async()=>{
  const context={guildId:"guild",userId:"owner"};
  for(const read of [async()=> "not-a-creation-code",async()=>{throw new Error("private file");}]){
    expect(await keepCodeText(context,access,read)).toBe("Keep’s creation code is unavailable.");
  }
});
test("reply is ephemeral with mentions disabled and no Reveal",async()=>{
  let sent: unknown;
  const interaction={guildId:"guild",user:{id:"friend"},reply:async(value:unknown)=>{sent=value;}};
  await replyKeepCode(interaction,access,async()=>code);
  expect(sent).toEqual({content:expect.stringContaining(code),flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
  expect(keepCodeCommand.toJSON().name).toBe("keep-code");
});
