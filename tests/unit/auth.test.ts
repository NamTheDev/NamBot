import {test,expect} from "bun:test";
import {authorized,publicHelpAllowed} from "../../src/auth";
test("production authorization",()=>{
  for(const [user,guild,personal,allowed] of [
    ["owner","guild",undefined,true],["owner",null,"owner",true],["owner","other","owner",true],
    ["other","guild","owner",false],["owner","other",undefined,false],["owner",null,"other",false]
  ] as const) expect(authorized(user,guild,personal,"owner","guild")).toBe(allowed);
});

test("public help permits human users in any matching installed guild only",()=>{
  expect(publicHelpAllowed("archive","archive",null,true,false)).toBe(true);
  expect(publicHelpAllowed("friend","friend",null,true,false)).toBe(true);
  expect(publicHelpAllowed("friend","archive",null,true,false)).toBe(false);
  expect(publicHelpAllowed("friend",undefined,null,true,false)).toBe(false);
  expect(publicHelpAllowed(null,undefined,null,false,false)).toBe(false);
  expect(publicHelpAllowed("friend","friend",null,false,false)).toBe(false);
  expect(publicHelpAllowed("friend","friend","friend",true,false)).toBe(false);
  expect(publicHelpAllowed("friend","friend",null,true,true)).toBe(false);
});
