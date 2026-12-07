import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createUptimeNotice } from "./uptime-notice";

const channel = "111111111111111111", id = "222222222222222222", next = "333333333333333333";
test("posts once, then edits the same message even after a process restart", async () => {
  const dir = await mkdtemp(join(tmpdir(),"uptime-notice-"));
  try {
    const path = join(dir,"state.json");
    let time=100_000, seconds=3600, posts=0, edits=0;
    const target = async () => ({id:channel, post:async (content:string) => {
      posts++; expect(content).toContain("Uptime: 1h"); return id;
    },edit:async (msg:string,content:string) => {
      edits++; expect(msg).toBe(id); expect(content).toContain("Uptime: 1h 1m");
      expect(content).toContain("<t:160:R>");
    }});
    expect(await createUptimeNotice(path,()=>seconds,()=>time)(target)).toBe(id);
    time+=60_000; seconds+=60;
    expect(await createUptimeNotice(path,()=>seconds,()=>time)(target)).toBe(id);
    expect([posts,edits]).toEqual([1,1]);
    expect(JSON.parse(await readFile(path,"utf8"))).toEqual({channelId:channel,messageId:id});
  } finally { await rm(dir,{recursive:true,force:true}); }
});
test("recreates missing messages but not on access failures or a destination change", async () => {
  const dir = await mkdtemp(join(tmpdir(),"uptime-notice-"));
  try {
    const tick = createUptimeNotice(join(dir,"state.json"),()=>0);
    let posts=0, code=50013;
    const target = async () => ({
      id:channel, post:async () => ++posts===1?id:next,
      edit:async () => { throw Object.assign(Error("mock"),{code}); },
    });
    await tick(target);
    await expect(tick(target)).rejects.toThrow();
    await expect(tick(async()=>({...await target(),id:next}))).rejects.toThrow();
    expect(posts).toBe(1);
    code=10008;
    expect(await tick(target)).toBe(next);
    expect(posts).toBe(2);
  } finally { await rm(dir,{recursive:true,force:true}); }
});
