import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface OwnerVoicePreference {
  enabled(): boolean;
  disable(): boolean;
}

// Explicit local owner authorization only. A marker stores no identity or voice data.
export function ownerVoicePreference(configured:boolean, marker:string):OwnerVoicePreference {
  let disabled=false;
  function enabled(){
    if(!configured||disabled)return false;
    try{lstatSync(marker);return false;}
    catch(error){return (error as NodeJS.ErrnoException).code==="ENOENT";}
  }
  function disable(){
    disabled=true;
    if(!configured)return true;
    try{
      mkdirSync(dirname(marker),{recursive:true,mode:0o700});
      writeFileSync(marker,"disabled\n",{flag:"wx",mode:0o600});
      return true;
    }catch(error){return (error as NodeJS.ErrnoException).code==="EEXIST";}
  }
  return {enabled,disable};
}
