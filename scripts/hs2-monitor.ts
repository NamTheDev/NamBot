import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile, rename } from "node:fs/promises";
import { REST, Routes } from "discord.js";
import type { RESTGetAPIChannelResult, RESTPostAPIChannelMessageResult } from "discord.js";
import { loadConfig } from "../src/config";
import { deliverMaintenanceNotice } from "../src/maintenance-notice";
import { acknowledge, advance, checks, makeHs2Notice, observe, observeReplica, parseStatus } from "../src/hs2-monitor";
import type { State, Status } from "../src/hs2-monitor";

const run=promisify(execFile);
const dir=join(homedir(),".local/state/hs2-monitor");
const file=join(dir,"state.json");
async function save(s:State){ await writeFile(file+".tmp",JSON.stringify(s)+"\n",{mode:0o600}); await rename(file+".tmp",file); }
async function deliver(notice: ReturnType<typeof makeHs2Notice>) {
  const {GUILD_ID}=await loadConfig();
  const token=Bun.env.DISCORD_TOKEN, channel=Bun.env.SERVER_UPDATE_CHANNEL_ID;
  if(!token||!channel) throw Error("Not configured");
  const rest=new REST({retries:0,timeout:10000}).setToken(token);
  return deliverMaintenanceNotice(notice,GUILD_ID,channel,async id=>{
    const r=await rest.get(Routes.channel(id)) as RESTGetAPIChannelResult;
    return {id:r.id,type:r.type,guild_id:"guild_id" in r?r.guild_id:undefined};
  },async(id,body)=>await rest.post(Routes.channelMessages(id),{body}) as RESTPostAPIChannelMessageResult);
}
try {
  const now=Math.floor(Date.now()/1000);
  if(Bun.argv[2]==="--test-delivery" && Bun.argv.length===3) {
    const notice=makeHs2Notice("connection","recovered",`hs2-connection-${now}-test`);
    notice.content="**HomeServer 2 — Recovery monitoring test**\nSynthetic notification; no real outage. Delivery check only.";
    console.log("Confirmed Discord receipt:",await deliver(notice));
  } else {
    if(Bun.argv.length!==2) throw Error("Unexpected arguments");
    let status:Status|null=null;
    try {
      const r=await run("/usr/bin/ssh",["-o","BatchMode=yes","-o","ConnectTimeout=4","-o","UserKnownHostsFile="+join(dir,"known_hosts"),"-o","StrictHostKeyChecking=yes","-o","IdentitiesOnly=yes","-i",join(dir,"identity"),"hs2-monitor@acerboy404.tailbf4657.ts.net","status"],{timeout:10000,maxBuffer:4096});
      status=parseStatus(r.stdout,now);
    } catch { /* no remote output or private details in logs */ }
    let state:State={};
    try { state=JSON.parse(await readFile(file,"utf8")); }
    catch(e:any) { if(e?.code!=="ENOENT") throw e; }
    let replicaRaw:string|null=null;
    let replicaTimer=false;
    try {
      replicaRaw=await readFile(join(homedir(),".local/state/hs1-replication/status.json"),"utf8");
    } catch { /* Missing or unreadable status is not healthy. */ }
    try {
      const r=await run("/usr/bin/systemctl",["--user","is-active","hs1-replicate.timer"],{timeout:4000,maxBuffer:1024});
      replicaTimer=r.stdout.trim()==="active";
    } catch { /* Inactive or unavailable timer is not healthy. */ }
    const manualOnly = Bun.env.RECOVERY_MANUAL_ONLY === "1";
    state=advance(state,{...observe(status,now,manualOnly),replica:observeReplica(replicaRaw,replicaTimer,now,manualOnly)},now);
    await save(state);
    for(const check of checks){
      const pending=state[check]?.pending;
      if(!pending) continue;
      const receipt=await deliver(makeHs2Notice(check,pending.reason,pending.id));
      acknowledge(state,check);
      await save(state);
      console.log("Confirmed recovery monitoring receipt:",receipt);
    }
    console.log("HomeServer 2 status:",status?"authenticated":"unavailable");
  }
} catch { console.error("Recovery monitoring could not complete; pending delivery retained when available."); process.exitCode=1; }
