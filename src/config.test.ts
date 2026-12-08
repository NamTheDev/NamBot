import { expect, test } from "bun:test";
import { parseConfig } from "./config";
const valid = {OWNER_ID:"223456789012345678",GUILD_ID:"323456789012345678"};
test("valid IDs retain full precision",()=>expect(parseConfig(valid)).toEqual(valid));
test("reject missing or numeric IDs",()=>{
  expect(()=>parseConfig({...valid,OWNER_ID:123})).toThrow();
  expect(()=>parseConfig({...valid,OWNER_ID:""})).toThrow();
  expect(()=>parseConfig(null)).toThrow();
});

test("requires an exact distinct friend ID and absolute path to opt into Keep",()=>{
  const base={OWNER_ID:"111111111111111111",GUILD_ID:"222222222222222222"};
  expect(parseConfig({...base,KEEP_CODE_FRIEND_ID:"333333333333333333",KEEP_CODE_SIGNING_KEY_FILE:"/private/code"})).toMatchObject({KEEP_CODE_FRIEND_ID:"333333333333333333"});
  expect(()=>parseConfig({...base,KEEP_CODE_FRIEND_ID:"333333333333333333"})).toThrow();
  expect(()=>parseConfig({...base,KEEP_CODE_FRIEND_ID:base.OWNER_ID,KEEP_CODE_SIGNING_KEY_FILE:"/private/code"})).toThrow();
});
