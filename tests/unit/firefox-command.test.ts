import {expect,test} from "bun:test";
import {firefoxTogglePath,togglePrivateFirefox} from "../../src/firefox-command";

test("requires an opt-in absolute helper path and runs only that fixed helper",async()=>{
  const path="/private/firefox-toggle";
  expect(firefoxTogglePath(path)).toBe(path);
  for(const value of [undefined,"","relative/toggle","/bad\0path"]) expect(firefoxTogglePath(value)).toBeNull();
  expect(await togglePrivateFirefox(path,async requested=>{expect(requested).toBe(path);return "Firefox started.\n";})).toBe("Firefox started.");
});

test("an absent helper does not run and raw subprocess errors stay private",async()=>{
  expect(await togglePrivateFirefox("",async()=>{throw Error("must not execute");})).toBe("Firefox toggle is not configured.");
  expect(await togglePrivateFirefox("/private/path",async()=>{throw Error("secret local error");})).toContain("Firefox could not be toggled");
});
