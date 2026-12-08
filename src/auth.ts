import { Policy, actor, bit, permits } from "./policy/decisions";
export function authorized(user: string, guild: string | null, personal: string | undefined, owner: string, allowedGuild: string) {
  return permits(Policy.ordinary(actor(user === owner), bit(guild === allowedGuild), bit(personal === owner)));
}
