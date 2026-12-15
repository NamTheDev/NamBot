import { test, expect } from "bun:test";
import { advance, acknowledge, observe, parseStatus, makeHs2Notice } from "../../src/hs2-monitor";
import type { State, Status } from "../../src/hs2-monitor";
const now=1797304700;
const healthy:Status={version:1,time:now,usb:true,backup:{attempt:now,success:now,result:"success"},verify:{attempt:now,success:now,result:"success"},backup_timer:true,verify_timer:true};
test("strict status validation rejects malformed and stale remote data",()=>{
  expect(parseStatus(JSON.stringify(healthy),now)).toEqual(healthy);
  for(const s of [{...healthy,time:now-400},{...healthy,usb:"true"},{...healthy,backup:{...healthy.backup,success:now+500}}]) expect(()=>parseStatus(JSON.stringify(s),now)).toThrow();
});
test("three failures, one alert, acknowledged recovery, no false backup recovery while unreachable",()=>{
  let s:State={};
  for(let i=0;i<2;i++){s=advance(s,observe(null,now+i),now+i);expect(s.connection?.pending).toBeUndefined();}
  s=advance(s,observe(null,now+2),now+2);
  expect(s.connection?.pending?.reason).toBe("unreachable");
  const id=s.connection?.pending?.id;
  s=advance(s,observe(null,now+3),now+3);expect(s.connection?.pending?.id).toBe(id);
  acknowledge(s,"connection");s=advance(s,observe(null,now+4),now+4);expect(s.connection?.pending).toBeUndefined();
  s=advance(s,observe(healthy,now+5),now+5);expect(s.connection?.pending?.reason).toBe("recovered");
  acknowledge(s,"connection");expect(s.connection?.alerted).toBe(false);
  expect(observe(null,now)).toEqual({connection:"unreachable"});
});
test("detects absent USB, failed and overdue operations, disabled timer",()=>{
  expect(observe({...healthy,usb:false},now).backup).toBe("usb");
  expect(observe({...healthy,backup:{...healthy.backup,result:"failed"}},now).backup).toBe("failed");
  expect(observe({...healthy,backup:{...healthy.backup,success:now-31*3600}},now).backup).toBe("overdue");
  expect(observe({...healthy,verify_timer:false},now).verify).toBe("timer");
  expect(observe(healthy,now)).toEqual({connection:null,backup:null,verify:null});
});
test("fixed safe notice and stable event nonce",()=>{
  const n=makeHs2Notice("backup","failed","hs2-backup-123-failure");
  expect(n.allowed_mentions).toEqual({parse:[]});
  expect(n.nonce).toBe(makeHs2Notice("backup","failed","hs2-backup-123-failure").nonce);
  expect(()=>makeHs2Notice("backup","failed","@everyone")).toThrow();
});
