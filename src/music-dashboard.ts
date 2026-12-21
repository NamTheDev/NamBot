import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, LabelBuilder, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, UserSelectMenuBuilder,
} from "discord.js";
import type {
  ButtonInteraction, ChatInputCommandInteraction, ModalSubmitInteraction, StringSelectMenuInteraction, UserSelectMenuInteraction,
} from "discord.js";
import { deliverMusicReply, type MusicReply } from "./music-reply";

type Component = ButtonInteraction | ModalSubmitInteraction | StringSelectMenuInteraction | UserSelectMenuInteraction;
export type MusicDashboardInteraction = ChatInputCommandInteraction | Component;
export type MusicDashboardRequest =
  | { action: "play" | "search"; query: string }
  | { action: "queue" | "skip" | "stop" | "resume" }
  | { action: "transfer-host"; target: string };
type Action = MusicDashboardRequest["action"];
type Guarded = "skip" | "stop" | "transfer-host";
export type MusicDashboardGuard = string | number | symbol | undefined;
type Choice = { name: string; value: string };
export interface MusicDashboardActions {
  mayOpen(i: MusicDashboardInteraction): boolean;
  may(i: MusicDashboardInteraction, action: Action): boolean;
  guard(i: MusicDashboardInteraction, action: Guarded): MusicDashboardGuard;
  browse?(i: ButtonInteraction): Promise<void>;
  mayBrowse?(i: MusicDashboardInteraction): boolean;
  source?(i: MusicDashboardInteraction): "youtube" | "jellyfin";
  maySwitch?(i: MusicDashboardInteraction): boolean;
  switchSource?(i: MusicDashboardInteraction): boolean;
  status?(i: MusicDashboardInteraction): string;
  find(i: MusicDashboardInteraction, query: string): readonly Choice[] | Promise<readonly Choice[]>;
  run(i: MusicDashboardInteraction, request: MusicDashboardRequest, expected?: MusicDashboardGuard): MusicReply | Promise<MusicReply>;
}

type Panel = {
  token: string; actor: string; channel: string; message: string; busy: boolean;
  guards: Record<Guarded, MusicDashboardGuard>;
};
type Ticket =
  | { kind: "query"; panel: Panel; message: string; action: "play" | "search" }
  | { kind: "result"; panel: Panel; message: string; offered: readonly Choice[] };

const PREFIX = "music-dashboard:";
const QUERY = "track-query";
const LIMIT = 48;
const mentions = { parse: [] as [] };
const secret = () => randomBytes(12).toString("hex");
const buttons = [
  ["play", "Play", ButtonStyle.Primary],
  ["search", "Search", ButtonStyle.Secondary],
  ["queue", "Queue", ButtonStyle.Secondary],
  ["skip", "Skip", ButtonStyle.Secondary],
  ["stop", "Stop", ButtonStyle.Danger],
] as const;
const guarded = (action: Action): action is Guarded => action === "skip" || action === "stop" || action === "transfer-host";
const readId = (customId: string) => /^music-dashboard:(panel|query|result):([a-f0-9]{24})(?::([a-z-]+))?$/.exec(customId);

export class MusicDashboard {
  private readonly panels = new Map<string, Panel>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly opening = new Set<string>();
  constructor(private readonly guild: string, private readonly actions: MusicDashboardActions) {}

  private prune() {
    while (this.panels.size > LIMIT) this.panels.delete(this.panels.keys().next().value!);
    for (const [key, ticket] of this.tickets) if (this.panels.get(ticket.panel.actor) !== ticket.panel) this.tickets.delete(key);
    while (this.tickets.size > LIMIT) this.tickets.delete(this.tickets.keys().next().value!);
  }

  private open(i: MusicDashboardInteraction) { return i.guildId === this.guild && this.actions.mayOpen(i); }
  private matches(i: Component, panel: Panel, expectedMessage: string) {
    return this.panels.get(panel.actor) === panel &&
      panel.actor === i.user.id && panel.channel === i.channelId && i.message?.id === expectedMessage && this.open(i);
  }
  private canRun(i: MusicDashboardInteraction, panel: Panel, action: Action) {
    return this.panels.get(panel.actor) === panel &&
      this.open(i) && panel.actor === i.user.id && panel.channel === i.channelId && this.actions.may(i, action) &&
      (!guarded(action) || Object.is(panel.guards[action], this.actions.guard(i, action)));
  }

  async show(i: ChatInputCommandInteraction): Promise<void> {
    if (!this.open(i)) { await i.reply({ content: "Music is not available to you here.", flags: MessageFlags.Ephemeral, allowedMentions: mentions }); return; }
    if (this.opening.has(i.user.id)) {
      await i.reply({ content: "Your dashboard is already opening.", flags: MessageFlags.Ephemeral, allowedMentions: mentions });
      return;
    }
    this.opening.add(i.user.id);
    try { await this.showPanel(i); }
    finally { this.opening.delete(i.user.id); }
  }

