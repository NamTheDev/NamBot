import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type ArchiveRecord = {
  guildId:string; channelId:string; parentId?:string; messageId:string;
  authorId:string; bot:boolean; webhook:boolean; content?:string; urls?:string[];
  revision:string; files?: {name:string; bytes:string}[];
};
// Extract URL strings only; do not persist surrounding prose or embed descriptions.
export function mediaUrls(text:string):string[] {
  const urls=new Set<string>();
  for(const match of text.matchAll(/https?:\/\/[^\s<>"\x60]+/gi)){
    let raw=match[0].replace(/[.,!?;:]+$/,"");
    while(raw.endsWith(")")&&(raw.match(/\)/g)?.length??0)>(raw.match(/\(/g)?.length??0))raw=raw.slice(0,-1);
    try{const u=new URL(raw);if(["http:","https:"].includes(u.protocol)&&!u.username&&!u.password)urls.add(raw)}catch{}
  }
  return [...urls];
}
export function mediaRecord(r:ArchiveRecord):ArchiveRecord {
  return {guildId:r.guildId,channelId:r.channelId,parentId:r.parentId,messageId:r.messageId,
    authorId:r.authorId,bot:r.bot,webhook:r.webhook,revision:r.revision,
    urls:[...new Set((r.urls??mediaUrls(r.content??"")).filter(url=>mediaUrls(url).includes(url)))],
    files:(r.files??[]).map(f=>({name:f.name,bytes:f.bytes}))};
}
export const EXCLUDED_CHANNEL = "1538164159630282843";
export function archiveAllowed(record:ArchiveRecord, guild:string) {
  return record.guildId===guild && record.channelId!==EXCLUDED_CHANNEL &&
    record.parentId!==EXCLUDED_CHANNEL && !record.bot && !record.webhook;
}
export function archiveMembers(owner:string, configured?:string):readonly string[] {
  const members=configured===undefined?[owner]:configured.split(",").map(id=>id.trim());
  if(!members.includes(owner)||members.some(id=>!/^\d{17,20}$/.test(id))||new Set(members).size!==members.length)
    throw Error("Invalid archive member allowlist");
  return members;
}
export function archiveCommandAllowed(actor:string,members:readonly string[],guild:string|null,target:string,installation:string|undefined) {
  return members.includes(actor) && guild===target && installation===target;
}
export type RestoreState = "intact"|"missing"|"uncertain"|"restored";
export function restoreCandidates<T extends {state:RestoreState}>(items:readonly T[]) {
  return items.filter(item=>item.state==="missing");
}

// This store does not contact Discord. Callers must establish consent, scope,
// safe collection and restore semantics before enabling an adapter.
export class ArchiveStore {
  private db:Database;
  private key:Buffer;
  constructor(path:string,key:Buffer,private guild:string) {
    if(key.length!==32) throw new Error("archive_key_required");
    this.key=Buffer.from(key);
    mkdirSync(dirname(path),{recursive:true,mode:0o700});
    this.db=new Database(path,{create:true,strict:true});
    chmodSync(path,0o600);
    this.db.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY, subject TEXT NOT NULL, message TEXT NOT NULL, payload BLOB NOT NULL); CREATE TABLE IF NOT EXISTS tombstones (subject TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS archive_identity (slot INTEGER PRIMARY KEY CHECK(slot=1), marker TEXT NOT NULL)");
    const marker=this.index("identity","v1");
    this.db.query("INSERT OR IGNORE INTO archive_identity VALUES (1,?)").run(marker);
    const stored=this.db.query<{marker:string},[]>("SELECT marker FROM archive_identity WHERE slot=1").get();
    if(stored?.marker!==marker){this.db.close();this.key.fill(0);throw new Error("archive_identity_mismatch");}
  }
  latest(message:string) {
    const row=this.db.query<{id:string,payload:Uint8Array},[string]>("SELECT id,payload FROM revisions WHERE message=? ORDER BY rowid DESC LIMIT 1").get(this.index("message",message));
    if(!row)return null;
    const b=Buffer.from(row.payload);
    const decipher=createDecipheriv("aes-256-gcm",this.key,b.subarray(0,12));
    decipher.setAAD(Buffer.from(row.id));decipher.setAuthTag(b.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString()) as ArchiveRecord;
  }
  // A durable reservation survives interrupted sends. Never retry an uncertain post automatically.
  reserve(message:string) {
    const id=this.index("message",message);
    this.db.exec("CREATE TABLE IF NOT EXISTS deliveries (message TEXT PRIMARY KEY, replacement TEXT)");
    return this.db.query("INSERT OR IGNORE INTO deliveries VALUES (?,NULL)").run(id).changes===1;
  }
  delivered(message:string,replacement:string) {
    const id=this.index("message",message);
    const result=this.db.query("UPDATE deliveries SET replacement=? WHERE message=? AND replacement IS NULL")
      .run(this.index("replacement",replacement),id);
    if(result.changes!==1) throw new Error("missing_reservation");
  }
  forget(message:string) {
    this.db.exec("CREATE TABLE IF NOT EXISTS deliveries (message TEXT PRIMARY KEY, replacement TEXT)");
    this.db.transaction(()=>{
      const id=this.index("message",message);
      this.db.query("DELETE FROM revisions WHERE message=?").run(id);
      this.db.query("DELETE FROM deliveries WHERE message=?").run(id);
    })();
  }
  private index(domain:string,value:string) {
    return createHmac("sha256",this.key).update(JSON.stringify([domain,this.guild,value])).digest("hex");
  }
  private seal(record:ArchiveRecord,id:string) {
    const iv=randomBytes(12);
    const cipher=createCipheriv("aes-256-gcm",this.key,iv);
    cipher.setAAD(Buffer.from(id));
    const bytes=Buffer.concat([cipher.update(JSON.stringify(record),"utf8"),cipher.final()]);
    return Buffer.concat([iv,cipher.getAuthTag(),bytes]);
  }
  save(record:ArchiveRecord) {
    if(!archiveAllowed(record,this.guild))return false;
    const tx=this.db.transaction(()=>{
      if(this.db.query("SELECT 1 FROM tombstones WHERE subject=?").get(this.index("author",record.authorId)))return false;
      const id=this.index("revision",JSON.stringify([record.guildId,record.channelId,record.messageId,record.revision]));
      const result=this.db.query("INSERT OR IGNORE INTO revisions VALUES (?,?,?,?)").run(id,this.index("author",record.authorId),this.index("message",record.messageId),this.seal(record,id));
      return result.changes===1;
    });
    return tx();
  }
  versions(message:string):ArchiveRecord[] {
    const rows=this.db.query<{id:string,payload:Uint8Array},[string]>("SELECT id,payload FROM revisions WHERE message=? ORDER BY rowid").all(this.index("message",message));
    return rows.map(row=>{
      const b=Buffer.from(row.payload);
      const d=createDecipheriv("aes-256-gcm",this.key,b.subarray(0,12));
      d.setAAD(Buffer.from(row.id));d.setAuthTag(b.subarray(12,28));
      return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8")) as ArchiveRecord;
    });
  }
  purgeAuthor(author:string) {
    this.db.transaction(()=>{
      this.db.query("INSERT OR IGNORE INTO tombstones VALUES (?)").run(this.index("author",author));
      this.db.exec("CREATE TABLE IF NOT EXISTS deliveries (message TEXT PRIMARY KEY, replacement TEXT)");
      this.db.query("DELETE FROM deliveries WHERE message IN (SELECT message FROM revisions WHERE subject=?)").run(this.index("author",author));
      this.db.query("DELETE FROM revisions WHERE subject=?").run(this.index("author",author));
    })();
  }
  close(){this.db.close();this.key.fill(0);}
}
