import { archiveCommands, archiveInteraction } from "./archive-command";
import { isFormerOwnerCommand, isOwnerControl, privateReply, staleGlobalCommands } from "./owner-commands";
import { bootCompletionNotice, consumeStartupNotice, formatSystemOperation } from "./update-server";
import { loadConfig } from "./config";
import { fileURLToPath } from "node:url";
import { MusicQueueStore } from "./music-queue-store";
import { MusicCommands, isGuardedMusicAction, musicAction, musicCommand } from "./music-command";
import { postNowPlaying, resolveVoiceChat } from "./music-voice-chat";
import { commandChoices } from "./command-autocomplete";
import { MusicDashboard } from "./music-dashboard";
import { MusicAlbumSearch } from "./music-album-search";
import { deliverMusicReply, musicPayload } from "./music-reply";
import { Cooldowns } from "./cooldown";
import { authorized } from "./auth";
import { codePresence, nextActivity } from "./presence";
import { log } from "./logger";
import { ChannelType, PermissionFlagsBits, ApplicationCommandType, ApplicationIntegrationType, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, Options, SlashCommandBuilder } from "discord.js";
const token = Bun.env.DISCORD_TOKEN;
const { OWNER_ID: owner, GUILD_ID: guild } = await loadConfig();
if (!token) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN."); }
const musicScope={owner,guild};
const musicRoot = Bun.env.JELLYFIN_MUSIC_DIR;
const musicStore = musicRoot ? new MusicQueueStore(
  fileURLToPath(new URL("../state/music-queue.sqlite", import.meta.url)),
  JSON.stringify([owner,guild,musicRoot]),
) : undefined;
const music = new MusicCommands(musicRoot, musicStore);
const updateChannelId = Bun.env.SERVER_UPDATE_CHANNEL_ID;
const retiredCommands = new Set(["owner","status","autoresponse","voice-suggestions"]);
const commands = [new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot")];
let activity: string = nextActivity();
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  makeCache: Options.cacheWithLimits({...Options.DefaultMakeCacheSettings, MessageManager:0}),
  presence:codePresence(activity) });
const activeVoiceChat=resolveVoiceChat(client,guild,musicPayload);
music.voice.onTrackPlaying=async (track,chat)=>{
  await postNowPlaying(chat,activeVoiceChat,()=>music.playingNotice(track));
};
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
  add:(i,id,expected,valid)=>music.addAlbumTrack(i,musicScope,id,expected,valid),
});
const musicDashboard=new MusicDashboard(guild,{
  mayOpen:i=>music.may(i,musicScope,"dashboard"),
  may:(i,action)=>music.may(i,musicScope,action),
  guard:(_i,action)=>music.guard(action),
  find:(i,query)=>music.find(i,musicScope,query),
  run:(i,request,expected)=>{
    const guarded=isGuardedMusicAction(request.action);
    return music.execute(i,musicScope,request,guarded?{expected}:undefined);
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
      for (const [, command] of await app.commands.fetch()) if (staleGlobalCommands.has(command.name) || retiredCommands.has(command.name)) await command.delete();
    } catch { log("warn","stale_global_cleanup_failed"); }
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
    for (const [, command] of await target.commands.fetch()) {
      if (command.type!==ApplicationCommandType.ChatInput) continue;
      if (isFormerOwnerCommand(command.name) || retiredCommands.has(command.name)) {
        await command.delete();
        log("info","retired_guild_command_removed",{command:command.name});
      }
    }
    for (const cmd of archiveCommands) await target.commands.create(cmd.toJSON());
    void checkStartupNotice();
    rotatePresence();
    log("info", "ready", {scope: global ? "global" : "guild"});
  } catch { log("error", "registration_failed"); client.destroy(); process.exit(1); }
});
const help = "**/help** — Show this guide. Replies are private.";
const privateGuildHelp = "\n**/music** — Play local Jellyfin tracks in the configured server.\n**/music search** — Browse albums and track details privately.\n**/music dashboard** — Open private music controls.";
const cooldowns = new Cooldowns();
const mentions = {parse: [] as []};
client.on(Events.InteractionCreate, async i=>{
  try { if(await archiveInteraction(i,owner,guild))return; }
  catch {
    log("warn","archive_request_failed");
    if(i.isRepliable()&&i.deferred)await i.editReply("Archive operation could not be verified. Check the original channel before retrying.").catch(()=>{});
    return;
  }
  if(i.isAutocomplete()){
    if(i.commandName!=="music")return;
    let choices:{name:string;value:string}[]=[];
    try{
      choices=commandChoices(i,owner,guild,{
        music:query=>music.autocomplete(query),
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
  if ((i.isButton() && (isOwnerControl(i.customId) || i.customId.startsWith("reveal:"))) ||
      (i.isChatInputCommand() && (retiredCommands.has(i.commandName) || isFormerOwnerCommand(i.commandName)))) {
    await i.reply(privateReply("This command or control has been retired.")).catch(()=>{});
    return;
  }
  if (!i.isChatInputCommand() || !["help","music"].includes(i.commandName)) return;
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
  const wait = cooldowns.take(i.commandName);
  if (wait > 0) { await i.reply({content:"Please wait "+Math.ceil(wait/1000)+" seconds before trying again.",flags:MessageFlags.Ephemeral}).catch(()=>{}); return; }
  const started = performance.now();
  let command = i.commandName;
  try {
    await i.deferReply({flags:MessageFlags.Ephemeral});
    if (i.commandName === "music") {
      const group = i.options.getSubcommandGroup(false);
      command = "music " + (group ? group + " " : "") + i.options.getSubcommand();
      log("info", "command_started", {command});
      const result = await music.run(i, musicScope, musicGuard);
      await deliverMusicReply(i, result);
      log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
      return;
    }
    const result = help+(i.guildId===guild ? privateGuildHelp : "")+
      (i.guildId===guild && i.user.id===owner ? "\n**/backup** — Save your post by link, or use Apps → Back up post. Use forget:true to erase it.\n**/restore** — Preview a missing post by its original link, then confirm." : "");
    await i.editReply({embeds:[new EmbedBuilder().setTitle("NamBot guide").setDescription(result).setColor(0xb4befe)],allowedMentions:mentions});
    log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
  } catch {
    log("error", "command_failed", {command, duration_ms: Math.round(performance.now()-started)});
    if(i.deferred) await i.editReply("Command failed. Check the server locally.").catch(()=>{});
  }
});
client.on(Events.VoiceStateUpdate, (_oldState, state) => {
  music.voice.voiceStateChanged(state.guild.id,state.id,state.channelId,client.user?.id);
});
for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,()=>{log("info", "shutdown", {signal});music.voice.shutdown();client.destroy();process.exit(0);});
log("info", "startup");
try { await client.login(token); } catch { log("error", "login_failed"); client.destroy(); process.exit(1); }
