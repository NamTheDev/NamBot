import {expect,test} from "bun:test";
import {Database} from "bun:sqlite";
import {mkdtempSync,rmSync,statSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ApplicationIntegrationType,ChannelType,InteractionContextType,MessageFlags,type ButtonInteraction,type ChatInputCommandInteraction,type ModalSubmitInteraction,type Message} from "discord.js";
import {Afk,AfkStore,afkCommand} from "../../src/afk";
const user="111111111111111111",other="222222222222222222",pinger="333333333333333333";
const now=Date.now(), day=86400000;
const msgId=(n:number)=>String(444444444444444440n+BigInt(n));
const mention=(n:number,t=now)=>({messageId:msgId(n),channelId:"555555555555555555",timestamp:t});
function interaction(kind:"slash"|"button"|"modal", customId="", actor=user,guild="a",install="a",reason=""){
  const events:{kind:string;payload:any}[]=[];
  const i={guildId:guild,commandGuildId:null,context:InteractionContextType.Guild,customId,
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:install},user:{id:actor,bot:false},
    isChatInputCommand:()=>kind==="slash",isFromMessage:()=>kind==="modal",fields:{getTextInputValue:()=>reason},
    reply:async(payload:any)=>{events.push({kind:"reply",payload});},
    deferReply:async(payload:any)=>{events.push({kind:"deferReply",payload});},
    deferUpdate:async()=>{events.push({kind:"deferUpdate",payload:null});},
    editReply:async(payload:any)=>{events.push({kind:"editReply",payload});},
    update:async(payload:any)=>{events.push({kind:"update",payload});},
    showModal:async(payload:any)=>{events.push({kind:"modal",payload});}};
  return {i:i as unknown as ChatInputCommandInteraction & ButtonInteraction & ModalSubmitInteraction,events};
}
const payload=(x:ReturnType<typeof interaction>)=>x.events.at(-1)!.payload;
const buttons=(p:any)=>p.components.flatMap((r:any)=>r.toJSON().components);
const btn=(p:any,label:string)=>buttons(p).find((b:any)=>b.label===label).custom_id;
function message(opts:{author?:string;guild?:string;channel?:ChannelType;mentions?:string[];bot?:boolean;webhook?:boolean;system?:boolean;permitted?:boolean;id?:string}={},sent:any[]=[]){
  return {id:opts.id??msgId(0),guildId:opts.guild??"a",channelId:"555555555555555555",createdTimestamp:now,content:"hi",
    author:{id:opts.author??pinger,bot:!!opts.bot},webhookId:opts.webhook?"webhook":null,system:!!opts.system,
    guild:{members:{me:{}}},channel:{type:opts.channel??ChannelType.GuildText,permissionsFor:()=>({has:()=>opts.permitted!==false})},
    mentions:{users:new Map((opts.mentions??[user]).map(id=>[id,{id,bot:false}]))},
    reply:async(p:any)=>{const entry={payload:p,deleted:false};sent.push(entry);return {delete:async()=>{entry.deleted=true;}};}
  } as unknown as Message;
}
test("migration retains legacy status and IDs, wipes cached previews, retains 365 days, no 15-row cap",()=>{
  const root=mkdtempSync(join(tmpdir(),"nambot-afk-")),path=join(root,"afk.sqlite");
  try{
    const old=new Database(path);
    old.exec("CREATE TABLE afk(guild TEXT NOT NULL,user TEXT NOT NULL,PRIMARY KEY(guild,user)); CREATE TABLE afk_mentions(guild TEXT NOT NULL,user TEXT NOT NULL,message_id TEXT NOT NULL,channel_id TEXT NOT NULL,content TEXT NOT NULL,timestamp INTEGER NOT NULL,PRIMARY KEY(guild,user,message_id));");
    old.run("INSERT INTO afk VALUES(?,?)",["a",user]);
    old.run("INSERT INTO afk_mentions VALUES(?,?,?,?,?,?)",["a",user,msgId(0),"555555555555555555","old secret",now-10*day]);old.close();chmodSync(path,0o600);
    let s=new AfkStore(path);
    expect(s.state("a",user)?.reason).toBe("");
    expect(s.state("a",user)?.session).toHaveLength(16);
    for(let n=1;n<=40;n++)s.record("a",[user],mention(n,now+n),now+n);
    s.record("a",[user],mention(40,now+40),now+40);
    s.record("b",[user],mention(41),now);
    expect(s.page("a",user,now+50).total).toBe(41);
    expect(s.page("b",user,now).total).toBe(0);
    const first=s.page("a",user,now+50);
    expect(first.mentions).toHaveLength(5);
    const next=s.page("a",user,now+50,"next",first.mentions.at(-1));
    expect(next.before).toBe(5);
    expect(s.page("a",user,now+50,"prev",next.mentions[0]).mentions).toEqual(first.mentions);
    expect(s.clearOnReturn("a",user)).toBe(true);
    expect(s.page("a",user,now+8*day).total).toBe(41);
    s.close();s=new AfkStore(path);
    expect(s.page("a",user,now+50).total).toBe(41);
    expect(s.page("a",user,now+355*day).total).toBe(40);
    s.prune(now+366*day);expect(s.page("a",user,now+366*day).total).toBe(0);
    s.close();
    const db=new Database(path,{readonly:true});
    expect(db.query("SELECT COUNT(*) AS n FROM afk_mentions WHERE content<>''").get()).toEqual({n:0});db.close();
    expect(statSync(path).mode&0o777).toBe(0o600);
  }finally{rmSync(root,{recursive:true,force:true});}
});
test("private dashboard, owner-bound modal, public reason field, stale modal/end control",async()=>{
  const s=new AfkStore(":memory:"),afk=new Afk(s,()=>now,()=>{});
  try{
    expect(afkCommand.toJSON().name).toBe("afk");
    const invalid=interaction("slash","",user,"a","b");await afk.handle(invalid.i);
    expect(payload(invalid).flags).toBe(MessageFlags.Ephemeral);
    const open=interaction("slash");await afk.handle(open.i);
    expect(open.events[0]?.payload.flags).toBe(MessageFlags.Ephemeral);
    const start=btn(payload(open),"Start AFK");
    const intruder=interaction("button",start,other);await afk.handleButton(intruder.i);
    expect(intruder.events[0]?.kind).toBe("reply");
    const click=interaction("button",start);await afk.handleButton(click.i);
    expect(s.active("a",user)).toBe(false);
    const modal=payload(click).toJSON();
    expect(modal.components[0].components[0].required).toBe(false);
    expect(modal.components[0].components[0].max_length).toBe(100);
    const submit=interaction("modal",modal.custom_id,user,"a","a","  Studying  ");
    await afk.handleModal(submit.i);
    expect(s.state("a",user)?.reason).toBe("Studying");
    expect(payload(submit).embeds[0].toJSON().fields).toEqual([{name:"Reason",value:"Studying",inline:false}]);
    const end=btn(payload(submit),"End AFK");
    await afk.handleModal(interaction("modal",modal.custom_id).i);
    expect(s.active("a",user)).toBe(true);
    await afk.handleButton(interaction("button",end).i);
    expect(s.active("a",user)).toBe(false);
    const click2=interaction("button",start);await afk.handleButton(click2.i);
    const submit2=interaction("modal",payload(click2).toJSON().custom_id,user,"a","a","  ");
    await afk.handleModal(submit2.i);
    expect(payload(submit2).embeds[0].toJSON().fields).toBeUndefined();
    await afk.handleButton(interaction("button",end).i);
    expect(s.active("a",user)).toBe(true);
  }finally{s.close();}
});
test("inline pagination, live preview failure, and confirmed clear preserves new mentions",async()=>{
  const s=new AfkStore(":memory:"), afk=new Afk(s,()=>now+100,()=>{},async(_i,m)=>m.messageId===msgId(9)?null:"hi");
  try{
    s.start("a",user,"Study");
    for(let n=0;n<10;n++)s.record("a",[user],mention(n,now+n),now+n);
    const open=interaction("slash");await afk.handle(open.i);
    const p=payload(open),desc=p.embeds[0].toJSON().description;
    expect(desc).toContain("Mentions (10)");
    expect(desc).toContain("Message unavailable");
    expect(desc).not.toContain(msgId(9));
    expect(desc).toContain(msgId(8));
    const next=interaction("button",btn(p,"Next"));await afk.handleButton(next.i);
    expect(payload(next).embeds[0].toJSON().footer.text).toBe("6–10 of 10");
    const clear=interaction("button",btn(p,"Clear mentions"));await afk.handleButton(clear.i);
    expect(s.page("a",user,now+100).total).toBe(10);
    s.record("a",[user],mention(10,now+10),now+10);
    const confirm=interaction("button",btn(payload(clear),"Clear"));await afk.handleButton(confirm.i);
    expect(s.page("a",user,now+100).mentions.map(m=>m.messageId)).toEqual([msgId(10)]);
    expect(s.active("a",user)).toBe(true);
  }finally{s.close();}
});
test("all mention targets recorded, notice capped, escaped reasons, cooldown and return",async()=>{
  const s=new AfkStore(":memory:"),sent:any[]=[],expires:(()=>void)[]=[];
  let clock=now;const afk=new Afk(s,()=>clock,fn=>expires.push(fn));
  try{
    const targets=Array.from({length:12},(_,n)=>String(111111111111111110n+BigInt(n)));
    targets.forEach(id=>s.start("a",id,id===user?"Study @everyone":""));
    for(const opts of [{guild:"b"},{bot:true},{webhook:true},{system:true},{channel:ChannelType.PublicThread},{mentions:[]},{mentions:[pinger]}] as const)
      await afk.onMessage(message({...opts,mentions:opts.mentions?[...opts.mentions]:undefined},sent));
    expect(sent).toHaveLength(0);
    await afk.onMessage(message({mentions:targets},sent));
    expect(sent).toHaveLength(1);expect(sent[0].payload.content).toContain("+2 more AFK.");
    expect(sent[0].payload.content).toContain("Study @\u200beveryone");
    expect(sent[0].payload.allowedMentions.parse).toEqual([]);
    expect(s.page("a",targets[11]!,clock).total).toBe(1);
    await afk.onMessage(message({id:msgId(1),mentions:[user]},sent));
    expect(sent).toHaveLength(1);expect(s.page("a",user,clock).total).toBe(2);
    await afk.onMessage(message({id:msgId(2),mentions:[user],permitted:false},sent));
    expect(s.page("a",user,clock).total).toBe(3);
    await afk.onMessage(message({author:user,channel:ChannelType.PublicThread,mentions:[]},sent));
    expect(s.active("a",user)).toBe(false);
    expect(s.page("a",user,clock).total).toBe(3);
    expect(sent[1].payload.content).toContain("Welcome back");
    expires.forEach(fn=>fn());await Promise.resolve();expect(sent.every(x=>x.deleted)).toBe(true);
  }finally{s.close();}
});
