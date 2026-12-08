import { ReplyPolicy, bit } from "./policy/decisions";

export function isVoiceSkip(text:string):boolean {
  if(text.length>80)return false;
  const phrase=text.trim().toLowerCase().replace(/[.!?,;]+$/,"").trimEnd();
  return ReplyPolicy.decide(bit(true),bit(false),
    {$:phrase==="skip"?"Active":"Missing"},{$:"Direct"},bit(false)).$==="Reply";
}
