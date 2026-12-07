import { createUptimeNotice } from "./uptime-notice";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { uptime } from "node:os";
import { createFunnelControl, funnelCommand } from "./funnel-command";
import { consumeStartupNotice, formatSystemOperation, runServerUpdate, updateCommand } from "./update-server";
import { loadConfig } from "./config";
import { firefoxCommand, firefoxTogglePath, replyFirefox } from "./firefox-command";
import { MusicCommands, musicCommand } from "./music-command";
import { Cooldowns } from "./cooldown";
import { authorized } from "./auth";
import { keepCodeCommand, replyKeepCode, type KeepCodeAccess } from "./keep-code";
import { RevealStore } from "./reveal";
import { nextActivity } from "./presence";
import { log } from "./logger";
import { ActivityType, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, ApplicationIntegrationType, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { serverStatus } from "./system";
import { dockerStatus, minecraftStatus, toggleMinecraft } from "./docker";
type CommandKind = "mc" | "help" | "server" | "minecraft" | "bot";
const token = Bun.env.DISCORD_TOKEN;
const { OWNER_ID: owner, GUILD_ID: guild, KEEP_CODE_FRIEND_ID: keepFriend, KEEP_CODE_FILE: keepCodeFile } = await loadConfig();
const keepAccess: KeepCodeAccess | null = keepFriend && keepCodeFile
  ? {guildId: guild, ownerId: owner, friendId: keepFriend, file: keepCodeFile}
  : null;
if (!token) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN."); }
const music = new MusicCommands(Bun.env.JELLYFIN_MUSIC_DIR);
const firefox = {guildId:guild,ownerId:owner,path:firefoxTogglePath(Bun.env.FIREFOX_TOGGLE_PATH)};
const funnel = createFunnelControl();
const updateChannelId = Bun.env.SERVER_UPDATE_CHANNEL_ID;
const commands = [
  new SlashCommandBuilder().setName("status").setDescription("Check homeserver, Minecraft or NamBot status")
    .addSubcommand(c=>c.setName("server").setDescription("Host resources and all Docker containers"))
    .addSubcommand(c=>c.setName("minecraft").setDescription("Minecraft container health and resource usage"))
    .addSubcommand(c=>c.setName("bot").setDescription("NamBot uptime, latency and process resources")),
  new SlashCommandBuilder().setName("mc").setDescription("Start Minecraft if stopped, or gracefully stop it if running"),
  new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot"),
];
let activity: string = nextActivity();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], presence:{status:"online",activities:[{name:"Custom Status",state:"“"+activity+"”",type:ActivityType.Custom}]} });
function rotatePresence() {
  if (!client.isReady()) return;
  activity = nextActivity(activity);
  client.user.setPresence({status:"online",activities:[{name:"Custom Status",state:"“"+activity+"”",type:ActivityType.Custom}]});
  log("info","presence_updated");
}
const noticeMentions = {parse: [] as []};
async function updateChannel() {
  if (!updateChannelId || !client.user) throw new Error("Maintenance channel unavailable.");
  const channel = await client.channels.fetch(updateChannelId);
  if (!channel || channel.type !== ChannelType.GuildText || channel.guildId !== guild ||
      !channel.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    throw new Error("Maintenance channel unavailable.");
  }
  return channel;
}
async function bootSummary() {
  const mins = Math.floor(uptime()/60);
  const elapsed = mins < 1 ? "under a minute" : mins+" min";
  const exec = promisify(execFile);
  const services = [
    ["Jellyfin","jellyfin"], ["File Browser","filebrowser"], ["Keep","keep-api-1"],
    ["Vaultwarden","vaultwarden-vaultwarden-1"],
  ] as const;
  const states = await Promise.all(services.map(async ([label,name])=>{
    try {
      const {stdout} = await exec("/usr/bin/docker",["inspect","--format",
        "{{.State.Status}}{{if .State.Health}} {{.State.Health.Status}}{{end}}",name],{timeout:5000,maxBuffer:2048});
      const state = stdout.trim();
      return label+": "+(["running","running healthy","running starting","running unhealthy","exited","restarting","paused","created","dead"].includes(state) ? state : "unknown");
    } catch { return label+": unavailable"; }
  }));
  return "Server is updated. NamBot is back online. Server uptime: "+elapsed+".\n"+states.join(" · ");
}
let checkingStartup = false;
async function checkStartupNotice() {
  if (checkingStartup || !client.isReady() || !updateChannelId) return;
  checkingStartup = true;
  try {
    await consumeStartupNotice(async (message,nonce)=>{
      const channel = await updateChannel();
      await channel.send({content:formatSystemOperation(message),nonce,enforceNonce:true,allowedMentions:noticeMentions});
      await channel.send({content:formatSystemOperation(await bootSummary()),nonce:nonce.slice(0,22)+"-ok",enforceNonce:true,allowedMentions:noticeMentions});
    });
  } catch { log("warn","maintenance_startup_notice_failed"); }
  finally { checkingStartup = false; }
}
const uptimeNotice = createUptimeNotice("state/uptime-message.json", uptime);
async function refreshUptimeNotice() {
  if (Bun.env.SERVER_UPTIME_ENABLED !== "true" || !client.isReady() || !updateChannelId) return;
  try {
    const id = await uptimeNotice(async () => {
      const channel = await updateChannel();
      return {
        id:channel.id,
        post: async (content,nonce) => (await channel.send({content,nonce,enforceNonce:true,allowedMentions:noticeMentions})).id,
        remove: async id => {
          const message = await channel.messages.fetch({message:id,force:true});
          if (message.author.id !== client.user?.id || !message.content.startsWith("**Homeserver uptime**\n")) {
            throw Error("Refusing to delete a message that is not NamBot’s uptime post.");
          }
          await message.delete();
        },
      };
    });
    if (id) log("info","uptime_notice_refreshed");
  } catch { log("warn","uptime_notice_failed"); }
}
const uptimeTimer = setInterval(()=>void refreshUptimeNotice(),60_000);
uptimeTimer.unref();
const startupTimer = setInterval(()=>void checkStartupNotice(),60_000);
startupTimer.unref();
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
    try { await target.commands.create(musicCommand.toJSON()); log("info", "music_registered"); }
    catch { log("warn", "music_registration_failed"); }
    if (keepAccess) {
      try { await target.commands.create(keepCodeCommand.toJSON()); log("info", "keep_code_registered"); }
      catch { log("warn", "keep_code_registration_failed"); }
    }
    try {
      if (firefox.path) await target.commands.create(firefoxCommand.toJSON());
      else for (const [, command] of await target.commands.fetch()) if (command.name === "firefox") await command.delete();
    } catch { log("warn", "firefox_registration_failed"); }
    try { await target.commands.create(funnelCommand.toJSON()); log("info","funnel_registered"); }
    catch { log("warn","funnel_registration_failed"); }
    if (updateChannelId) {
      try {
        await updateChannel();
        await target.commands.create(updateCommand.toJSON());
        for (const [, cmd] of await target.commands.fetch()) if (cmd.name === "update-server") await cmd.delete();
        log("info","server_update_registered");
      }
      catch { log("warn","server_update_registration_failed"); }
    }
    void checkStartupNotice();
    void refreshUptimeNotice();
    rotatePresence();
    log("info", "ready", {scope: global ? "global" : "guild"});
  } catch { log("error", "registration_failed"); client.destroy(); process.exit(1); }
});
const help = "**/status server** — Host resources and Docker containers.\n**/status minecraft** — Minecraft container state and health.\n**/status bot** — NamBot uptime, latency and process resources.\n**/mc** — Toggle Minecraft; run again to reverse.\n**/music search**, **play**, **queue**, **skip**, **stop** — Play local Jellyfin tracks in a voice channel in the configured server.\nResponses are private. Status commands offer Reveal to publish the exact health report." + (firefox.path ? "\n**/firefox** — Toggle private homeserver Firefox in the configured server." : "");
const operationsHelp = "\n**/funnel list** — List public routes.\n**/funnel toggle** — Switch Keep’s API between public and tailnet-only access."
  + (updateChannelId ? "\n**/update-system confirm:True** — Update the homeserver and schedule a reboot." : "");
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
const cooldowns = new Cooldowns();
const mentions = {parse: [] as []};
const reveals = new RevealStore();
const cleanup = setInterval(()=>reveals.cleanup(),60000);
cleanup.unref();
client.on(Events.InteractionCreate, async i=>{
  if (!i.isChatInputCommand() && !i.isButton()) return;
  if (i.isChatInputCommand() && (i.commandName === "funnel" || i.commandName === "update-system")) {
    if (i.guildId !== guild || i.user.id !== owner) {
      await i.reply({content:"Not authorized.",flags:MessageFlags.Ephemeral,allowedMentions:noticeMentions}).catch(()=>{});
      return;
    }
    if (i.commandName === "update-system") {
      if (i.options.getBoolean("confirm") !== true) {
        await i.reply({content:"No changes made.",flags:MessageFlags.Ephemeral,allowedMentions:noticeMentions}).catch(()=>{});
        return;
      }
      let announced = false;
      const privateReply = (content: string) => ({content,flags:MessageFlags.Ephemeral as const,allowedMentions:noticeMentions});
      try {
        await i.reply(privateReply("Update requested. Status will appear in the server-log channel."));
        const channel = await updateChannel();
        await runServerUpdate({
          confirmed:true,
          report:async message => { if (!announced) await i.followUp(privateReply(message)); },
          announceStatus:async message => {
            await channel.send({content:formatSystemOperation(message),allowedMentions:noticeMentions});
            announced=true;
          },
          announceReboot:async () => {
            await channel.send({
              content:formatSystemOperation("rebooting server\nDocker and Arch Linux update steps finished. The reboot will be scheduled for one minute from now."),
              allowedMentions:noticeMentions,
            });
          },
        });
      } catch {
        log("warn","homeserver_control_failed");
        if (i.replied) await i.followUp(privateReply("The homeserver command couldn’t finish. Check server status before retrying.")).catch(()=>{});
      }
      return;
    }
    try {
      await i.deferReply({flags:MessageFlags.Ephemeral});
      const sub = i.options.getSubcommand();
      if (sub !== "list" && sub !== "toggle") return;
      await i.editReply({content:await funnel(sub,i.options.getString("service")??undefined),allowedMentions:noticeMentions});
    } catch {
      log("warn","homeserver_control_failed");
      if (i.deferred) await i.editReply({content:"The homeserver command couldn’t finish. Check server status before retrying.",allowedMentions:noticeMentions}).catch(()=>{});
    }
    return;
  }
  if (i.isChatInputCommand() && i.commandName === "firefox") {
    try { await replyFirefox(i, firefox); }
    catch { log("warn", "firefox_reply_failed"); }
    return;
  }
  if (i.isChatInputCommand() && i.commandName === "keep-code") {
    try { await replyKeepCode(i, keepAccess); }
    catch { log("warn", "keep_code_reply_failed"); }
    return;
  }
  if (i.isButton() && !i.customId.startsWith("reveal:")) return;
  if(i.isChatInputCommand() && !["status","mc","help","music"].includes(i.commandName)) return;
  const personal = i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall];
  if (!authorized(i.user.id,i.guildId,personal,owner,guild)) {
    log("warn", "authorization_denied");
    await i.reply({content:"Not authorized.",flags:MessageFlags.Ephemeral}).catch(()=>{});
    return;
  }
  if (i.isButton()) {
    const entry = reveals.take(i.customId,i.channelId,i.user.id);
    if (!entry) {
      await i.reply({content:"Reveal expired. Run the command again.",flags:MessageFlags.Ephemeral}).catch(()=>{});
      return;
    }
    try {
      await i.reply({embeds:[new EmbedBuilder().setTitle(entry.title).setDescription(entry.parts[0]!).setColor(0xb4befe)],allowedMentions:mentions});
      for (const part of entry.parts.slice(1)) await i.followUp({content:part,allowedMentions:mentions});
      log("info","result_revealed");
    } catch { log("warn","reveal_failed"); if (!i.replied) await i.reply({content:"Unable to publish in this channel.",flags:MessageFlags.Ephemeral}).catch(()=>{}); }
    return;
  }
  const wait = cooldowns.take(i.commandName === "status" ? "status" : i.commandName);
  if (wait > 0) { await i.reply({content:"Please wait "+Math.ceil(wait/1000)+" seconds before trying again.",flags:MessageFlags.Ephemeral}).catch(()=>{}); return; }
  const started = performance.now();
  let command = i.commandName;
  try {
    await i.deferReply({flags:MessageFlags.Ephemeral});
    if (i.commandName === "music") {
      command = "music " + i.options.getSubcommand();
      log("info", "command_started", {command});
      const result = await music.run(i, guild);
      await i.editReply({content: result, allowedMentions: mentions});
      log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
      return;
    }
    const kind = (i.commandName==="status" ? i.options.getSubcommand() : i.commandName) as CommandKind;
    if (!["mc","help","server","minecraft","bot"].includes(kind)) { await i.editReply("Command updated. Use /help."); return; }
    command = i.commandName === "status" ? "status " + kind : i.commandName;
    log("info", "command_started", {command});
    const result = kind==="mc" ? await toggleMinecraft() : kind==="help" ? help+operationsHelp : kind==="server" ? await combinedStatus() : kind==="minecraft" ? await minecraftStatus() : botStatus();
    const title = {mc:"Minecraft",help:"NamBot guide",server:"Homeserver status",minecraft:"Minecraft status",bot:"NamBot status"}[kind];
    const parts = result.match(/[\s\S]{1,1900}/g) ?? ["No data."];
    const components: ActionRowBuilder<ButtonBuilder>[] = [];
    if (i.commandName === "status") {
      const key = reveals.add(title,parts,i.channelId,i.user.id);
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
client.on(Events.VoiceStateUpdate, (_oldState, state) => {
  if (!music.voice.channelId || state.guild.id !== music.voice.guildId) return;
  if ((state.id === owner || state.id === client.user?.id) && state.channelId !== music.voice.channelId) music.voice.stop();
});
for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,()=>{log("info", "shutdown", {signal});music.voice.stop();client.destroy();process.exit(0);});
log("info", "startup");
try { await client.login(token); } catch { log("error", "login_failed"); client.destroy(); process.exit(1); }
