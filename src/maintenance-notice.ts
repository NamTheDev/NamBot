import { createHash } from "node:crypto";

const names = {
  meditord: "MeditorD", joplin: "Joplin", keep: "Keep", nambot: "NamBot",
  jellyfin: "Jellyfin", filebrowser: "File Browser", vaultwarden: "Vaultwarden",
  firefox: "Firefox", minecraft: "Minecraft", syncthing: "Syncthing",
} as const;
const outcomes = {
  removed: "was removed from the homeserver.",
  stopped: "was stopped on the homeserver.",
  started: "was started on the homeserver.",
  updated: "was updated on the homeserver.",
  failed: "maintenance did not complete. Check the operation before retrying.",
} as const;
type Service = keyof typeof names;
type Outcome = keyof typeof outcomes;
const snowflake = /^\d{17,20}$/;
type Notice = { content: string; nonce: string; enforce_nonce: true; allowed_mentions: { parse: [] } };
type Channel = { id?: string; guild_id?: string; type?: number } | null;

export function makeMaintenanceNotice(args: string[]): Notice {
  const [service, outcome, operation] = args;
  if (args.length !== 3 || !service || !outcome || !operation ||
      !Object.hasOwn(names, service) || !Object.hasOwn(outcomes, outcome) ||
      !/^[a-z0-9][a-z0-9-]{0,79}$/.test(operation)) {
    throw new Error("Use a listed service and outcome, and a unique lowercase operation ID.");
  }
  return {
    content: "Homeserver maintenance: " + names[service as Service] + " " + outcomes[outcome as Outcome],
    nonce: createHash("sha256").update(args.join(":")).digest("hex").slice(0, 24),
    enforce_nonce: true,
    allowed_mentions: {parse: []},
  };
}

export async function deliverMaintenanceNotice(
  notice: Notice,
  guildId: string,
  channelId: string,
  fetchChannel: (id: string) => Promise<Channel>,
  post: (id: string, payload: Notice) => Promise<{ id?: string; channel_id?: string }>,
): Promise<string> {
  if (!snowflake.test(guildId) || !snowflake.test(channelId)) throw Error("Invalid maintenance destination.");
  const channel = await fetchChannel(channelId);
  if (channel?.id !== channelId || channel.guild_id !== guildId || channel.type !== 0) {
    throw Error("Maintenance destination is not the configured guild text channel.");
  }
  const sent = await post(channelId, notice);
  if (sent.channel_id !== channelId || !sent.id || !snowflake.test(sent.id)) throw Error("Notice delivery unverified.");
  return sent.id;
}
