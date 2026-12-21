import {expect,test} from "bun:test";
import {LastFmAccounts,scrobbleThreshold,authorizationUrl} from "../../src/lastfm";
import type {Track} from "../../src/music-library";
test("authorization URL accepts only Last.fm and upgrades HTTPS",()=>{
  expect(authorizationUrl("Last.fm authentication URL: http://www.last.fm/api/auth/?api_key=k&token=t\n")).toBe("https://www.last.fm/api/auth/?api_key=k&token=t");
  expect(authorizationUrl("Last.fm authentication URL: https://evil.example/api/auth/?api_key=k&token=t")).toBeUndefined();
  expect(authorizationUrl("Last.fm authentication URL: https://www.last.fm/api/auth/?api_key=k")).toBeUndefined();
});
test("account linking is opt-in with isolated per-user session references and disconnection",()=>{
  const s=new LastFmAccounts(":memory:");
  s.link("a","Alice","a".repeat(32));
  expect(s.get("a")?.enabled).toBe(0);
  expect(s.get("a")?.session).toBe("a".repeat(32));
  expect(()=>s.link("z","Z","../bad")).toThrow();
  expect(s.get("b")).toBeNull();
  expect(()=>s.link("b","ALICE","b".repeat(32))).toThrow();
  const revision=s.get("a")?.revision;
  s.enabled("a",true);
  expect(s.get("a")?.enabled).toBe(1);
  expect(s.get("a")?.revision).not.toBe(revision);
  s.unlink("a");expect(s.get("a")).toBeNull();s.close();
});
test("scrobble threshold uses verified YouTube metadata and Last.fm duration rule",()=>{
  const t={source:"youtube",artist:"Artist",title:"Track",durationSeconds:180} as Track;
  expect(scrobbleThreshold(t)).toBe(90000);
  expect(scrobbleThreshold({...t,durationSeconds:600})).toBe(240000);
  expect(scrobbleThreshold({...t,durationSeconds:30})).toBeUndefined();
  expect(scrobbleThreshold({...t,source:"jellyfin"})).toBeUndefined();
  expect(scrobbleThreshold({...t,artist:undefined})).toBeUndefined();
});

import {LastFm,LastFmClient} from "../../src/lastfm";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {VoiceChatTarget} from "../../src/music-voice";
test("only the opted-in continuously listening user receives a scrobble",async()=>{
  const root=mkdtempSync(join(tmpdir(),"nambot-lastfm-test-"));
  const path=join(root,"accounts.sqlite");
  const accounts=new LastFmAccounts(path);
  for(const [user,name] of [["a","Alice"],["b","Bob"],["c","Carol"]] as const){accounts.link(user,name,(user.repeat(32)));if(user!=="c")accounts.enabled(user,true);}
  accounts.close();
  const sent:string[]=[];
  class FakeClient extends LastFmClient {
    override get ready(){return true;}
    override async send(method:"track.updateNowPlaying"|"track.scrobble",a:{name:string}){sent.push(method+":"+a.name);}
  }
  const fm=new LastFm(path,new FakeClient(root,join(root,"sessions")));
  const users=new Set(["a","b","c"]);
  const chat={guild:"g",channel:"v",valid:()=>true} as VoiceChatTarget;
  const track={source:"youtube",artist:"Artist",title:"Track",durationSeconds:60} as Track;
  let elapsed=0;
  try{
    fm.begin(track,chat,()=>elapsed,()=>users);
    users.delete("b");fm.voiceChanged("g","b",null,false);
    elapsed=30000;
    await new Promise(resolve=>setTimeout(resolve,1600));
    expect(sent.filter(x=>x.startsWith("track.scrobble"))).toEqual(["track.scrobble:Alice"]);
  }finally{fm.shutdown();rmSync(root,{recursive:true,force:true});}
});
