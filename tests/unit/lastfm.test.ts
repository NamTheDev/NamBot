import {expect,test} from "bun:test";
import {LastFmAccounts,scrobbleThreshold,signature} from "../../src/lastfm";
import type {Track} from "../../src/music-library";
import {createHash,randomBytes} from "node:crypto";
test("Last.fm API signature sorts and excludes format",()=>{
  expect(signature({method:"auth.getSession",token:"abc",api_key:"key",format:"json"},"secret")).toBe(createHash("md5").update("api_keykeymethodauth.getSessiontokenabcsecret").digest("hex"));
});
test("account linking is opt-in with encrypted per-user credentials and disconnection",()=>{
  const s=new LastFmAccounts(":memory:",randomBytes(32));
  s.link("a","Alice","a".repeat(32));
  expect(s.get("a")?.enabled).toBe(0);
  expect(s.get("a")?.session).not.toContain("a".repeat(32));
  expect(s.key(s.get("a")!)).toBe("a".repeat(32));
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
