import { ArchiveStore, archiveAllowed, archiveMembers, mediaRecord, type ArchiveRecord } from "./archive-core";
import { chmodSync, existsSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

export const maxBytes = 8*1024*1024;
export const enoughSpace = (available:number) => available >= 2*1024**3 + maxBytes*6;
export function handle(store:ArchiveStore, body:any, guild:string, members:readonly string[], free:number) {
  const {action, id, channel, owner}=body;
  if(!/^\d{17,20}$/.test(id)||!/^\d{17,20}$/.test(channel)||body.guild!==guild||!members.includes(owner)) throw Error();
  if(action==="save"){
    const r:ArchiveRecord=body.record;
    if(!archiveAllowed(r,guild)||r.authorId!==owner||r.channelId!==channel||r.messageId!==id)throw Error();
    if(!enoughSpace(free))return {low:true};
    const media=mediaRecord(r);
    if(!media.urls?.length&&!media.files?.length)return {saved:false};
    return {saved:store.save(media)};
  }
  const r=store.latest(id);
  if(!r||r.channelId!==channel||r.authorId!==owner||!archiveAllowed(r,guild))return {missing:true};
  const media=mediaRecord(r);
  switch(action){
    case "forget":store.forget(id);return {forgotten:true};
    case "preview":return {files:media.files?.length??0,urls:media.urls?.length??0,revision:r.revision,missing:!media.files?.length&&!media.urls?.length};
    case "reserve":
      if(!enoughSpace(free))return {low:true};
      if((!media.files?.length&&!media.urls?.length)||body.revision!==r.revision||!store.reserve(id))return {blocked:true};
      return {record:media};
    case "sent":
      if(!/^\d{17,20}$/.test(body.replacement))throw Error();
      store.delivered(id,body.replacement);return {sent:true};
    default:throw Error();
  }
}

if(import.meta.main){
  process.umask(0o077);
  const guild=Bun.env.ARCHIVE_GUILD!,owner=Bun.env.ARCHIVE_OWNER!;
  if(![guild,owner].every(v=>/^\d{17,20}$/.test(v)))throw Error("Missing scope");
  const members=archiveMembers(owner,Bun.env.ARCHIVE_MEMBER_IDS);
  if(!existsSync("archive.key")&&!existsSync("archive.sqlite"))
    writeFileSync("archive.key",randomBytes(32),{flag:"wx",mode:0o600});
  const db=new ArchiveStore("archive.sqlite",readFileSync("archive.key"),guild);
  const unix=Bun.env.ARCHIVE_SOCKET||"/run/nambot-archive/store.sock";
  Bun.serve({unix,maxRequestBodySize:13*1024**2,async fetch(req){
    try{
      if(req.method!=="POST")return new Response(null,{status:405});
      const space=statfsSync(".");
      return Response.json(handle(db,await req.json(),guild,members,space.bavail*space.bsize));
    }catch{return new Response(null,{status:400})}
  }});
  chmodSync(unix,0o660);
}
