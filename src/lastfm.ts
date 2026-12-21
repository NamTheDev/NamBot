import { Database } from "bun:sqlite";
import { createHash, createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, openSync, closeSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, InteractionContextType, MessageFlags, type ButtonInteraction } from "discord.js";
import type { Track } from "./music-library";
import type { VoiceChatTarget } from "./music-voice";
import { log } from "./logger";

export const LASTFM_PREFIX="lastfm:";
const mentions={parse:[] as [],repliedUser:false};
const HEX=/^[a-f0-9]{32}$/i;
const TOKEN_TTL=10*60_000, MAX_PENDING=256, MAX_JOBS=128;
const endpoint="https://ws.audioscrobbler.com/2.0/";
type Fields=Record<string,string>;
export function signature(fields:Fields,secret:string) {
  return createHash("md5").update(Object.keys(fields).filter(k=>!["format","callback","api_sig"].includes(k)).sort().map(k=>k+fields[k]).join("")+secret,"utf8").digest("hex");
}
class ApiError extends Error {constructor(readonly code:number){super("Last.fm API error");}}
export class LastFmApi {
  constructor(readonly key:string,private secret:string,private fetcher:typeof fetch=fetch){}
  async call(method:string,params:Fields={},write=false):Promise<Record<string,unknown>>{
    const data:Fields={method,api_key:this.key,...params};
    data.api_sig=signature(data,this.secret);data.format="json";
    const body=new URLSearchParams(data);
    const result=await this.fetcher(write?endpoint:endpoint+"?"+body.toString(),{method:write?"POST":"GET",headers:{"User-Agent":"NamBot/1.0 (https://github.com/NamTheDev/NamBot)","Content-Type":"application/x-www-form-urlencoded"},...(write?{body}:{}),redirect:"error",signal:AbortSignal.timeout(10_000)});
    const v=await result.json() as Record<string,unknown>;
    if(typeof v.error==="number")throw new ApiError(v.error);
    if(!result.ok||!v||typeof v!=="object")throw Error("Last.fm request failed");
    return v;
  }
  async token(){const r=await this.call("auth.getToken");if(typeof r.token!=="string"||!HEX.test(r.token))throw Error("Invalid token");return r.token;}
  async session(token:string){
    const r=await this.call("auth.getSession",{token});
    const v=r.session as {key?:unknown;name?:unknown}|undefined;
    if(!v||typeof v.key!=="string"||!HEX.test(v.key)||typeof v.name!=="string"||!v.name.trim()||v.name.length>64)throw Error("Invalid session");
    return {key:v.key,name:v.name};
  }
  url(token:string){return "https://www.last.fm/api/auth/?"+new URLSearchParams({api_key:this.key,token});}
  async send(method:"track.updateNowPlaying"|"track.scrobble",session:string,track:Track,timestamp:number){
    const params:Fields={sk:session,artist:track.artist!,track:track.title!,duration:String(Math.round(track.durationSeconds!))};
    if(track.album)params.album=track.album;
    if(method==="track.scrobble"){params.timestamp=String(timestamp);params.chosenByUser="0";}
    const r=await this.call(method,params,true);
    if(method==="track.scrobble"){
      const v=r.scrobbles as {"@attr"?:{accepted?:number|string;ignored?:number|string}}|undefined;
      if(Number(v?.["@attr"]?.accepted)!==1||Number(v?.["@attr"]?.ignored)!==0)throw Error("Scrobble not accepted");
    }else if(!r.nowplaying)throw Error("Now playing not accepted");
  }
}
type Account={user:string;name:string;session:string;enabled:number;revision:string};
export class LastFmAccounts {
  private db:Database;
  constructor(path:string,private encryptionKey:Buffer|undefined){
    if(path!==":memory:"){mkdirSync(dirname(path),{recursive:true,mode:0o700});closeSync(openSync(path,"a",0o600));if((statSync(path).mode&0o077)!==0)throw Error("Last.fm account database permissions unsafe");}
    this.db=new Database(path,{create:true,strict:true});
    this.db.exec("CREATE TABLE IF NOT EXISTS accounts (user TEXT PRIMARY KEY, name TEXT COLLATE NOCASE UNIQUE NOT NULL, session TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, revision TEXT NOT NULL)");
  }
  get(user:string){return this.db.query<Account,[string]>("SELECT * FROM accounts WHERE user=?").get(user);}
  link(user:string,name:string,key:string){
    if(!this.encryptionKey)throw Error("Last.fm not configured");
    const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",this.encryptionKey,iv);
    cipher.setAAD(Buffer.from(user+"|"+name));
    const encoded=Buffer.concat([iv,cipher.update(key,"utf8"),cipher.final(),cipher.getAuthTag()]).toString("base64");
    this.db.run("INSERT INTO accounts(user,name,session,enabled,revision) VALUES(?,?,?,0,?)",[user,name,encoded,randomBytes(16).toString("hex")]);
  }
  key(a:Account){
    if(!this.encryptionKey)throw Error("Last.fm not configured");
    const b=Buffer.from(a.session,"base64");
    const cipher=createDecipheriv("aes-256-gcm",this.encryptionKey,b.subarray(0,12));
    cipher.setAAD(Buffer.from(a.user+"|"+a.name));cipher.setAuthTag(b.subarray(-16));
    return Buffer.concat([cipher.update(b.subarray(12,-16)),cipher.final()]).toString("utf8");
  }
  enabled(user:string,on:boolean){this.db.run("UPDATE accounts SET enabled=?,revision=? WHERE user=?",[+on,randomBytes(16).toString("hex"),user]);}
  unlink(user:string){this.db.run("DELETE FROM accounts WHERE user=?",[user]);}
  close(){this.db.close();}
}
export function scrobbleThreshold(track:Track):number|undefined {
  const d=track.durationSeconds;
  if(track.source!=="youtube"||!track.artist||!track.title||typeof d!=="number"||!Number.isFinite(d)||d<=30||d>3600)return;
  return Math.min(d/2,240)*1000;
}
type Pending={token:string;nonce:string;expires:number};
type Playback={channel:string;eligible:Map<string,string>;timer:ReturnType<typeof setInterval>};
type Job={user:string;revision:string;track:Track;timestamp:number;method:"track.updateNowPlaying"|"track.scrobble";valid?:()=>boolean};
const button=(id:string,label:string,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(LASTFM_PREFIX+id).setLabel(label).setStyle(style);
export class LastFm {
  private api?:LastFmApi;
  private accounts:LastFmAccounts;
  private pending=new Map<string,Pending>();
  private busy=new Set<string>();
  private tracks=new Map<string,Playback>();
  private jobs:Job[]=[];
  private sending=false;
  private closed=false;
  constructor(key?:string,secret?:string,path="state/lastfm-accounts.sqlite"){
    const configured=!!key&&!!secret&&HEX.test(key)&&HEX.test(secret);
    if(configured)this.api=new LastFmApi(key!,secret!);
    this.accounts=new LastFmAccounts(path,configured?createHash("sha256").update("NamBot Last.fm session encryption v1:"+secret).digest():undefined);
  }
  private allowed(i:ButtonInteraction){return !!i.guildId&&i.context===InteractionContextType.Guild&&!i.user.bot&&i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]===i.guildId;}
  private frame(user:string,status?:string){
    const a=this.accounts.get(user),p=this.pending.get(user);
    const active=p&&p.expires>Date.now()?p:undefined;
    const rows:ActionRowBuilder<ButtonBuilder>[]=[];
    if(a){rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button(a.enabled?"disable":"enable",a.enabled?"Disable scrobbling":"Enable scrobbling",a.enabled?ButtonStyle.Secondary:ButtonStyle.Success).setDisabled(!this.api&&!a.enabled),button("disconnect","Disconnect",ButtonStyle.Danger)));}
    else if(this.api&&!active)rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button("connect","Connect Last.fm",ButtonStyle.Primary)));
    else if(this.api&&active)rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setLabel("Authorize on Last.fm").setStyle(ButtonStyle.Link).setURL(this.api.url(active.token)),button("complete:"+active.nonce,"Finish linking",ButtonStyle.Success),button("cancel","Cancel")));
    return {embeds:[new EmbedBuilder().setTitle("Last.fm configuration").setColor(0xffffff).setDescription([
      a?"Account: **"+escapeMarkdown(a.name)+"**\nScrobbling: "+(a.enabled?"Enabled":"Disabled"):"No account connected.",
      !this.api?"Last.fm integration is awaiting application configuration.":active?"Open the authorization link, approve NamBot, then finish linking here (expires in 10 minutes).":undefined,
      "Opt in to send track metadata to your own Last.fm account when you listen in NamBot voice sessions. Settings apply across servers. Disable or disconnect at any time.",status,
    ].filter(Boolean).join("\n\n"))],components:rows,allowedMentions:mentions};
  }
  async show(i:ButtonInteraction){
    if(!this.allowed(i)){await i.reply({content:"Unavailable.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});return;}
    await i.reply({...this.frame(i.user.id),flags:MessageFlags.Ephemeral});
  }
  async handle(i:ButtonInteraction){
    if(!this.allowed(i)||!i.message.flags.has(MessageFlags.Ephemeral)){await i.reply({content:"Unavailable.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});return;}
    const user=i.user.id,action=i.customId.slice(LASTFM_PREFIX.length);
    if(this.busy.has(user)){await i.reply({content:"Your Last.fm request is already running.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});return;}
    this.busy.add(user);
    try{
      if(action==="connect"||action.startsWith("complete:")){
        await i.deferUpdate();
        const api=this.api;
        if(!api||this.accounts.get(user)){await i.editReply(this.frame(user));return;}
        if(action==="connect"){
          for(const [id,p] of this.pending)if(p.expires<=Date.now())this.pending.delete(id);
          if(!this.pending.has(user)){
            if(this.pending.size>=MAX_PENDING){await i.editReply(this.frame(user,"Too many pending requests. Try again later."));return;}
            this.pending.set(user,{token:await api.token(),nonce:randomBytes(12).toString("hex"),expires:Date.now()+TOKEN_TTL});
          }
          await i.editReply(this.frame(user));return;
        }
        const p=this.pending.get(user);
        if(!p||p.expires<=Date.now()||action!=="complete:"+p.nonce){await i.editReply(this.frame(user,"Authorization expired. Reopen the dashboard."));return;}
        const a=await api.session(p.token);
        this.pending.delete(user);
        this.accounts.link(user,a.name,a.key);
        await i.editReply(this.frame(user,"Account linked. Enable scrobbling when ready."));
        return;
      }
      if(action==="cancel")this.pending.delete(user);
      else if(action==="disconnect"){this.accounts.unlink(user);this.pending.delete(user);this.invalidate(user);}
      else if(action==="enable"&&this.api&&this.accounts.get(user))this.accounts.enabled(user,true);
      else if(action==="disable"){this.accounts.enabled(user,false);this.invalidate(user);}
      else {await i.reply({content:"Reopen Last.fm settings.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});return;}
      await i.update(this.frame(user));
    }catch(e){
      const msg=e instanceof ApiError&&e.code===14?"Authorize NamBot on Last.fm first, then finish linking.":"Unable to complete the Last.fm action. Reopen settings and try again.";
      if(i.deferred||i.replied)await i.editReply(this.frame(user,msg)).catch(()=>{});
      else await i.reply({content:msg,flags:MessageFlags.Ephemeral,allowedMentions:mentions}).catch(()=>{});
    }finally{this.busy.delete(user);}
  }
  private invalidate(user:string){for(const p of this.tracks.values())p.eligible.delete(user);this.jobs=this.jobs.filter(j=>j.user!==user);}
  voiceChanged(guild:string,user:string,channel:string|null,deaf:boolean|null){
    const p=this.tracks.get(guild);if(p&&(channel!==p.channel||deaf!==false))p.eligible.delete(user);
  }
  private stopTrack(guild:string){const p=this.tracks.get(guild);if(p)clearInterval(p.timer);this.tracks.delete(guild);}
  guildRemoved(guild:string){this.stopTrack(guild);}
  begin(track:Track,chat:VoiceChatTarget,playback:()=>number|undefined,listeners:()=>ReadonlySet<string>){
    this.stopTrack(chat.guild);
    const threshold=scrobbleThreshold(track);
    if(!this.api||!threshold||!chat.valid())return;
    const timestamp=Math.floor(Date.now()/1000),eligible=new Map<string,string>();
    for(const user of listeners()){
      const a=this.accounts.get(user);
      if(a?.enabled)eligible.set(user,a.revision);
    }
    if(!eligible.size)return;
    for(const [user,revision] of eligible)this.enqueue({user,revision,track,timestamp,method:"track.updateNowPlaying",valid:()=>chat.valid()&&listeners().has(user)});
    const timer=setInterval(()=>{
      const elapsed=playback();
      if(!chat.valid()||elapsed===undefined){this.stopTrack(chat.guild);return;}
      const connected=listeners();
      for(const [user,revision] of eligible){
        const a=this.accounts.get(user);
        if(!connected.has(user)||!a?.enabled||a.revision!==revision){eligible.delete(user);continue;}
        if(elapsed>=threshold){
          eligible.delete(user);
          this.enqueue({user,revision,track,timestamp,method:"track.scrobble"});
        }
      }
      if(!eligible.size)this.stopTrack(chat.guild);
    },1000);timer.unref();
    this.tracks.set(chat.guild,{channel:chat.channel,eligible,timer});
  }
  private enqueue(job:Job){
    if(this.closed||this.jobs.length>=MAX_JOBS)return;
    this.jobs.push(job);
    if(!this.sending)void this.drain();
  }
  private async drain(){
    this.sending=true;
    try{
      while(!this.closed&&this.jobs.length){
        const j=this.jobs.shift()!;
        try{
          const a=this.accounts.get(j.user);
          if(a?.enabled&&a.revision===j.revision&&(!j.valid||j.valid()))await this.api?.send(j.method,this.accounts.key(a),j.track,j.timestamp);
        }catch(e){
          if(!this.closed&&e instanceof ApiError&&e.code===9&&this.accounts.get(j.user)?.revision===j.revision)this.accounts.enabled(j.user,false);
          log("warn","lastfm_request_failed");
        }
        await new Promise(resolve=>setTimeout(resolve,600));
      }
    }finally{this.sending=false;}
  }
  shutdown(){this.closed=true;for(const guild of this.tracks.keys())this.stopTrack(guild);this.jobs=[];this.pending.clear();this.accounts.close();}
}
