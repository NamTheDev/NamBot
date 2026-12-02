import {test,expect} from "bun:test";
import {activities,nextActivity} from "./presence";
test("rotates within curated activities without immediate repeats",()=>{
 let previous: string | undefined;
 for(let n=0;n<50;n++){const next=nextActivity(previous);expect(activities.includes(next)).toBe(true);expect(next).not.toBe(previous);previous=next;}
});
test("100 unique nonempty phrases",()=>{expect(activities.length).toBe(100);expect(new Set(activities).size).toBe(100);expect(activities.every(x=>x.trim().length>0)).toBe(true);});
