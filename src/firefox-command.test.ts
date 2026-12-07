import {expect,test} from "bun:test";
import {MessageFlags} from "discord.js";
import {firefoxCommand,firefoxTogglePath,replyFirefox} from "./firefox-command";

const config={guildId:"private",ownerId:"owner",path:"/private/firefox-toggle"};
function fake(guildId:string|null,userId:string) {
  const events:unknown[]=[];
  return {events,guildId,user:{id:userId},
    reply:async(value:unknown)=>{events.push(["reply",value]);},
    deferReply:async(value:unknown)=>{events.push(["defer",value]);},
    editReply:async(value:unknown)=>{events.push(["edit",value]);}};
}

test("requires an opt-in absolute helper path and no Discord input options",()=>{
  expect(firefoxTogglePath(config.path)).toBe(config.path);
  for(const path of [undefined,"","relative/toggle","/bad\0path"])expect(firefoxTogglePath(path)).toBeNull();
  expect(firefoxCommand.toJSON().options).toEqual([]);
});

test("rejects DMs, other guilds and other users without executing",async()=>{
  for(const [guild,user] of [[null,"owner"],["outside","owner"],["private","friend"]] as const){
    const context=fake(guild,user);
    await replyFirefox(context,config,async()=>{throw Error("must not execute");});
    expect(context.events).toEqual([["reply",{content:"Not authorized.",flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}}]]);
  }
});

test("the owner runs only the configured helper and receives an ephemeral result",async()=>{
  const context=fake("private","owner");
  await replyFirefox(context,config,async path=>{expect(path).toBe(config.path);return "Firefox started.\n";});
  expect(context.events).toEqual([
    ["defer",{flags:MessageFlags.Ephemeral}],
    ["edit",{content:"Firefox started.",allowedMentions:{parse:[]}}],
  ]);
});

test("handles an absent helper and keeps subprocess errors private",async()=>{
  const disabled=fake("private","owner");
  await replyFirefox(disabled,{...config,path:null},async()=>{throw Error("must not execute");});
  expect(disabled.events).toEqual([["reply",{content:"Firefox toggle is not configured.",flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}}]]);
  const failed=fake("private","owner");
  await replyFirefox(failed,config,async()=>{throw Error("secret local error");});
  expect(JSON.stringify(failed.events)).toContain("Firefox could not be toggled");
  expect(JSON.stringify(failed.events)).not.toContain("secret local error");
});
