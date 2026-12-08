import { ReplyPolicy, bit } from "./policy/decisions";

export const voiceSkipPhrases=["skip","skip this song","skip the song","skip this track","next track"] as const;
const phrases:ReadonlySet<string>=new Set(voiceSkipPhrases);

export function isVoiceSkip(text:string):boolean {
  if(text.length>80)return false;
  const phrase=text.trim().toLowerCase().replace(/[.!?,]+$/,"").trimEnd().replace(/\s+/g," ");
  return ReplyPolicy.decide(bit(true),bit(false),
    {$:phrases.has(phrase)?"Active":"Missing"},{$:"Direct"},bit(false)).$==="Reply";
}
