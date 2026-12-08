import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface VoiceControlPreference {
  enabled(): boolean;
  setEnabled(value:boolean): boolean;
}

// The new action-taking control requires explicit opt-in. Retired suggestion settings are ignored.
export function voiceControlPreference(file:string,owner:string):VoiceControlPreference {
  // A configured owner change must not inherit the previous person's direct-action consent.
  const key=createHash("sha256").update(owner).digest("hex")+":";
  let enabled=false;
  try {
    const info=lstatSync(file);
    enabled=info.isFile()&&!(info.mode&0o077)&&readFileSync(file,"utf8")===key+"on\n";
  } catch {}
  return {
    enabled:()=>enabled,
    setEnabled(value){
      if(!value)enabled=false;
      const dir=dirname(file), temp=join(dir,".voice-control-"+randomBytes(6).toString("hex"));
      let created=false;
      try {
        mkdirSync(dir,{recursive:true,mode:0o700});
        writeFileSync(temp,key+(value?"on\n":"off\n"),{flag:"wx",mode:0o600});
        created=true;
        renameSync(temp,file);
        enabled=value;
        return true;
      } catch {
        if(created)try{unlinkSync(temp);}catch{}
        return false;
      }
    },
  };
}
