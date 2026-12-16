import { ApplicationCommandType, ApplicationIntegrationType, ChannelType, ContextMenuCommandBuilder, MessageFlags, PermissionFlagsBits as P, SlashCommandBuilder, type Interaction, type Message } from "discord.js";
import { createHash,randomBytes } from "node:crypto";
import { EXCLUDED_CHANNEL,archiveCommandAllowed,mediaUrls } from "./archive-core";
import { maxBytes } from "./archive-worker";

export const archiveCommands=[
  new SlashCommandBuilder().setName("backup").setDescription("Save attachments and URLs from your selected post, or erase its backup")
    .addStringOption(o=>o.setName("link").setDescription("Your original Discord message link").setRequired(true))
    .addBooleanOption(o=>o.setName("forget").setDescription("Erase every saved version of this post")),
  new SlashCommandBuilder().setName("restore").setDescription("Privately preview recovery of missing attachments and URLs")
    .addStringOption(o=>o.setName("link").setDescription("Original Discord message link").setRequired(true)),
  new ContextMenuCommandBuilder().setName("Back up post").setType(ApplicationCommandType.Message)
];
export function parseLink(link:string,guild:string){
  const match=/^https:\/\/(?:(?:ptb|canary)\.)?discord\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})$/.exec(link);
  if(!match||match[1]!==guild||match[2]===EXCLUDED_CHANNEL)return null;
  return {channel:match[2]!,id:match[3]!};
}
export async function filesOf(m:Message){
  const files=[];let left=maxBytes;
  for(const a of m.attachments.values()){
    const u=new URL(a.url);
    if(u.origin!=="https://cdn.discordapp.com"||!u.pathname.startsWith("/attachments/"+m.channelId+"/"+a.id+"/")||a.size>left)throw Error();
    const res=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000)});
    if(!res.ok||!res.body)throw Error();
    const parts:Uint8Array[]=[];let size=0;
    for await(const chunk of res.body){size+=chunk.length;if(size>a.size)throw Error();parts.push(chunk)}
    if(size!==a.size)throw Error();
    left-=size;
    files.push({name:a.name.replace(/[\\/\r\n]/g,"_"),bytes:Buffer.concat(parts).toString("base64")});
  }
  return files;
}
export async function missing(fetchOne:()=>Promise<unknown>){
  try{await fetchOne();return false}catch(e){return (e as {code?:number})?.code===10008}
}
export function outgoing(author:string,content:string,files:{name:string;bytes:string}[]){
  const heading="Restored post by <@"+author+">";
  const payload=files.map(f=>({name:f.name,attachment:Buffer.from(f.bytes,"base64")}));
  let text=heading+"\n"+content;
  if(text.length>2000){
    if(payload.length>=10)throw Error();
    payload.push({name:"original.txt",attachment:Buffer.from(content)});text=heading;
  }
  return {content:text,files:payload,allowedMentions:{parse:[] as never[]},flags:MessageFlags.SuppressEmbeds as const};
}
const previews=new Map<string,{link:string;revision:string;expires:number;actor:string}>();
export async function archiveInteraction(i:Interaction,members:readonly string[],guild:string){
  const button=i.isButton()&&i.customId.startsWith("recover:");
  if(!button&&!(i.isChatInputCommand()&&["backup","restore"].includes(i.commandName))&&
    !(i.isMessageContextMenuCommand()&&i.commandName==="Back up post"))return false;
  if(!i.isRepliable())return true;
  if(!archiveCommandAllowed(i.user.id,members,i.guildId,guild,i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall])||
    (!button&&i.isCommand()&&i.commandGuildId!==guild)){
    await i.reply({flags:MessageFlags.Ephemeral,content:"You don’t have permission to use this command."});return true;
  }
  const owner=i.user.id;
  await i.deferReply({flags:MessageFlags.Ephemeral});
  const reply=async(content:string)=>{await i.editReply({content,allowedMentions:{parse:[]}});return true};
  const pending=i.isButton()?previews.get(i.customId):undefined;
  if(button&&(!pending||pending.actor!==owner||pending.expires<Date.now()))return reply("Preview expired or not yours. Run /restore again.");
  if(i.isButton())previews.delete(i.customId);
  const link=i.isChatInputCommand()?i.options.getString("link",true):i.isMessageContextMenuCommand()?i.targetMessage.url:pending!.link;
  const ref=parseLink(link,guild);
  if(!ref)return reply("Use an eligible original message link in Archive.");
  const {channel,id}=ref;
  async function request(action:string,extra:object={}){
    const res=await fetch("http://localhost/",{unix:"/run/nambot-archive/store.sock",method:"POST",body:JSON.stringify({action,channel,id,guild,owner,...extra}),signal:AbortSignal.timeout(25000)});
    if(!res.ok)throw Error();
    return await res.json() as any;
  }
  if(i.isChatInputCommand()&&i.commandName==="backup"&&i.options.getBoolean("forget")){
    const result=await request("forget");
    return reply(result.forgotten?"All saved versions erased.":"No matching backup.");
  }
  const ch=await i.client.channels.fetch(channel,{force:true});
  if(!ch||!ch.isTextBased()||ch.isDMBased()||ch.guildId!==guild||ch.parentId===EXCLUDED_CHANNEL||
     (ch.isThread()&&(!ch.parentId||ch.archived||ch.locked))||
     !(ch.type===ChannelType.GuildText||ch.type===ChannelType.GuildAnnouncement||ch.isThread()))return reply("Channel unavailable.");
  for(const user of [i.client.user,i.user]){
    const member=await ch.guild.members.fetch(user.id);
    if(!ch.permissionsFor(member)?.has([P.ViewChannel,P.ReadMessageHistory]))return reply("Channel access required.");
    if(ch.type===ChannelType.PrivateThread&&!await ch.members.fetch(user.id).catch(()=>null))return reply("Thread membership required.");
  }
  const get=()=>ch.messages.fetch({message:id,force:true,cache:false});
  if(!button&&i.isCommand()&&i.commandName!=="restore"){
    const m=i.isMessageContextMenuCommand()?i.targetMessage:await get();
    if(m.author.id!==owner||m.author.bot||m.webhookId||m.channelId!==channel||m.guildId!==guild||m.id!==id)
      return reply("Only your own human-authored posts can be saved.");
    const urls=[...new Set([...mediaUrls(m.content),...m.embeds.flatMap(e=>[e.url,e.image?.url,e.thumbnail?.url,e.video?.url].filter((u):u is string=>typeof u==="string").flatMap(mediaUrls))])];
    if(!urls.length&&!m.attachments.size)return reply("No attachments or URLs to save. Ordinary message text is not backed up.");
    if(m.attachments.reduce((n,a)=>n+a.size,0)>maxBytes)return reply("Files exceed the 8 MiB per-post limit. Nothing saved.");
    const files=await filesOf(m);
    const revision=createHash("sha256").update(JSON.stringify([urls,files])).digest("hex");
    const result=await request("save",{record:{guildId:guild,authorId:owner,channelId:channel,parentId:ch.parentId??undefined,messageId:id,bot:false,webhook:false,urls,files,revision}});
    return reply(result.low?"Storage reserve reached. Nothing saved.":(result.saved?"Encrypted backup saved.":"Version already saved.")+" Keep this link for /restore or /backup forget:true\n<"+link+">");
  }
  if(!await missing(get))return reply("Original present or its absence cannot be verified. Nothing posted.");
  if(!ch.permissionsFor(i.client.user)?.has([ch.isThread()?P.SendMessagesInThreads:P.SendMessages,P.AttachFiles]))return reply("Posting and attachment permission required.");
  if(!pending){
    const v=await request("preview");
    if(v.missing)return reply("No matching backup.");
    const key="recover:"+randomBytes(16).toString("hex");
    previews.set(key,{link,revision:v.revision,expires:Date.now()+90000,actor:owner});
    setTimeout(()=>previews.delete(key),90000).unref();
    await i.editReply({content:"Restore media from one missing post: "+v.files+" file(s), "+v.urls+" URL(s) in <#"+channel+">? This posts a new copy visible to current members. Expires in 90 seconds.",components:[{type:1,components:[{type:2,style:4,label:"Restore this post",custom_id:key}]}]});
    return true;
  }
  const result=await request("reserve",{revision:pending.revision});
  if(!result.record)return reply("Unavailable, changed, low on disk space or already attempted. Nothing posted.");
  const sent=await ch.send(outgoing(owner,(result.record.urls??[]).join("\n"),result.record.files??[]));
  await request("sent",{replacement:sent.id});
  return reply("Restored once. <"+sent.url+">");
}
