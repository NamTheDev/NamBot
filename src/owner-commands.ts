import { CommandPolicy, actor, bit, permits, type Scope } from "./policy/decisions";
import {ActionRowBuilder,ApplicationIntegrationType,ButtonBuilder,ButtonStyle,InteractionContextType,MessageFlags,SlashCommandBuilder,type InteractionReplyOptions} from "discord.js";

const formerControls = new Set(["host-status","mc","firefox","funnel","update-system","update-server","keep-code"]);
export const isFormerOwnerCommand=(name:string)=>formerControls.has(name);
export const staleGlobalCommands = new Set([...formerControls,"ephemeral","music"]);
const ownerCommand = () => new SlashCommandBuilder().setName("owner").setDescription("Open a private menu");
export const guildOwnerCommand = ownerCommand().setDefaultMemberPermissions(0n);
export const privateOwnerCommand = ownerCommand()
  .setIntegrationTypes(ApplicationIntegrationType.UserInstall)
  .setContexts(InteractionContextType.BotDM,InteractionContextType.PrivateChannel);

const buttons = [
  [["host","Host status"],["mc","Toggle Minecraft"],["firefox","Toggle Firefox"]],
  [["funnel-list","List public links"],["keep-code","Create Keep code"]],
  [["update","Update & reboot"]],
] as const;
type Operation = typeof buttons[number][number][0];
export const isOwnerControl=(id:string)=>id.startsWith("owner:");

interface AccessContext {
  user:{id:string};
  guildId:string|null;
  context:InteractionContextType|null;
  authorizingIntegrationOwners:Partial<Record<ApplicationIntegrationType,string>>;
}
type MenuContext = AccessContext & {commandGuildId:string|null};

export function ownerAccess(i:AccessContext,owner:string,guild:string) {
  const scope: Scope = {$:i.context===InteractionContextType.Guild && i.guildId===guild ? "HomeGuild" :
    i.guildId===null && (i.context===InteractionContextType.BotDM || i.context===InteractionContextType.PrivateChannel)
      ? "Private" : "Elsewhere"};
  return permits(CommandPolicy.owner_control(actor(i.user.id===owner),scope,
    bit(i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]===guild),
    bit(i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall]===owner)));
}

export function guildCommandAccess(i:MenuContext,owner:string,guild:string) {
  return permits(CommandPolicy.guild_command(bit(i.guildId===guild), bit(i.commandGuildId===guild),
    bit(ownerAccess(i,owner,guild))));
}

export const privateReply=(content:string)=>({content,flags:MessageFlags.Ephemeral as const,allowedMentions:{parse:[] as []}});

export interface OperationInteraction {
  reply:(options:InteractionReplyOptions)=>Promise<unknown>;
  deferReply:(options:{flags:MessageFlags.Ephemeral})=>Promise<unknown>;
  editReply:(options:{content:string;allowedMentions:{parse:[]}})=>Promise<unknown>;
  followUp:(options:InteractionReplyOptions)=>Promise<unknown>;
}
type OwnerOperationInteraction = OperationInteraction & Pick<AccessContext,"guildId"|"user">;
export type Operations = Partial<Record<Operation,(i:OwnerOperationInteraction)=>Promise<void>>>;

// Keep credentials remain scoped to the configured guild, even though other
// owner operations may use the owner's personal installation.
function operationAvailable(action:Operation,i:AccessContext,guild:string,ops:Operations){
  return action==="keep-code" && i.guildId!==guild ? undefined : ops[action];
}

export async function replyOwnerMenu(i:MenuContext&Pick<OperationInteraction,"reply">,owner:string,guild:string,ops:Operations){
  if(!ownerAccess(i,owner,guild)||i.commandGuildId!==i.guildId){
    await i.reply(privateReply("Not authorized."));return;
  }
  const components=buttons.flatMap(group=>{
    const available=group.filter(([action])=>operationAvailable(action,i,guild,ops));
    return available.length?[new ActionRowBuilder<ButtonBuilder>().addComponents(available.map(([action,label])=>
      new ButtonBuilder().setCustomId("owner:"+action).setLabel(label)
        .setStyle(action==="update"?ButtonStyle.Danger:ButtonStyle.Secondary)))]:[];
  });
  await i.reply({...privateReply("Private owner controls"),components});
}

export function privateOperation(run:()=>Promise<string>,wait:()=>number=()=>0) {
  let busy=false;
  return async (i:OperationInteraction)=>{
    // Do not consume a cooldown while an operation is already in flight.
    const retry=busy?0:wait();
    const decision=CommandPolicy.owner_operation(bit(busy),bit(retry>0)).$;
    if(decision==="Busy"){await i.reply(privateReply("This operation is already in progress."));return;}
    if(decision==="Throttle"){await i.reply(privateReply("Please wait "+Math.ceil(retry/1000)+" seconds before trying again."));return;}
    if(decision!=="Proceed"){await i.reply(privateReply("Control unavailable."));return;}
    busy=true;
    try {
      await i.deferReply({flags:MessageFlags.Ephemeral});
      let parts:string[];
      try {parts=(await run()).match(/[\s\S]{1,1900}/g)??["No data."];}
      catch {parts=["Command failed. Check the server locally before retrying."];}
      await i.editReply({content:parts[0]!,allowedMentions:{parse:[]}});
      for(const part of parts.slice(1)) await i.followUp(privateReply(part));
    } finally {busy=false;}
  };
}

export async function replyOwnerControl(i:OperationInteraction&AccessContext&{customId:string},owner:string,guild:string,ops:Operations){
  if(!ownerAccess(i,owner,guild)){await i.reply(privateReply("Not authorized."));return;}
  const action=buttons.flat().find(([id])=>i.customId==="owner:"+id)?.[0];
  const run=action?operationAvailable(action,i,guild,ops):undefined;
  if(!run){await i.reply(privateReply("Control unavailable. Reopen the private menu."));return;}
  await run(i);
}
