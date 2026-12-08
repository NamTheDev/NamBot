import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { escapeMarkdown, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction, type Message } from "discord.js";
import { ReplyPolicy, bit, type Address, type RuleState } from "./policy/decisions";

const noMentions = {parse: [] as [], repliedUser: false};
const cooldownMs = 30_000;
const channelLimit = 16;
const totalLimit = 128;
const snowflake = /^\d{17,20}$/;
type Rule = Readonly<{channelId: string; trigger: string; reply: string; enabled: boolean}>;
type Command = Pick<ChatInputCommandInteraction, "channelId" | "options" | "reply">;
type Incoming = Pick<Message, "id" | "guildId" | "channelId" | "author" | "system" | "webhookId" | "content" | "mentions" | "reply">;
const key = (channelId: string, trigger: string) => channelId + ":" + trigger;
const activeChannels=(rules:ReadonlyMap<string,Rule>)=>new Set([...rules.values()].filter(r=>r.enabled).map(r=>r.channelId));

export const autoresponseCommand = new SlashCommandBuilder().setName("autoresponse")
  .setDescription("Manage automatic replies for this channel")
  .addSubcommand(sub => sub.setName("create").setDescription("Create an exact-match response in this channel")
    .addStringOption(o => o.setName("trigger").setDescription("Exact phrase (case-insensitive)").setRequired(true).setMaxLength(60))
    .addStringOption(o => o.setName("reply").setDescription("Text NamBot should reply with").setRequired(true).setMaxLength(800)))
  .addSubcommand(sub => sub.setName("remove").setDescription("Remove a saved rule in this channel")
    .addStringOption(o => o.setName("trigger").setDescription("Exact phrase to remove").setRequired(true).setMaxLength(60).setAutocomplete(true)))
  .addSubcommand(sub => sub.setName("list").setDescription("List saved rules in this channel"))
  .addSubcommand(sub => sub.setName("toggle").setDescription("Enable or disable a rule without deleting it")
    .addStringOption(o => o.setName("trigger").setDescription("Exact phrase to change").setRequired(true).setMaxLength(60).setAutocomplete(true))
    .addBooleanOption(o => o.setName("enabled").setDescription("Whether the rule can reply").setRequired(true)));

function normalize(raw: string) {
  if (raw.length > 160 || /[\x00-\x1f\x7f]/.test(raw)) return null;
  const text = raw.trim().replace(/ +/g, " ").toLowerCase();
  return text && text.length <= 60 ? text : null;
}

function validReply(value: unknown): value is string {
  return typeof value === "string" && value.length <= 800 && !!value.trim() && !value.includes("\0");
}

function validateRules(value: unknown, guild: string): Map<string, Rule> {
  if (!value || typeof value !== "object") throw new Error("Invalid autoresponse state");
  const state = value as {version?: unknown; guildId?: unknown; rules?: unknown};
  if (state.version !== 1 || state.guildId !== guild || !Array.isArray(state.rules) || state.rules.length > totalLimit) {
    throw new Error("Invalid autoresponse state");
  }
  const rules = new Map<string, Rule>();
  const channelCounts = new Map<string, number>();
  for (const item of state.rules) {
    if (!item || typeof item !== "object") throw new Error("Invalid autoresponse rule");
    const r = item as Partial<Rule>;
    if (typeof r.channelId !== "string" || !snowflake.test(r.channelId) ||
        typeof r.trigger !== "string" || normalize(r.trigger) !== r.trigger ||
        !validReply(r.reply) || typeof r.enabled !== "boolean") throw new Error("Invalid autoresponse rule");
    const k = key(r.channelId, r.trigger);
    const count = (channelCounts.get(r.channelId) ?? 0) + 1;
    if (rules.has(k) || count > channelLimit) throw new Error("Invalid autoresponse rule count");
    channelCounts.set(r.channelId, count);
    rules.set(k, {channelId:r.channelId, trigger:r.trigger, reply:r.reply, enabled:r.enabled});
  }
  return rules;
}

function addressMessage(text: string, botId: string, mentioned: boolean, allowPlain: boolean): {address: Address; trigger: string | null} {
  const first = /^<@!?(\d{17,20})> +(.+)$/u.exec(text.trim());
  if (mentioned && first?.[1] === botId) return {address:{$:"Direct"}, trigger:normalize(first[2]!)};
  if (allowPlain && !mentioned) return {address:{$:"Plain"}, trigger:normalize(text)};
  return {address:{$:"NotAddressed"}, trigger:null};
}

