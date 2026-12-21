import { guildMembers, publicHelpAllowed } from "./auth";
import { Autoresponse, Rules, PREFIX } from "./autoresponse";
import { Afk, AfkStore, afkCommand, afkReply, AFK_BUTTON_PREFIX } from "./afk";
import { isFormerOwnerCommand, isOwnerControl, privateReply } from "./owner-commands";
import { bootCompletionNotice, consumeStartupNotice, formatSystemOperation } from "./update-server";
import { loadConfig } from "./config";
import { musicCommand } from "./music-command";
import { MusicRuntime } from "./music-runtime";
import { LastFm, LASTFM_PREFIX } from "./lastfm";
import { Cooldowns } from "./cooldown";
import { codePresence, nextActivity } from "./presence";
import { log } from "./logger";
import { ChannelType, PermissionFlagsBits, ApplicationCommandType, ApplicationIntegrationType, Client, EmbedBuilder, Events, GatewayIntentBits, InteractionContextType, MessageFlags, Options, SlashCommandBuilder } from "discord.js";
const token = Bun.env.DISCORD_TOKEN;
const { OWNER_ID: owner, GUILD_ID: guild } = await loadConfig();
if (!token) { log("error", "configuration_invalid"); throw new Error("Configure DISCORD_TOKEN."); }
const members=guildMembers(owner,Bun.env.GUILD_MEMBER_IDS);
const updateChannelId = Bun.env.SERVER_UPDATE_CHANNEL_ID;
const retiredCommands = new Set(["owner","status","voice-suggestions"]);

let activity: string = nextActivity();
// Check the application's privileged intent flags before requesting message content.
const messageContentEnabled = await (async()=>{
  try {
    const result=await fetch("https://discord.com/api/v10/applications/@me",{headers:{Authorization:"Bot "+token}, signal:AbortSignal.timeout(8000)});
    if(!result.ok)return false;
    const app=await result.json() as {flags?:number};
    return !!((app.flags??0)&((1<<18)|(1<<19)));
  } catch {return false;}
})();
const rules=new Rules();
const autoresponse=new Autoresponse(rules,members,messageContentEnabled);
let afkStore:AfkStore|undefined, afk:Afk|undefined;
try{afkStore=new AfkStore();afk=new Afk(afkStore);}catch{log("warn","afk_unavailable");}
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates,GatewayIntentBits.GuildMessages,...(messageContentEnabled?[GatewayIntentBits.MessageContent]:[])],
  makeCache: Options.cacheWithLimits({...Options.DefaultMakeCacheSettings, MessageManager:0}),
  presence:codePresence(activity) });
