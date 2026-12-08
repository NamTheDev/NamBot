import { ChannelType, PermissionFlagsBits } from "discord.js";
import type { APIEmbed, AttachmentBuilder, InteractionEditReplyOptions, MessageCreateOptions } from "discord.js";
import type { MusicSurface } from "./music-command";
import { log } from "./logger";

export type MusicReply = {
  content: string;
  visible: boolean;
  embeds?: readonly APIEmbed[];
  files?: readonly AttachmentBuilder[];
};
type ReplyInteraction = Pick<MusicSurface, "appPermissions" | "channel" | "channelId" | "guildId" | "deleteReply" | "editReply">;
const mentions = { parse: [] as [] };
const clearArt = (embed: APIEmbed): APIEmbed => {
  const { image, thumbnail, ...other } = embed;
  return {
    ...other,
    ...(image && !image.url?.startsWith("attachment://") ? { image } : {}),
    ...(thumbnail && !thumbnail.url?.startsWith("attachment://") ? { thumbnail } : {}),
  };
};

function musicPayload(result: MusicReply, embed = true, attachment = true): MessageCreateOptions & InteractionEditReplyOptions {
  if (!embed || !result.embeds?.length) return { content: result.content, allowedMentions: mentions };
  const files = attachment && result.files?.length ? result.files : undefined;
  return {
    embeds: files ? result.embeds : result.embeds.map(clearArt),
    ...(files ? { files } : {}),
    allowedMentions: mentions,
  };
}

// Discord cannot turn a private deferred interaction into a public response.
// Publish directly in the validated channel and clear the private loading state.
export async function deliverMusicReply(i: ReplyInteraction, guild: string, result: MusicReply): Promise<void> {
  const channel = i.channel;
  if (!result.visible || i.guildId !== guild || channel?.type !== ChannelType.GuildText ||
    channel.guildId !== guild || channel.id !== i.channelId ||
    !i.appPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
    await i.editReply(musicPayload(result));
    return;
  }
  try {
    await channel.send(musicPayload(result, i.appPermissions.has(PermissionFlagsBits.EmbedLinks),
      i.appPermissions.has(PermissionFlagsBits.AttachFiles)));
  } catch {
    log("warn", "music_channel_reply_unverified");
    await i.editReply({ content: "Couldn’t verify the public music reply.", allowedMentions: mentions });
    return;
  }
  await i.deleteReply().catch(() => log("warn", "music_private_defer_cleanup_failed"));
}
