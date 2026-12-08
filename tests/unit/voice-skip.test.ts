import { expect, test } from "bun:test";
import { voiceSkip, type VoiceSkipState } from "../../src/voice-skip";
const fixture: VoiceSkipState = { requesterId:"owner", ownerId:"owner", channelId:"channel",
  listeningChannelId:"channel", trackGeneration:42, armedUntil:2000 };
const now = () => 1000;
test("only the exact first phrase can directly skip", async () => {
  expect(await voiceSkip(" Skip   this song. ",()=>fixture,undefined,now)).toBe("skip");
  for(const text of ["skip","don't skip this song","can you skip this song?",""]) {
    expect(await voiceSkip(text,()=>fixture,undefined,now)).toBe("no-action");
  }
});
test("model output needs confirmation and a still-current session", async () => {
  expect(await voiceSkip("next track",()=>fixture,async()=> "skip",now)).toBe("confirm-skip");
  expect(await voiceSkip("next track",()=>fixture,async()=> "reboot",now)).toBe("no-action");
  let s = fixture;
  expect(await voiceSkip("next track",()=>s,async()=>{s={...s,trackGeneration:43};return "skip"},now)).toBe("no-action");
});
test("nonowners, expired sessions, and other channels fail closed", async () => {
  for(const s of [{...fixture,requesterId:"other"},{...fixture,armedUntil:1000},
    {...fixture,channelId:"other"},{...fixture,trackGeneration:0}]) {
    expect(await voiceSkip("skip this song",()=>s,undefined,now)).toBe("no-action");
  }
});
