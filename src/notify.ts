import { REST, Routes, ChannelType } from "discord.js";
import { loadConfig } from "./config";

export async function notify(message: string): Promise<void> {
  const token = Bun.env.DISCORD_TOKEN;
  if (!token) throw new Error("DISCORD_TOKEN missing");
  if (!message.trim() || message.length > 1900) throw new Error("Message must contain 1–1900 characters");
  const { CHANNEL_ID, GUILD_ID } = await loadConfig();
  const rest = new REST({ version: "10", timeout: 15000, retries: 1 }).setToken(token);
  const channel = await rest.get(Routes.channel(CHANNEL_ID)) as {guild_id?: string; type: number};
  if (channel.guild_id !== GUILD_ID || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) {
    throw new Error("Configured notification channel is not a text channel in the configured guild");
  }
  await rest.post(Routes.channelMessages(CHANNEL_ID), {body: {content: message, allowed_mentions: {parse: []}}});
}

if (import.meta.main) {
  try {
    await notify(await Bun.stdin.text());
    console.log("Discord notification delivered");
  } catch (e) {
    console.error("Discord delivery failed", typeof e === "object" && e && "status" in e ? e.status : "", typeof e === "object" && e && "code" in e ? e.code : "");
    process.exitCode = 1;
  }
}