export class AutoResponses {
  #rules: Map<string, Rule>;
  #activeChannels: ReadonlySet<string>;
  readonly #cooldowns = new Map<string, number>();
  #saving = false;
  private constructor(
    private readonly path: string,
    private readonly guild: string,
    private readonly allowPlain: boolean,
    rules: Map<string, Rule>,
    private readonly now: () => number,
  ) { this.#rules = rules; this.#activeChannels=activeChannels(rules); }

  static async open(path: string, guild: string, allowPlain = false, now = performance.now.bind(performance)) {
    let rules: Map<string, Rule>;
    try {
      rules = validateRules(JSON.parse(await readFile(path, "utf8")), guild);
    } catch (e) {
      if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e;
      rules = new Map();
    }
    return new AutoResponses(path, guild, allowPlain, rules, now);
  }

  async #save(next: Map<string, Rule>) {
    const pending = this.path + "." + randomUUID() + ".tmp";
    await mkdir(dirname(this.path), {recursive: true, mode: 0o700});
    try {
      await writeFile(pending, JSON.stringify({version:1, guildId:this.guild, rules:[...next.values()]}) + "\n", {flag:"wx", mode:0o600});
      await rename(pending, this.path);
      this.#rules = next;
      this.#activeChannels=activeChannels(next);
    } finally {
      await unlink(pending).catch(()=>{});
    }
  }

  autocomplete(channelId: string, query: string): {name: string; value: string}[] {
    const phrase = query.length <= 160 && /^ *$/.test(query) ? "" : normalize(query);
    if (phrase === null) return [];
    const rank = (trigger: string) => trigger === phrase ? 0 : trigger.startsWith(phrase) ? 1 : 2;
    return [...this.#rules.values()]
      .filter(r => r.channelId === channelId && r.trigger.includes(phrase))
      .map(r => r.trigger)
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, "en"))
      .slice(0, 25)
      .map(trigger => ({name: trigger, value: trigger}));
  }

  async command(i: Command) {
    const quietly = (content: string) => i.reply({content, flags:MessageFlags.Ephemeral, allowedMentions:noMentions});
    const op = i.options.getSubcommand();
    const rows = [...this.#rules.values()].filter(r => r.channelId === i.channelId);
    if (op === "list") {
      const summary = rows.map(r => "- " + escapeMarkdown(r.trigger) + " (" + (r.enabled ? "on" : "off") + ")").join("\n");
      if (summary) await i.reply({embeds:[{title:"Rules in this channel",description:summary}],flags:MessageFlags.Ephemeral,allowedMentions:noMentions});
      else await quietly("No response rules in this channel.");
      return;
    }
    const phrase = normalize(i.options.getString("trigger", true));
    if (!phrase) { await quietly("Enter a single-line trigger between 1 and 60 characters."); return; }
    if (this.#saving) { await quietly("Another rule edit is in progress. Try again in a moment."); return; }
    const id = key(i.channelId, phrase);
    const old = this.#rules.get(id);
    const next = new Map(this.#rules);
    let summary: string;
    if (op === "create") {
      if (old) { await quietly("That trigger is already saved in this channel."); return; }
      if (rows.length >= channelLimit || this.#rules.size >= totalLimit) { await quietly("Response rule limit reached."); return; }
      const reply = i.options.getString("reply", true);
      if (!validReply(reply)) { await quietly("The reply must be between 1 and 800 characters."); return; }
      next.set(id, {channelId:i.channelId, trigger:phrase, reply, enabled:true});
      summary = this.allowPlain ? "Rule saved. It matches this exact phrase, with or without a leading NamBot mention." :
        "Rule saved. It matches this exact phrase after a leading NamBot mention.";
    } else if (op === "remove" || op === "toggle") {
      if (!old) { await quietly("No matching rule in this channel."); return; }
      if (op === "remove") {next.delete(id); summary = "Rule removed.";}
      else {
        const enabled = i.options.getBoolean("enabled", true);
        next.set(id, {...old, enabled});
        summary = enabled ? "Rule enabled." : "Rule disabled.";
      }
    } else {
      await quietly("Unknown autoresponse command.");
      return;
    }
    this.#saving = true;
    try { await this.#save(next); }
    finally { this.#saving = false; }
    await quietly(summary);
  }

  async message(i: Incoming, botId: string) {
    // Do not read message text outside the configured guild and channels with active rules.
    if (i.guildId !== this.guild || !this.#activeChannels.has(i.channelId)) return;
    const human = !i.author.bot && i.author.id !== botId && !i.system && !i.webhookId;
    const input = human ? addressMessage(i.content, botId, i.mentions.users.has(botId), this.allowPlain) :
      {address: {$:"NotAddressed"} as Address, trigger:null};
    const rule = input.trigger ? this.#rules.get(key(i.channelId, input.trigger)) : undefined;
    const ruleState: RuleState = {$: !rule ? "Missing" : rule.enabled ? "Active" : "Disabled"};
    const now = this.now();
    const actor = key(i.channelId, i.author.id);
    const deadline = this.#cooldowns.get(actor) ?? 0;
    const decision = ReplyPolicy.decide(bit(human), bit(now < deadline), ruleState, input.address, bit(this.allowPlain));
    if (decision.$ !== "Reply" || !rule) return;
    for (const [k, expires] of this.#cooldowns) if (expires <= now) this.#cooldowns.delete(k);
    if (this.#cooldowns.size >= 512) return;
    // Reserve before sending, including on send failure, so bursts cannot bypass the gate.
    this.#cooldowns.set(actor, now + cooldownMs);
    await i.reply({content:rule.reply, allowedMentions:noMentions, nonce:i.id, enforceNonce:true});
  }
}
