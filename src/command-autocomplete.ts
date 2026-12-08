import type { AutocompleteInteraction } from "discord.js";
import { guildCommandAccess } from "./owner-commands";

type Choice={name:string;value:string};
type Sources={
  music(query:string):Choice[];
  autoresponse(channel:string,query:string):Choice[];
};

export function commandChoices(i:AutocompleteInteraction,owner:string,guild:string,source:Sources):Choice[]{
  if(!guildCommandAccess(i,owner,guild)||!i.inCachedGuild()||i.channel?.guildId!==guild||i.channel.id!==i.channelId)return [];
  const action=i.options.getSubcommand(false), focused=i.options.getFocused(true);
  if(i.commandName==="music"&&focused.name==="query"&&(action==="play"||action==="search")){
    return source.music(focused.value);
  }
  if(i.commandName==="autoresponse"&&focused.name==="trigger"&&(action==="remove"||action==="toggle")){
    return source.autoresponse(i.channelId,focused.value);
  }
  return [];
}
