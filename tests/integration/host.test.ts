import {test,expect} from "bun:test";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {scanMusic} from "../../src/music-library";
import {musicPresentation} from "../../src/music-presentation";
import {serverStatus} from "../../src/system";
import {dockerStatus,minecraftStatus} from "../../src/docker";
test("live host status",async()=>expect(await serverStatus()).toContain("RAM:"));
test("live docker status",async()=>expect(await dockerStatus()).toContain("minecraft-server"),50000);
test("live minecraft status",async()=>expect(await minecraftStatus()).toContain("State:"),50000);
test("large embedded album art is resized and attached to a track card",async()=>{
  const root=await mkdtemp(join(tmpdir(),"nambot-cover-"));
  const cover=join(root,"fixture.jpg"), file=join(root,"fixture.m4a");
  const ff=(args:string[])=>expect(Bun.spawnSync(["ffmpeg","-nostdin","-v","error",...args]).exitCode).toBe(0);
  try{
    ff(["-f","lavfi","-i","color=c=navy:s=4000x4000","-frames:v","1","-threads","1","-update","1",cover]);
    ff(["-f","lavfi","-i","anullsrc=r=44100:cl=mono","-i",cover,"-map","0:a:0","-map","1:v:0",
      "-t","0.2","-c:a","aac","-c:v","copy","-disposition:v:0","attached_pic",file]);
    await rm(cover);
    const tracks=await scanMusic(root);
    expect(tracks).toHaveLength(1);
    const card=await musicPresentation("search",tracks,{root});
    expect(card.embeds[0]?.image?.url).toBe("attachment://music-cover.jpg");
    const output=card.files?.[0]?.attachment;
    expect(Buffer.isBuffer(output)).toBe(true);
    if(!Buffer.isBuffer(output))throw new Error("Missing cover buffer");
    expect(output.length).toBeLessThanOrEqual(512*1024);
    const probe=Bun.spawnSync(["ffprobe","-v","error","-f","mjpeg","-show_entries","stream=width,height",
      "-of","csv=p=0","-i","pipe:0"],{stdin:output});
    expect(probe.stdout.toString().trim()).toBe("512,512");
  }finally{await rm(root,{recursive:true,force:true});}
},10000);
