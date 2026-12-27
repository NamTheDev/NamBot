import {describe,expect,test} from "bun:test";
import {Database} from "bun:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { ChannelType, MessageFlags, type Message, type ChatInputCommandInteraction } from "discord.js";
import { Autoresponse, Rules, mayConfigure } from "../../src/autoresponse";
describe("autoresponse",()=>{
  test("trimmed case insensitive, guild-isolated and CRUD",()=>{
    const r=new Rules(":memory:");
    r.add("a","Hello","Hi");
    expect(r.list("a")[0]?.trigger).toBe("hello");r.add("b","hello","bye");
    expect(r.match("a"," HELLO ")).toBe("Hi");
    expect(r.match("b","hello")).toBe("bye");
    expect(r.match("a","hello there")).toBe("Hi");
    expect(r.match("a","hellohello")).toBeUndefined();
    expect(r.match("c","hello")).toBeUndefined();
    expect(()=>r.add("a","hello","dup")).toThrow();
    const rule=r.list("a")[0]!;
    expect(()=>r.remove("b",rule.id,rule.revision)).toThrow();
    r.edit("a",rule.id,rule.revision,"HeY","Yo");
    expect(r.match("a","hello")).toBeUndefined();
    expect(r.match("a","HEY")).toBe("Yo");
    expect(r.list("a")[0]?.trigger).toBe("hey");
    expect(()=>r.remove("a",rule.id,rule.revision)).toThrow();
    r.remove("a",rule.id,rule.revision+1);
    expect(r.list("a")).toHaveLength(0);
    expect(r.match("b","hello")).toBe("bye");
    r.close();
  });
  test("whole word or phrase matching anywhere, including Unicode and punctuation",()=>{
    const r=new Rules(":memory:");
    try {
      r.add("a","Blue","color");
      for(const message of ["Blue","Blue hi","Hi blue hi","BLUE!","hi,blue","(blue)","blue-blue","bluehiblue blue"])
        expect(r.match("a",message)).toBe("color");
      for(const message of ["Bluehiblue","blues","aBlue","blue2","blue_thing","éblue","blueé","blue\u0301"])
        expect(r.match("a",message)).toBeUndefined();
      r.add("a","blue hi","phrase");
      expect(r.match("a","well blue hi there")).toBe("phrase");
      expect(r.match("a","blue hi")).toBe("phrase");
      expect(r.match("a","blue high")).toBe("color");
      r.add("a","c++","literal");
      expect(r.match("a","try c++!")).toBe("literal");
      expect(r.match("a","try ccc!")).toBeUndefined();
    } finally {r.close();}
  });
  test("legacy mixed-case rules migrate once without changing response or guild",()=>{
    const dir=mkdtempSync(join(tmpdir(),"autoresponse-"));
    const path=join(dir,"rules.sqlite");
    try {
      new Rules(path).close();
      const db=new Database(path);
      db.run("INSERT INTO rules(id,guild,trigger,normalized,response,revision) VALUES(?,?,?,?,?,?)",["legacy","a","ÉCHO","écho","Keep CAPS",3]);
      db.close();
      const r=new Rules(path);
      expect(r.list("a")[0]).toEqual({id:"legacy",trigger:"écho",response:"Keep CAPS",revision:4});
      expect(r.match("a","ÉCHO")).toBe("Keep CAPS");
      expect(r.match("b","ÉCHO")).toBeUndefined();
      r.close();
      const reopened=new Rules(path);
      expect(reopened.list("a")[0]?.revision).toBe(4);
      reopened.close();
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
  test("automatic sends allow user mentions only, never role or mass mentions",async()=>{
    const rules=new Rules(":memory:");
    const response="Hello <@123456789012345678> <@&123456789012345679> @everyone @here";
    rules.add("a","hello",response);
    const sent:unknown[]=[];
    const message={guildId:"a",author:{bot:false},webhookId:null,system:false,content:"HELLO there",
      guild:{members:{me:{}}},channel:{type:ChannelType.GuildText,permissionsFor:()=>({has:()=>true}),
        send:async(payload:unknown)=>{sent.push(payload);}}} as unknown as Message;
    const runtime=new Autoresponse(rules,["nam"],true);
    try {
      await runtime.onMessage(message);
      await runtime.onMessage(message);
      expect(sent).toEqual([{content:response,allowedMentions:{parse:["users"],repliedUser:false}}]);
    } finally {rules.close();}
  });
  test("automatic sends allow GIF and link previews",async()=>{
    const rules=new Rules(":memory:");
    const response="https://cdn.discordapp.com/attachments/123/456/image.gif?ex=abc&is=def&hm=xyz";
    rules.add("a","gif",response);
    const sent:unknown[]=[];
    const message={guildId:"a",author:{bot:false},webhookId:null,system:false,content:"GIF",
      guild:{members:{me:{}}},channel:{type:ChannelType.GuildText,permissionsFor:()=>({has:()=>true}),
        send:async(payload:unknown)=>{sent.push(payload);}}} as unknown as Message;
    try {
      await new Autoresponse(rules,["nam"],true).onMessage(message);
      expect(sent).toEqual([{content:response,allowedMentions:{parse:["users"],repliedUser:false}}]);
    } finally {rules.close();}
  });
  test("dashboard is private for whitelist; authorization denials remain private",async()=>{
    const rules=new Rules(":memory:");
    rules.add("a","hello","hi");
    const runtime=new Autoresponse(rules,["nam","friend"],true);
    const replies: any[]=[];
    const input=(id:string)=>({guildId:"a",user:{id},authorizingIntegrationOwners:{0:"a"},
      isChatInputCommand:()=>true,reply:async(payload:unknown)=>{replies.push(payload);}} as unknown as ChatInputCommandInteraction);
    try {
      await runtime.handle(input("nam"));
      expect(replies[0].flags).toBe(MessageFlags.Ephemeral);
      expect(replies[0].embeds[0].toJSON().description).toContain("hello");
      expect(replies[0].allowedMentions.parse).toEqual([]);
      await runtime.handle(input("friend"));
      expect(replies[1].flags).toBe(MessageFlags.Ephemeral);
      await runtime.handle(input("other"));
      expect(replies[2].flags).toBe(MessageFlags.Ephemeral);
      expect(replies[2].embeds[0].toJSON().description).toBe("Not authorized.");
    } finally {rules.close();}
  });
  test("old public dashboards cannot expose updated configuration",async()=>{
    const rules=new Rules(":memory:");
    const runtime=new Autoresponse(rules,["nam"],true);
    const replies:any[]=[];
    const input={guildId:"a",user:{id:"nam"},authorizingIntegrationOwners:{0:"a"},isChatInputCommand:()=>false,
      customId:"autoresponse:submit:add",message:{flags:{has:()=>false}},
      reply:async(payload:unknown)=>{replies.push(payload);}} as unknown as Parameters<typeof runtime.handle>[0];
    try{
      await runtime.handle(input);
      expect(replies[0]?.flags).toBe(MessageFlags.Ephemeral);
      expect(replies[0]?.embeds[0].toJSON().description).toContain("Reopen /autoresponse");
      expect(rules.list("a")).toHaveLength(0);
    }finally{rules.close();}
  });
  test("bounds and authorization",()=>{
    const r=new Rules(":memory:");
    expect(()=>r.add("a","","hi")).toThrow();
    expect(()=>r.add("a","hi","x".repeat(251))).toThrow();
    for(let n=0;n<10;n++)r.add("a",String(n),"ok");
    expect(()=>r.add("a","extra","ok")).toThrow();
    expect(mayConfigure("nam","a","a",["nam","friend"])).toBe(true);
    expect(mayConfigure("friend","b","b",["nam","friend"])).toBe(true);
    expect(mayConfigure("other","a","a",["nam","friend"])).toBe(false);
    expect(mayConfigure("nam","a","b",["nam"])).toBe(false);
    expect(mayConfigure("nam",null,undefined,["nam"])).toBe(false);
    r.close();
  });
});
