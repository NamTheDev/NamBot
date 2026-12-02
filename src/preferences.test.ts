import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEphemeral, toggleEphemeral } from "./preferences";
test("visibility defaults private, persists toggles and fails closed",()=>{
 const dir=mkdtempSync(join(tmpdir(),"nambot-"));
 try {
  const p=join(dir,"preferences.json");
  expect(readEphemeral(p)).toBe(true);
  expect(toggleEphemeral(p)).toBe(false);
  expect(readEphemeral(p)).toBe(false);
  expect(toggleEphemeral(p)).toBe(true);
  writeFileSync(p,"invalid");
  expect(readEphemeral(p)).toBe(true);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
