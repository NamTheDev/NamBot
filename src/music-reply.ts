import type { APIEmbed, AttachmentBuilder, InteractionEditReplyOptions, MessageCreateOptions } from "discord.js";
import type { MusicSurface } from "./music-command";

export type MusicReply = {
  content: string;
  visible: boolean;
  embeds?: readonly APIEmbed[];
  files?: readonly AttachmentBuilder[];
};
type ReplyInteraction = Pick<MusicSurface, "editReply">;
const mentions = { parse: [] as [] };
const clearArt = (embed: APIEmbed): APIEmbed => {
  const { image, thumbnail, ...other } = embed;
  return {
    ...other,
    ...(image && !image.url?.startsWith("attachment://") ? { image } : {}),
    ...(thumbnail && !thumbnail.url?.startsWith("attachment://") ? { thumbnail } : {}),
  };
};

export function musicPayload(result: MusicReply, embed = true, attachment = true): MessageCreateOptions & InteractionEditReplyOptions {
  if (!embed || !result.embeds?.length) return { content: result.content, allowedMentions: mentions };
  const files = attachment && result.files?.length ? result.files : undefined;
  return {
    embeds: files ? result.embeds : result.embeds.map(clearArt),
    ...(files ? { files } : {}),
    allowedMentions: mentions,
  };
}

// Slash and dashboard actions defer privately and edit that same response.
// Voice-channel announcements are a separate playback-driven route.
export async function deliverMusicReply(i: ReplyInteraction, result: MusicReply): Promise<void> {
  await i.editReply(musicPayload(result));
}
