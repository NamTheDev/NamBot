import { log } from "./logger";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { serverStatus } from "./system";
import { dockerStatus, toggleMinecraft } from "./docker";
import { publicSummary, type ShareKind } from "./share";
const token = Bun.env.DISCORD_TOKEN;
const owner = Bun.env.DISCORD_OWNER_ID;
const guild = Bun.env.DISCORD_GUILD_ID;
if (!token || !owner || !/^\d{17,20}$/.test(owner) || !guild || !/^\d{17,20}$/.test(guild)) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN, DISCORD_OWNER_ID and DISCORD_GUILD_ID."); }
const commands = [
  new SlashCommandBuilder().setName("status").setDescription("Check homeserver resources or Docker containers")
    .addSubcommand(c=>c.setName("server").setDescription("CPU, RAM, disk, temperature and uptime"))
    .addSubcommand(c=>c.setName("docker").setDescription("Container health, running state, CPU and memory")),
  new SlashCommandBuilder().setName("mc").setDescription("Start Minecraft if stopped, or gracefully stop it if running"),
  new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot and share safe summaries"),
];
const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once(Events.ClientReady, async c=>{
  try {
    const app = await c.application.fetch();
    // Attempt global dual-context registration. If User Install is not enabled, retain guild support.
    let global = false;
    try {
      for (const command of commands) await app.commands.create(command.setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall).setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel).toJSON());
      global = true;
    } catch { log("warn", "global_registration_failed"); }
    const target = await c.guilds.fetch(guild);
    if (global) {
      for (const command of await target.commands.fetch()) if (commands.some(x=>x.name===command[1].name)) await command[1].delete();
    } else {
      for (const command of commands) {
        const {integration_types, contexts, ...local} = command.toJSON();
        await target.commands.create(local);
      }
    }
    log("info", "ready", {scope: global ? "global" : "guild"});
  } catch { log("error", "registration_failed"); client.destroy(); process.exit(1); }
});
const help = "**/status server** — Inspect CPU, RAM, disk and uptime.\n**/status docker** — Inspect containers and resources.\n**/mc** — Toggle Minecraft; run again to reverse.\n**Show** — Post only a safe summary, never private details.";
const mentions = {parse: [] as []};
client.on(Events.InteractionCreate, async i=>{
  if (!i.isChatInputCommand() && !i.isButton()) return;
  if(i.isButton() && !i.customId.startsWith("show:")) return;
  if(i.isChatInputCommand() && !["status","mc","help"].includes(i.commandName)) return;
  const personal = i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall] === owner;
  if (i.user.id !== owner || (i.guildId !== guild && !personal)) {
    log("warn", "authorization_denied");
    await i.reply({content:"Not authorized.",flags:MessageFlags.Ephemeral}).catch(()=>{});
    return;
  }
  if(i.isButton()) {
    const summary = publicSummary(i.customId.slice(5));
    if(!summary) { log("warn", "invalid_share"); return; }
    try {
      await i.reply({content:summary,allowedMentions:mentions});
      log("info", "summary_shared", {kind: i.customId.slice(5)});
    } catch { log("warn", "share_failed"); if(!i.replied) await i.reply({content:"Cannot publish in this channel.",flags:MessageFlags.Ephemeral}).catch(()=>{}); }
    return;
  }
  const started = performance.now();
  let command = i.commandName;
  try {
    await i.deferReply({flags:MessageFlags.Ephemeral});
    const kind: ShareKind = i.commandName==="mc" ? "mc" : i.commandName==="help" ? "help" : i.options.getSubcommand()==="server" ? "server" : "docker";
    command = i.commandName === "status" ? "status " + kind : i.commandName;
    log("info", "command_started", {command});
    const result = kind==="mc" ? await toggleMinecraft() : kind==="help" ? help : kind==="server" ? await serverStatus() : await dockerStatus();
    const title = {mc:"Minecraft",help:"NamBot guide",server:"Homeserver status",docker:"Docker status"}[kind];
    const parts = result.match(/[\s\S]{1,1900}/g) ?? ["No data."];
    const button = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId("show:"+kind).setLabel("Show").setEmoji("👁️").setStyle(ButtonStyle.Secondary));
    await i.editReply({embeds:[new EmbedBuilder().setTitle(title).setDescription(parts[0]!).setColor(0xb4befe)],components:[button],allowedMentions:mentions});
    for(const part of parts.slice(1)) await i.followUp({content:part.slice(0,1900),flags:MessageFlags.Ephemeral,allowedMentions:mentions});
    log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
  } catch {
    log("error", "command_failed", {command, duration_ms: Math.round(performance.now()-started)});
    if(i.deferred) await i.editReply("Command failed. Check the server locally.").catch(()=>{});
  }
});
for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,()=>{log("info", "shutdown", {signal});client.destroy();process.exit(0);});
log("info", "startup");
try { await client.login(token); } catch { log("error", "login_failed"); client.destroy(); process.exit(1); }
