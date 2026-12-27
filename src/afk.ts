import { Database } from "bun:sqlite";
import { mkdirSync, openSync, closeSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, InteractionContextType, MessageFlags, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, TextInputBuilder, TextInputStyle, escapeMarkdown, type ButtonInteraction, type ChatInputCommandInteraction, type ModalSubmitInteraction, type Message } from "discord.js";
import { publicHelpAllowed } from "./auth";

export const afkCommand = new SlashCommandBuilder().setName("afk").setDescription("Open your private AFK dashboard")
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild);
export const AFK_BUTTON_PREFIX = "afk:";
const silent = {parse: [] as [], repliedUser: false};
const COOLDOWN = 2000, MAX_COOLDOWNS = 1024, MAX_NOTICE = 10, PAGE_SIZE = 5;
const NOTICE_TTL_MS = 10_000, HISTORY_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const token = () => randomBytes(8).toString("hex");
const MAX_REASON = 100;
export function afkReply(message: string, success = false) {
  return {embeds: [new EmbedBuilder().setColor(success ? 0x57f287 : 0xed4245).setDescription(message)],
    flags: MessageFlags.Ephemeral as const, allowedMentions: silent};
}
export type AfkMention = {messageId: string; channelId: string; timestamp: number};
type State = {reason: string; session: string};
type Row = {message_id: string; channel_id: string; timestamp: number};
const asMention = (r: Row): AfkMention => ({messageId: r.message_id, channelId: r.channel_id, timestamp: r.timestamp});
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, " ").replace(/\s+/g," ").trim();
const plain = (s: string) => escapeMarkdown(s).replace(/@/g,"@\u200b").replace(/</g,"‹").replace(/>/g,"›");
const reasonText = (s: string) => clean(s).slice(0, MAX_REASON).trim();

