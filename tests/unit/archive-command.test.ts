import {expect,test} from "bun:test";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {randomBytes} from "node:crypto";
import {ArchiveStore,EXCLUDED_CHANNEL,archiveMembers,archiveCommandAllowed} from "../../src/archive-core";
import {handle} from "../../src/archive-worker";
import {archiveCommands,parseLink,missing,outgoing,archiveInteraction} from "../../src/archive-command";

const guild="123456789000000001",channel="123456789000000002",id="123456789000000003",owner="123456789000000004";
const link="https://discord.com/channels/"+guild+"/"+channel+"/"+id;
test("commands and channel restrictions",()=>{
 expect(archiveCommands.map(c=>c.toJSON().name)).toEqual(["backup","restore","Back up post"]);
 expect(parseLink(link,guild)).toEqual({channel,id});
 for(const other of [link.replace(channel,EXCLUDED_CHANNEL),link.replace(guild,owner),link.replace("discord.com","elsewhere.invalid"),link+"/1"])expect(parseLink(other,guild)).toBeNull();
});
test("only Discord unknown message opens recovery",async()=>{
 for(const code of [10003,50001,50013,429,500,10008])expect(await missing(async()=>{throw {code}})).toBe(code===10008);
 expect(await missing(async()=>({}))).toBe(false);
});
test("recovery suppresses mentions and never truncates text",()=>{
 const opts=outgoing(owner,"@everyone".repeat(250),[]);
 expect(opts.allowedMentions.parse).toEqual([]);
 expect(opts.files[0]?.attachment.toString()).toBe("@everyone".repeat(250));
});
test("deny unapproved users without fetching a channel",async()=>{
 let denied=false;
 const i={isButton:()=>false,isChatInputCommand:()=>true,isRepliable:()=>true,commandName:"backup",user:{id:"not-owner"},guildId:guild,authorizingIntegrationOwners:{0:guild},reply:async (r:any)=>{denied=r.flags===64}};
 expect(await archiveInteraction(i as any,[owner],guild)).toBe(true);expect(denied).toBe(true);
});
test("reject bad scope, disk reserve, encrypt files, guard concurrent sends and erase",()=>{
 const dir=mkdtempSync(tmpdir()+"/archive-test-"),path=dir+"/db",key=randomBytes(32);
 let store=new ArchiveStore(path,key,guild);
 const record={authorId:owner,channelId:channel,guildId:guild,messageId:id,revision:"v1",content:"sample",files:[{name:"fixture",bytes:"c3ludGhldGlj"}],bot:false,webhook:false};
 const run=(action:string,extra:object={},free=4*1024**3)=>handle(store,{action,id,channel,guild,owner,record,revision:"v1",...extra},guild,[owner,channel],free);
 try{
  expect(run("save",{},1)).toEqual({low:true});
  expect(()=>run("save",{record:{...record,authorId:"foreign"}})).toThrow();
  expect(run("save")).toEqual({saved:true});expect(run("save")).toEqual({saved:false});
  expect(run("preview",{owner:channel})).toEqual({missing:true});
  expect(run("forget",{owner:channel})).toEqual({missing:true});
  expect(()=>run("save",{owner:"999999999999999999"})).toThrow();
  expect(readFileSync(path).includes(Buffer.from("c3ludGhldGlj"))).toBe(false);
  expect(run("preview")).toEqual({files:1,revision:"v1"});
  expect(run("reserve",{revision:"old"})).toEqual({blocked:true});
  expect(run("reserve")).toEqual({record});
  store.close();store=new ArchiveStore(path,key,guild);
  expect(run("reserve")).toEqual({blocked:true});
  expect(run("sent",{replacement:owner})).toEqual({sent:true});
  expect(run("reserve")).toEqual({blocked:true});
  expect(run("forget")).toEqual({forgotten:true});expect(run("preview")).toEqual({missing:true});
 }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});

test("guild-only whitelist supports two members, not outsiders or personal installs",()=>{
 const members=archiveMembers(owner,owner+","+channel);
 for(const actor of [owner,channel,id]){
  expect(archiveCommandAllowed(actor,members,guild,guild,guild)).toBe(actor!==id);
  expect(archiveCommandAllowed(actor,members,guild,guild,undefined)).toBe(false);
  expect(archiveCommandAllowed(actor,members,null,guild,guild)).toBe(false);
 }
 expect(()=>archiveMembers(owner,channel)).toThrow();
 expect(()=>archiveMembers(owner,owner+",invalid")).toThrow();
});
