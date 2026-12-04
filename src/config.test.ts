import { expect, test } from "bun:test";
import { parseConfig } from "./config";
const valid = {CHANNEL_ID:"123456789012345678",OWNER_ID:"223456789012345678",GUILD_ID:"323456789012345678"};
test("valid IDs retain full precision",()=>expect(parseConfig(valid)).toEqual(valid));
test("reject missing or numeric IDs",()=>{
  expect(()=>parseConfig({...valid,CHANNEL_ID:123})).toThrow();
  expect(()=>parseConfig({...valid,OWNER_ID:""})).toThrow();
  expect(()=>parseConfig(null)).toThrow();
});
