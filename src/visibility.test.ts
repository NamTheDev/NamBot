import { test, expect } from "bun:test";
import { isPrivate } from "./visibility";
test("guild-only installation is public; user or ambiguous installation is private",()=>{
 expect(isPrivate("guild","guild",undefined)).toBe(false);
 expect(isPrivate("guild",undefined,"owner")).toBe(true);
 expect(isPrivate("guild","guild","owner")).toBe(true);
 expect(isPrivate(null,"0",undefined)).toBe(true);
 expect(isPrivate("guild",undefined,undefined)).toBe(true);
});
