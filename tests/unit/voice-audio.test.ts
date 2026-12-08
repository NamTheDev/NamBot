import { expect,test } from "bun:test";
import { Readable } from "node:stream";
import { captureOpus, muxOpus, opusSamples, pcmToWav } from "../../src/voice-audio";

const packet=Buffer.from([0xf8,0xff,0xfe]);
test("archive framing and sample durations are bounded",()=>{
  expect(opusSamples(packet)).toBe(960);
  expect(()=>opusSamples(Buffer.from([3]))).toThrow();
  expect(()=>muxOpus(Array.from({length:201},()=>packet))).toThrow();
  const ogg=muxOpus([packet]);
  expect(ogg.subarray(0,4).toString()).toBe("OggS");
  expect(ogg.includes("OpusHead")).toBe(true);
  const wave=pcmToWav(Buffer.alloc(1600));
  expect(wave.readUInt32LE(24)).toBe(16000);expect(wave.readUInt32LE(40)).toBe(1600);
});
test("recv only a bounded complete utterance, never one after invalidation",async()=>{
  const packets=Array.from({length:24},()=>packet);
  const signal=new AbortController().signal;
  expect((await captureOpus(Readable.from(packets),()=>true,signal))?.length).toBe(24);
  expect(await captureOpus(Readable.from(packets),()=>false,signal)).toBeUndefined();
  expect((await captureOpus(Readable.from(packets.slice(0,13)),()=>true,signal))?.length).toBe(13);
  expect(await captureOpus(Readable.from(packets.slice(0,12)),()=>true,signal)).toBeUndefined();
  expect(await captureOpus(Readable.from(Array.from({length:201},()=>packet)),()=>true,signal)).toBeUndefined();
  let n=0;
  expect(await captureOpus(Readable.from(packets),()=>++n<5,signal)).toBeUndefined();
});
