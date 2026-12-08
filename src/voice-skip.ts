import { ReplyPolicy, bit } from "./policy/decisions";

export const prompts=["Did you want to skip the song?","Skipping the song?","Go to the next track?"] as const;

export class VoiceConsent {
  private readonly allowed=new Map<string,{channel:string}>();
  enable(user:string,channel:string){if(user&&channel)this.allowed.set(user,{channel});}
  revoke(user:string){this.allowed.delete(user);}
  move(user:string,channel:string|null){if(this.allowed.get(user)?.channel!==channel)this.revoke(user);}
  inChannel(user:string,channel:string){return !!channel&&this.allowed.get(user)?.channel===channel;}
  binding(user:string,channel:string):()=>boolean {
    const grant=this.allowed.get(user);
    return ()=>!!grant&&grant.channel===channel&&this.allowed.get(user)===grant;
  }
}

export async function suggestFromSpeech(
  transcript:string, eligible:()=>boolean, infer?:(text:string)=>Promise<unknown>,
):Promise<boolean>{
  if(!eligible()||transcript.length>200)return false;
  const normalized=transcript.trim().toLowerCase().replace(/\s+/g," ").replace(/[.!?]+$/,"");
  const named=normalized.match(/^(?:hey[ ,]+)?nam[ -]?bot\b[ ,:.-]*(.*)$/);
  const phrase=(named?.[1]??normalized).trim();
  if(!phrase)return false;
  const exact=ReplyPolicy.decide(bit(true),bit(false),
    {$:/^skip this song(?:[,.!? ]+skip this song)*$/.test(phrase)?"Active":"Missing"},{$:"Direct"},bit(false)).$==="Reply";
  if(exact)return eligible();
  if(!named||!infer||/\b(?:not|never|don.t|dont|no)\b/i.test(phrase))return false;
  try{return await infer(phrase)==="skip"&&eligible();}catch{return false;}
}
