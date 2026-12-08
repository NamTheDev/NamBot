import {ActionRowBuilder,ApplicationIntegrationType,ButtonBuilder,ButtonStyle,InteractionContextType,MessageFlags,SlashCommandBuilder,type InteractionReplyOptions} from "discord.js";

export const sensitiveGuildCommands = ["host-status","mc","firefox","funnel","update-system","keep-code"] as const;
export const staleGlobalCommands = new Set<string>([...sensitiveGuildCommands,"update-server","ephemeral","music"]);
export const isSensitiveGuildCommand=(name:string)=>sensitiveGuildCommands.some(command=>command===name);

export const privateOwnerCommand = new SlashCommandBuilder()
  .setName("owner")
  .setDescription("Open a private menu")
  .setIntegrationTypes(ApplicationIntegrationType.UserInstall)
  .setContexts(InteractionContextType.BotDM,InteractionContextType.PrivateChannel);

export const hostStatusCommand = new SlashCommandBuilder()
  .setName("host-status").setDescription("Check private homeserver and container status");
export const minecraftToggleCommand = new SlashCommandBuilder()
  .setName("mc").setDescription("Start Minecraft if stopped, or gracefully stop it if running");

export function restrictedGuildPayload<T extends {name:string}>(payload:T){
  return {...payload,default_member_permissions:"0"};
}

const HOST = "owner:host";
const MINECRAFT = "owner:mc";
export const isOwnerControl=(id:string)=>id.startsWith("owner:");

interface AccessContext {
  user:{id:string};
  guildId:string|null;
  context:InteractionContextType|null;
  authorizingIntegrationOwners:Partial<Record<ApplicationIntegrationType,string>>;
}

export function guildOwner(i:AccessContext&{commandGuildId:string|null},owner:string,guild:string){
  return i.user.id===owner && i.guildId===guild && i.commandGuildId===guild &&
    i.context===InteractionContextType.Guild && i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]===guild;
}
export function personalOwner(i:AccessContext,owner:string){
  return i.user.id===owner && i.guildId===null &&
    (i.context===InteractionContextType.BotDM || i.context===InteractionContextType.PrivateChannel) &&
    i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall]===owner;
}

export const privateReply=(content:string)=>({content,flags:MessageFlags.Ephemeral as const,allowedMentions:{parse:[] as []}});

export async function replyOwnerMenu(i:AccessContext&{reply:(options:InteractionReplyOptions)=>Promise<unknown>},owner:string){
  if(!personalOwner(i,owner)){await i.reply(privateReply("Not authorized."));return;}
  const actions=new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(HOST).setLabel("Host status").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(MINECRAFT).setLabel("Toggle Minecraft").setStyle(ButtonStyle.Secondary),
  );
  await i.reply({...privateReply("Private owner controls"),components:[actions]});
}

type Operation = "host-status"|"mc";
export interface OperationInteraction {
  reply:(options:InteractionReplyOptions)=>Promise<unknown>;
  deferReply:(options:{flags:MessageFlags.Ephemeral})=>Promise<unknown>;
  editReply:(options:{content:string;allowedMentions:{parse:[]}})=>Promise<unknown>;
  followUp:(options:InteractionReplyOptions)=>Promise<unknown>;
}
export interface Operations {
  host:()=>Promise<string>;
  toggleMinecraft:()=>Promise<string>;
  wait:(op:Operation)=>number;
}

export async function replyOwnerOperation(i:OperationInteraction,op:Operation,ops:Operations){
  const wait=ops.wait(op);
  if(wait>0){await i.reply(privateReply("Please wait "+Math.ceil(wait/1000)+" seconds before trying again."));return;}
  await i.deferReply({flags:MessageFlags.Ephemeral});
  let parts:string[];
  try {
    const body=await (op==="host-status"?ops.host():ops.toggleMinecraft());
    parts=body.match(/[\s\S]{1,1900}/g)??["No data."];
  } catch {
    parts=["Command failed. Check the server locally before retrying."];
  }
  await i.editReply({content:parts[0]!,allowedMentions:{parse:[]}});
  for(const part of parts.slice(1))await i.followUp(privateReply(part));
}

export async function replyOwnerControl(i:OperationInteraction&AccessContext&{customId:string},owner:string,ops:Operations){
  if(!personalOwner(i,owner)){await i.reply(privateReply("Not authorized."));return;}
  const op=i.customId===HOST?"host-status":i.customId===MINECRAFT?"mc":null;
  if(!op){await i.reply(privateReply("Unknown control. Reopen the private menu."));return;}
  await replyOwnerOperation(i,op,ops);
}
