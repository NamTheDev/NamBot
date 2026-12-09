import type {Access, Bit} from "../shared/types";

export type Actor = Readonly<{$: "Owner" | "OtherUser"}>;
export type Scope = Readonly<{$: "HomeGuild" | "Private" | "Elsewhere"}>;
export type Command = Readonly<{$: "MinecraftCommand" | "StatusCommand" | "OtherCommand"}>;
export type Control = Readonly<{$: "Busy" | "Throttle" | "Proceed"}>;

declare const Policy: Readonly<{
  ordinary(actor: Actor, home: Bit, personal: Bit): Access;
  owner_control(actor: Actor, scope: Scope, guild_install: Bit, user_install: Bit): Access;
  guild_command(actual: Bit, registered: Bit, strict_owner: Bit): Access;
  reveal_access(expired: Bit, same_channel: Bit, same_user: Bit): Access;
  owner_operation(busy: Bit, has_wait: Bit): Control;
  cooldown_ms(command: Command): number;
}>;
export default Policy;
