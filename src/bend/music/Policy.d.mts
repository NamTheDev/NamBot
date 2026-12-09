import type {Bit} from "../shared/types";

export type Voice = Readonly<{$: "OtherChannel" | "VoiceFull" | "Enqueue" | "StartPlayback"}>;
export type Music = Readonly<{$: "WrongGuild" | "NoLibrary" | "MusicReady"}>;

declare const Policy: Readonly<{
  music_access(correct_guild: Bit, configured: Bit): Music;
  music_score(exact: Bit, partial: Bit, phrase: Bit): number;
  voice_enqueue(other_channel: Bit, full: Bit, playing: Bit): Voice;
}>;
export default Policy;
