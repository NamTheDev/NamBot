import { expect, test } from "bun:test";
import { createFunnelList } from "../../src/funnel-command";
const keep="test.tail123.ts.net:10000";
const config=(isPublic:boolean, proxy="http://127.0.0.1:5820") => JSON.stringify({
  TCP:{10000:{HTTPS:true},8445:{HTTPS:true}},
  Web:{[keep]:{Handlers:{"/":{Proxy:proxy}}}, "test.tail123.ts.net:8445":{Handlers:{"/":{Proxy:"http://127.0.0.1:5830"}}}},
  AllowFunnel:isPublic?{[keep]:true}:{},
});
test("lists public routes but not private apps, using only a read",async()=>{
  const list=createFunnelList(async args=>{expect(args).toEqual(["funnel","status","--json"]);return config(true);});
  expect(await list()).toBe("Keep API: https://"+keep);
});
test("does not label a drifted proxy as Keep",async()=>{
  const list=createFunnelList(async()=>config(true,"http://127.0.0.1:5830"));
  expect(await list()).toBe("https://"+keep);
});
test("reports an empty or unreadable route list without making changes",async()=>{
  expect(await createFunnelList(async()=>config(false))()).toBe("No public Funnel routes.");
  expect(await createFunnelList(async()=>"{")()).toBe("Couldn’t read Funnel status.");
});
