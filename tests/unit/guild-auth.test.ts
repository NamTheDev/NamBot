import {expect,test} from "bun:test";
import {guildMembers,guildCommandAllowed} from "../../src/auth";
test("legacy guild allowlist helper requires configured members and matching installation",()=>{
 const owner="123456789000000001",friend="123456789000000002",guild="123456789000000003";
 const members=guildMembers(owner,owner+","+friend);
 expect(guildCommandAllowed(friend,members,guild,guild,guild)).toBe(true);
 expect(guildCommandAllowed("other",members,guild,guild,guild)).toBe(false);
 expect(guildCommandAllowed(owner,members,null,guild,guild)).toBe(false);
 expect(guildCommandAllowed(owner,members,guild,guild,undefined)).toBe(false);
 expect(()=>guildMembers(owner,friend)).toThrow();
});
