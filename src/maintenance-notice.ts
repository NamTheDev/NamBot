import { MaintenancePolicy, bit, permits } from "./policy/decisions";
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
const reasons = {
  "permission-denied": "The operation did not have the required permissions.",
  "service-unhealthy": "The service did not pass its health check.",
  "verification-failed": "The final state could not be verified.",
  "command-failed": "A maintenance command returned an error.",
  timeout: "The operation timed out.",
  unknown: "No specific error reason was supplied.",
} as const;
type Reason = keyof typeof reasons;
type Service = keyof typeof names;
type Outcome = keyof typeof outcomes;
const snowflake = /^\d{17,20}$/;
type Notice = { content: string; nonce: string; enforce_nonce: true; allowed_mentions: { parse: [] } };
type Channel = { id?: string; guild_id?: string; type?: number } | null;

function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "unavailable";
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return "under 1m";
  const d = Math.floor(minutes / 1440), h = Math.floor(minutes / 60) % 24, m = minutes % 60;
  return [d ? d+"d" : "", h ? h+"h" : "", m ? m+"m" : ""].filter(Boolean).join(" ");
}

export function makeMaintenanceNotice(args: string[], uptimeSeconds: number): Notice {
  const [service, outcome, operation, reason] = args;
  const allowed=permits(MaintenancePolicy.report_input(
    bit(!!service && Object.hasOwn(names,service)),
    bit(!!outcome && Object.hasOwn(outcomes,outcome)),
    bit(!!operation && /^[a-z0-9][a-z0-9-]{0,79}$/.test(operation)),
    bit(args.length===3 || (args.length===4 && outcome==="failed" && !!reason && Object.hasOwn(reasons,reason))),
  ));
  if (!allowed) {
    throw new Error("Use a listed service and outcome, and a unique lowercase operation ID.");
  }
  return {
    content: [
      "**Homeserver maintenance**",
      "Operation: " + names[service as Service] + " " + outcomes[outcome as Outcome],
      "Result: " + (outcome === "failed" ? "Failed" : "Verified complete"),
      "Server uptime: " + formatUptime(uptimeSeconds),
      ...(outcome === "failed" ? ["Error: " + reasons[(reason || "unknown") as Reason]] : []),
    ].join("\n"),
    nonce: createHash("sha256").update([service, outcome, operation].join(":")).digest("hex").slice(0, 24),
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
  if (!permits(MaintenancePolicy.destination(bit(channel?.id===channelId),bit(channel?.guild_id===guildId),bit(channel?.type===0)))) {
    throw Error("Maintenance destination is not the configured guild text channel.");
  }
  const sent = await post(channelId, notice);
  if (sent.channel_id !== channelId || !sent.id || !snowflake.test(sent.id)) throw Error("Notice delivery unverified.");
  return sent.id;
}
