import { CommandPolicy } from "./policy/decisions";
export class Cooldowns {
  private next = new Map<string,number>();
  constructor(private now = Date.now) {}
  take(command:string) {
    const now=this.now();
    const wait=(this.next.get(command)??0)-now;
    if(wait>0)return wait;
    this.next.set(command,now+CommandPolicy.cooldown_ms({$:command==="mc"?"MinecraftCommand":command==="status"?"StatusCommand":"OtherCommand"}));
    return 0;
  }
}
