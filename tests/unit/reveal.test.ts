import {test,expect} from "bun:test";
import {RevealStore} from "../../src/reveal";
test("bound to user and channel; exact snapshot; single use",()=>{
 const s=new RevealStore();const parts=["one","two"];const k=s.add("title",parts,"c","u");parts[0]="changed";
 expect(s.take(k,"wrong","u")).toBeUndefined();expect(s.take(k,"c","wrong")).toBeUndefined();
 expect(s.take(k,"c","u")?.parts).toEqual(["one","two"]);expect(s.take(k,"c","u")).toBeUndefined();
});
test("expiry and capacity",()=>{
 let now=0;const s=new RevealStore(()=>now,2,10);
 const a=s.add("a",[],"c","u");const b=s.add("b",[],"c","u");s.add("c",[],"c","u");
 expect(s.take(a,"c","u")).toBeUndefined();now=11;s.cleanup();expect(s.take(b,"c","u")).toBeUndefined();
});
test("expired entry rejected without cleanup",()=>{let n=0;const s=new RevealStore(()=>n,100,10);const k=s.add("a",[],"c","u");n=11;expect(s.take(k,"c","u")).toBeUndefined();});
