import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createUptimeNotice } from "./uptime-notice";

const channel = "111111111111111111", first = "222222222222222222",
  second = "333333333333333333", third = "444444444444444444";
test("posts a replacement before deleting only the saved previous message after restart", async () => {
  const dir = await mkdtemp(join(tmpdir(),"uptime-notice-"));
  try {
    const path = join(dir,"state.json");
    let time=100_000, seconds=3600, posts=0;
    const actions:string[]=[];
    const target = async () => ({id:channel, post:async (content:string) => {
      actions.push("post");
      if (++posts===1) { expect(content).toContain("Uptime: 1h"); return first; }
      expect(content).toContain("Uptime: 1h 1m");
      expect(content).toContain("<t:160:R>");
      return second;
    },remove:async (msg:string) => { actions.push("remove:"+msg); }});
    expect(await createUptimeNotice(path,()=>seconds,()=>time)(target)).toBe(first);
    time+=60_000; seconds+=60;
    expect(await createUptimeNotice(path,()=>seconds,()=>time)(target)).toBe(second);
    expect(actions).toEqual(["post","post","remove:"+first]);
    expect(JSON.parse(await readFile(path,"utf8"))).toEqual({channelId:channel,messageId:second});
  } finally { await rm(dir,{recursive:true,force:true}); }
});
test("persists unfinished cleanup, refuses a different channel, and avoids a backlog", async () => {
  const dir = await mkdtemp(join(tmpdir(),"uptime-notice-"));
  try {
    const path=join(dir,"state.json");
    await writeFile(path,JSON.stringify({channelId:channel,messageId:first}));
    const tick = createUptimeNotice(path,()=>0);
    let posts=0, code=50013;
    const removed:string[]=[];
    const target = async () => ({
      id:channel, post:async () => ++posts===1?second:third,
      remove:async (id:string) => {
        removed.push(id);
        if(code) throw Object.assign(Error("mock"),{code});
      }
    });
    await expect(tick(target)).rejects.toThrow();
    await expect(tick(target)).rejects.toThrow();
    await expect(tick(async()=>({...await target(),id:third}))).rejects.toThrow();
    expect(posts).toBe(1);
    expect(JSON.parse(await readFile(path,"utf8"))).toEqual({channelId:channel,messageId:second,previousId:first});
    code=10008;
    expect(await createUptimeNotice(path,()=>0)(target)).toBe(third);
    expect(removed).toEqual([first,first,first,second]);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
test("a failed post leaves the old status in place", async () => {
  const dir = await mkdtemp(join(tmpdir(),"uptime-notice-"));
  try {
    const path=join(dir,"state.json");
    await writeFile(path,JSON.stringify({channelId:channel,messageId:first}));
    const tick=createUptimeNotice(path,()=>0);
    let removed=false;
    await expect(tick(async()=>({id:channel,post:async()=>{throw Error("offline");},remove:async()=>{removed=true;}}))).rejects.toThrow();
    expect(removed).toBe(false);
    expect(JSON.parse(await readFile(path,"utf8")).messageId).toBe(first);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
