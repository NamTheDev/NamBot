import { readEphemeral, toggleEphemeral } from "./preferences";
import { log } from "./logger";
import { ApplicationIntegrationType, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { serverStatus } from "./system";
import { dockerStatus, toggleMinecraft } from "./docker";
import { publicSummary, type ShareKind } from "./share";
const token = Bun.env.DISCORD_TOKEN;
const owner = Bun.env.DISCORD_OWNER_ID;
const guild = Bun.env.DISCORD_GUILD_ID;
if (!token || !owner || !/^\d{17,20}$/.test(owner) || !guild || !/^\d{17,20}$/.test(guild)) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN, DISCORD_OWNER_ID and DISCORD_GUILD_ID."); }
const commands = [
  new SlashCommandBuilder().setName("ephemeral").setDescription("Toggle private responses or sanitized public summaries"),
  new SlashCommandBuilder().setName("status").setDescription("Check homeserver resources or Docker containers")
    .addSubcommand(c=>c.setName("server").setDescription("CPU, RAM, disk, temperature and uptime"))
    .addSubcommand(c=>c.setName("docker").setDescription("Container health, running state, CPU and memory")),
  new SlashCommandBuilder().setName("mc").setDescription("Start Minecraft if stopped, or gracefully stop it if running"),
  new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot and response visibility"),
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
const help = "**/status server** — Inspect CPU, RAM, disk and uptime.\n**/status docker** — Inspect containers and resources.\n**/mc** — Toggle Minecraft; run again to reverse.\n**/ephemeral** — Toggle private responses or sanitized public summaries.";
const mentions = {parse: [] as []};
client.on(Events.InteractionCreate, async i=>{
  if (!i.isChatInputCommand()) return;
  if(!["status","mc","help","ephemeral"].includes(i.commandName)) return;
  const personal = i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall] === owner;
  if (i.user.id !== owner || (i.guildId !== guild && !personal)) {
    log("warn", "authorization_denied");
    await i.reply({content:"Not authorized.",flags:MessageFlags.Ephemeral}).catch(()=>{});
    return;
  }
  if(i.commandName==="ephemeral") {
    try {
      const enabled = toggleEphemeral();
      log("info", "visibility_changed", {scope:enabled?"private":"public"});
      await i.reply({content:enabled?"Ephemeral enabled — full private responses.":"Ephemeral disabled — sanitized public responses only.",flags:MessageFlags.Ephemeral});
    } catch { log("error","visibility_change_failed"); await i.reply({content:"Could not change visibility.",flags:MessageFlags.Ephemeral}).catch(()=>{}); }
    return;
  }
  const started = performance.now();
  let command = i.commandName;
  try {
    const ephemeral = readEphemeral();
    await i.deferReply(ephemeral ? {flags:MessageFlags.Ephemeral} : {});
    const kind: ShareKind = i.commandName==="mc" ? "mc" : i.commandName==="help" ? "help" : i.options.getSubcommand()==="server" ? "server" : "docker";
    command = i.commandName === "status" ? "status " + kind : i.commandName;
    log("info", "command_started", {command});
    const result = kind==="mc" ? await toggleMinecraft() : kind==="help" ? help : kind==="server" ? await serverStatus() : await dockerStatus();
    const title = {mc:"Minecraft",help:"NamBot guide",server:"Homeserver status",docker:"Docker status"}[kind];
    const visible = ephemeral ? result : publicSummary(kind)!;
    const parts = visible.match(/[\s\S]{1,1900}/g) ?? ["No data."];
    await i.editReply({embeds:[new EmbedBuilder().setTitle(title).setDescription(parts[0]!).setColor(0xb4befe)],allowedMentions:mentions});
    for(const part of parts.slice(1)) await i.followUp({content:part,flags:MessageFlags.Ephemeral,allowedMentions:mentions});
    log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
  } catch {
    log("error", "command_failed", {command, duration_ms: Math.round(performance.now()-started)});
    if(i.deferred) await i.editReply("Command failed. Check the server locally.").catch(()=>{});
  }
});
for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,()=>{log("info", "shutdown", {signal});client.destroy();process.exit(0);});
log("info", "startup");
try { await client.login(token); } catch { log("error", "login_failed"); client.destroy(); process.exit(1); }
