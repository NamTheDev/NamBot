import { Database } from "bun:sqlite";
import { mkdirSync, openSync, closeSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { ApplicationIntegrationType, ChannelType, EmbedBuilder, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ChatInputCommandInteraction, type Message } from "discord.js";
import { publicHelpAllowed } from "./auth";

export const afkCommand = new SlashCommandBuilder().setName("afk").setDescription("Toggle your AFK status in this server")
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild);
const silent={parse:[] as [],repliedUser:false};
const COOLDOWN=2000, MAX_COOLDOWNS=1024, MAX_MENTIONS=10;

export function afkReply(message:string,success=false){
  return {embeds:[new EmbedBuilder().setColor(success?0x57f287:0xed4245).setDescription(message)],
    flags:MessageFlags.Ephemeral as const,allowedMentions:silent};
}

export class AfkStore {
  private db:Database;
  constructor(path="state/afk.sqlite"){
    if(path!==":memory:"){
      mkdirSync(dirname(path),{recursive:true,mode:0o700});
      closeSync(openSync(path,"a",0o600));
      if((statSync(path).mode&0o077)!==0)throw Error("Unsafe AFK database permissions");
    }
    this.db=new Database(path,{create:true,strict:true});
    this.db.exec("CREATE TABLE IF NOT EXISTS afk (guild TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY(guild,user))");
  }
  active(guild:string,user:string){
    return !!this.db.query<{active:number},[string,string]>("SELECT 1 AS active FROM afk WHERE guild=? AND user=?").get(guild,user);
  }
  toggle(guild:string,user:string):boolean{
    return this.db.transaction(()=>{
      if(this.active(guild,user)){this.db.run("DELETE FROM afk WHERE guild=? AND user=?",[guild,user]);return false;}
      this.db.run("INSERT INTO afk(guild,user) VALUES(?,?)",[guild,user]);return true;
    })();
  }
  close(){this.db.close();}
}

export class Afk {
  private cooldown=new Map<string,number>();
  constructor(private store:AfkStore,private now=Date.now){}
  async handle(i:ChatInputCommandInteraction){
    if(!publicHelpAllowed(i.guildId,i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall],i.commandGuildId,i.context===InteractionContextType.Guild,i.user.bot)||!i.guildId){
      await i.reply(afkReply("AFK is not available here."));return;
    }
    let active:boolean;
    try{active=this.store.toggle(i.guildId,i.user.id);}
    catch{await i.reply(afkReply("Unable to change AFK status. Try again."));return;}
    await i.reply(afkReply(active?"AFK mode is on. Run /afk again to turn it off.":"AFK mode is off. Welcome back!",true));
  }
  async onMessage(m:Message){
    if(!m.guildId||m.author.bot||m.webhookId||m.system||m.channel.type!==ChannelType.GuildText)return;
    const me=m.guild?.members.me;
    // Discord requires Read Message History permission for a reply; never fetch history.
    if(!me||!m.channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]))return;
    const ids:string[]=[];
    for(const u of m.mentions.users.values()){
      if(u.id===m.author.id||u.bot||!/^\d{17,20}$/.test(u.id)||!this.store.active(m.guildId,u.id))continue;
      ids.push(u.id);if(ids.length>=MAX_MENTIONS)break;
    }
    if(!ids.length)return;
    const now=this.now(),guild=m.guildId;
    if((this.cooldown.get(guild)??0)>now)return;
    this.cooldown.delete(guild);this.cooldown.set(guild,now+COOLDOWN);
    while(this.cooldown.size>MAX_COOLDOWNS)this.cooldown.delete(this.cooldown.keys().next().value!);
    const names=ids.map(id=>"<@"+id+">");
    await m.reply({content:names.join(", ")+(ids.length===1?" is AFK.":" are AFK."),allowedMentions:silent}).catch(()=>{});
  }
}
