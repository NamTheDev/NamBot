import {expect,test} from "bun:test";
import {ApplicationIntegrationType as Install,InteractionContextType as Context,MessageFlags,type InteractionReplyOptions} from "discord.js";
import {guildOwnerCommand,isFormerOwnerCommand,privateOperation,privateOwnerCommand,replyOwnerControl,replyOwnerMenu,staleGlobalCommands,type Operations} from "../../src/owner-commands";

const owner="dedicated-owner",guild="allowed-guild";
const g={user:{id:owner},guildId:guild,context:Context.Guild,commandGuildId:guild,authorizingIntegrationOwners:{[Install.GuildInstall]:guild}};
const dm={user:{id:owner},guildId:null,context:Context.BotDM,commandGuildId:null,authorizingIntegrationOwners:{[Install.UserInstall]:owner}};
const invalid=[
  {...g,user:{id:"other-admin"},memberPermissions:{has:()=>true}},
  {...g,guildId:"other-guild",authorizingIntegrationOwners:{[Install.GuildInstall]:"other-guild"}},
  {...g,authorizingIntegrationOwners:{[Install.UserInstall]:owner}},
  {...dm,authorizingIntegrationOwners:{[Install.UserInstall]:"other"}},
  {...dm,user:{id:"another-user"}},
];
const actions = ["host","mc","firefox","funnel-list","update"] as const;

test("registers one generic owner name for each install and retires old standalone ops, except the guild Keep code",()=>{
  expect(guildOwnerCommand.toJSON()).toMatchObject({name:"owner",default_member_permissions:"0",options:[]});
  expect(privateOwnerCommand.toJSON()).toMatchObject({name:"owner",integration_types:[Install.UserInstall],contexts:[Context.BotDM,Context.PrivateChannel],options:[]});
  for(const name of ["host-status","mc","firefox","funnel","update-system","update-server"]){
    expect(isFormerOwnerCommand(name)).toBe(true);
    expect(staleGlobalCommands.has(name)).toBe(true);
  }
  expect(isFormerOwnerCommand("keep-code")).toBe(false);
  expect(staleGlobalCommands.has("keep-code")).toBe(true);
  expect(isFormerOwnerCommand("status")).toBe(false);
});

test("only the approved guild install and owner's personal install show enabled private buttons",async()=>{
  const ops=Object.fromEntries(actions.map(a=>[a,async()=>{}])) as Operations;
  for(const ctx of [g,dm,{...dm,context:Context.PrivateChannel},...invalid,{...g,commandGuildId:null}]){
    let reply:InteractionReplyOptions|undefined;
    await replyOwnerMenu({...ctx,reply:async x=>{reply=x;}},owner,guild,ops);
    expect(reply?.flags).toBe(MessageFlags.Ephemeral);
    const allowed=ctx===g || ctx===dm || ctx.context===Context.PrivateChannel;
    if(allowed){
      const body=JSON.stringify(reply);
      for(const action of actions) expect(body).toContain('"owner:'+action+'"');
      expect(body).toContain("Toggle Firefox");
      expect(body).toContain("List public links");
      expect(body).not.toMatch(/owner:keep-code|owner:funnel-toggle|Toggle Keep public link|Reveal/);
    } else {
      expect(reply?.content).toBe("Not authorized.");
      expect(reply?.components).toBeUndefined();
    }
  }
  let configurationReply:InteractionReplyOptions|undefined;
  await replyOwnerMenu({...dm,reply:async x=>{configurationReply=x;}},owner,guild,{host:async()=>{}});
  expect(JSON.stringify(configurationReply)).not.toMatch(/owner:firefox|owner:update/);
});

test("every button rechecks the exact user and installation; old or disabled IDs do nothing",async()=>{
  const called:string[]=[];
  const ops=Object.fromEntries(actions.map(a=>[a,async()=>{called.push(a);}])) as Operations;
  const reply=async(x:InteractionReplyOptions)=>{expect(x.flags).toBe(MessageFlags.Ephemeral);};
  const methods={reply,deferReply:async()=>{},editReply:async()=>{},followUp:async()=>{}};
  for(const ctx of invalid) for(const a of actions)
    await replyOwnerControl({...ctx,...methods,customId:"owner:"+a},owner,guild,ops);
  await replyOwnerControl({...dm,...methods,customId:"owner:keep-code"},owner,guild,ops);
  for(const ctx of [g,dm]){
    const staleOps={...ops,"funnel-toggle":async()=>{called.push("retired toggle");}};
    await replyOwnerControl({...ctx,...methods,customId:"owner:funnel-toggle",reply:async x=>{
      expect(x.content).toBe("Control unavailable. Reopen the private menu.");
      expect(x.flags).toBe(MessageFlags.Ephemeral);
    }},owner,guild,staleOps);
  }
  await replyOwnerControl({...dm,...methods,customId:"owner:firefox"},owner,guild,{});
  expect(called).toEqual([]);
  for(const ctx of [g,dm]) for(const a of actions)
    await replyOwnerControl({...ctx,...methods,customId:"owner:"+a},owner,guild,ops);
  expect(called).toEqual([...actions,...actions]);
});

test("operation output stays private, masks command errors, and refuses overlapping requests",async()=>{
  let finish!:(out:string)=>void;
  const run=privateOperation(()=>new Promise(resolve=>{finish=resolve;}));
  const calls:unknown[]=[];
  const i={
    reply:async(x:InteractionReplyOptions)=>{calls.push(x);},
    deferReply:async(x:{flags:MessageFlags.Ephemeral})=>{calls.push(x);},
    editReply:async(x:unknown)=>{calls.push(x);},
    followUp:async(x:InteractionReplyOptions)=>{calls.push(x);},
  };
  const pending=run(i);
  await run(i);
  expect(calls[1]).toMatchObject({flags:MessageFlags.Ephemeral,content:"This operation is already in progress."});
  finish("x".repeat(2400));
  await pending;
  expect(calls[0]).toMatchObject({flags:MessageFlags.Ephemeral});
  expect(calls[2]).toMatchObject({content:"x".repeat(1900),allowedMentions:{parse:[]}});
  expect(calls[3]).toMatchObject({flags:MessageFlags.Ephemeral,content:"x".repeat(500)});
  await privateOperation(async()=>{throw new Error("private local error");})(i);
  expect(JSON.stringify(calls)).not.toContain("private local error");
});
