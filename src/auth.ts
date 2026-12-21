import { CommandPolicy, actor, bit, permits } from "./policy/decisions";
export function authorized(user: string, guild: string | null, personal: string | undefined, owner: string, allowedGuild: string) {
  return permits(CommandPolicy.ordinary(actor(user === owner), bit(guild === allowedGuild), bit(personal === owner)));
}

export function guildMembers(owner:string, configured?:string):readonly string[] {
  const members=configured===undefined?[owner]:configured.split(",").map(id=>id.trim());
  if(!members.includes(owner)||members.some(id=>!/^\d{17,20}$/.test(id))||new Set(members).size!==members.length)
    throw Error("Invalid guild member allowlist");
  return members;
}
export function guildCommandAllowed(actor:string,members:readonly string[],guild:string|null,target:string,installation:string|undefined) {
  return members.includes(actor) && guild===target && installation===target;
}

// Help is a public guide, never an owner/admin command. Require a real guild install and global command context.
export function publicHelpAllowed(guild:string|null,installation:string|undefined,commandGuildId:string|null,guildContext:boolean,bot:boolean) {
  return !!guild && guild===installation && commandGuildId===null && guildContext && !bot;
}
