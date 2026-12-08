import {test,expect} from "bun:test";
import {mkdtempSync,readFileSync,statSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createLogger} from "../../src/logger";
test("JSONL, permissions, metadata filtering and rotation",()=>{
 const dir=mkdtempSync(join(tmpdir(),"nambot-"));try {
 const output={...console,log:()=>{},warn:()=>{},error:()=>{}};const log=createLogger(dir,1,output);
 const meta={command:"status",token:"secret"};log("info","first",meta);
 const file=join(dir,"log.jsonl");const row=JSON.parse(readFileSync(file,"utf8"));expect(row.command).toBe("status");expect(row.token).toBeUndefined();expect(statSync(file).mode&0o777).toBe(0o600);
 for(let i=0;i<5;i++)log("info","next");expect(existsSync(file+".3")).toBe(true);expect(existsSync(file+".4")).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
