import {test,expect,spyOn} from "bun:test";
import {ActivityType} from "discord.js";
import {codeSnippets,codePresence,nextActivity} from "../../src/presence";

test("startup and unknown previous text can draw any roster entry",()=>{
  const random=spyOn(Math,"random");
  try {
    for(const [index,text] of codeSnippets.entries()){
      random.mockReturnValue((index+0.5)/codeSnippets.length);
      expect(nextActivity()).toBe(text);
      expect(nextActivity("not in the active roster")).toBe(text);
    }
  } finally {random.mockRestore();}
});

test("every next-pick slot maps to a different snippet, with no unreachable alternatives",()=>{
  const random=spyOn(Math,"random");
  try {
    for(const [previousIndex,previous] of codeSnippets.entries()){
      const expected=codeSnippets.filter((_,index)=>index!==previousIndex);
      const actual=expected.map((_,rank)=>{
        random.mockReturnValue((rank+0.5)/expected.length);
        return nextActivity(previous);
      });
      expect(actual).toEqual(expected);
    }
  } finally {random.mockRestore();}
});

test("each language variant is distinct, short, and expresses the same message",()=>{
  expect(codeSnippets.length).toBeGreaterThanOrEqual(12);
  expect(new Set(codeSnippets).size).toBe(codeSnippets.length);
  for(const snippet of codeSnippets){
    expect(snippet.trim()).toBe(snippet);
    expect(snippet.length).toBeLessThanOrEqual(64);
    expect(snippet).toMatch(/\bLife is\b|"Life", "is"/);
    expect(snippet).toMatch(/\bgood\b/);
    expect(snippet).not.toMatch(/[\r\n]/);
  }
  // Only the JavaScript and TypeScript examples should parse as TypeScript.
  const transpiler=new Bun.Transpiler({loader:"ts"});
  for(const snippet of codeSnippets.slice(0,2)){
    expect(()=>transpiler.transformSync(snippet)).not.toThrow();
  }
});

test("Discord gets the exact raw code, without quotes or a label in the state",()=>{
  for(const snippet of codeSnippets){
    expect(codePresence(snippet)).toEqual({
      status:"online",
      activities:[{name:"Custom Status",state:snippet,type:ActivityType.Custom}]
    });
  }
});
