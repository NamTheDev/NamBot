import {test,expect} from "bun:test";
import {mkdtempSync,rmSync,readFileSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {ArchiveStore,archiveAllowed,archiveCommandAllowed,restoreCandidates,EXCLUDED_CHANNEL,type ArchiveRecord} from "../../src/archive-core";
const record:ArchiveRecord={guildId:"archive",channelId:"eligible",messageId:"one",authorId:"human",bot:false,webhook:false,content:"synthetic-secret-fixture",revision:"1"};
test("archive scope denies excluded channels, their threads, bots, webhooks, and other guilds",()=>{
  expect(archiveAllowed(record,"archive")).toBe(true);
  for(const change of [{guildId:"other"},{channelId:EXCLUDED_CHANNEL},{parentId:EXCLUDED_CHANNEL},{bot:true},{webhook:true}])expect(archiveAllowed({...record,...change},"archive")).toBe(false);
});
test("commands require exact owner and Archive guild install",()=>{
  for(const user of ["owner","guest"])for(const guild of ["archive","other",null])for(const install of ["archive","other",undefined])expect(archiveCommandAllowed(user,["owner"],guild,"archive",install)).toBe(user==="owner"&&guild==="archive"&&install==="archive");
});
test("restore preview selects only confirmed missing records",()=>{
  const items=[{state:"intact"},{state:"missing"},{state:"uncertain"},{state:"restored"}] as const;
  expect(restoreCandidates(items)).toEqual([items[1]]);
});
test("encrypted snapshots retain versions, reject duplicate revisions, and prevent reimport after purge",()=>{
  const dir=mkdtempSync(join(tmpdir(),"archive-fixture-"));const path=join(dir,"archive.sqlite");const key=randomBytes(32);
  try {
    const store=new ArchiveStore(path,key,"archive");
    expect(store.save(record)).toBe(true);expect(store.save(record)).toBe(false);
    expect(store.save({...record,revision:"2",content:"synthetic-edit"})).toBe(true);
    expect(store.versions("one").map(r=>r.revision)).toEqual(["1","2"]);
    expect(statSync(path).mode&0o777).toBe(0o600);
    expect(readFileSync(path).includes(Buffer.from(record.content!))).toBe(false);
    store.close();
    expect(()=>new ArchiveStore(path,randomBytes(32),"archive")).toThrow("archive_identity_mismatch");
    expect(()=>new ArchiveStore(path,key,"other")).toThrow("archive_identity_mismatch");
    const reopened=new ArchiveStore(path,key,"archive");
    expect(reopened.versions("one")).toHaveLength(2);reopened.purgeAuthor("human");
    expect(reopened.versions("one")).toEqual([]);expect(reopened.save({...record,revision:"3"})).toBe(false);reopened.close();
  } finally {rmSync(dir,{recursive:true,force:true});}
});
