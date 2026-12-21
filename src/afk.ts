import { Database } from "bun:sqlite";
import { mkdirSync, openSync, closeSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, InteractionContextType, MessageFlags, PermissionFlagsBits, SlashCommandBuilder, type ButtonInteraction, type ChatInputCommandInteraction, type Message } from "discord.js";
import { publicHelpAllowed } from "./auth";

export const afkCommand = new SlashCommandBuilder().setName("afk").setDescription("Open your private AFK dashboard")
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild);
export const AFK_BUTTON_PREFIX = "afk:toggle:";
const silent = {parse: [] as [], repliedUser: false};
const COOLDOWN = 2000, MAX_COOLDOWNS = 1024, MAX_MENTIONS = 10;
const MAX_HISTORY = 15, SHOWN_HISTORY = 12, MAX_PREVIEW = 160;
const NOTICE_TTL_MS = 10_000, HISTORY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function afkReply(message: string, success = false) {
  return {embeds: [new EmbedBuilder().setColor(success ? 0x57f287 : 0xed4245).setDescription(message)],
    flags: MessageFlags.Ephemeral as const, allowedMentions: silent};
}

export type AfkMention = {messageId: string; channelId: string; content: string; timestamp: number};
export class AfkStore {
  private db: Database;
  constructor(path = "state/afk.sqlite") {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), {recursive: true, mode: 0o700});
      closeSync(openSync(path, "a", 0o600));
      if ((statSync(path).mode & 0o077) !== 0) throw Error("Unsafe AFK database permissions");
    }
    this.db = new Database(path, {create: true, strict: true});
    this.db.exec("CREATE TABLE IF NOT EXISTS afk (guild TEXT NOT NULL, user TEXT NOT NULL, PRIMARY KEY(guild,user))");
    this.db.exec("CREATE TABLE IF NOT EXISTS afk_mentions (guild TEXT NOT NULL, user TEXT NOT NULL, message_id TEXT NOT NULL, channel_id TEXT NOT NULL, content TEXT NOT NULL, timestamp INTEGER NOT NULL, PRIMARY KEY(guild,user,message_id))");
    this.db.exec("CREATE INDEX IF NOT EXISTS afk_mentions_recent ON afk_mentions(guild,user,timestamp DESC,message_id DESC)");
  }
  active(guild: string, user: string) {
    return !!this.db.query<{active: number}, [string, string]>("SELECT 1 AS active FROM afk WHERE guild=? AND user=?").get(guild, user);
  }
  toggle(guild: string, user: string): boolean {
    return this.db.transaction(() => {
      if (this.active(guild, user)) {
        this.db.run("DELETE FROM afk WHERE guild=? AND user=?", [guild, user]); return false;
      }
      this.db.run("INSERT INTO afk(guild,user) VALUES(?,?)", [guild, user]); return true;
    })();
  }
  clearOnReturn(guild: string, user: string): boolean {
    return this.db.run("DELETE FROM afk WHERE guild=? AND user=?", [guild, user]).changes > 0;
  }
  record(guild: string, user: string, mention: AfkMention, now: number): void {
    this.db.transaction(() => {
      this.db.run("INSERT OR IGNORE INTO afk_mentions(guild,user,message_id,channel_id,content,timestamp) VALUES(?,?,?,?,?,?)",
        [guild, user, mention.messageId, mention.channelId, sanitize(mention.content), mention.timestamp]);
      this.db.run("DELETE FROM afk_mentions WHERE guild=? AND user=? AND timestamp<?", [guild, user, now - HISTORY_TTL_MS]);
      this.db.run("DELETE FROM afk_mentions WHERE guild=? AND user=? AND message_id NOT IN (SELECT message_id FROM afk_mentions WHERE guild=? AND user=? ORDER BY timestamp DESC,message_id DESC LIMIT ?)",
        [guild, user, guild, user, MAX_HISTORY]);
    })();
  }
  recent(guild: string, user: string, now: number): AfkMention[] {
    this.db.run("DELETE FROM afk_mentions WHERE guild=? AND user=? AND timestamp<?", [guild, user, now - HISTORY_TTL_MS]);
    return this.db.query<{message_id: string; channel_id: string; content: string; timestamp: number}, [string, string, number]>(
      "SELECT message_id,channel_id,content,timestamp FROM afk_mentions WHERE guild=? AND user=? ORDER BY timestamp DESC,message_id DESC LIMIT ?"
    ).all(guild, user, SHOWN_HISTORY).map(r => ({messageId: r.message_id, channelId: r.channel_id, content: r.content, timestamp: r.timestamp}));
  }
  close() { this.db.close(); }
}

// Inline-code previews must never close a code span or create new message lines.
function sanitize(value: string): string {
  return (value || "").replace(/[\u0000-\u001f\u007f\u200b-\u200d\u2060]/g, " ")
    .replace(new RegExp(String.fromCharCode(96), "g"), "'").replace(/\s+/g, " ").trim()
    .slice(0, MAX_PREVIEW) || "(no text)";
}

