import { guildOwnerCommand, isFormerOwnerCommand, isOwnerControl, guildCommandAccess, privateOperation, privateOwnerCommand, privateReply, replyOwnerControl, replyOwnerMenu, staleGlobalCommands, type OperationInteraction, type Operations } from "./owner-commands";
import { createFunnelList } from "./funnel-command";
import { bootCompletionNotice, consumeStartupNotice, formatSystemOperation, runServerUpdate } from "./update-server";
import { loadConfig } from "./config";
import { firefoxTogglePath, togglePrivateFirefox } from "./firefox-command";
import { MusicCommands, isGuardedMusicAction, musicAction, musicCommand } from "./music-command";
import { VoiceControl, resolveVoiceAck } from "./voice-control";
import { postNowPlaying, resolveVoiceChat } from "./music-voice-chat";
import { voiceControlPreference } from "./voice-control-preference";
import { commandChoices } from "./command-autocomplete";
import { MusicDashboard } from "./music-dashboard";
import { MusicAlbumSearch } from "./music-album-search";
import { deliverMusicReply, musicPayload } from "./music-reply";
import { Cooldowns } from "./cooldown";
import { authorized } from "./auth";
import { keepCodeCommand, replyKeepCode, type KeepCodeAccess } from "./keep-code";
import { RevealStore } from "./reveal";
import { codePresence, nextActivity } from "./presence";
import { log } from "./logger";
import { AutoResponses, autoresponseCommand } from "./autoresponse";
import { fileURLToPath } from "node:url";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, ApplicationCommandType, ApplicationIntegrationType, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, Options, SlashCommandBuilder } from "discord.js";
import { serverStatus } from "./system";
import { dockerStatus, minecraftStatus, toggleMinecraft } from "./docker";
type CommandKind = "help" | "minecraft" | "bot";
const token = Bun.env.DISCORD_TOKEN;
const { OWNER_ID: owner, GUILD_ID: guild, KEEP_CODE_SIGNING_KEY_FILE: keepSigningKeyFile } = await loadConfig();
const keepAccess: KeepCodeAccess | null = keepSigningKeyFile ? {guildId:guild,ownerId:owner,file:keepSigningKeyFile} : null;
if (!token) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN."); }
const musicScope={owner,guild};
const music = new MusicCommands(Bun.env.JELLYFIN_MUSIC_DIR);
const plainAutoresponses = Bun.env.AUTORESPONSE_ALLOW_PLAIN === "true";
const autoresponses = await AutoResponses.open(fileURLToPath(new URL("../state/autoresponses.json", import.meta.url)), guild, plainAutoresponses).catch(()=>{
  log("warn", "autoresponse_state_unavailable");
  return null;
});
const firefoxPath=firefoxTogglePath(Bun.env.FIREFOX_TOGGLE_PATH);
const listFunnel = createFunnelList();
const updateChannelId = Bun.env.SERVER_UPDATE_CHANNEL_ID;
const commands = [
  new SlashCommandBuilder().setName("status").setDescription("Check Minecraft or NamBot status")
    .addSubcommand(c=>c.setName("minecraft").setDescription("Minecraft container health and resource usage"))
    .addSubcommand(c=>c.setName("bot").setDescription("NamBot uptime, latency and process resources")),
  new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot"),
];
let activity: string = nextActivity();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessages,
  ...(plainAutoresponses ? [GatewayIntentBits.MessageContent] : [])],
  makeCache: Options.cacheWithLimits({...Options.DefaultMakeCacheSettings, MessageManager:0}),
  presence:codePresence(activity) });