export class AfkStore {
  private db: Database;
  private timer: ReturnType<typeof setInterval>;
  constructor(path = "state/afk.sqlite") {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), {recursive: true, mode: 0o700});
      closeSync(openSync(path, "a", 0o600));
      if ((statSync(path).mode & 0o077) !== 0) throw Error("Unsafe AFK database permissions");
    }
    this.db = new Database(path, {create: true, strict: true});
    this.db.transaction(() => {
      this.db.exec("CREATE TABLE IF NOT EXISTS afk (guild TEXT NOT NULL, user TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', session TEXT NOT NULL DEFAULT '', PRIMARY KEY(guild,user))");
      const cols = this.db.query<{name:string}, []>("PRAGMA table_info(afk)").all().map(c=>c.name);
      if (!cols.includes("reason")) this.db.exec("ALTER TABLE afk ADD COLUMN reason TEXT NOT NULL DEFAULT ''");
      if (!cols.includes("session")) this.db.exec("ALTER TABLE afk ADD COLUMN session TEXT NOT NULL DEFAULT ''");
      this.db.exec("UPDATE afk SET session=lower(hex(randomblob(8))) WHERE session=''");
      // Keep the legacy content column compatible with existing databases, but never retain message bodies.
      this.db.exec("CREATE TABLE IF NOT EXISTS afk_mentions (guild TEXT NOT NULL, user TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', timestamp INTEGER NOT NULL, PRIMARY KEY(guild,user,message_id))");
      this.db.exec("UPDATE afk_mentions SET content='' WHERE content<>''");
      this.db.exec("CREATE INDEX IF NOT EXISTS afk_mentions_recent ON afk_mentions(guild,user,timestamp DESC,message_id DESC)");
      this.db.exec("CREATE INDEX IF NOT EXISTS afk_mentions_expiry ON afk_mentions(timestamp)");
    })();
    this.prune(Date.now());
    this.timer = setInterval(()=>{try{this.prune(Date.now());}catch{/* retry on next scheduled cleanup */}}, 3600000);
    this.timer.unref();
  }
  state(guild: string, user: string) {
    return this.db.query<State,[string,string]>("SELECT reason,session FROM afk WHERE guild=? AND user=?").get(guild,user);
  }
  active(guild: string, user: string) { return !!this.state(guild,user); }
  start(guild: string, user: string, reason = "") {
    return this.db.run("INSERT OR IGNORE INTO afk(guild,user,reason,session) VALUES(?,?,?,?)",[guild,user,reasonText(reason),token()]).changes > 0;
  }
  end(guild: string, user: string, session: string) {
    return this.db.run("DELETE FROM afk WHERE guild=? AND user=? AND session=?",[guild,user,session]).changes > 0;
  }
  clearOnReturn(guild: string, user: string) {
    return this.db.run("DELETE FROM afk WHERE guild=? AND user=?",[guild,user]).changes > 0;
  }
  prune(now: number) {
    this.db.run("DELETE FROM afk_mentions WHERE timestamp<=?",[now-HISTORY_TTL_MS]);
  }
  record(guild: string, users: readonly string[], mention: AfkMention, now: number) {
    if (mention.timestamp<=now-HISTORY_TTL_MS) return;
    this.db.transaction(()=>{
      const insert = this.db.query("INSERT OR IGNORE INTO afk_mentions(guild,user,message_id,channel_id,content,timestamp) SELECT ?,?,?,?,'',? WHERE EXISTS(SELECT 1 FROM afk WHERE guild=? AND user=?)");
      for (const user of users) insert.run(guild,user,mention.messageId,mention.channelId,mention.timestamp,guild,user);
    })();
  }
  page(guild: string, user: string, now: number, direction = "first", anchor?: AfkMention): {mentions:AfkMention[];total:number;before:number;latest:AfkMention|undefined} {
    const cutoff = now-HISTORY_TTL_MS;
    const total = this.db.query<{n:number},[string,string,number]>("SELECT COUNT(*) AS n FROM afk_mentions WHERE guild=? AND user=? AND timestamp>?").get(guild,user,cutoff)!.n;
    let rows: Row[];
    if (anchor && (direction==="next" || direction==="prev")) {
      const prev = direction==="prev";
      rows = this.db.query<Row,[string,string,number,number,string,number]>(
        "SELECT message_id,channel_id,timestamp FROM afk_mentions WHERE guild=? AND user=? AND timestamp>? AND (timestamp,message_id) "+(prev?">":"<")+" (?,?) ORDER BY timestamp "+(prev?"ASC":"DESC")+",message_id "+(prev?"ASC":"DESC")+" LIMIT ?"
      ).all(guild,user,cutoff,anchor.timestamp,anchor.messageId,PAGE_SIZE);
      if (prev) rows.reverse();
    } else rows = this.db.query<Row,[string,string,number,number]>(
      "SELECT message_id,channel_id,timestamp FROM afk_mentions WHERE guild=? AND user=? AND timestamp>? ORDER BY timestamp DESC,message_id DESC LIMIT ?"
    ).all(guild,user,cutoff,PAGE_SIZE);
    if (!rows.length && total && anchor) return this.page(guild,user,now);
    const first = rows[0];
    const before = first ? this.db.query<{n:number},[string,string,number,number,string]>("SELECT COUNT(*) AS n FROM afk_mentions WHERE guild=? AND user=? AND timestamp>? AND (timestamp,message_id)>(?,?)").get(guild,user,cutoff,first.timestamp,first.message_id)!.n : 0;
    const latest = this.db.query<Row,[string,string,number]>("SELECT message_id,channel_id,timestamp FROM afk_mentions WHERE guild=? AND user=? AND timestamp>? ORDER BY timestamp DESC,message_id DESC LIMIT 1").get(guild,user,cutoff);
    return {mentions:rows.map(asMention), total, before, latest:latest?asMention(latest):undefined};
  }
  clearMentions(guild:string,user:string,upper:AfkMention) {
    this.db.run("DELETE FROM afk_mentions WHERE guild=? AND user=? AND (timestamp,message_id)<=(?,?)",[guild,user,upper.timestamp,upper.messageId]);
  }
  close() { clearInterval(this.timer); this.db.close(); }
}

type PanelInteraction = ChatInputCommandInteraction | ButtonInteraction | ModalSubmitInteraction;
type Preview = (i:PanelInteraction,m:AfkMention)=>Promise<string|null>;
async function livePreview(i: PanelInteraction, m: AfkMention): Promise<string|null> {
  try {
    if (!i.guild) return null;
    const [member,channel] = await Promise.all([i.guild.members.fetch({user:i.user.id,force:true}),i.guild.channels.fetch(m.channelId,{force:true})]);
    if (!channel || channel.type!==ChannelType.GuildText || !channel.permissionsFor(member)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.ReadMessageHistory])) return null;
    const msg = await channel.messages.fetch({message:m.messageId,cache:false,force:true});
    return clean(msg.content).slice(0,160) || "(no text)";
  } catch { return null; }
}
const anchorId = (m: AfkMention) => m.timestamp+":"+m.messageId;
const parsedAnchor = (time:string|undefined,id:string|undefined):AfkMention|undefined => {
  if (!time || !id || !/^\d{1,15}$/.test(time) || !/^\d{17,20}$/.test(id)) return;
  return {timestamp:Number(time),messageId:id,channelId:""};
};

