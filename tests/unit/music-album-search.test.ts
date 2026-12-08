import { expect,test } from "bun:test";
import { AttachmentBuilder, MessageFlags } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, StringSelectMenuInteraction } from "discord.js";
import { MusicAlbumSearch } from "../../src/music-album-search";
import type { Track } from "../../src/music-library";

type FixtureTrack=Track&{albumArtist?:string};
type Payload={content?:string;flags?:number;files?:readonly AttachmentBuilder[];embeds?:{title?:string;description?:string;footer?:{text:string};image?:{url:string}}[];
  components?:{toJSON():{components:{custom_id:string;options?:{label:string;value:string;description?:string}[]}[]}}[]};
type Event={kind:string;payload:Payload};

function mock(opts:{
  kind?:"slash"|"string"|"button";actor?:string;guild?:string;channel?:string;message?:string;customId?:string;
  values?:string[];response?:string;detail?:string;afterDefer?:()=>void;
}={}){
  const events:Event[]=[];
  const emit=(kind:string,payload:Payload={})=>{events.push({kind,payload});};
  const i={
    guildId:opts.guild??"guild",channelId:opts.channel??"album-chat",user:{id:opts.actor??"owner"},
    message:{id:opts.message??"panel"},customId:opts.customId??"",values:opts.values??[],
    isButton:()=>opts.kind==="button",isStringSelectMenu:()=>opts.kind==="string",
    async reply(p:Payload){emit("reply",p);return {id:opts.response??"panel"};},
    async deferReply(p:Payload){emit("deferReply",p);opts.afterDefer?.();},
    async deferUpdate(){emit("deferUpdate");opts.afterDefer?.();},
    async editReply(p:Payload){emit("edit",p);return {id:opts.response??"panel"};},
    async followUp(p:Payload){emit("followUp",p);return {id:opts.detail??"detail"};},
  };
  return {i,events};
}

const asSlash=(m:ReturnType<typeof mock>)=>m.i as unknown as ChatInputCommandInteraction;
const asComponent=(m:ReturnType<typeof mock>)=>m.i as unknown as ButtonInteraction|StringSelectMenuInteraction;
const last=(m:ReturnType<typeof mock>)=>m.events.at(-1)!.payload;
const components=(p:Payload)=>p.components?.flatMap(row=>row.toJSON().components)??[];
const part=(p:Payload,action:string)=>components(p).find(c=>c.custom_id.includes(":"+action))!;
const song=(n:number,props:Partial<FixtureTrack>={}):FixtureTrack=>({
  id:n.toString(16).padStart(12,"0"),path:"/private/music/"+n+".m4a",format:"mov",
  album:"Compilation",albumArtist:"Various Artists",artist:"Artist "+n,title:"Track "+n,label:"Track "+n,
  year:2001,durationSeconds:191,trackNumber:n,...props,
});

function setup(initial:FixtureTrack[]){
  let tracks=initial, authorized=true, token:symbol|undefined=Symbol("active-session");
  const details:string[]=[];
  const adds:{id:string;expected:symbol|undefined}[]=[];
  const artwork=new AttachmentBuilder(Buffer.from("fixture"),{name:"music-cover.jpg"});
  const covers:string[]=[];
  const search=new MusicAlbumSearch("guild",{
    may:i=>authorized&&i.user.id==="owner",load:async()=>tracks,cached:()=>tracks,
    detail:async(_i,id)=>{details.push(id);return {content:"Private title",visible:false,embeds:[{title:"Track details",description:"Year: 2001",color:0x123456}]};},
    cover:async(_i,id)=>{covers.push(id);return {image:{url:"attachment://music-cover.jpg"},files:[artwork]};},
    queueGuard:()=>token,
    add:async(_i,id,expected,valid)=>{
      if(!valid()||expected!==token)return {reply:{content:"Playback changed.",visible:false},added:false};
      adds.push({id,expected});
      return {reply:{content:token?"Queued exact track.":"Started exact track.",visible:false},added:true};
    },
  });
  const open=async(options:Parameters<typeof mock>[0]={})=>{const m=mock(options);await search.show(asSlash(m));return m;};
  const act=async(options:Parameters<typeof mock>[0])=>{const m=mock(options);expect(await search.handle(asComponent(m))).toBe(true);return m;};
  return {open,act,details,adds,covers,artwork,clearSession:()=>{token=undefined;},newSession:()=>{token=Symbol();},
    remove:(id:string)=>{tracks=tracks.filter(track=>track.id!==id);},deny:()=>{authorized=false;}};
}

