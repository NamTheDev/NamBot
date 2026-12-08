import {expect,test} from "bun:test";
import {ApplicationIntegrationType as Install,InteractionContextType as Context,MessageFlags,type InteractionReplyOptions} from "discord.js";
import {guildOwner,hostStatusCommand,isSensitiveGuildCommand,privateOwnerCommand,replyOwnerControl,replyOwnerMenu,restrictedGuildPayload,staleGlobalCommands} from "./owner-commands";

const owner="dedicated-owner",guild="allowed-guild";
const g={user:{id:owner},guildId:guild,context:Context.Guild,commandGuildId:guild,authorizingIntegrationOwners:{[Install.GuildInstall]:guild}};
const dm={user:{id:owner},guildId:null,context:Context.BotDM,authorizingIntegrationOwners:{[Install.UserInstall]:owner}};

test("sensitive command catalog is guild-scoped and default disabled for ordinary members",()=>{
  expect(restrictedGuildPayload(hostStatusCommand.toJSON())).toMatchObject({name:"host-status",default_member_permissions:"0"});
  for(const name of ["mc","host-status","firefox","funnel","update-system","keep-code"]){
    expect(isSensitiveGuildCommand(name)).toBe(true);
    expect(staleGlobalCommands.has(name)).toBe(true);
  }
  expect(isSensitiveGuildCommand("help")).toBe(false);
  expect(isSensitiveGuildCommand("status")).toBe(false);
  expect(privateOwnerCommand.toJSON()).toMatchObject({name:"owner",description:"Open a private menu",integration_types:[Install.UserInstall],contexts:[Context.BotDM,Context.PrivateChannel],options:[]});
});

test("Discord Administrator is not trusted and stale global or mismatched installation is rejected",()=>{
  expect(guildOwner(g,owner,guild)).toBe(true);
  const admin={...g,user:{id:"another-admin"},memberPermissions:{has:()=>true}};
  for(const context of [admin,{...g,user:{id:"friend"}},{...g,commandGuildId:null},{...g,guildId:"outside"},
    {...g,authorizingIntegrationOwners:{[Install.UserInstall]:owner}},
    {...g,authorizingIntegrationOwners:{[Install.GuildInstall]:"outside"}}]){
    expect(guildOwner(context,owner,guild)).toBe(false);
  }
});

test("only exact owner and their install can see private menu actions",async()=>{
  for(const i of [dm,{...dm,context:Context.PrivateChannel},{...dm,user:{id:"other"}},{...dm,authorizingIntegrationOwners:{[Install.UserInstall]:"other"}},{...dm,guildId:guild,context:Context.Guild}]){
    let reply:InteractionReplyOptions|undefined;
    await replyOwnerMenu({...i,reply:async x=>{reply=x;}},owner);
    expect(reply?.flags).toBe(MessageFlags.Ephemeral);
    const show=i.user.id===owner&&i.guildId===null&&i.authorizingIntegrationOwners[Install.UserInstall]===owner;
    if(show){
      const body=JSON.stringify(reply);
      expect(body).toContain("Host status");
      expect(body).toContain("Toggle Minecraft");
      expect(body).not.toMatch(/update-system|keep-code|firefox|Reveal/);
    }else{
      expect(reply?.content).toBe("Not authorized.");
      expect(reply?.components).toBeUndefined();
    }
  }
});

test("rechecks button authorization before host effects; replies and chunks stay ephemeral",async()=>{
  let toggles=0, reads=0, defers=0, edits=0, followups=0;
  const ops={host:async()=>{reads++;return "x".repeat(3100);},toggleMinecraft:async()=>{toggles++;return "mocked";},wait:()=>0};
  const i={...dm,customId:"owner:mc",reply:async(result:InteractionReplyOptions)=>{expect(result.flags).toBe(MessageFlags.Ephemeral);},
    deferReply:async(x:{flags:MessageFlags.Ephemeral})=>{expect(x.flags).toBe(MessageFlags.Ephemeral);defers++;},
    editReply:async()=>{edits++;},followUp:async(x:InteractionReplyOptions)=>{expect(x.flags).toBe(MessageFlags.Ephemeral);followups++;}};
  await replyOwnerControl({...i,user:{id:"not-owner"}},owner,ops);
  await replyOwnerControl({...i,authorizingIntegrationOwners:{[Install.UserInstall]:"wrong"}},owner,ops);
  await replyOwnerControl({...i,guildId:guild,context:Context.Guild},owner,ops);
  await replyOwnerControl({...i,customId:"owner:update-system"},owner,ops);
  expect([toggles,reads,defers,edits,followups]).toEqual([0,0,0,0,0]);
  await replyOwnerControl(i,owner,ops);
  await replyOwnerControl({...i,customId:"owner:host"},owner,ops);
  expect([toggles,reads,defers,edits,followups]).toEqual([1,1,2,2,1]);
});
