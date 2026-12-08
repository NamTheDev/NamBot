import {test,expect,spyOn} from "bun:test";
import {activities,nextActivity} from "./presence";

test("startup and unknown previous text can draw any roster entry",()=>{
  const random=spyOn(Math,"random");
  try {
    for(const [index,text] of activities.entries()){
      random.mockReturnValue((index+0.5)/activities.length);
      expect(nextActivity()).toBe(text);
      expect(nextActivity("not in the active roster")).toBe(text);
    }
  } finally {random.mockRestore();}
});

test("every next-pick slot maps to a different line, with no unreachable alternatives",()=>{
  const random=spyOn(Math,"random");
  try {
    for(const [previousIndex,previous] of activities.entries()){
      const expected=activities.filter((_,index)=>index!==previousIndex);
      const actual=expected.map((_,rank)=>{
        random.mockReturnValue((rank+0.5)/expected.length);
        return nextActivity(previous);
      });
      expect(actual).toEqual(expected);
    }
  } finally {random.mockRestore();}
});

test("the local roster has at least two distinct, compact, nonempty lines",()=>{
  expect(activities.length).toBeGreaterThanOrEqual(2);
  expect(new Set(activities.map(text=>text.trim().toLowerCase())).size).toBe(activities.length);
  expect(activities.every(text=>text===text.trim()&&text.length>0&&text.length<=64&&!/[\r\n]/.test(text))).toBe(true);
});

test("retired meme lines are absent from the active roster",()=>{
  const active=new Set<string>(activities);
  for(const retired of ["Punch and his plush","Fruit Love Island","Erm, what the sigma?","Emotional damage"]){
    expect(active.has(retired)).toBe(false);
  }
});
