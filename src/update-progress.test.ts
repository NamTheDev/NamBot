import { expect,test } from "bun:test";
import { createProgressReply,readProgress } from "./update-progress";

test("only current invocation's fixed stage messages can reach Discord",()=>{
  const token="0123456789abcdef0123", other="0123456789abcdef0124";
  const seen=new Set<string>();
  const raw=[
    "NAMBOT_PROGRESS "+token+" preflight",
    "NAMBOT_PROGRESS "+other+" arch",
    "NAMBOT_PROGRESS "+token+" arch secret",
    "NAMBOT_PROGRESS "+token+" constructor",
    "NAMBOT_PROGRESS "+token+" jellyfin-pull",
    "NAMBOT_PROGRESS "+token+" jellyfin-pull",
    "some raw package output with a secret",
  ].join("\n");
  expect(readProgress(raw,token,seen)).toEqual(["Checking update and reboot permissions.","Jellyfin: pulling the current image."]);
  expect(readProgress(raw,token,seen)).toEqual([]);
});
test("edits one bounded recent log and skips expired interaction replies",async()=>{
  const sent:string[]=[];
  let now=0;
  const report=createProgressReply(async x=>{sent.push(x);},0,()=>now);
  await report("Starting");
  await report("Docker");
  expect(sent.at(-1)).toContain("Starting\nDocker");
  for(let i=0;i<10;i++) await report(String(i)+"x".repeat(350));
  expect(sent.at(-1)!.length).toBeLessThanOrEqual(1900);
  expect(sent.at(-1)).not.toContain("Starting");
  const n=sent.length;
  now=14*60_000+30_000;
  await report("scheduled");
  expect(sent).toHaveLength(n);
});
