import {expect,test} from "bun:test";
import {mkdtempSync,rmSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ApplicationIntegrationType, ChannelType, InteractionContextType, MessageFlags, PermissionFlagsBits, type ChatInputCommandInteraction, type Message} from "discord.js";
import {Afk,AfkStore,afkCommand} from "../../src/afk";

const user="111111111111111111", other="222222222222222222", pinger="333333333333333333";
test("AFK toggles independently per user and guild and survives restart",()=>{
  const root=mkdtempSync(join(tmpdir(),"nambot-afk-")),path=join(root,"afk.sqlite");
  try{
    let s=new AfkStore(path);
    expect(s.toggle("a",user)).toBe(true);
    expect(s.active("a",user)).toBe(true);
    expect(s.active("b",user)).toBe(false);
    expect(s.active("a",other)).toBe(false);
    s.close();s=new AfkStore(path);
    expect(s.active("a",user)).toBe(true);
    expect(s.toggle("a",user)).toBe(false);
    expect(s.active("a",user)).toBe(false);
    expect(statSync(path).mode&0o777).toBe(0o600);
    s.close();
  }finally{rmSync(root,{recursive:true,force:true});}
});
test("global guild-only AFK toggles on and off privately; invalid installation denied",async()=>{
  const s=new AfkStore(":memory:"),afk=new Afk(s),replies:any[]=[];
  const input=(install:string,bot=false)=>({guildId:"a",commandGuildId:null,context:InteractionContextType.Guild,
    authorizingIntegrationOwners:{[ApplicationIntegrationType.GuildInstall]:install},
    user:{id:user,bot},reply:async(payload:unknown)=>{replies.push(payload);}} as unknown as ChatInputCommandInteraction);
  try{
    expect(afkCommand.toJSON().name).toBe("afk");
    await afk.handle(input("b"));await afk.handle(input("a",true));
    expect(s.active("a",user)).toBe(false);
    await afk.handle(input("a"));expect(s.active("a",user)).toBe(true);
    await afk.handle(input("a"));expect(s.active("a",user)).toBe(false);
    expect(replies.map(x=>x.flags)).toEqual(Array(4).fill(MessageFlags.Ephemeral));
    expect(replies.map(x=>x.embeds[0].toJSON().color)).toEqual([0xed4245,0xed4245,0x57f287,0x57f287]);
  }finally{s.close();}
});
test("mention replies to the pinger once, never repings, respects guild, and ignores nonhuman or inaccessible messages",async()=>{
  const s=new AfkStore(":memory:"),sent:any[]=[];let now=10000;
  const afk=new Afk(s,()=>now);
  s.toggle("a",user);s.toggle("a",other);s.toggle("a",pinger);
  const message=(options:{guild?:string;bot?:boolean;webhook?:boolean;system?:boolean;permission?:boolean;mentions?:string[];channelType?:ChannelType}={})=>({
    guildId:options.guild??"a",author:{id:pinger,bot:!!options.bot},webhookId:options.webhook?"webhook":null,system:!!options.system,
    guild:{members:{me:{}}},channel:{type:options.channelType??ChannelType.GuildText,
      permissionsFor:()=>({has:(p:bigint[])=>options.permission!==false&&p.includes(PermissionFlagsBits.ReadMessageHistory)})},
    mentions:{users:new Map((options.mentions??[user,other,pinger]).map(id=>[id,{id,bot:false}]))},
    reply:async(payload:unknown)=>{sent.push(payload);},
  } as unknown as Message);
  try{
    for(const o of [{guild:"b"},{bot:true},{webhook:true},{system:true},{permission:false},{channelType:ChannelType.PublicThread},{mentions:[]},{mentions:[pinger]}])await afk.onMessage(message(o));
    expect(sent).toEqual([]);
    await afk.onMessage(message());await afk.onMessage(message());
    expect(sent).toEqual([{content:"<@"+user+">, <@"+other+"> are AFK.",allowedMentions:{parse:[],repliedUser:false}}]);
    now+=2000;s.toggle("a",other);
    await afk.onMessage(message());expect(sent[1]?.content).toBe("<@"+user+"> is AFK.");
    s.toggle("a",user);now+=2000;
    await afk.onMessage(message());expect(sent).toHaveLength(2);
  }finally{s.close();}
});