export class Afk {
  private cooldown = new Map<string, number>();
  constructor(private store: AfkStore, private now = Date.now,
    private expire: (callback: () => void) => void = callback => {
      const timer = setTimeout(callback, NOTICE_TTL_MS); timer.unref();
    }) {}

  private panel(guild: string, user: string) {
    const mentions = this.store.recent(guild, user, this.now());
    const lines = mentions.length
      ? mentions.map((mention, index) => {
        const quoted = String.fromCharCode(96) + mention.content + String.fromCharCode(96);
        const date = "<t:" + Math.floor(mention.timestamp / 1000) + ":f>";
        const url = "https://discord.com/channels/" + guild + "/" + mention.channelId + "/" + mention.messageId;
        return (index + 1) + ". " + quoted + " / " + date + " · [Jump](" + url + ")";
      }).join("\n")
      : "No mentions recorded during your recent AFK periods.";
    const active = this.store.active(guild, user);
    return {embeds: [new EmbedBuilder().setTitle("AFK dashboard").setColor(0xb4befe)
      .setDescription("**Recent mentions** (newest first)\n" + lines)
      .setFooter({text: "Mentions remain for 7 days (up to 15 per server). Messaging clears AFK automatically."})],
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(AFK_BUTTON_PREFIX + user + ":" + (active ? "on" : "off")).setLabel(active ? "End AFK" : "Start AFK")
        .setStyle(active ? ButtonStyle.Secondary : ButtonStyle.Primary))],
    allowedMentions: silent};
  }

  async handle(i: ChatInputCommandInteraction) {
    if (!publicHelpAllowed(i.guildId, i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall],
      i.commandGuildId, i.context === InteractionContextType.Guild, i.user.bot) || !i.guildId) {
      await i.reply(afkReply("AFK is not available here.")); return;
    }
    try { await i.reply({...this.panel(i.guildId, i.user.id), flags: MessageFlags.Ephemeral}); }
    catch { if (!i.replied && !i.deferred) await i.reply(afkReply("Unable to open AFK dashboard.")).catch(() => {}); }
  }

  async handleButton(i: ButtonInteraction) {
    if (!i.customId.startsWith(AFK_BUTTON_PREFIX)) return;
    const match = /^afk:toggle:(\d{17,20}):(on|off)$/.exec(i.customId);
    const owner = match?.[1];
    if (!i.guildId || !owner || i.user.id !== owner ||
      !publicHelpAllowed(i.guildId, i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall],
        null, i.context === InteractionContextType.Guild, i.user.bot)) {
      await i.reply(afkReply("This AFK dashboard is not available to you.")); return;
    }
    try {
      // A panel shown before an auto-clear cannot silently turn AFK back on.
      if (this.store.active(i.guildId, owner) !== (match?.[2] === "on")) {
        await i.update(this.panel(i.guildId, owner)); return;
      }
      this.store.toggle(i.guildId, owner);
      await i.update(this.panel(i.guildId, owner));
    } catch {
      if (!i.replied && !i.deferred) await i.reply(afkReply("Unable to update AFK status. Try again.")).catch(() => {});
    }
  }

  private permitted(m: Message): boolean {
    const me = m.guild?.members.me;
    if (!me || !("permissionsFor" in m.channel)) return false;
    return !!m.channel.permissionsFor(me)?.has([
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]);
  }
  private async temporaryNotice(m: Message, content: string): Promise<void> {
    if (!this.permitted(m)) return;
    const notice = await m.reply({content, allowedMentions: silent}).catch(() => null);
    if (notice) this.expire(() => { void notice.delete().catch(() => {}); });
  }
  async onMessage(m: Message) {
    if (!m.guildId || m.author.bot || m.webhookId || m.system) return;
    // A user's own message clears AFK even in guild threads.
    if (this.store.clearOnReturn(m.guildId, m.author.id))
      await this.temporaryNotice(m, "AFK removed. Welcome back!");
    // Mention notices are restricted to ordinary guild text channels.
    if (m.channel.type !== ChannelType.GuildText || !this.permitted(m)) return;
    const ids: string[] = [];
    for (const u of m.mentions.users.values()) {
      if (u.id === m.author.id || u.bot || !/^\d{17,20}$/.test(u.id) ||
          !this.store.active(m.guildId, u.id)) continue;
      ids.push(u.id); if (ids.length >= MAX_MENTIONS) break;
    }
    if (!ids.length) return;
    const now = this.now();
    // Store mention links even when the public notice is rate limited.
    for (const id of ids) this.store.record(m.guildId, id, {
      messageId: m.id, channelId: m.channelId, content: m.content || "",
      timestamp: m.createdTimestamp || now,
    }, now);
    const guild = m.guildId;
    if ((this.cooldown.get(guild) ?? 0) > now) return;
    this.cooldown.delete(guild); this.cooldown.set(guild, now + COOLDOWN);
    while (this.cooldown.size > MAX_COOLDOWNS) this.cooldown.delete(this.cooldown.keys().next().value!);
    const names = ids.map(id => "<@" + id + ">");
    await this.temporaryNotice(m, names.join(", ") + (ids.length === 1 ? " is AFK." : " are AFK."));
  }
}
