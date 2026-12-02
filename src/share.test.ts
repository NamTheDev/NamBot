import { test, expect } from "bun:test";
import { publicSummary } from "./share";
test("public summary is fixed and rejects arbitrary content",()=>{
  expect(publicSummary("server")).toBe("🖥️ Homeserver is online and responding.");
  expect(publicSummary("secret-token")).toBeUndefined();
  expect(publicSummary("__proto__")).toBeUndefined();
});
