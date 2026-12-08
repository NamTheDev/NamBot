import { Policy, ReplyPolicy, bit } from "./policy/decisions";

export type VoiceSkipDecision = "skip" | "confirm-skip" | "no-action";
export type VoiceSkipState = Readonly<{
  requesterId: string; ownerId: string; channelId: string; listeningChannelId: string;
  trackGeneration: number; armedUntil: number;
}>;
type ReadState = () => VoiceSkipState;
const sameSession = (a: VoiceSkipState, b: VoiceSkipState) =>
  a.requesterId === b.requesterId && a.ownerId === b.ownerId && a.channelId === b.channelId &&
  a.listeningChannelId === b.listeningChannelId && a.trackGeneration === b.trackGeneration &&
  a.armedUntil === b.armedUntil;
const admitted = (s: VoiceSkipState, now: number) =>
  Policy.guild_command(
    bit(!!s.channelId && s.channelId === s.listeningChannelId),
    bit(s.trackGeneration > 0 && now < s.armedUntil),
    bit(!!s.ownerId && s.requesterId === s.ownerId),
  ).$ === "Permit";
export async function voiceSkip(
  transcript: string, read: ReadState, suggest?: (text: string) => Promise<unknown>,
  now: () => number = Date.now,
): Promise<VoiceSkipDecision> {
  const initial = read();
  if (!admitted(initial, now()) || transcript.length > 200) return "no-action";
  const text = transcript.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!?]+$/, "");
  if (!text) return "no-action";
  const reply = ReplyPolicy.decide(bit(true), bit(false),
    { $: text === "skip this song" ? "Active" : "Missing" }, { $: "Direct" }, bit(false));
  if (reply.$ === "Reply") return "skip";
  if (!suggest) return "no-action";
  let intent: unknown;
  try { intent = await suggest(text); } catch { return "no-action"; }
  const current = read();
  return intent === "skip" && sameSession(initial, current) && admitted(current, now())
    ? "confirm-skip" : "no-action";
}
