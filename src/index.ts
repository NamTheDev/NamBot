import { nextActivity } from "./presence";
import { log } from "./logger";
import { ActivityType, ActionRowBuilder, ButtonBuilder, ButtonStyle, ApplicationIntegrationType, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { serverStatus } from "./system";
import { dockerStatus, minecraftStatus, toggleMinecraft } from "./docker";
type CommandKind = "mc" | "help" | "server" | "minecraft" | "bot";
const token = Bun.env.DISCORD_TOKEN;
const owner = Bun.env.DISCORD_OWNER_ID;
const guild = Bun.env.DISCORD_GUILD_ID;
if (!token || !owner || !/^\d{17,20}$/.test(owner) || !guild || !/^\d{17,20}$/.test(guild)) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN, DISCORD_OWNER_ID and DISCORD_GUILD_ID."); }
const commands = [
  new SlashCommandBuilder().setName("status").setDescription("Check homeserver, Minecraft or NamBot status")
    .addSubcommand(c=>c.setName("server").setDescription("Host resources and all Docker containers"))
    .addSubcommand(c=>c.setName("minecraft").setDescription("Minecraft container health and resource usage"))
    .addSubcommand(c=>c.setName("bot").setDescription("NamBot uptime, latency and process resources")),
  new SlashCommandBuilder().setName("mc").setDescription("Start Minecraft if stopped, or gracefully stop it if running"),
  new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot"),
];
let activity: string = nextActivity();
const client = new Client({ intents: [GatewayIntentBits.Guilds], presence:{status:"online",activities:[{name:"Custom Status",state:"“"+activity+"”",type:ActivityType.Custom}]} });
function rotatePresence() {
  if (!client.isReady()) return;
  activity = nextActivity(activity);
  client.user.setPresence({status:"online",activities:[{name:"Custom Status",state:"“"+activity+"”",type:ActivityType.Custom}]});
  log("info","presence_updated");
}
const presenceTimer = setInterval(rotatePresence, 15*1000);
presenceTimer.unref();
client.once(Events.ClientReady, async c=>{
  try {
    const app = await c.application.fetch();
    // Attempt global dual-context registration. If User Install is not enabled, retain guild support.
    let global = false;
    try {
      for (const command of commands) await app.commands.create(command.setIntegrationTypes(ApplicationIntegrationType.GuildInstall, ApplicationIntegrationType.UserInstall).setContexts(InteractionContextType.Guild, InteractionContextType.BotDM, InteractionContextType.PrivateChannel).toJSON());
      for (const [, command] of await app.commands.fetch()) if (command.name === "ephemeral") await command.delete();
      global = true;
    } catch { log("warn", "global_registration_failed"); }
    const target = await c.guilds.fetch(guild);
    if (global) {
      for (const command of await target.commands.fetch()) if (command[1].name === "ephemeral" || commands.some(x=>x.name===command[1].name)) await command[1].delete();
    } else {
      for (const [, command] of await target.commands.fetch()) if (command.name === "ephemeral") await command.delete();
      for (const command of commands) {
        const {integration_types, contexts, ...local} = command.toJSON();
        await target.commands.create(local);
      }
    }
    rotatePresence();
    log("info", "ready", {scope: global ? "global" : "guild"});
  } catch { log("error", "registration_failed"); client.destroy(); process.exit(1); }
});
const help = "**/status server** — Host resources and Docker containers.\n**/status minecraft** — Minecraft container state and health.\n**/status bot** — NamBot uptime, latency and process resources.\n**/mc** — Toggle Minecraft; run again to reverse.\nResponses are private. Status commands offer Reveal to publish the exact health report.";
function botStatus() {
  const m = process.memoryUsage();
  const cpu = process.cpuUsage();
  const up = process.uptime();
  return ["State: Online", "Uptime: "+Math.floor(up/3600)+"h "+Math.floor(up/60)%60+"m "+Math.floor(up)%60+"s", "Gateway latency: "+(client.ws.ping < 0 ? "Unavailable" : client.ws.ping+" ms"), "Process RAM (RSS): "+(m.rss/1024**2).toFixed(1)+" MiB", "Heap used: "+(m.heapUsed/1024**2).toFixed(1)+" MiB", "CPU time: "+((cpu.user+cpu.system)/1e6).toFixed(2)+" s", "Bun: "+Bun.version].join("\n");
}
async function combinedStatus() {
  const [host, docker] = await Promise.allSettled([serverStatus(),dockerStatus()]);
  return "**Host**\n"+(host.status==="fulfilled"?host.value:"Host status unavailable.")+"\n\n**Docker**\n"+(docker.status==="fulfilled"?docker.value:"Docker status unavailable.");
}
const mentions = {parse: [] as []};
const reveals = new Map<string,{title:string;parts:string[];expires:number;channel:string;user:string}>();
const cleanup = setInterval(()=>{for(const [key,value] of reveals) if(value.expires < Date.now()) reveals.delete(key);},60000);
cleanup.unref();
client.on(Events.InteractionCreate, async i=>{
  if (!i.isChatInputCommand() && !i.isButton()) return;
  if (i.isButton() && !i.customId.startsWith("reveal:")) return;
  if(i.isChatInputCommand() && !["status","mc","help"].includes(i.commandName)) return;
  const personal = i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall] === owner;
  if (i.user.id !== owner || (i.guildId !== guild && !personal)) {
    log("warn", "authorization_denied");
    await i.reply({content:"Not authorized.",flags:MessageFlags.Ephemeral}).catch(()=>{});
    return;
  }
  if (i.isButton()) {
    const entry = reveals.get(i.customId);
    if (!entry || entry.expires < Date.now() || entry.channel !== i.channelId || entry.user !== i.user.id) {
      await i.reply({content:"Reveal expired. Run the command again.",flags:MessageFlags.Ephemeral}).catch(()=>{});
      return;
    }
    reveals.delete(i.customId);
    try {
      await i.reply({embeds:[new EmbedBuilder().setTitle(entry.title).setDescription(entry.parts[0]!).setColor(0xb4befe)],allowedMentions:mentions});
      for (const part of entry.parts.slice(1)) await i.followUp({content:part,allowedMentions:mentions});
      log("info","result_revealed");
    } catch { log("warn","reveal_failed"); if (!i.replied) await i.reply({content:"Unable to publish in this channel.",flags:MessageFlags.Ephemeral}).catch(()=>{}); }
    return;
  }
  const started = performance.now();
  let command = i.commandName;
  try {
    await i.deferReply({flags:MessageFlags.Ephemeral});
    const kind = (i.commandName==="status" ? i.options.getSubcommand() : i.commandName) as CommandKind;
    if (!["mc","help","server","minecraft","bot"].includes(kind)) { await i.editReply("Command updated. Use /help."); return; }
    command = i.commandName === "status" ? "status " + kind : i.commandName;
    log("info", "command_started", {command});
    const result = kind==="mc" ? await toggleMinecraft() : kind==="help" ? help : kind==="server" ? await combinedStatus() : kind==="minecraft" ? await minecraftStatus() : botStatus();
    const title = {mc:"Minecraft",help:"NamBot guide",server:"Homeserver status",minecraft:"Minecraft status",bot:"NamBot status"}[kind];
    const parts = result.match(/[\s\S]{1,1900}/g) ?? ["No data."];
    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (i.commandName === "status") {
      const key = "reveal:"+crypto.randomUUID();
      if(reveals.size >= 100) reveals.delete(reveals.keys().next().value!);
      reveals.set(key,{title,parts,expires:Date.now()+15*60*1000,channel:i.channelId,user:i.user.id});
      components.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(key).setLabel("Reveal").setEmoji("👁️").setStyle(ButtonStyle.Secondary)));
    }
    await i.editReply({components,embeds:[new EmbedBuilder().setTitle(title).setDescription(parts[0]!).setColor(0xb4befe)],allowedMentions:mentions});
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
