import { expect, test } from "bun:test";
import { parseConfig } from "../../src/config";
const valid = {OWNER_ID:"223456789012345678",GUILD_ID:"323456789012345678"};
test("valid IDs retain full precision",()=>expect(parseConfig(valid)).toEqual(valid));
test("reject missing or numeric IDs",()=>{
  expect(()=>parseConfig({...valid,OWNER_ID:123})).toThrow();
  expect(()=>parseConfig({...valid,OWNER_ID:""})).toThrow();
  expect(()=>parseConfig(null)).toThrow();
});

test("accepts only an absolute signing-key path; ignores retired friend access",()=>{
  expect(parseConfig({...valid,KEEP_CODE_FRIEND_ID:"333333333333333333",KEEP_CODE_SIGNING_KEY_FILE:"/private/code"}))
    .toEqual({...valid,KEEP_CODE_SIGNING_KEY_FILE:"/private/code"});
  expect(parseConfig({...valid,KEEP_CODE_FRIEND_ID:"333333333333333333"})).toEqual(valid);
  expect(()=>parseConfig({...valid,KEEP_CODE_SIGNING_KEY_FILE:"private/code"})).toThrow();
});
