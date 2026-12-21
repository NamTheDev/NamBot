import {describe,expect,test} from "bun:test";
import { Rules, mayConfigure } from "../../src/autoresponse";
describe("autoresponse",()=>{
  test("exact trimmed case insensitive, guild-isolated and CRUD",()=>{
    const r=new Rules(":memory:");
    r.add("a","Hello","hi");r.add("b","hello","bye");
    expect(r.match("a"," HELLO ")).toBe("hi");
    expect(r.match("b","hello")).toBe("bye");
    expect(r.match("a","hello there")).toBeUndefined();
    expect(r.match("c","hello")).toBeUndefined();
    expect(()=>r.add("a","hello","dup")).toThrow();
    const rule=r.list("a")[0]!;
    expect(()=>r.remove("b",rule.id,rule.revision)).toThrow();
    r.edit("a",rule.id,rule.revision,"hey","yo");
    expect(r.match("a","hello")).toBeUndefined();
    expect(r.match("a","hey")).toBe("yo");
    expect(()=>r.remove("a",rule.id,rule.revision)).toThrow();
    r.remove("a",rule.id,rule.revision+1);
    expect(r.list("a")).toHaveLength(0);
    expect(r.match("b","hello")).toBe("bye");
    r.close();
  });
  test("bounds and authorization",()=>{
    const r=new Rules(":memory:");
    expect(()=>r.add("a","","hi")).toThrow();
    expect(()=>r.add("a","hi","x".repeat(251))).toThrow();
    for(let n=0;n<10;n++)r.add("a",String(n),"ok");
    expect(()=>r.add("a","extra","ok")).toThrow();
    expect(mayConfigure("nam","a","a",["nam","friend"])).toBe(true);
    expect(mayConfigure("friend","b","b",["nam","friend"])).toBe(true);
    expect(mayConfigure("other","a","a",["nam","friend"])).toBe(false);
    expect(mayConfigure("nam","a","b",["nam"])).toBe(false);
    expect(mayConfigure("nam",null,undefined,["nam"])).toBe(false);
    r.close();
  });
});
