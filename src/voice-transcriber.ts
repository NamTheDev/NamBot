import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { mkdtemp, readFile, rm, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { muxOpus, pcmToWav } from "./voice-audio";

function run(exe:string,args:string[],input:Buffer,ms:number,max:number,signal:AbortSignal):Promise<Buffer>{
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const p=spawn(exe,args,{stdio:["pipe","pipe","ignore"]});
    const chunks:Buffer[]=[];
    let n=0,settled=false;
    const finish=(ok:boolean)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);signal.removeEventListener("abort",abort);
      if(ok)resolve(Buffer.concat(chunks,n));
      else {p.kill("SIGKILL");reject(new Error("Voice runtime unavailable"));}
    };
    const abort=()=>finish(false);
    const timer=setTimeout(abort,ms);
    signal.addEventListener("abort",abort,{once:true});
    p.on("error",abort).on("close",code=>finish(code===0&&!signal.aborted));
    p.stdin.on("error",()=>{});
    p.stdout.on("data",(buf:Buffer)=>{
      n+=buf.length;if(n>max){abort();return;}chunks.push(buf);
    });
    if(signal.aborted)abort();else p.stdin.end(input);
  });
}

export class VoiceTranscriber {
  private readonly whisper: string;
  private readonly weights: string;
  constructor(root=join(homedir(),".local","opt","nambot-voice")){
    this.whisper=join(root,"bin","whisper-cli");
    this.weights=join(root,"models","ggml-base.en-q5_1.bin");
  }
  get available(){
    try{accessSync(this.whisper,constants.X_OK);accessSync(this.weights,constants.R_OK);return true;}
    catch{return false;}
  }
  async transcribe(packets:readonly Buffer[],signal:AbortSignal):Promise<string>{
    const pcm=await run("/usr/bin/ffmpeg",["-nostdin","-loglevel","error","-f","ogg","-i","pipe:0",
      "-ac","1","-ar","16000","-c:a","pcm_s16le","-f","s16le","pipe:1"],muxOpus(packets),3000,128_000,signal);
    if((await statfs("/dev/shm")).type!==0x01021994)throw new Error("RAM-only audio storage unavailable");
    const dir=await mkdtemp("/dev/shm/nambot-voice.");
    const input=join(dir,"clip.wav"), stem=join(dir,"text");
    try{
      await writeFile(input,pcmToWav(pcm),{mode:0o600,flag:"wx"});
      await run(this.whisper,["-m",this.weights,"-ng","-t","2","-l","en","-nt",
        "-ac","224","--prompt","Music playback and song titles.","-bs","1","-bo","1","-nf","-otxt","-of",stem,"-f",input],Buffer.alloc(0),10_000,2048,signal);
      signal.throwIfAborted();
      return (await readFile(stem+".txt","utf8")).trim().replace(/\r/g,"");
    }finally{await rm(dir,{recursive:true,force:true});}
  }
}
