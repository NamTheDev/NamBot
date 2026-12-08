import {test,expect} from "bun:test";
import {Cooldowns} from "../../src/cooldown";
test("cooldowns are independent and rejected requests do not extend them",()=>{
 let now=100;const c=new Cooldowns(()=>now);
 expect(c.take("status")).toBe(0);expect(c.take("status")).toBe(5000);
 expect(c.take("mc")).toBe(0);expect(c.take("mc")).toBe(10000);
 now+=5000;expect(c.take("status")).toBe(0);expect(c.take("mc")).toBe(5000);
});
