import type { APIEmbed, AttachmentBuilder, InteractionEditReplyOptions, InteractionReplyOptions, MessageCreateOptions } from "discord.js";
import type { MusicSurface } from "./music-command";

export type MusicReply = {
  content: string;
  visible: boolean;
  publicResult?: true;
  embeds?: readonly APIEmbed[];
  files?: readonly AttachmentBuilder[];
};
type ReplyInteraction = Pick<MusicSurface, "editReply" | "followUp" | "deleteReply">;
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

// Resolve the private acknowledgement before following up publicly. Discord does not
// allow changing the visibility of a deferred original interaction response.
export async function publishMusicReply(i: ReplyInteraction, payload: InteractionReplyOptions) {
  await i.editReply({content:"Preparing channel response…",allowedMentions:mentions});
  const message=await i.followUp({...payload,flags:[],allowedMentions:mentions});
  await i.deleteReply().catch(()=>{});
  return message;
}

// Authorized successful results are public; failures stay in the private original.
export async function deliverMusicReply(i: ReplyInteraction, result: MusicReply): Promise<void> {
  const payload=musicPayload(result);
  if(result.visible||result.publicResult) {
    const {content,embeds,files,allowedMentions}=payload;
    await publishMusicReply(i,{content,embeds,files,allowedMentions});
  } else await i.editReply(payload);
}
