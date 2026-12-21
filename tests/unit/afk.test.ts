import {expect, test} from "bun:test";
import {mkdtempSync, rmSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ApplicationIntegrationType, ChannelType, InteractionContextType, MessageFlags, PermissionFlagsBits, type ButtonInteraction, type ChatInputCommandInteraction, type Message} from "discord.js";
import {Afk, AfkStore, AFK_BUTTON_PREFIX, afkCommand} from "../../src/afk";

const user="111111111111111111", other="222222222222222222", pinger="333333333333333333";
const now=Date.now();

function interaction(kind: "slash"|"button", actor=user, guild="a", install="a", expected:"on"|"off"="off") {
  const events: {kind:string; payload:any}[]=[];
  const input={
    guildId:guild, commandGuildId:null, context:InteractionContextType.Guild,
    customId:AFK_BUTTON_PREFIX+user+":"+expected,
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:install},
    user:{id:actor,bot:false},
    reply:async(payload:any)=>{events.push({kind:"reply",payload});},
    update:async(payload:any)=>{events.push({kind:"update",payload});},
  };
  return {i:input as unknown as ChatInputCommandInteraction & ButtonInteraction,events};
}
function label(payload:any){
  return (payload.components[0].toJSON() as any).components[0].label as string;
}
function description(payload:any) {
  return payload.embeds[0].toJSON().description as string;
}
function message(opts:{
  author?:string; guild?:string|null; channel?:ChannelType; content?:string; mentions?:readonly string[];
  bot?:boolean; webhook?:boolean; system?:boolean; permitted?:boolean; id?:string;
}={}, sent:any[]=[]) {
  const m={
    id:opts.id??"444444444444444444", guildId:opts.guild===undefined?"a":opts.guild,channelId:"555555555555555555",
    createdTimestamp:now,content:opts.content??"hello",
    author:{id:opts.author??pinger,bot:!!opts.bot},webhookId:opts.webhook?"webhook":null,system:!!opts.system,
    guild:{members:{me:{}}},
    channel:{type:opts.channel??ChannelType.GuildText,
      permissionsFor:()=>({has:(p:bigint[])=>opts.permitted!==false&&p.includes(PermissionFlagsBits.ReadMessageHistory)})},
    mentions:{users:new Map((opts.mentions??[user]).map(id=>[id,{id,bot:false}]))},
    reply:async(payload:any)=>{
      const entry={payload, deleted:false};
      sent.push(entry);
      return {delete:async()=>{entry.deleted=true;}};
    },
  };
  return m as unknown as Message;
}

test("AFK state and bounded mention history persist without broadening database permissions",()=>{
  const root=mkdtempSync(join(tmpdir(),"nambot-afk-")),path=join(root,"afk.sqlite");
  try{
    let s=new AfkStore(path);
    expect(s.toggle("a",user)).toBe(true);
    expect(s.active("a",user)).toBe(true);
    expect(s.active("b",user)).toBe(false);
    expect(s.active("a",other)).toBe(false);
    for(let n=0;n<18;n++)s.record("a",user,{
      messageId:String(1000+n),channelId:"98765",content:"msg "+n,timestamp:now+n*1000,
    },now+n*1000);
    expect(s.recent("a",user,now+18000)).toHaveLength(12);
    expect(s.recent("a",user,now+18000)[0]?.content).toBe("msg 17");
    s.record("b",user,{messageId:"2000",channelId:"98765",content:"other server",timestamp:now},now);
    expect(s.recent("a",other,now)).toEqual([]);
    s.close();s=new AfkStore(path);
    expect(s.active("a",user)).toBe(true);
    expect(s.recent("a",user,now+18000)).toHaveLength(12);
    expect(s.toggle("a",user)).toBe(false);
    expect(s.active("a",user)).toBe(false);
    expect(s.recent("a",user,now+18000)).toHaveLength(12);
    expect(statSync(path).mode&0o777).toBe(0o600);
    expect(s.recent("a",user,now+8*86400000)).toEqual([]);
    s.close();
  }finally{rmSync(root,{recursive:true,force:true});}
});