export class Afk {
  private cooldown = new Map<string, number>();
  private pending = new Map<string,{nonce:string; until:number}>();
  constructor(private store: AfkStore, private now = Date.now,
    private expire: (callback: () => void) => void = callback => {
      const timer = setTimeout(callback, NOTICE_TTL_MS); timer.unref();
    }, private preview: Preview = livePreview) {}

  private key(guild:string,user:string) { return guild+":"+user; }
  private authorized(i:PanelInteraction, owner=i.user.id) {
    return !!i.guildId && i.user.id===owner && publicHelpAllowed(i.guildId,i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall],
      i.isChatInputCommand()?i.commandGuildId:null,i.context===InteractionContextType.Guild,i.user.bot);
  }
  private async panel(i:PanelInteraction, direction="first", anchor?:AfkMention) {
    const guild=i.guildId!,user=i.user.id;
    const page=this.store.page(guild,user,this.now(),direction,anchor);
    const lines=await Promise.all(page.mentions.map(async m=>{
      const preview=await this.preview(i,m).catch(()=>null);
      const date="<t:"+Math.floor(m.timestamp/1000)+":f>";
      if (preview===null) return "Message unavailable\n"+date;
      return plain(preview)+"\n"+date+" · [Jump](https://discord.com/channels/"+guild+"/"+m.channelId+"/"+m.messageId+")";
    }));
    const state=this.store.state(guild,user);
    const embed=new EmbedBuilder().setTitle("AFK").setColor(0xb4befe)
      .setDescription((state?"**Active**":"**Inactive**")+"\n\n**Mentions ("+page.total+")**\n"+(lines.join("\n\n")||"No mentions."));
    if (state?.reason) embed.addFields({name:"Reason",value:plain(state.reason),inline:false});
    if (page.total) embed.setFooter({text:(page.before+1)+"–"+(page.before+page.mentions.length)+" of "+page.total});
    const prefix="afk:"+user+":";
    const lifecycle=new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(prefix+(state?"end:"+state.session:"start")).setLabel(state?"End AFK":"Start AFK")
        .setStyle(state?ButtonStyle.Danger:ButtonStyle.Primary));
    const components=[lifecycle];
    if (page.latest) {
      const row=new ActionRowBuilder<ButtonBuilder>();
      if (page.total>PAGE_SIZE) {
        const first=page.mentions[0]!, last=page.mentions.at(-1)!;
        row.addComponents(new ButtonBuilder().setCustomId(prefix+"prev:"+anchorId(first)).setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(!page.before),
          new ButtonBuilder().setCustomId(prefix+"next:"+anchorId(last)).setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page.before+page.mentions.length>=page.total));
      }
      row.addComponents(new ButtonBuilder().setCustomId(prefix+"clear:"+anchorId(page.latest)).setLabel("Clear mentions").setStyle(ButtonStyle.Secondary));
      components.push(row);
    }
    return {content:"",embeds:[embed],components,allowedMentions:silent};
  }
  async handle(i: ChatInputCommandInteraction) {
    if (!this.authorized(i)) {await i.reply(afkReply("AFK is not available here."));return;}
    await i.deferReply({flags:MessageFlags.Ephemeral});
    await i.editReply(await this.panel(i));
  }
  async handleButton(i: ButtonInteraction) {
    const [,owner,action,arg,id]=i.customId.split(":");
    if (!owner || !this.authorized(i,owner)) {await i.reply(afkReply("This AFK dashboard is not available to you."));return;}
    const guild=i.guildId!,key=this.key(guild,owner);
    if(action==="start"&&!this.store.active(guild,owner)){
      const nonce=token(),now=this.now();
      for(const [k,v] of this.pending) if(v.until<=now)this.pending.delete(k);
      if (this.pending.size>=1024) this.pending.delete(this.pending.keys().next().value!);
      this.pending.set(key,{nonce,until:now+300000});
      const reason=new TextInputBuilder().setCustomId("reason").setLabel("Reason (public, optional)").setStyle(TextInputStyle.Short).setMaxLength(MAX_REASON).setRequired(false);
      await i.showModal(new ModalBuilder().setCustomId("afk:"+owner+":modal:"+nonce).setTitle("Start AFK").addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(reason)));
      return;
    }
    const anchor=parsedAnchor(arg,id);
    if(action==="clear"&&anchor){
      await i.update({content:"Clear these mentions?",embeds:[],allowedMentions:silent,
        components:[new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId("afk:"+owner+":confirm:"+anchorId(anchor)).setLabel("Clear").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId("afk:"+owner+":cancel").setLabel("Cancel").setStyle(ButtonStyle.Secondary))]});
      return;
    }
    if(action==="cancel"){await i.deferUpdate();await i.editReply(await this.panel(i));return;}
    if(action==="confirm"&&anchor){
      this.store.clearMentions(guild,owner,anchor);
      await i.deferUpdate();await i.editReply(await this.panel(i));return;
    }
    if(action==="end"&&arg&&this.store.end(guild,owner,arg))this.pending.delete(key);
    await i.deferUpdate();
    await i.editReply(await this.panel(i,action,anchor));
  }
  async handleModal(i:ModalSubmitInteraction){
    const [,owner,action,nonce]=i.customId.split(":");
    if(!owner||action!=="modal"||!this.authorized(i,owner)||!i.isFromMessage()){
      await i.reply(afkReply("This AFK form is not available to you."));return;
    }
    const guild=i.guildId!,key=this.key(guild,owner),p=this.pending.get(key);
    if(!p||p.nonce!==nonce||p.until<=this.now()||this.store.active(guild,owner)){
      await i.reply(afkReply("Form expired. Reopen /afk."));return;
    }
    this.pending.delete(key);
    this.store.start(guild,owner,i.fields.getTextInputValue("reason"));
    await i.deferUpdate();
    await i.editReply(await this.panel(i));
  }
  private permitted(m: Message): boolean {
    const me = m.guild?.members.me;
    if (!me || !("permissionsFor" in m.channel)) return false;
    return !!m.channel.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory]);
  }
  private async temporaryNotice(m: Message, content: string): Promise<void> {
    if (!this.permitted(m)) return;
    const notice=await m.reply({content,allowedMentions:silent}).catch(()=>null);
    if(notice)this.expire(()=>{void notice.delete().catch(()=>{});});
  }
  async onMessage(m: Message) {
    if (!m.guildId || m.author.bot || m.webhookId || m.system) return;
    const guild=m.guildId;
    const returned=this.store.clearOnReturn(guild,m.author.id);
    if(returned)this.pending.delete(this.key(guild,m.author.id));
    // Record before any awaited network operation, even if bot cannot send a reply.
    const targets: {id:string;reason:string}[]=[];
    if(m.channel.type===ChannelType.GuildText){
      for(const u of m.mentions.users.values()){
        if(u.id===m.author.id||u.bot||!/^\d{17,20}$/.test(u.id))continue;
        const state=this.store.state(guild,u.id);
        if(state)targets.push({id:u.id,reason:state.reason});
      }
      if(targets.length)this.store.record(guild,targets.map(x=>x.id),{messageId:m.id,channelId:m.channelId,timestamp:m.createdTimestamp||this.now()},this.now());
    }
    if(returned)await this.temporaryNotice(m,"AFK removed. Welcome back!");
    if(!targets.length||!this.permitted(m))return;
    const now=this.now();
    if((this.cooldown.get(guild)??0)>now)return;
    this.cooldown.delete(guild);this.cooldown.set(guild,now+COOLDOWN);
    while(this.cooldown.size>MAX_COOLDOWNS)this.cooldown.delete(this.cooldown.keys().next().value!);
    const lines=targets.slice(0,MAX_NOTICE).map(x=>"<@"+x.id+"> is AFK"+(x.reason?" — "+plain(x.reason).slice(0,140):"."));
    if(targets.length>MAX_NOTICE)lines.push("+"+(targets.length-MAX_NOTICE)+" more AFK.");
    await this.temporaryNotice(m,lines.join("\n").slice(0,2000));
  }
}