test("private album-first search groups compilation artists, distinguishes identical album titles, and pages every option",async()=>{
  const singles=Array.from({length:27},(_,i)=>song(50+i,{album:"Album "+String(i).padStart(2,"0"),albumArtist:"One Artist"}));
  const compilation=Array.from({length:12},(_,i)=>song(i+1));
  const names=[song(80,{album:"Echoes",albumArtist:undefined,artist:"Alpha"}),song(81,{album:"Echoes",albumArtist:undefined,artist:"Beta"})];
  const f=setup([...singles,...compilation,...names]), m=await f.open();
  expect(m.events[0]).toEqual({kind:"deferReply",payload:{flags:MessageFlags.Ephemeral}});
  const first=last(m);
  expect(part(first,"album").options).toHaveLength(25);
  expect(first.embeds?.[0]?.footer?.text).toContain("30 albums");
  expect(first.embeds?.[0]?.description?.split("\n")).toHaveLength(25);
  expect(first.embeds?.[0]?.description?.split("\n")[0]).toBe("1. Album 00 · One Artist");
  const more=await f.act({kind:"button",customId:part(first,"next").custom_id});
  const page=last(more);
  const options=part(page,"album").options!;
  expect(options).toHaveLength(5);
  expect(page.embeds?.[0]?.description).toBe("26. Album 25 · One Artist\n27. Album 26 · One Artist\n28. Compilation · Various Artists\n29. Echoes · Alpha\n30. Echoes · Beta");
  expect(options.filter(option=>option.label==="Echoes").map(option=>option.description)).toEqual(["Alpha · 1 track","Beta · 1 track"]);
  expect(options.find(option=>option.label==="Compilation")?.description).toBe("Various Artists · 12 tracks");

  const selected=await f.act({kind:"string",customId:part(page,"album").custom_id,
    values:[options.find(option=>option.label==="Compilation")!.value]});
  const listed=last(selected);
  expect(part(listed,"track").options).toHaveLength(8);
  expect(listed.embeds?.[0]?.description).toBe(Array.from({length:8},(_,i)=>(i+1)+". Track "+(i+1)).join("\n"));
  expect(listed.embeds?.[0]?.description).not.toContain("2001");
  expect(listed.embeds?.[0]?.description).not.toContain("3:11");
  expect(listed.embeds?.[0]?.description).not.toContain(compilation[0]!.id);
  expect(listed.embeds?.[0]?.image?.url).toBe("attachment://music-cover.jpg");
  expect(listed.files).toEqual([f.artwork]);
  expect(f.covers).toEqual([compilation[0]!.id]);
  const later=await f.act({kind:"button",customId:part(listed,"next").custom_id});
  expect(last(later).embeds?.[0]?.description).toBe("9. Track 9\n10. Track 10\n11. Track 11\n12. Track 12");
  expect(part(last(later),"track").options).toHaveLength(4);
  expect(f.details).toEqual([]);
  expect(f.adds).toEqual([]);
});

