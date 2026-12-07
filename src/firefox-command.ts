import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { MessageFlags, SlashCommandBuilder, type InteractionReplyOptions } from "discord.js";

export const firefoxCommand = new SlashCommandBuilder()
  .setName("firefox")
  .setDescription("Start or stop the private homeserver Firefox viewer");

type Run = (path: string) => Promise<string>;
const exec = promisify(execFile);
const runFirefox: Run = async path => {
  const {stdout} = await exec(path, [], {timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 16_384, encoding:"utf8"});
  return stdout;
};

interface Interaction {
  guildId: string | null;
  user: {id: string};
  reply: (options: InteractionReplyOptions) => Promise<unknown>;
  deferReply: (options: {flags: MessageFlags.Ephemeral}) => Promise<unknown>;
  editReply: (options: {content: string; allowedMentions: {parse: []}}) => Promise<unknown>;
}

export function firefoxTogglePath(value: string | undefined): string | null {
  return value && isAbsolute(value) && !value.includes("\0") ? value : null;
}

export async function replyFirefox(
  interaction: Interaction,
  config: {guildId: string; ownerId: string; path: string | null},
  run: Run = runFirefox,
): Promise<void> {
  const allowedMentions = {parse: [] as []};
  if (interaction.guildId !== config.guildId || interaction.user.id !== config.ownerId) {
    await interaction.reply({content: "Not authorized.", flags: MessageFlags.Ephemeral, allowedMentions});
    return;
  }
  if (!config.path) {
    await interaction.reply({content: "Firefox toggle is not configured.", flags: MessageFlags.Ephemeral, allowedMentions});
    return;
  }

  await interaction.deferReply({flags: MessageFlags.Ephemeral});
  let content: string;
  try {
    content = (await run(config.path)).trim().slice(0, 1900) || "Firefox toggle finished. Check its state on the homeserver.";
  } catch {
    // Never send subprocess errors or output containing local details to Discord.
    content = "Firefox could not be toggled. Check its state on the homeserver before retrying.";
  }
  await interaction.editReply({content, allowedMentions});
}