test("slash AFK opens a private dashboard; only its owner can use its single toggle",async()=>{
  const s=new AfkStore(":memory:"),afk=new Afk(s,()=>now);
  try{
    expect(afkCommand.toJSON().name).toBe("afk");
    const invalid=interaction("slash",user,"a","b"); await afk.handle(invalid.i);
    expect(invalid.events[0]?.payload.flags).toBe(MessageFlags.Ephemeral);
    expect(s.active("a",user)).toBe(false);
    const open=interaction("slash");await afk.handle(open.i);
    expect(open.events[0]?.kind).toBe("reply");
    expect(open.events[0]?.payload.flags).toBe(MessageFlags.Ephemeral);
    expect(open.events[0]?.payload.components).toHaveLength(1);
    expect(label(open.events[0]?.payload)).toBe("Start AFK");
    expect(s.active("a",user)).toBe(false);
    const intruder=interaction("button",other);await afk.handleButton(intruder.i);
    expect(intruder.events[0]?.kind).toBe("reply");
    expect(intruder.events[0]?.payload.flags).toBe(MessageFlags.Ephemeral);
    expect(s.active("a",user)).toBe(false);
    const on=interaction("button");await afk.handleButton(on.i);
    expect(on.events[0]?.kind).toBe("update");
    expect(label(on.events[0]?.payload)).toBe("End AFK");
    expect(s.active("a",user)).toBe(true);
    const off=interaction("button",user,"a","a","on");await afk.handleButton(off.i);
    expect(label(off.events[0]?.payload)).toBe("Start AFK");
    expect(s.active("a",user)).toBe(false);
    // Clicking a stale panel must refresh it rather than accidentally re-enable AFK.
    const stale=interaction("button",user,"a","a","on");await afk.handleButton(stale.i);
    expect(stale.events[0]?.kind).toBe("update");
    expect(label(stale.events[0]?.payload)).toBe("Start AFK");
    expect(s.active("a",user)).toBe(false);
  }finally{s.close();}
});

test("mentions are saved with inline-code preview, native timestamp and jump link, newest first",async()=>{
  const s=new AfkStore(":memory:"),clock=()=>now+5000,afk=new Afk(s,clock,()=>{});
  try {
    s.toggle("a",user);
    s.record("a",user,{messageId:"444444444444444444",channelId:"555555555555555555",
      content:"older",timestamp:now},clock());
    s.record("a",user,{messageId:"666666666666666666",channelId:"555555555555555555",
      content:"hi "+String.fromCharCode(96)+" everyone\n ok",timestamp:now+4000},clock());
    const v=interaction("slash");await afk.handle(v.i);
    const text=description(v.events[0]?.payload);
    expect(text).toContain("1. "+String.fromCharCode(96)+"hi ' everyone ok"+String.fromCharCode(96));
    expect(text).toContain(" / <t:"+Math.floor((now+4000)/1000)+":f>");
    expect(text).toContain("https://discord.com/channels/a/555555555555555555/666666666666666666");
    expect(text.indexOf("hi ' everyone")).toBeLessThan(text.indexOf("older"));
    expect(v.events[0]?.payload.allowedMentions.parse).toEqual([]);
  }finally{s.close();}
});

test("public mention replies expire after ten seconds, suppress pings, save even during cooldown, and respect exclusions",async()=>{
  const s=new AfkStore(":memory:"),sent:any[]=[],expires:(()=>void)[]=[];
  let clock=now; const afk=new Afk(s,()=>clock,fn=>expires.push(fn));
  s.toggle("a",user);s.toggle("a",other);
  try {
    for(const opts of [{guild:"b"},{bot:true},{webhook:true},{system:true},{permitted:false},
      {channel:ChannelType.PublicThread},{mentions:[]},{mentions:[pinger]}] as const)
      await afk.onMessage(message(opts,sent));
    expect(sent).toHaveLength(0);
    await afk.onMessage(message({content:"one",id:"101",mentions:[user,other]},sent));
    await afk.onMessage(message({content:"two",id:"102",mentions:[user]},sent));
    expect(sent).toHaveLength(1);
    expect(sent[0].payload.content).toBe("<@"+user+">, <@"+other+"> are AFK.");
    expect(sent[0].payload.allowedMentions.parse).toEqual([]);
    expect(s.recent("a",user,clock).map(m=>m.messageId)).toEqual(["102","101"]);
    expect(expires).toHaveLength(1);
    expires.forEach(fn=>fn());
    await Promise.resolve();
    expect(sent[0].deleted).toBe(true);
    clock+=COOLDOWN_DELAY;
    await afk.onMessage(message({content:"third",id:"103"},sent));
    expect(sent).toHaveLength(2);
    expect(sent[1].payload.content).toBe("<@"+user+"> is AFK.");
  }finally{s.close();}
});
const COOLDOWN_DELAY=2000;

test("a user's next channel message automatically clears AFK and emits one expiring welcome notice",async()=>{
  const s=new AfkStore(":memory:"),sent:any[]=[],expires:(()=>void)[]=[];
  const afk=new Afk(s,()=>now,fn=>expires.push(fn));
  try{
    s.toggle("a",user);
    await afk.onMessage(message({author:user,channel:ChannelType.PublicThread,mentions:[]},sent));
    expect(s.active("a",user)).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0].payload.content).toContain("AFK removed");
    await afk.onMessage(message({author:user,mentions:[]},sent));
    expect(sent).toHaveLength(1);
    expires[0]?.();await Promise.resolve();
    expect(sent[0].deleted).toBe(true);
    s.toggle("a",user);
    await afk.onMessage(message({author:user,mentions:[],permitted:false},sent));
    expect(s.active("a",user)).toBe(false);
    expect(sent).toHaveLength(1);
    s.toggle("a",user);
    await afk.onMessage(message({author:user,bot:true,mentions:[]},sent));
    expect(s.active("a",user)).toBe(true);
  }finally{s.close();}
});