let lastfm:LastFm|undefined;
try{lastfm=new LastFm();}catch{log("warn","lastfm_unavailable");}
const music=new MusicRuntime(client,owner,lastfm);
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
    // Music, help, autoresponse and AFK are global guild-install commands.
    for (const [, command] of await app.commands.fetch()) {
      if(!["music","autoresponse","help","afk"].includes(command.name)||command.type!==ApplicationCommandType.ChatInput)await command.delete();
    }
    await app.commands.create(new SlashCommandBuilder().setName("music")
      .setDescription("Open your private music dashboard")
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild).toJSON());
    await app.commands.create(new SlashCommandBuilder().setName("autoresponse").setDescription("Manage this server’s autoresponses")
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild).toJSON());
    await app.commands.create(new SlashCommandBuilder().setName("help").setDescription("Learn how to use NamBot")
      .setIntegrationTypes(ApplicationIntegrationType.GuildInstall).setContexts(InteractionContextType.Guild).toJSON());
    await app.commands.create(afkCommand.toJSON());
    const target = await c.guilds.fetch(guild);
    for (const [, command] of await target.commands.fetch()) if (command.name === "ephemeral") await command.delete();
    try { await target.commands.create(musicCommand.toJSON()); log("info", "music_registered"); }
    catch { log("warn", "music_registration_failed"); }
    for (const [, command] of await target.commands.fetch()) {
      if (command.type!==ApplicationCommandType.ChatInput || command.name!=="music") {
        await command.delete();
        log("info","retired_guild_command_removed",{command:command.name});
      }
    }
    void checkStartupNotice();
    rotatePresence();
    log("info", "ready", {scope:"guild music, autoresponse, help and afk; message content "+(messageContentEnabled?"enabled":"disabled")});
  } catch { log("error", "registration_failed"); client.destroy(); process.exit(1); }
});
const help = "**/help** — Show this guide privately.";
const guildHelp = "\n**/music** — Open the private dashboard for YouTube Music playback, search, queue, resume, skip, stop and host transfer.\n**/autoresponse** — Configure this server’s automatic text responses (whitelisted users only).\n**/afk** — Open a private AFK dashboard and review recent mentions.";
const cooldowns = new Cooldowns();
const mentions = {parse: [] as []};
client.on(Events.MessageCreate,m=>{void autoresponse.onMessage(m).catch(()=>log("warn","autoresponse_failed"));void afk?.onMessage(m).catch(()=>log("warn","afk_notice_failed"));});
client.on(Events.InteractionCreate, async i=>{
  if(i.isChatInputCommand()&&i.commandName==="afk"){
    if(afk)await afk.handle(i).catch(()=>log("warn","afk_action_failed"));
    else await i.reply(afkReply("AFK is temporarily unavailable.")).catch(()=>{});
    return;
  }
  if(i.isButton()&&i.customId.startsWith(AFK_BUTTON_PREFIX)){
    if(afk)await afk.handleButton(i).catch(()=>log("warn","afk_button_failed"));
    else await i.reply(afkReply("AFK is temporarily unavailable.")).catch(()=>{});
    return;
  }
  if(i.isButton()&&i.customId.startsWith(LASTFM_PREFIX)){await lastfm?.handle(i).catch(()=>log("warn","lastfm_action_failed"));return;}
  if((i.isChatInputCommand()&&i.commandName==="autoresponse")||((i.isButton()||i.isModalSubmit()||i.isStringSelectMenu())&&i.customId.startsWith(PREFIX))){
    await autoresponse.handle(i).catch(()=>log("warn","autoresponse_action_failed"));
    return;
  }
  if(i.isAutocomplete()){ if(i.commandName==="music")await i.respond([]).catch(()=>{}); return; }
  if((i.isButton()||i.isStringSelectMenu())&&i.customId.startsWith("music-album:")){
    await i.reply(privateReply("Local album browsing has been retired. Open /music for YouTube Music.")).catch(()=>{});
    return;
  }
  if(i.isChatInputCommand()&&i.commandName==="music"){
    try{if(i.guildId)await music.forGuild(i.guildId).dashboard.show(i);else await i.reply(privateReply("Not authorized."));}
    catch{
      log("warn","music_dashboard_unavailable");
      if(!i.replied&&!i.deferred)await i.reply(privateReply("Unable to open the music dashboard.")).catch(()=>{});
    }
    return;
  }
  if((i.isButton()||i.isModalSubmit()||i.isStringSelectMenu()||i.isUserSelectMenu())&&i.customId.startsWith("music-dashboard:")){
    try{if(i.guildId)await music.forGuild(i.guildId).dashboard.handle(i);else await i.reply(privateReply("Not authorized."));}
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
  if (!i.isChatInputCommand() || i.commandName!=="help") return;
  if(!publicHelpAllowed(i.guildId,i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall],i.commandGuildId,i.context===InteractionContextType.Guild,i.user.bot)){
    log("warn","authorization_denied");
    await i.reply(privateReply("Not authorized.")).catch(()=>{});
    return;
  }
  const wait = cooldowns.take(i.commandName);
  if (wait > 0) { await i.reply({content:"Please wait "+Math.ceil(wait/1000)+" seconds before trying again.",flags:MessageFlags.Ephemeral}).catch(()=>{}); return; }
  const started = performance.now();
  const command = i.commandName;
  try {
    const result = help+guildHelp;
    await i.reply({embeds:[new EmbedBuilder().setTitle("NamBot guide").setDescription(result).setColor(0xb4befe)],flags:MessageFlags.Ephemeral,allowedMentions:mentions});
    log("info", "command_completed", {command, duration_ms: Math.round(performance.now()-started)});
  } catch {
    log("error", "command_failed", {command, duration_ms: Math.round(performance.now()-started)});
    if(!i.replied&&!i.deferred) await i.reply(privateReply("Command failed. Check the server locally.")).catch(()=>{});
  }
});
client.on(Events.VoiceStateUpdate, (_oldState, state) => {
  music.voiceStateChanged(state.guild.id,state.id,state.channelId,client.user?.id,state.deaf);
});
client.on(Events.GuildDelete,g=>music.removeGuild(g.id));
for (const signal of ["SIGINT","SIGTERM"] as const) process.on(signal,()=>{log("info", "shutdown", {signal});music.shutdown();lastfm?.shutdown();rules.close();afkStore?.close();client.destroy();process.exit(0);});
log("info", "startup");
try { await client.login(token); } catch { log("error", "login_failed"); client.destroy(); process.exit(1); }