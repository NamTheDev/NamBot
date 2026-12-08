import {test,expect,spyOn} from "bun:test";
import {activities,nextActivity} from "./presence";

test("startup and each next pick draw from the supported roster",()=>{
  const random=spyOn(Math,"random").mockReturnValue(0);
  try{
    const initial=nextActivity();
    expect(initial).toBe("Meme reset in progress");
    expect(nextActivity(initial)).toBe("Punch and his plush");
    random.mockReturnValue(0.999999);
    expect(nextActivity()).toBe(activities.at(-1)!);
  }finally{random.mockRestore();}
});

test("rotates within curated activities without immediate repeats",()=>{
  let previous:string|undefined;
  for(let n=0;n<50;n++){
    const next=nextActivity(previous);
    expect(activities.includes(next)).toBe(true);
    expect(next).not.toBe(previous);
    previous=next;
  }
});

test("100 distinct, compact, nonempty status lines",()=>{
  expect(activities.length).toBe(100);
  expect(new Set(activities.map(x=>x.trim().toLowerCase())).size).toBe(100);
  expect(activities.every(x=>x.length>0&&x.length<=64&&!/[\r\n]/.test(x))).toBe(true);
});
