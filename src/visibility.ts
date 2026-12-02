// Discord may report both installation owners; prefer privacy in ambiguous contexts.
export function isPrivate(guildId: string | null, guildInstall: string | undefined, userInstall: string | undefined): boolean {
  return !guildId || guildInstall !== guildId || userInstall !== undefined;
}
