import type {Access, Bit} from "../shared/types";

export type Update = Readonly<{$: "Unconfirmed" | "UpdateBusy" | "CanCheckUpdate"}>;
export type Notice = Readonly<{$: "DropMarker" | "KeepMarker" | "DeliverNotice"}>;

declare const Policy: Readonly<{
  update_entry(confirmed: Bit, busy: Bit): Update;
  startup_notice(expired: Bit, changed_boot: Bit): Notice;
  destination(same_channel: Bit, same_guild: Bit, guild_text: Bit): Access;
  report_input(service: Bit, outcome: Bit, operation: Bit, reason_allowed: Bit): Access;
}>;
export default Policy;
