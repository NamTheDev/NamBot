import { CommandPolicy, actor, bit, permits } from "./policy/decisions";
export function authorized(user: string, guild: string | null, personal: string | undefined, owner: string, allowedGuild: string) {
  return permits(CommandPolicy.ordinary(actor(user === owner), bit(guild === allowedGuild), bit(personal === owner)));
}
