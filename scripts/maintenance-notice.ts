import { uptime } from "node:os";
import { REST, Routes } from "discord.js";
import type { RESTGetAPIChannelResult, RESTPostAPIChannelMessageResult } from "discord.js";
import { loadConfig } from "../src/config";
import { deliverMaintenanceNotice, makeMaintenanceNotice } from "../src/maintenance-notice";

try {
  const args = Bun.argv.slice(2);
  const preview = args[0] === "--preview";
  const notice = makeMaintenanceNotice(preview ? args.slice(1) : args, uptime());
  if (preview) {
    console.log(notice.content);
    process.exit(0);
  }
  const { GUILD_ID } = await loadConfig();
  const token = Bun.env.DISCORD_TOKEN;
  const channel = Bun.env.SERVER_UPDATE_CHANNEL_ID;
  if (!token || !channel) throw Error("Maintenance notice is not configured.");
  const rest = new REST({ retries: 0, timeout: 10_000 }).setToken(token);
  const id = await deliverMaintenanceNotice(notice, GUILD_ID, channel,
    async id => {
      const result = await rest.get(Routes.channel(id)) as RESTGetAPIChannelResult;
      return {id: result.id, type: result.type, guild_id: "guild_id" in result ? result.guild_id : undefined};
    },
    async (id, body) => await rest.post(Routes.channelMessages(id), {body}) as RESTPostAPIChannelMessageResult);
  console.log("Posted maintenance notice:", id);
} catch {
  // Never log the REST request, authorization headers, or environment values.
  console.error("Maintenance notice wasn’t confirmed. Check the inputs, configured channel permissions, and Discord before retrying.");
  process.exitCode = 1;
}
