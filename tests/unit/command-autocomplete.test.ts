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

test("only the configured owner and guild install can autocomplete; negative routes do not query either source",()=>{
  let calls=0;
  const source={music:()=>{calls++;return [];},autoresponse:()=>{calls++;return [];}};
  for(const options of [
    {user:"guest"},{guild:"other"},{commandGuild:"other"},{install:"other"},{channelGuild:"other"},
  ]) {
    expect(commandChoices(input(options),"owner","guild",source)).toEqual([]);
    expect(commandChoices(input({...options,command:"autoresponse",action:"remove",field:"trigger"}),"owner","guild",source)).toEqual([]);
  }
  expect(calls).toBe(0);
});

test("dispatch limits music to play/search and rules to same-channel remove/toggle",()=>{
  const calls:string[]=[];
  const source={
    music:(q:string)=>{calls.push("music:"+q);return [{name:"Some song",value:"opaque-id"}];},
    autoresponse:(c:string,q:string)=>{calls.push("rule:"+c+":"+q);return [{name:"Some trigger",value:"some-trigger"}];},
  };
  expect(commandChoices(input(),"owner","guild",source)).toEqual([{name:"Some song",value:"opaque-id"}]);
  expect(commandChoices(input({action:"search"}),"owner","guild",source)).toHaveLength(1);
  expect(commandChoices(input({action:"skip"}),"owner","guild",source)).toEqual([]);
  expect(commandChoices(input({field:"another"}),"owner","guild",source)).toEqual([]);
  const rule={command:"autoresponse",field:"trigger",channel:"rules-channel"};
  expect(commandChoices(input({...rule,action:"remove"}),"owner","guild",source)).toEqual([{name:"Some trigger",value:"some-trigger"}]);
  expect(commandChoices(input({...rule,action:"toggle"}),"owner","guild",source)).toHaveLength(1);
  expect(commandChoices(input({...rule,action:"create"}),"owner","guild",source)).toEqual([]);
  expect(calls).toEqual(["music:som","music:som","rule:rules-channel:som","rule:rules-channel:som"]);
});
