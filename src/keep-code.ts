import { CommandPolicy, actor, bit, permits } from "./policy/decisions";
import { createHmac, randomBytes } from "node:crypto";
import { MessageFlags, SlashCommandBuilder, type InteractionReplyOptions } from "discord.js";

export interface KeepCodeAccess {
  guildId: string;
  ownerId: string;
  file: string;
}

export const keepCodeCommand = new SlashCommandBuilder()
  .setName("keep-code")
  .setDescription("Privately generate a one-time Keep workspace creation code");

const domain = "keep.workspace-creation.v1\0";

export function issueKeepCode(key: string, now = Math.floor(Date.now() / 1000)): string {
  if (!/^[a-fA-F0-9]{64}$/.test(key)) throw new Error("Invalid signing key.");
  const token = randomBytes(32);
  token.writeUInt32BE(now);
  createHmac("sha256", Buffer.from(key, "hex")).update(domain).update(token.subarray(0,16))
    .digest().copy(token,16,0,16);
  return "kc_" + token.toString("base64url");
}

export async function keepCodeText(
  context: {guildId: string | null; userId: string},
  access: KeepCodeAccess | null,
  read = (path: string) => Bun.file(path).text(),
): Promise<string> {
  if (!access || !permits(CommandPolicy.ordinary(actor(context.userId===access.ownerId),
      bit(context.guildId===access.guildId),bit(false)))) {
    return "Not authorized.";
  }
  try {
    const code = issueKeepCode((await read(access.file)).trim());
    return [
      "One-time Keep workspace creation code (expires in 10 minutes):",
      "",
      "```",
      code,
      "```",
      "",
      "Enter it in **Settings → Cloud Sync → Create a workspace** at <https://namthedev.github.io/keep/>.",
    ].join("\n");
  } catch {
    return "Keep’s creation code is unavailable.";
  }
}

export async function replyKeepCode(
  interaction: {guildId: string | null; user: {id: string}; reply: (options: InteractionReplyOptions) => Promise<unknown>},
  access: KeepCodeAccess | null,
  read?: (path: string) => Promise<string>,
): Promise<void> {
  const content = await keepCodeText({guildId:interaction.guildId,userId:interaction.user.id},access,read);
  await interaction.reply({content,flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
}
