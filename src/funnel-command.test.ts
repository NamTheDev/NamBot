import { expect, test } from "bun:test";
import { createFunnelControl, funnelCommand } from "./funnel-command";
const keep="test.tail123.ts.net:10000";
const config=(isPublic:boolean, proxy="http://127.0.0.1:5820") => JSON.stringify({
  TCP:{10000:{HTTPS:true},8445:{HTTPS:true}},
  Web:{[keep]:{Handlers:{"/":{Proxy:proxy}}}, "test.tail123.ts.net:8445":{Handlers:{"/":{Proxy:"http://127.0.0.1:5830"}}}},
  AllowFunnel:isPublic?{[keep]:true}:{},
});
test("lists public routes but not private apps",async()=>{
  const dispatch=createFunnelControl(async a=>{expect(a).toEqual(["funnel","status","--json"]);return config(true);},async()=>{throw Error("no mutations");});
  expect(await dispatch("list")).toBe("Keep API: https://"+keep);
});
test("toggles only the pinned target, in both directions",async()=>{
  for(const initial of [true,false]) {
    let live=initial;
    const dispatch=createFunnelControl(async()=>config(live),async a=>{
      expect(a).toEqual([initial?"serve":"funnel","--bg","--https=10000","http://127.0.0.1:5820"]);
      live=!live; return "";
    });
    expect(await dispatch("toggle","keep")).toContain(initial?"tailnet-only":"is public");
  }
});
test("rejects unapproved services, drift and unverified changes",async()=>{
  let changes=0;
  const drift=createFunnelControl(async()=>config(true,"http://127.0.0.1:5830"),async()=>{changes++;return "";});
  expect(await drift("toggle","vaultwarden")).toContain("isn’t approved");
  expect(await drift("toggle","keep")).toContain("Nothing changed");
  expect(changes).toBe(0);
  const stuck=createFunnelControl(async()=>config(true),async()=> "");
  expect(await stuck("toggle","keep")).toContain("Couldn’t verify");
  expect(funnelCommand.toJSON().options?.map(x=>x.name)).toEqual(["list","toggle"]);
});
