import { ChannelType, PermissionFlagsBits } from "discord.js";
import type { Client, MessageCreateOptions } from "discord.js";
import type { MusicReply } from "./music-reply";
import type { VoiceChatTarget } from "./music-voice";

type Project=(result:MusicReply,embed:boolean,attachment:boolean)=>MessageCreateOptions;
type Send=(result:MusicReply)=>Promise<boolean>;
export type ResolveVoiceChat=(target:VoiceChatTarget)=>Promise<Send|undefined>;

export function resolveVoiceChat(client:Client,guild:string,project:Project):ResolveVoiceChat{
  return async target=>{
    const bot=client.user;
    if(!bot||target.guild!==guild||!target.valid())return;
    const channel=await client.channels.fetch(target.channel,{force:true});
    if(channel?.type!==ChannelType.GuildVoice||channel.guildId!==guild||channel.id!==target.channel)return;
    const allowed=()=>{
      if(!target.valid()||client.user?.id!==bot.id||
        channel.guild.voiceStates.cache.get(bot.id)?.channelId!==channel.id)return;
      const permissions=channel.permissionsFor(bot);
      if(permissions?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages]))return permissions;
    };
    if(!allowed())return;
    return async result=>{
      const permissions=allowed();
      if(!permissions)return false;
      await channel.send(project(result,permissions.has(PermissionFlagsBits.EmbedLinks),permissions.has(PermissionFlagsBits.AttachFiles)));
      return true;
    };
  };
}

export async function postNowPlaying(target:VoiceChatTarget,resolve:ResolveVoiceChat,format:()=>Promise<MusicReply>){
  const send=await resolve(target);
  if(!send||!target.valid())return false;
  const result=await format();
  return target.valid()&&await send(result);
}
