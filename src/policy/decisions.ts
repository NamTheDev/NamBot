export type Bit = Readonly<{$: "No" | "Yes"}>;
export type Access = Readonly<{$: "Deny" | "Permit"}>;
type Actor = Readonly<{$: "Owner" | "OtherUser"}>;
export type Scope = Readonly<{$: "HomeGuild" | "Private" | "Elsewhere"}>;
type Command = Readonly<{$: "MinecraftCommand" | "StatusCommand" | "OtherCommand"}>;
type Container = Readonly<{$: "Running" | "Stopped" | "OtherContainerState"}>;

export const bit = (flag: boolean): Bit => ({$: flag ? "Yes" : "No"});
export const actor = (isOwner: boolean): Actor => ({$: isOwner ? "Owner" : "OtherUser"});
export const permits = (value: Access) => value?.$ === "Permit";
const yes = (value: Bit) => value.$ === "Yes";
const access = (allowed: boolean): Access => ({$: allowed ? "Permit" : "Deny"});
const result = <T extends string>(value: T): Readonly<{$: T}> => ({$: value});

export const CommandPolicy = {
  ordinary: (actor: Actor, home: Bit, personal: Bit) =>
    access(actor.$ === "Owner" && (yes(home) || yes(personal))),
  owner_control: (actor: Actor, scope: Scope, guild: Bit, user: Bit) =>
    access(actor.$ === "Owner" && (scope.$ === "HomeGuild" ? yes(guild) : scope.$ === "Private" && yes(user))),
  guild_command: (actual: Bit, registered: Bit, strictOwner: Bit) =>
    access(yes(actual) && yes(registered) && yes(strictOwner)),
  reveal_access: (expired: Bit, sameChannel: Bit, sameUser: Bit) =>
    access(!yes(expired) && yes(sameChannel) && yes(sameUser)),
  owner_operation: (busy: Bit, wait: Bit) =>
    result(yes(busy) ? "Busy" : yes(wait) ? "Throttle" : "Proceed"),
  cooldown_ms: (command: Command) =>
    command.$ === "MinecraftCommand" ? 10000 : command.$ === "StatusCommand" ? 5000 : 1000,
};

export const MaintenancePolicy = {
  update_entry: (confirmed: Bit, busy: Bit) =>
    result(!yes(confirmed) ? "Unconfirmed" : yes(busy) ? "UpdateBusy" : "CanCheckUpdate"),
  startup_notice: (expired: Bit, changedBoot: Bit) =>
    result(yes(expired) ? "DropMarker" : yes(changedBoot) ? "DeliverNotice" : "KeepMarker"),
  destination: (sameChannel: Bit, sameGuild: Bit, guildText: Bit) =>
    access(yes(sameChannel) && yes(sameGuild) && yes(guildText)),
  report_input: (service: Bit, outcome: Bit, operation: Bit, reasonAllowed: Bit) =>
    access(yes(service) && yes(outcome) && yes(operation) && yes(reasonAllowed)),
};

export const MinecraftPolicy = {
  minecraft: (state: Container) =>
    result(state.$ === "Running" ? "StopContainer" : state.$ === "Stopped" ? "StartContainer" : "LeaveContainer"),
};

export const MusicPolicy = {
  music_access: (correctGuild: Bit, configured: Bit) =>
    result(!yes(correctGuild) ? "WrongGuild" : !yes(configured) ? "NoLibrary" : "MusicReady"),
  music_score: (exact: Bit, partial: Bit, phrase: Bit) =>
    yes(exact) ? 3 : yes(partial) ? 2 : yes(phrase) ? 1 : 0,
  voice_enqueue: (otherChannel: Bit, full: Bit, playing: Bit) =>
    result(yes(otherChannel) ? "OtherChannel" : yes(full) ? "VoiceFull" : yes(playing) ? "Enqueue" : "StartPlayback"),
};

export const PresencePolicy = {
  presence_slot: (skip: Bit, rank: number) => yes(skip) ? (rank + 1) >>> 0 : rank,
};
