import { expect,test } from "bun:test";
import { ApplicationIntegrationType, InteractionContextType } from "discord.js";
import type { AutocompleteInteraction } from "discord.js";
import { commandChoices } from "../../src/command-autocomplete";

function input(p:{
  command?:string; action?:string; field?:string; value?:string; channel?:string;
  user?:string; guild?:string; commandGuild?:string; channelGuild?:string; install?:string;
}={}):AutocompleteInteraction{
  return {commandName:p.command??"music",context:InteractionContextType.Guild,
    guildId:p.guild??"guild",commandGuildId:p.commandGuild??"guild",user:{id:p.user??"owner"},
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:p.install??"guild"},
    inCachedGuild:()=>true,channelId:p.channel??"text",
    channel:{guildId:p.channelGuild??"guild",id:p.channel??"text"},
    options:{getSubcommand:()=>p.action??"play",getFocused:()=>({name:p.field??"query",value:p.value??"som"})},
  } as unknown as AutocompleteInteraction;
}

test("only the configured owner and guild install can autocomplete; negative routes do not query the music index",()=>{
  let calls=0;
  const source={music:()=>{calls++;return [];}};
  for(const options of [
    {user:"guest"},{guild:"other"},{commandGuild:"other"},{install:"other"},{channelGuild:"other"},
  ]) {
    expect(commandChoices(input(options),"owner","guild",source)).toEqual([]);
  }
  expect(calls).toBe(0);
});

test("only music play can autocomplete",()=>{
  const calls:string[]=[];
  const source={
    music:(q:string)=>{calls.push("music:"+q);return [{name:"Some song",value:"opaque-id"}];},
  };
  expect(commandChoices(input(),"owner","guild",source)).toEqual([{name:"Some song",value:"opaque-id"}]);
  expect(commandChoices(input({action:"search"}),"owner","guild",source)).toEqual([]);
  expect(commandChoices(input({action:"skip"}),"owner","guild",source)).toEqual([]);
  expect(commandChoices(input({field:"another"}),"owner","guild",source)).toEqual([]);
  expect(commandChoices(input({command:"autoresponse",action:"remove",field:"trigger"}),"owner","guild",source)).toEqual([]);
  expect(calls).toEqual(["music:som"]);
});
