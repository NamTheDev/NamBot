export interface BotConfig {
  OWNER_ID: string;
  GUILD_ID: string;
  KEEP_CODE_FRIEND_ID?: string;
  KEEP_CODE_SIGNING_KEY_FILE?: string;
}

export function parseConfig(value: unknown): BotConfig {
  if (!value || typeof value !== "object") throw new Error("Invalid config.json");
  const data = value as Record<string, unknown>;
  for (const key of ["OWNER_ID", "GUILD_ID"] as const) {
    if (typeof data[key] !== "string" || !/^\d{17,20}$/.test(data[key])) {
      throw new Error("Invalid config.json: " + key);
    }
  }
  const config: BotConfig = { OWNER_ID: data.OWNER_ID as string, GUILD_ID: data.GUILD_ID as string };
  const friend = data.KEEP_CODE_FRIEND_ID, file = data.KEEP_CODE_SIGNING_KEY_FILE;
  if (friend === undefined && file === undefined) return config;
  if (typeof friend !== "string" || !/^\d{17,20}$/.test(friend) || friend === config.OWNER_ID ||
      typeof file !== "string" || !file.startsWith("/") || file.includes("\0")) {
    throw new Error("Invalid config.json: Keep code configuration");
  }
  return { ...config, KEEP_CODE_FRIEND_ID: friend, KEEP_CODE_SIGNING_KEY_FILE: file };
}

export async function loadConfig(): Promise<BotConfig> {
  return parseConfig(await Bun.file(new URL("../config.json", import.meta.url)).json());
}
