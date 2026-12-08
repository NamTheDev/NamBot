import {test,expect,spyOn} from "bun:test";
import {activities,activities2026,nextActivity} from "./presence";

test("startup and each next pick draw from the supported roster",()=>{
  const random=spyOn(Math,"random").mockReturnValue(0);
  try{
    const initial=nextActivity();
    expect(initial).toBe(activities[0]);
    expect(nextActivity(initial)).toBe(activities[1]);
    random.mockReturnValue(0.999999);
    expect(nextActivity()).toBe(activities.at(-1)!);
  }finally{random.mockRestore();}
});

test("rotates within curated activities without immediate repeats",()=>{
  let previous:string|undefined;
  for(let n=0;n<50;n++){
    const next=nextActivity(previous);
    expect(activities.includes(next)).toBe(true);
    expect(next).not.toBe(previous);
    previous=next;
  }
});

test("100 distinct, compact, nonempty status lines",()=>{
  expect(activities.length).toBe(100);
  expect(new Set(activities.map(x=>x.trim().toLowerCase())).size).toBe(100);
  expect(activities.every(x=>x.length>0&&x.length<=64&&!/[\r\n]/.test(x))).toBe(true);
});

test("each 2026 status has a dated origin record and a standalone database link", async () => {
  const doc = await Bun.file(new URL("../docs/status-sources.md", import.meta.url)).text();
  const records = doc.split("## Removed from the 2026 batch")[0]!.split("\n").filter(line => /^\| .+ \| 2026-\d{2}-\d{2} \|/.test(line));
  expect(activities2026).toHaveLength(10);
  expect(records.map(line => line.split(" | ")[0]!.slice(2))).toEqual([...activities2026]);
  for (const record of records) expect(record).toMatch(/https:\/\/(?:knowyourmeme\.com|meme\.com)\/memes\//);
});
