import { test, expect } from "bun:test";
import { advance, acknowledge, observe, observeReplica, parseStatus, makeHs2Notice } from "../../src/hs2-monitor";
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

test("replica state detects inactive timer, bad status, failed and stale operations",()=>{
  const raw=JSON.stringify({attempt:now,success:now,result:"success"});
  expect(observeReplica(raw,true,now)).toBeNull();
  expect(observeReplica(raw,false,now)).toBe("timer");
  expect(observeReplica(null,true,now)).toBe("overdue");
  expect(observeReplica("{",true,now)).toBe("overdue");
  expect(observeReplica(JSON.stringify({attempt:now,success:now+600,result:"success"}),true,now)).toBe("overdue");
  expect(observeReplica(JSON.stringify({attempt:now,success:now-31*3600,result:"success"}),true,now)).toBe("overdue");
  expect(observeReplica(JSON.stringify({attempt:now,success:now-1,result:"failed"}),true,now)).toBe("failed");
});
test("primary replica notification follows receipt-gated failure and recovery",()=>{
  let s:State={};
  for(let i=0;i<3;i++) s=advance(s,{replica:"failed"},now+i);
  expect(s.replica?.pending?.reason).toBe("failed");
  const event=s.replica?.pending;
  expect(event).toBeDefined();
  expect(makeHs2Notice("replica",event!.reason,event!.id).content).toContain("HomeServer 1");
  acknowledge(s,"replica");
  s=advance(s,{replica:"failed"},now+3);
  expect(s.replica?.pending).toBeUndefined();
  s=advance(s,{replica:null},now+4);
  expect(s.replica?.pending?.reason).toBe("recovered");
  acknowledge(s,"replica");
  expect(s.replica?.alerted).toBe(false);
});

test("manual mode ignores disabled timers, disconnected idle USB and snapshot age, but not failures",()=>{
  const old={attempt:now-900000,success:now-900000,result:"success" as const};
  const manual={...healthy,usb:false,backup_timer:false,verify_timer:false,backup:old,verify:old};
  expect(observe(manual,now,true)).toEqual({connection:null,backup:null,verify:null});
  expect(observe(null,now,true)).toEqual({connection:"unreachable"});
  expect(observe({...manual,backup:{...old,result:"failed"}},now,true).backup).toBe("failed");
  expect(observe({...manual,verify_timer:true},now,true).verify).toBe("unexpected_timer");
  expect(observeReplica(JSON.stringify(old),false,now,true)).toBeNull();
  expect(observeReplica(JSON.stringify({...old,result:"failed"}),false,now,true)).toBe("failed");
  expect(observeReplica(null,false,now,true)).toBe("invalid_status");
  expect(observeReplica(JSON.stringify(old),true,now,true)).toBe("unexpected_timer");
});