const activeVoiceChat=resolveVoiceChat(client,guild,musicPayload);
music.voice.onTrackPlaying=async (track,chat)=>{
  await postNowPlaying(chat,activeVoiceChat,()=>music.playingNotice(track));
};
const voiceControl = new VoiceControl(music.voice, owner,
  voiceControlPreference(fileURLToPath(new URL("../state/voice-control",import.meta.url)),owner),
  (speaker,channel)=>client.guilds.cache.get(guild)?.voiceStates.cache.get(speaker)?.channelId===channel,
  resolveVoiceAck(activeVoiceChat),
);
const musicAlbumSearch=new MusicAlbumSearch(guild,{
  may:i=>music.may(i,musicScope,"search"),
  load:i=>music.loadAlbums(i,musicScope),
  cached:i=>music.cachedAlbums(i,musicScope),
  detail:(i,id)=>music.albumTrackDetail(i,musicScope,id),
  cover:async(i,id)=>{
    const card=await music.albumTrackDetail(i,musicScope,id);
    const image=card?.embeds?.[0]?.image;
    return image&&card?.files?.length?{image,files:card.files}:undefined;
  },
  queueGuard:i=>music.albumQueueGuard(i,musicScope),
  add:(i,id,expected,valid)=>music.addAlbumTrack(i,musicScope,id,expected,voiceControl.available,valid),
});
const musicDashboard=new MusicDashboard(guild,{
  mayOpen:i=>music.may(i,musicScope,"dashboard"),
  may:(i,action)=>music.may(i,musicScope,action),
  guard:(_i,action)=>music.guard(action),
  find:(i,query)=>music.find(i,musicScope,query),
  run:(i,request,expected)=>{
    const guarded=isGuardedMusicAction(request.action);
    return music.execute(i,musicScope,voiceControl,request,guarded?{expected}:undefined);
  },
});
function rotatePresence() {
  if (!client.isReady()) return;
  activity = nextActivity(activity);
  client.user.setPresence(codePresence(activity));
  log("info","presence_updated",{ activity });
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

let checkingStartup = false;
async function checkStartupNotice() {
  if (checkingStartup || !client.isReady() || !updateChannelId) return;
  checkingStartup = true;
  try {
    await consumeStartupNotice(async (message,nonce)=>{
      const channel = await updateChannel();
      await channel.send({content:formatSystemOperation(message),nonce,enforceNonce:true,allowedMentions:noticeMentions});
      await channel.send({content:formatSystemOperation(bootCompletionNotice),nonce:nonce.slice(0,22)+"-ok",enforceNonce:true,allowedMentions:noticeMentions});
    });
  } catch { log("warn","maintenance_startup_notice_failed"); }
  finally { checkingStartup = false; }
}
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
      global = true;
    } catch { log("warn", "global_registration_failed"); }
    // Clean only commands this deployment owns. The runtime rejects stale sensitive global calls.
    try {
      for (const [, command] of await app.commands.fetch()) if (staleGlobalCommands.has(command.name)) await command.delete();
    } catch { log("warn","stale_global_cleanup_failed"); }
    try {
      await app.commands.create(privateOwnerCommand.toJSON());
      log("info","owner_menu_registered");
    } catch { log("warn","owner_menu_registration_failed"); }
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
    try { await target.commands.create(autoresponseCommand.toJSON()); log("info", "autoresponse_registered"); }
    catch { log("warn", "autoresponse_registration_failed"); }
    await target.commands.create(guildOwnerCommand.toJSON());
    if (keepAccess) await target.commands.create({...keepCodeCommand.toJSON(),default_member_permissions:"0"});
    for (const [, command] of await target.commands.fetch()) {
      if(command.type===ApplicationCommandType.ChatInput&&command.name==="voice-suggestions"){
        try{await command.delete();log("info","legacy_voice_suggestions_removed");}
        catch{log("warn","legacy_voice_suggestions_cleanup_failed");}
      }
      if (isFormerOwnerCommand(command.name) || (command.name==="keep-code" && !keepAccess)) await command.delete();
    }
    log("info","owner_guild_menu_registered");
    void checkStartupNotice();
    rotatePresence();
    log("info", "ready", {scope: global ? "global" : "guild"});
  } catch { log("error", "registration_failed"); client.destroy(); process.exit(1); }
});
const help = "**/status minecraft** — Minecraft state and health.\n**/status bot** — NamBot uptime and resources.\nReplies are private. These status commands offer Reveal.";
const privateGuildHelp = "\n**/owner** — Open private homeserver controls.\n**/music** — Play local Jellyfin tracks in the configured server.\n**/music search** — Browse albums and track details privately.\n**/music dashboard** — Open private music controls.\n**/music voice-control usage** — See how spoken playback commands work.\n**/autoresponse** — Manage saved automatic replies in this channel.";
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
async function updateFromOwner(i:OperationInteraction) {
  await i.deferReply({flags:MessageFlags.Ephemeral});
  let announced=false;
  try {
    const channel=await updateChannel();
    await i.editReply({content:"Update requested. Status will appear in the server-log channel.",allowedMentions:noticeMentions});
    await runServerUpdate({
      confirmed:true,
      report:async message => {if(!announced) await i.followUp(privateReply(message));},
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
    await i.editReply({content:"The homeserver command couldn’t finish. Check server status before retrying.",allowedMentions:noticeMentions}).catch(()=>{});
  }
}
const ownerOperations: Operations={
  host:privateOperation(combinedStatus,()=>cooldowns.take("status")),
  mc:privateOperation(toggleMinecraft,()=>cooldowns.take("mc")),
  "funnel-list":privateOperation(listFunnel),
  ...(firefoxPath?{firefox:privateOperation(()=>togglePrivateFirefox(firefoxPath),()=>cooldowns.take("firefox"))}:{}),
  ...(updateChannelId?{update:updateFromOwner}:{}),
};
const mentions = {parse: [] as []};
const reveals = new RevealStore();
const cleanup = setInterval(()=>reveals.cleanup(),60000);
cleanup.unref();
client.on(Events.InteractionCreate, async i=>{
  if(i.isAutocomplete()){
    if(i.commandName!=="music"&&i.commandName!=="autoresponse")return;
    let choices:{name:string;value:string}[]=[];
    try{
      choices=commandChoices(i,owner,guild,{
        music:query=>music.autocomplete(query),
        autoresponse:(channel,query)=>autoresponses?.autocomplete(channel,query)??[],
      });
    }catch{log("warn","autocomplete_unavailable");}
    await i.respond(choices).catch(()=>log("warn","autocomplete_reply_failed"));
    return;
  }
  if(i.isChatInputCommand()&&i.commandName==="music"&&musicAction(i)==="search"){
    try{await musicAlbumSearch.show(i);}
    catch{
      log("warn","music_album_search_unavailable");
      if(i.deferred||i.replied)await i.editReply({content:"Unable to open the album browser.",allowedMentions:mentions}).catch(()=>{});
      else await i.reply(privateReply("Unable to open the album browser.")).catch(()=>{});
    }
    return;
  }
  if((i.isButton()||i.isStringSelectMenu())&&i.customId.startsWith("music-album:")){
    try{await musicAlbumSearch.handle(i);}
    catch{
      log("warn","music_album_search_action_failed");
      if(i.deferred||i.replied)await i.followUp(privateReply("Unable to load that selection.")).catch(()=>{});
      else await i.reply(privateReply("Unable to load that selection.")).catch(()=>{});
    }
    return;
  }
  if(i.isChatInputCommand()&&i.commandName==="music"&&i.options.getSubcommand(false)==="dashboard"){
    try{await musicDashboard.show(i);}
    catch{
      log("warn","music_dashboard_unavailable");
      if(!i.replied&&!i.deferred)await i.reply(privateReply("Unable to open the music dashboard.")).catch(()=>{});
    }
    return;
  }
  if((i.isButton()||i.isModalSubmit()||i.isStringSelectMenu()||i.isUserSelectMenu())&&i.customId.startsWith("music-dashboard:")){
    try{await musicDashboard.handle(i);}
    catch{
      log("warn","music_dashboard_action_failed");
      if(i.deferred||i.replied)await i.editReply({content:"Music control couldn’t finish.",allowedMentions:mentions}).catch(()=>{});
      else await i.reply(privateReply("Music control couldn’t finish.")).catch(()=>{});
    }
    return;
  }
  if (!i.isChatInputCommand() && !i.isButton()) return;
  if (i.isChatInputCommand() && i.commandName === "autoresponse") {
    if (!guildCommandAccess(i,owner,guild)) {
      await i.reply(privateReply("Not authorized.")).catch(()=>{});
      return;
    }
    try {
      if (autoresponses) await autoresponses.command(i);
      else await i.reply(privateReply("The response rule store is unavailable."));
    } catch {
      log("warn", "autoresponse_command_failed");
      if (!i.replied && !i.deferred) await i.reply(privateReply("Unable to update response rules.")).catch(()=>{});
    }
    return;
  }
  if (i.isButton() && isOwnerControl(i.customId)) {
    try { await replyOwnerControl(i,owner,guild,ownerOperations); }
    catch { log("warn","owner_control_reply_failed"); }
    return;
  }
  if (i.isChatInputCommand() && i.commandName === "owner") {
    try { await replyOwnerMenu(i,owner,guild,ownerOperations); }
    catch { log("warn","owner_menu_reply_failed"); }
    return;
  }
  if (i.isChatInputCommand() && i.commandName === "keep-code") {
    if (!guildCommandAccess(i,owner,guild)) {
      await i.reply(privateReply("Not authorized.")).catch(()=>{});
      return;
    }
    try { await replyKeepCode(i,keepAccess); }
    catch { log("warn","keep_code_reply_failed"); }
    return;
  }
  if (i.isChatInputCommand() && isFormerOwnerCommand(i.commandName)) {
    await i.reply(privateReply("This command moved to /owner.")).catch(()=>{});
    return;
  }
  if (i.isButton() && !i.customId.startsWith("reveal:")) return;
  if(i.isChatInputCommand() && !["status","help","music"].includes(i.commandName)) return;
  let musicGuard:ReturnType<MusicCommands["captureGuard"]>=undefined;
  if(i.isChatInputCommand()&&i.commandName==="music"){
    const action=musicAction(i);
    if(!action||!music.may(i,musicScope,action)){
      await i.reply(privateReply("Not authorized.")).catch(()=>{});
      return;
    }
    // Capture even an absent track/session before Discord's defer can yield.
    musicGuard=music.captureGuard(action);
  } else {
    const personal=i.authorizingIntegrationOwners[ApplicationIntegrationType.UserInstall];
    if(!authorized(i.user.id,i.guildId,personal,owner,guild)){
      log("warn","authorization_denied");
      await i.reply(privateReply("Not authorized.")).catch(()=>{});
      return;
    }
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
      const group = i.options.getSubcommandGroup(false);
      command = "music " + (group ? group + " " : "") + i.options.getSubcommand();
      log("info", "command_started", {command});
      const result = await music.run(i, musicScope, voiceControl, musicGuard);
      await deliverMusicReply(i, result);
      log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
      return;
    }
    const kind = (i.commandName==="status" ? i.options.getSubcommand() : i.commandName) as CommandKind;
    if (!["help","minecraft","bot"].includes(kind)) { await i.editReply("Use /owner for private homeserver details."); return; }
    command = i.commandName === "status" ? "status " + kind : i.commandName;
    log("info", "command_started", {command});
    const result = kind==="help" ? help+(i.guildId===guild ? privateGuildHelp : "\nOpen /owner in a DM with your User Install for your private controls.") : kind==="minecraft" ? await minecraftStatus() : botStatus();
    const title = {help:"NamBot guide",minecraft:"Minecraft status",bot:"NamBot status"}[kind];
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
client.on(Events.MessageCreate, message=>{
  if (autoresponses && client.user) {
    void autoresponses.message(message, client.user.id).catch(()=>log("warn", "autoresponse_send_failed"));
  }
});
client.on(Events.VoiceStateUpdate, (_oldState, state) => {
  music.voice.voiceStateChanged(state.guild.id,state.id,state.channelId,client.user?.id);
});
for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,()=>{log("info", "shutdown", {signal});music.voice.stop();client.destroy();process.exit(0);});
log("info", "startup");
try { await client.login(token); } catch { log("error", "login_failed"); client.destroy(); process.exit(1); }
