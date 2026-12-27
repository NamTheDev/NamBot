import { Database } from "bun:sqlite";
import { mkdirSync, openSync, closeSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import {
  ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  LabelBuilder, MessageFlags, ModalBuilder, PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, Message, ModalSubmitInteraction, StringSelectMenuInteraction } from "discord.js";

export const LIMIT = 10;
export const PREFIX = "autoresponse:";
type Rule = { id:string; trigger:string; response:string; revision:number };
type Interaction = ChatInputCommandInteraction | ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;
const normalize = (s:string) => s.trim().toLowerCase();
// Match a literal trigger with Unicode-aware word boundaries, not substrings of words.
const startsWithWord = /^[\p{L}\p{M}\p{N}\p{Pc}]/u;
const endsWithWord = /[\p{L}\p{M}\p{N}\p{Pc}]$/u;
function containsTrigger(content:string,trigger:string) {
  if(!trigger) return false;
  for(let start=content.indexOf(trigger);start!==-1;start=content.indexOf(trigger,start+1)){
    const end=start+trigger.length;
    if(!endsWithWord.test(content.slice(0,start))&&!startsWithWord.test(content.slice(end))) return true;
  }
  return false;
}
const mentions = { parse: [] as [], repliedUser:false };
const colors = { main:0xffffff, secondary:0x000000, success:0x2ecc71, error:0xe74c3c };
export function mayConfigure(user:string, guild:string|null, installation:string|undefined, whitelist:readonly string[]) {
  return !!guild && guild===installation && whitelist.includes(user);
}
function validate(trigger:string,response:string) {
  trigger=normalize(trigger); response=response.trim();
  if(!trigger || trigger.length>80 || /[\r\n\x00-\x1f]/.test(trigger)) throw Error("Trigger must be 1–80 characters on one line.");
  if(!response || response.length>250 || /[\x00-\x08\x0b-\x1f]/.test(response)) throw Error("Response must be 1–250 characters.");
  return {trigger,response};
}
export class Rules {
  private db:Database;
  constructor(path="state/autoresponse-v2.sqlite") {
    if(path!==":memory:") { mkdirSync(dirname(path),{recursive:true,mode:0o700}); closeSync(openSync(path,"a",0o600)); }
    this.db=new Database(path,{create:true,strict:true});
    this.db.exec("CREATE TABLE IF NOT EXISTS rules (id TEXT PRIMARY KEY, guild TEXT NOT NULL, trigger TEXT NOT NULL, normalized TEXT NOT NULL, response TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, UNIQUE(guild,normalized))");
    // Older versions already saved the JavaScript-normalized match key. Reuse it rather than SQLite lower(), which is ASCII-only.
    this.db.run("UPDATE rules SET trigger=normalized, revision=revision+1 WHERE trigger<>normalized");
  }
  list(guild:string):Rule[] { return this.db.query<Rule,[string]>("SELECT id,trigger,response,revision FROM rules WHERE guild=? ORDER BY rowid").all(guild); }
  match(guild:string,content:string):string|undefined {
    if(content.length>1000) return;
    const message=normalize(content);
    // Keep one response per message; prefer the most specific (longest) matching trigger.
    return this.list(guild).sort((a,b)=>b.trigger.length-a.trigger.length).find(r=>containsTrigger(message,r.trigger))?.response;
  }
  add(guild:string,trigger:string,response:string) {
    const v=validate(trigger,response);
    this.db.transaction(()=>{
      const rules=this.list(guild);
      if(rules.length>=LIMIT) throw Error("This server has reached the 10-rule limit.");
      if(rules.some(r=>normalize(r.trigger)===normalize(v.trigger))) throw Error("That trigger already exists.");
      this.db.run("INSERT INTO rules(id,guild,trigger,normalized,response) VALUES(?,?,?,?,?)",[randomUUID(),guild,v.trigger,normalize(v.trigger),v.response]);
    })();
  }
  edit(guild:string,id:string,revision:number,trigger:string,response:string) {
    const v=validate(trigger,response);
    this.db.transaction(()=>{
      if(this.list(guild).some(r=>r.id!==id && normalize(r.trigger)===normalize(v.trigger))) throw Error("That trigger already exists.");
      if(!this.db.run("UPDATE rules SET trigger=?,normalized=?,response=?,revision=revision+1 WHERE guild=? AND id=? AND revision=?",[v.trigger,normalize(v.trigger),v.response,guild,id,revision]).changes) throw Error("That rule changed. Reopen /autoresponse.");
    })();
  }
  remove(guild:string,id:string,revision:number) {
    if(!this.db.run("DELETE FROM rules WHERE guild=? AND id=? AND revision=?",[guild,id,revision]).changes) throw Error("That rule changed. Reopen /autoresponse.");
  }
  close(){this.db.close();}
}
const preview=(s:string)=>s.replace(/\x60/g,"ˋ").replace(/\n/g,"↵");
const key=(r:Rule)=>r.id+":"+r.revision;
function parseKey(s:string) {
  const m=/^([0-9a-f-]{36}):([1-9]\d*)$/.exec(s);
  if(!m) throw Error("Invalid selection. Reopen /autoresponse.");
  return [m[1]!,Number(m[2])] as const;
}
const button=(action:string,label:string,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(PREFIX+action).setLabel(label).setStyle(style);
export class Autoresponse {
  private cooldown=new Map<string,number>();
  constructor(private rules:Rules,private whitelist:readonly string[],private enabled:boolean){}
  private allowed(i:Interaction){ return mayConfigure(i.user.id,i.guildId,i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall],this.whitelist); }
  private frame(guild:string, notice?:string) {
    const rows=this.rules.list(guild);
    const description=rows.map((r,i)=>(i+1)+". "+String.fromCharCode(96)+preview(r.trigger)+String.fromCharCode(96)+" → "+String.fromCharCode(96)+preview(r.response)+String.fromCharCode(96)).join("\n");
    return { embeds:[new EmbedBuilder().setTitle("Autoresponses").setColor(notice?colors.success:colors.main)
      .setDescription((description||"No autoresponses configured.")+(!this.enabled?"\n\nAutomatic sending is inactive: Message Content Intent unavailable.":"")+(notice?"\n\n"+notice:""))],
      components:[new ActionRowBuilder<ButtonBuilder>().addComponents(button("add","Add").setDisabled(rows.length>=LIMIT),button("remove","Remove",ButtonStyle.Danger).setDisabled(!rows.length),button("edit","Edit").setDisabled(!rows.length))],allowedMentions:mentions };
  }
  private error(message:string){return {embeds:[new EmbedBuilder().setColor(colors.error).setDescription(message)],flags:MessageFlags.Ephemeral as const,allowedMentions:mentions};}
  private modal(action:string,rule?:Rule){
    const trigger=new TextInputBuilder().setCustomId("trigger").setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(80);
    const response=new TextInputBuilder().setCustomId("response").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(250);
    if(rule) {trigger.setValue(rule.trigger);response.setValue(rule.response);}
    return new ModalBuilder().setCustomId(PREFIX+"submit:"+action+(rule?":"+key(rule):"")).setTitle(action==="add"?"Add autoresponse":"Edit autoresponse")
      .addLabelComponents(new LabelBuilder().setLabel("Trigger").setTextInputComponent(trigger),new LabelBuilder().setLabel("Response").setTextInputComponent(response));
  }
  async handle(i:Interaction) {
    if(!this.allowed(i)||!i.guildId){await i.reply(this.error("Not authorized."));return;}
    const guild=i.guildId;
    try {
      if(i.isChatInputCommand()){await i.reply({...this.frame(guild),flags:MessageFlags.Ephemeral});return;}
      if(!i.message?.flags.has(MessageFlags.Ephemeral)){await i.reply(this.error("Reopen /autoresponse for private controls."));return;}
      const action=i.customId.slice(PREFIX.length);
      if(i.isButton()) {
        if(action==="add"){await i.showModal(this.modal("add"));return;}
        if(action==="back"){await i.update(this.frame(guild));return;}
        if(action!=="edit"&&action!=="remove") throw Error("Reopen /autoresponse.");
        const rows=this.rules.list(guild);
        if(!rows.length){await i.update(this.frame(guild));return;}
        const menu=new StringSelectMenuBuilder().setCustomId(PREFIX+"select:"+action).setPlaceholder("Select an autoresponse")
          .addOptions(rows.map((r,n)=>({label:(n+1)+". "+r.trigger,value:key(r)})));
        await i.update({embeds:[new EmbedBuilder().setTitle(action==="edit"?"Edit autoresponse":"Remove autoresponse").setColor(colors.secondary).setDescription("Select a rule.")],
          components:[new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),new ActionRowBuilder<ButtonBuilder>().addComponents(button("back","Back"))],allowedMentions:mentions});
      } else if(i.isStringSelectMenu()) {
        const [id,revision]=parseKey(i.values[0]??"");
        if(action==="select:remove"){this.rules.remove(guild,id,revision);await i.update(this.frame(guild,"Autoresponse removed."));}
        else if(action==="select:edit"){
          const rule=this.rules.list(guild).find(r=>r.id===id&&r.revision===revision);
          if(!rule) throw Error("That rule changed. Reopen /autoresponse.");
          await i.showModal(this.modal("edit",rule));
        } else throw Error("Reopen /autoresponse.");
      } else if(i.isModalSubmit()) {
        if(!i.isFromMessage()) throw Error("Reopen /autoresponse.");
        const trigger=i.fields.getTextInputValue("trigger"),response=i.fields.getTextInputValue("response");
        if(action==="submit:add"){this.rules.add(guild,trigger,response);await i.update(this.frame(guild,"Autoresponse added."));}
        else if(action.startsWith("submit:edit:")){const [id,revision]=parseKey(action.slice("submit:edit:".length));this.rules.edit(guild,id,revision,trigger,response);await i.update(this.frame(guild,"Autoresponse updated."));}
        else throw Error("Reopen /autoresponse.");
      }
    } catch(e) {
      const message=e instanceof Error && /^(Trigger must|Response must|This server has|That trigger|That rule|Invalid selection|Reopen)/.test(e.message)?e.message:"Unable to complete this action. Reopen /autoresponse.";
      if(!i.replied&&!i.deferred) await i.reply(this.error(message)).catch(()=>{});
    }
  }
  async onMessage(m:Message) {
    if(!this.enabled||!m.guildId||m.author.bot||m.webhookId||m.system||m.channel.type!==ChannelType.GuildText) return;
    const me=m.guild?.members.me;
    if(!me||!m.channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages])) return;
    const response=this.rules.match(m.guildId,m.content);
    if(!response) return;
    const now=Date.now(),k=m.guildId;
    if((this.cooldown.get(k)??0)>now) return;
    this.cooldown.delete(k);this.cooldown.set(k,now+2000);
    while(this.cooldown.size>2048)this.cooldown.delete(this.cooldown.keys().next().value!);
    await m.channel.send({content:response,allowedMentions:{parse:["users"],repliedUser:false}}).catch(()=>{});
  }
}
