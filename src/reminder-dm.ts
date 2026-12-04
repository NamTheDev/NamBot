import { ChannelType, MessageFlags, REST, Routes } from "discord.js";
import { DeliveryError } from "./reminders";

type Rest = Pick<REST, "post">;
function statusOf(err: unknown) {
  return err !== null && typeof err === "object" && "status" in err && typeof err.status === "number" ? err.status : null;
}
export function ownerDm(owner: string, token: string, client?: Rest) {
  if (!/^\d{17,20}$/.test(owner) || !token) throw new Error("Discord reminder configuration is invalid.");
  const api = client ?? new REST({ version: "10", timeout: 8_000, retries: 0, rejectOnRateLimit: () => true }).setToken(token);
  return async (message: string, nonce: string) => {
    let channel: unknown;
    try { channel = await api.post(Routes.userChannels(), { body: { recipient_id: owner } }); }
    catch { throw new DeliveryError("failed", "cannot_open_owner_dm"); }
    const dm = channel as { id?: string; type?: number; recipients?: { id?: string }[] } | null;
    if (!dm || dm.type !== ChannelType.DM || !dm.id || !/^\d{17,20}$/.test(dm.id)
        || !Array.isArray(dm.recipients) || dm.recipients.length !== 1 || dm.recipients[0]?.id !== owner) {
      throw new DeliveryError("failed", "unexpected_dm_recipient");
    }
    try {
      const sent = await api.post(Routes.channelMessages(dm.id), {
        body: { content: "Reminder: " + message, allowed_mentions: { parse: [] }, nonce, enforce_nonce: true, flags: MessageFlags.SuppressEmbeds },
      }) as { id?: string; channel_id?: string } | null;
      if (!sent?.id || sent.channel_id !== dm.id) throw new DeliveryError("uncertain", "unexpected_message_receipt");
    } catch (err) {
      if (err instanceof DeliveryError) throw err;
      const status = statusOf(err);
      throw new DeliveryError(status !== null && status >= 400 && status < 500 ? "failed" : "uncertain", "discord_message_not_confirmed");
    }
  };
}
