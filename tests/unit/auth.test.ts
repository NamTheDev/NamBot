import {test,expect} from "bun:test";
import {authorized} from "../../src/auth";
test("production authorization",()=>{
  for(const [user,guild,personal,allowed] of [
    ["owner","guild",undefined,true],["owner",null,"owner",true],["owner","other","owner",true],
    ["other","guild","owner",false],["owner","other",undefined,false],["owner",null,"other",false]
  ] as const) expect(authorized(user,guild,personal,"owner","guild")).toBe(allowed);
});
