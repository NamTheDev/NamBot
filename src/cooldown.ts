export class Cooldowns {
  private next = new Map<string,number>();
  constructor(private now = Date.now) {}
  take(command:string) {
    const now=this.now();
    const wait=(this.next.get(command)??0)-now;
    if(wait>0)return wait;
    this.next.set(command,now+(command==="mc"?10000:command==="status"?5000:1000));
    return 0;
  }
}