test("View Track keeps playback unchanged; only its same-message Add button queues the exact selected ID",async()=>{
  const one=song(1), two=song(2), f=setup([one,two]);
  const first=last(await f.open());
  const list=last(await f.act({kind:"string",customId:part(first,"album").custom_id,values:["0"]}));
  const choose=part(list,"track").custom_id;
  const detail=await f.act({kind:"string",customId:choose,values:["1"]});
  expect(detail.events.map(e=>e.kind)).toEqual(["deferUpdate","followUp"]);
  expect(last(detail).flags).toBe(MessageFlags.Ephemeral);
  expect(last(detail).embeds?.[0]?.description).toContain("Year: 2001");
  expect(f.details).toEqual([two.id]);
  expect(f.adds).toEqual([]);
  const add=part(last(detail),"queue").custom_id;
  for(const options of [{actor:"guest"},{guild:"other"},{channel:"outside"},{message:"another-detail"}]){
    expect(last(await f.act({kind:"button",customId:add,message:"detail",...options})).flags).toBe(MessageFlags.Ephemeral);
  }
  const queued=await f.act({kind:"button",customId:add,message:"detail"});
  expect(queued.events[0]).toEqual({kind:"deferReply",payload:{flags:MessageFlags.Ephemeral}});
  expect(last(queued).content).toBe("Queued exact track.");
  expect(f.adds.map(x=>x.id)).toEqual([two.id]);
  expect(last(await f.act({kind:"button",customId:add,message:"detail"})).content).toContain("unavailable");
  expect(f.adds).toHaveLength(1);
});

test("stale selections, cached removal and playback replacement never queue another track",async()=>{
  const one=song(1),two=song(2),f=setup([one,two]);
  const first=last(await f.open());
  const albumControl=part(first,"album").custom_id;
  expect(last(await f.act({kind:"string",customId:albumControl,values:["24"]})).content).toContain("unavailable");
  const list=last(await f.act({kind:"string",customId:albumControl,values:["0"]}));
  expect(last(await f.act({kind:"string",customId:albumControl,values:["0"]})).content).toContain("unavailable");
  const select=part(list,"track").custom_id;
  const detail=last(await f.act({kind:"string",customId:select,values:["1"]}));
  const add=part(detail,"queue").custom_id;
  f.newSession();
  expect(last(await f.act({kind:"button",customId:add,message:"detail"})).content).toBe("Playback changed.");
  f.remove(two.id);
  expect(last(await f.act({kind:"button",customId:add,message:"detail"})).content).toContain("no longer");
  expect(f.adds).toEqual([]);
  await f.open({response:"new-panel"});
  expect(last(await f.act({kind:"string",customId:select,values:["0"]})).content).toContain("unavailable");
  expect(f.details).toEqual([two.id]);
});

test("idle Add stays private and starts the selected track only after a valid click",async()=>{
  const f=setup([song(1)]);
  f.clearSession();
  const first=last(await f.open());
  const list=last(await f.act({kind:"string",customId:part(first,"album").custom_id,values:["0"]}));
  const detail=last(await f.act({kind:"string",customId:part(list,"track").custom_id,values:["0"]}));
  const add=part(detail,"queue").custom_id;
  expect(f.adds).toEqual([]);
  const started=await f.act({kind:"button",customId:add,message:"detail"});
  expect(started.events[0]).toEqual({kind:"deferReply",payload:{flags:MessageFlags.Ephemeral}});
  expect(last(started).content).toBe("Started exact track.");
  expect(f.adds).toEqual([{id:song(1).id,expected:undefined}]);
});

test("Add cannot start playback if access is revoked while the reply is deferred",async()=>{
  const f=setup([song(1)]);
  f.clearSession();
  const first=last(await f.open());
  const list=last(await f.act({kind:"string",customId:part(first,"album").custom_id,values:["0"]}));
  const detail=last(await f.act({kind:"string",customId:part(list,"track").custom_id,values:["0"]}));
  const add=part(detail,"queue").custom_id;
  const revoked=await f.act({kind:"button",customId:add,message:"detail",afterDefer:f.deny});
  expect(revoked.events.map(event=>event.kind)).toEqual(["deferReply"]);
  expect(f.adds).toEqual([]);
});