  private guards(i: MusicDashboardInteraction) {
    return {
      skip: this.actions.guard(i, "skip"),
      stop: this.actions.guard(i, "stop"),
      "transfer-host": this.actions.guard(i, "transfer-host"),
    };
  }

  private frame(i: MusicDashboardInteraction, token: string) {
    const id = (name: string) => PREFIX + "panel:" + token + ":" + name;
    const components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<UserSelectMenuBuilder>)[] = [];
    const available = buttons.filter(([action]) => this.actions.may(i, action));
    if (available.length) components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(...available.map(([action, label, style]) =>
      new ButtonBuilder().setCustomId(id(action)).setLabel(label).setStyle(style))));
    const extra = new ActionRowBuilder<ButtonBuilder>();
    if (this.actions.may(i, "resume")) extra.addComponents(
      new ButtonBuilder().setCustomId(id("resume")).setLabel("Resume").setStyle(ButtonStyle.Primary));
    if (this.actions.browse && (this.actions.mayBrowse?.(i) ?? this.actions.may(i, "search"))) extra.addComponents(
      new ButtonBuilder().setCustomId(id("albums")).setLabel("Albums").setStyle(ButtonStyle.Secondary));
    if (this.actions.may(i, "queue") || this.actions.may(i, "transfer-host")) extra.addComponents(
      new ButtonBuilder().setCustomId(id("refresh")).setLabel("Refresh").setStyle(ButtonStyle.Secondary));
    if(this.actions.maySwitch?.(i)&&this.actions.source&&this.actions.switchSource)extra.addComponents(
      new ButtonBuilder().setCustomId(id("switch-source")).setLabel(this.actions.source(i)==="youtube"?"Switch to Jellyfin":"Switch to YouTube Music").setStyle(ButtonStyle.Secondary));
    if (extra.components.length) components.push(extra);
    if (this.actions.may(i, "transfer-host")) components.push(new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
      new UserSelectMenuBuilder().setCustomId(id("transfer-host")).setPlaceholder("Transfer music host").setMinValues(1).setMaxValues(1)));
    const status = this.actions.may(i, "queue") ? this.actions.status?.(i) : undefined;
    const source=this.actions.source?.(i);
    const sourceText=source?"**Source:** "+(source==="youtube"?"YouTube Music":"Jellyfin"):undefined;
    return { embeds: [new EmbedBuilder().setTitle("Music dashboard").setColor(0xb4befe)
      .setDescription([sourceText,status, "Only you can use this panel. Refresh if playback changes, or reopen /music."].filter(Boolean).join("\n\n"))],
      components, allowedMentions: mentions };
  }

  private async showPanel(i: ChatInputCommandInteraction) {
    const token = secret(), guards = this.guards(i), frame = this.frame(i, token);
    if (!frame.components.length) { await i.reply({ content: "You don’t have any music controls here right now.",
      flags: MessageFlags.Ephemeral, allowedMentions: mentions }); return; }
    const sent = await i.reply({ ...frame, flags: MessageFlags.Ephemeral, withResponse: true });
    const message = sent.resource?.message ?? await i.fetchReply();
    this.panels.delete(i.user.id);
    this.panels.set(i.user.id, { token, actor: i.user.id, channel: i.channelId, message: message.id, busy: false, guards });
    this.prune();
  }

  private async deny(i: Component) {
    await i.reply({ content: "This music control is unavailable. Open /music again or refresh your dashboard.",
      flags: MessageFlags.Ephemeral, allowedMentions: mentions });
  }

  private async run(i: Component, panel: Panel, request: MusicDashboardRequest) {
    if (panel.busy || !this.canRun(i, panel, request.action)) return this.deny(i);
    panel.busy = true;
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      if (!this.canRun(i, panel, request.action)) {
        await i.editReply({ content: "The host or playing track changed. Open /music again or refresh your dashboard.", allowedMentions: mentions });
        return;
      }
      const expected = guarded(request.action) ? panel.guards[request.action] : undefined;
      const result = await this.actions.run(i, request, expected);
      await deliverMusicReply(i, result);
    } finally { panel.busy = false; }
  }

  private async showQuery(i: ButtonInteraction, panel: Panel, action: "play" | "search") {
    if (!this.canRun(i, panel, action)) return this.deny(i);
    const token = secret();
    this.tickets.set(token, { kind: "query", panel, message: panel.message, action });
    this.prune();
    const field = new TextInputBuilder().setCustomId(QUERY)
      .setStyle(TextInputStyle.Short).setMinLength(1).setMaxLength(120).setRequired(true);
    const modal = new ModalBuilder().setTitle(action === "play" ? "Find a track to play" : "Search music")
      .setCustomId(PREFIX + "query:" + token).addLabelComponents(new LabelBuilder().setLabel("Song title, artist, or album").setTextInputComponent(field));
    try { await i.showModal(modal); } catch (error) { this.tickets.delete(token); throw error; }
  }

  private async query(i: ModalSubmitInteraction, ticket: Extract<Ticket, {kind:"query"}>) {
    const { panel, action } = ticket;
    if (!this.canRun(i, panel, action)) return this.deny(i);
    const query = i.fields.getTextInputValue(QUERY).trim();
    if (!query || query.length > 120) return this.deny(i);
    const source=this.actions.source?.(i);
    const token=panel.token;
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const allowed = () => this.canRun(i, panel, action)&&this.actions.source?.(i)===source&&panel.token===token;
    const unavailable = () => i.editReply({ content: "This music control is unavailable.", allowedMentions: mentions });
    if (!allowed()) { await unavailable(); return; }
    let found:readonly Choice[];
    try{found=await this.actions.find(i, query);}
    catch{await i.editReply({content:"Music search is temporarily unavailable. Try again shortly.",allowedMentions:mentions});return;}
    if (!allowed()) { await unavailable(); return; }
    const offered = found.slice(0, 25).filter(choice => /^[a-f0-9]{12}$/.test(choice.value) &&
      choice.name.length >= 1 && choice.name.length <= 100);
    if (!offered.length) {
      await i.editReply({ content: "No tracks matched. Try another title or artist.", allowedMentions: mentions });
      return;
    }
    if (!this.canRun(i, panel, "play")) {
      await i.editReply({ content: offered.slice(0, 8).map(choice => "- " + escapeMarkdown(choice.name)).join("\n"), allowedMentions: mentions });
      return;
    }
    const id = secret();
    const select = new StringSelectMenuBuilder().setCustomId(PREFIX + "result:" + id).setPlaceholder("Choose a track to play")
      .setMinValues(1).setMaxValues(1).addOptions(...offered.map((choice, index) => ({ label: choice.name, value: String(index) })));
    const message = await i.editReply({ content: "Choose a match to play or queue.",
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)], allowedMentions: mentions });
    if (allowed()) {
      this.tickets.set(id, { kind: "result", panel, message: message.id, offered });
      this.prune();
    }
  }

  async handle(i: Component): Promise<boolean> {
    if (!i.customId.startsWith(PREFIX)) return false;
    const parts = readId(i.customId);
    if (!parts) { await this.deny(i); return true; }
    const [, kind, token, action] = parts;
    if (kind === "panel") {
      const panel = this.panels.get(i.user.id);
      if (!panel || panel.token !== token || !this.matches(i, panel, panel.message)) { await this.deny(i); return true; }
      if (i.isButton() && action === "switch-source" && !panel.busy && this.actions.maySwitch?.(i)&&this.actions.switchSource) {
        panel.busy=true;
        try{
          if(!this.actions.switchSource(i)){await this.deny(i);return true;}
          for(const [key,ticket] of this.tickets)if(ticket.panel===panel)this.tickets.delete(key);
          panel.token=secret();
          panel.guards=this.guards(i);
          await i.update(this.frame(i,panel.token));
        }finally{panel.busy=false;}
      } else if (i.isButton() && action === "refresh" && !panel.busy) {
        panel.busy = true;
        try {
          const guards = this.guards(i), frame = this.frame(i, panel.token);
          await i.update(frame);
          if (this.panels.get(panel.actor) === panel) panel.guards = guards;
        } finally { panel.busy = false; }
      } else if (i.isButton() && action === "albums" && this.actions.browse && !panel.busy && (this.actions.mayBrowse?.(i)??true) && this.canRun(i,panel,"search")) {
        panel.busy = true;
        try { await this.actions.browse(i); } finally { panel.busy = false; }
      } else if (i.isButton() && (action === "play" || action === "search")) await this.showQuery(i, panel, action);
      else if (i.isButton() && (action === "queue" || action === "skip" || action === "stop" || action === "resume")) await this.run(i, panel, { action });
      else if (i.isUserSelectMenu() && action === "transfer-host" && i.values.length === 1 && /^\d{17,20}$/.test(i.values[0]!)) {
        await this.run(i, panel, { action, target: i.values[0]! });
      } else await this.deny(i);
      return true;
    }
    const ticket = this.tickets.get(token!);
    if (action || !ticket || ticket.kind !== kind || !this.matches(i, ticket.panel, ticket.message)) {
      await this.deny(i);
      return true;
    }
    if (ticket.kind === "query" && i.isModalSubmit() && i.isFromMessage()) {
      this.tickets.delete(token!);
      await this.query(i, ticket);
    } else if (ticket.kind === "result" && i.isStringSelectMenu() && i.values.length === 1 && /^(0|[1-9]\d?)$/.test(i.values[0]!)) {
      const chosen = ticket.offered[Number(i.values[0])];
      if (!chosen || !this.canRun(i, ticket.panel, "play")) { await this.deny(i); return true; }
      this.tickets.delete(token!);
      await this.run(i, ticket.panel, { action: "play", query: chosen.value });
    } else await this.deny(i);
    return true;
  }
}
