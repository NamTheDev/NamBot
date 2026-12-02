export function authorized(user: string, guild: string | null, personal: string | undefined, owner: string, allowedGuild: string) {
  return user === owner && (guild === allowedGuild || personal === owner);
}
