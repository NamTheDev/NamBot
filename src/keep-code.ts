import { MessageFlags, SlashCommandBuilder, type InteractionReplyOptions } from "discord.js";

export interface KeepCodeAccess {
  guildId: string;
  ownerId: string;
  friendId: string;
  file: string;
}

export const keepCodeCommand = new SlashCommandBuilder()
  .setName("keep-code")
  .setDescription("Privately retrieve the code to create a Keep workspace");

const validCode = /^kc_[A-Za-z0-9_-]{43}$/;

export async function keepCodeText(
  context: {guildId: string | null; userId: string},
  access: KeepCodeAccess | null,
  read = (path: string) => Bun.file(path).text(),
): Promise<string> {
  if (!access || context.guildId !== access.guildId ||
      (context.userId !== access.ownerId && context.userId !== access.friendId)) {
    return "Not authorized.";
  }
  try {
    const code = (await read(access.file)).trim();
    if (!validCode.test(code)) return "Keep’s creation code is unavailable.";
    return "Keep workspace creation code (not a pairing or recovery code):\n\n`" + code +
      "`\n\nEnter it in **Settings → Cloud Sync** at <https://namthedev.github.io/keep/>.";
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
