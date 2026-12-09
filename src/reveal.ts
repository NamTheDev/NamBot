import { CommandPolicy, bit, permits } from "./policy/decisions";
type Entry = {title:string;parts:string[];expires:number;channel:string;user:string};
export class RevealStore {
  private entries = new Map<string,Entry>();
  constructor(private now = Date.now, private limit = 100, private ttl = 15*60*1000) {}
  add(title:string, parts:string[], channel:string, user:string) {
    const key = "reveal:"+crypto.randomUUID();
    if(this.entries.size >= this.limit) this.entries.delete(this.entries.keys().next().value!);
    this.entries.set(key,{title,parts:[...parts],expires:this.now()+this.ttl,channel,user});
    return key;
  }
  take(key:string, channel:string, user:string) {
    const entry = this.entries.get(key);
    if(!entry || !permits(CommandPolicy.reveal_access(bit(entry.expires<this.now()),bit(entry.channel===channel),bit(entry.user===user)))) return undefined;
    this.entries.delete(key);
    return entry;
  }
  cleanup() { for(const [key,value] of this.entries) if(value.expires < this.now()) this.entries.delete(key); }
}
