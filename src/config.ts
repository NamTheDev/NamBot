export interface BotConfig {
  CHANNEL_ID: string;
  OWNER_ID: string;
  GUILD_ID: string;
}

export function parseConfig(value: unknown): BotConfig {
  if (!value || typeof value !== "object") throw new Error("Invalid config.json");
  const data = value as Record<string, unknown>;
  for (const key of ["CHANNEL_ID", "OWNER_ID", "GUILD_ID"] as const) {
    if (typeof data[key] !== "string" || !/^\d{17,20}$/.test(data[key])) {
      throw new Error("Invalid config.json: " + key);
    }
  }
  return { CHANNEL_ID: data.CHANNEL_ID as string, OWNER_ID: data.OWNER_ID as string, GUILD_ID: data.GUILD_ID as string };
}

export async function loadConfig(): Promise<BotConfig> {
  return parseConfig(await Bun.file(new URL("../config.json", import.meta.url)).json());
}
