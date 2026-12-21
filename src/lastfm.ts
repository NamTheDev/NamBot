import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync, openSync, closeSync, statSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, EmbedBuilder, escapeMarkdown, InteractionContextType, MessageFlags, type ButtonInteraction } from "discord.js";
import type { Track } from "./music-library";
import type { VoiceChatTarget } from "./music-voice";
import { log } from "./logger";

export const LASTFM_PREFIX="lastfm:";
const mentions={parse:[] as [],repliedUser:false};
const TOKEN_TTL=10*60_000, MAX_PENDING=16, MAX_JOBS=128;
const id=()=>randomBytes(16).toString("hex");
const validId=(s:string)=>/^[a-f0-9]{32}$/.test(s);
type Running={proc:ChildProcessWithoutNullStreams;done:Promise<{code:number|null;output:string}>;};
export function authorizationUrl(output:string):string|undefined {
  const raw=output.match(/Last\.fm authentication URL: (https?:\/\/[^\s]+)\r?\n/)?.[1];
  if(!raw)return;
  try{
    const url=new URL(raw);
    if(!["http:","https:"].includes(url.protocol)||url.hostname!=="www.last.fm"||url.port||url.username||url.password||url.pathname.replace(/\/$/,"")!=="/api/auth"||!url.searchParams.get("token")||!url.searchParams.get("api_key"))return;
    url.protocol="https:";return url.toString();
  }catch{return;}
}
type Pending={url:string;nonce:string;expires:number;running:Running;timer:ReturnType<typeof setTimeout>};
export class LastFmClient {
  readonly root:string;
  readonly sessions:string;
  constructor(root="state/lastfm-client",sessions="state/lastfm-sessions"){
    this.root=resolve(root);this.sessions=resolve(sessions);
    mkdirSync(this.sessions,{recursive:true,mode:0o700});
    if((statSync(this.sessions).mode&0o077)!==0)throw Error("Unsafe Last.fm session directory");
  }
  get ready(){return existsSync(join(this.root,"venv/bin/python"))&&existsSync(join(this.root,"client/scrobbler/scrobbler.py"));}
  private dir(nonce:string){if(!validId(nonce))throw Error("Invalid session id");return join(this.sessions,nonce);}
  remove(nonce:string){rmSync(this.dir(nonce),{recursive:true,force:true});}
  private run(nonce:string,args:string[],onOutput?:(s:string)=>void):Running {
    const path=this.dir(nonce);
    const proc=spawn(join(this.root,"venv/bin/python"),["-u","-m","scrobbler.scrobbler","--sessions-file="+join(path,"session.db"),...args],{
      cwd:path,env:{PATH:process.env.PATH,HOME:path,XDG_DATA_HOME:path,PYTHONPATH:join(this.root,"client"),TZ:"UTC",PYTHONUNBUFFERED:"1"},stdio:"pipe",
    });
    let output="";
    const done=new Promise<{code:number|null;output:string}>(resolve=>{
      proc.stdout.on("data",(b:Buffer)=>{output+=b.toString();if(output.length>8192){proc.kill("SIGKILL");output="";return;}onOutput?.(output);});
      proc.stderr.resume();proc.stdin.on("error",()=>{});
      proc.on("error",()=>resolve({code:null,output:""}));
      proc.on("close",code=>resolve({code,output}));
    });
    return {proc,done};
  }
  async connect(nonce:string){
    const path=this.dir(nonce);mkdirSync(path,{mode:0o700});
    closeSync(openSync(join(path,"session.db"),"wx",0o600));
    let running:Running|undefined;
    try{
      const url=await new Promise<string>((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error("Authorization timeout")),15_000);
        running=this.run(nonce,["add-user","--dont-invoke-browser"],output=>{
          const url=authorizationUrl(output);if(url){clearTimeout(timeout);resolve(url);}
        });
        void running.done.then(()=>{clearTimeout(timeout);reject(Error("Authorization client closed"));});
      });
      return {url,running:running!};
    }catch(e){running?.proc.kill("SIGKILL");this.remove(nonce);throw e;}
  }
  async finish(nonce:string,running:Running) {
    running.proc.stdin.end("\n");
    const timeout=setTimeout(()=>running.proc.kill("SIGKILL"),20_000);
    const result=await running.done;clearTimeout(timeout);
    if(result.code!==0||!result.output.includes(" added."))throw Error("Authorization failed");
    // Only select the username, never the client's private session key.
    const db=new Database(join(this.dir(nonce),"session.db"),{readonly:true});
    try{
      const rows=db.query<{user:string},[]>("SELECT user FROM sessions LIMIT 2").all();
      if(rows.length!==1||!rows[0]?.user||rows[0].user.length>64)throw Error("Invalid account");
      return rows[0].user;
    }finally{db.close();}
  }
  async send(method:"track.updateNowPlaying"|"track.scrobble",a:Account,track:Track,timestamp:number){
    const scrobble=method==="track.scrobble";
    const args=[scrobble?"scrobble":"now-playing","--duration="+Math.round(track.durationSeconds!)+"s"];
    if(track.album)args.push("--album="+track.album);
    if(scrobble)args.push("--time-format=%Y%m%d%H%M%S");
    args.push("--",a.name,track.artist!,track.title!);
    if(scrobble)args.push(new Date(timestamp*1000).toISOString().slice(0,19).replace(/[-T:]/g,""));
    const running=this.run(a.session,args);
    running.proc.stdin.end();
    const timeout=setTimeout(()=>running.proc.kill("SIGKILL"),20_000);
    const result=await running.done;clearTimeout(timeout);
    if(result.code!==0||!result.output.includes(scrobble?"Track scrobbled.":"Status updated."))throw Error("Last.fm request failed");
  }
}
type Account={user:string;name:string;session:string;enabled:number;revision:string};
export class LastFmAccounts {
  private db:Database;
  constructor(path:string){
    if(path!==":memory:"){mkdirSync(dirname(path),{recursive:true,mode:0o700});closeSync(openSync(path,"a",0o600));if((statSync(path).mode&0o077)!==0)throw Error("Last.fm account database permissions unsafe");}
    this.db=new Database(path,{create:true,strict:true});
    this.db.exec("CREATE TABLE IF NOT EXISTS accounts (user TEXT PRIMARY KEY, name TEXT COLLATE NOCASE UNIQUE NOT NULL, session TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, revision TEXT NOT NULL)");
  }
  get(user:string){return this.db.query<Account,[string]>("SELECT * FROM accounts WHERE user=?").get(user);}
  link(user:string,name:string,session:string){
    if(!validId(session))throw Error("Invalid session reference");
    this.db.run("INSERT INTO accounts(user,name,session,enabled,revision) VALUES(?,?,?,0,?)",[user,name,session,id()]);
  }
  enabled(user:string,on:boolean){this.db.run("UPDATE accounts SET enabled=?,revision=? WHERE user=?",[+on,id(),user]);}
  unlink(user:string){this.db.run("DELETE FROM accounts WHERE user=?",[user]);}
  close(){this.db.close();}
}
export function scrobbleThreshold(track:Track):number|undefined {
  const d=track.durationSeconds;
  if(track.source!=="youtube"||!track.artist||!track.title||typeof d!=="number"||!Number.isFinite(d)||d<=30||d>3600)return;
  return Math.min(d/2,240)*1000;
}
type Playback={channel:string;eligible:Map<string,string>;timer:ReturnType<typeof setInterval>};
type Job={user:string;revision:string;track:Track;timestamp:number;method:"track.updateNowPlaying"|"track.scrobble";valid?:()=>boolean};
const button=(id:string,label:string,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(LASTFM_PREFIX+id).setLabel(label).setStyle(style);
export class LastFm {
  private client:LastFmClient;
  private accounts:LastFmAccounts;
  private pending=new Map<string,Pending>();
  private busy=new Set<string>();
  private tracks=new Map<string,Playback>();
  private jobs:Job[]=[];
  private sending=false;
  private closed=false;
  constructor(path="state/lastfm-accounts.sqlite",client=new LastFmClient()){
    this.client=client;this.accounts=new LastFmAccounts(path);
  }
  private cancel(user:string,remove=true){
    const p=this.pending.get(user);if(!p)return;
    this.pending.delete(user);clearTimeout(p.timer);
    p.running.proc.kill("SIGKILL");if(remove)this.client.remove(p.nonce);
  }
  private allowed(i:ButtonInteraction){return !!i.guildId&&i.context===InteractionContextType.Guild&&!i.user.bot&&i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]===i.guildId;}
  private frame(user:string,status?:string){
    const a=this.accounts.get(user),p=this.pending.get(user);
    const active=p&&p.expires>Date.now()?p:undefined;
    const rows:ActionRowBuilder<ButtonBuilder>[]=[];
    if(a){rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button(a.enabled?"disable":"enable",a.enabled?"Disable scrobbling":"Enable scrobbling",a.enabled?ButtonStyle.Secondary:ButtonStyle.Success).setDisabled(!this.client.ready&&!a.enabled),button("disconnect","Disconnect",ButtonStyle.Danger)));}
    else if(this.client.ready&&!active)rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(button("connect","Connect Last.fm",ButtonStyle.Primary)));
    else if(this.client.ready&&active)rows.push(new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setLabel("Authorize on Last.fm").setStyle(ButtonStyle.Link).setURL(active.url),button("complete:"+active.nonce,"Finish linking",ButtonStyle.Success),button("cancel","Cancel")));
    return {embeds:[new EmbedBuilder().setTitle("Last.fm configuration").setColor(0xffffff).setDescription([
      a?"Account: **"+escapeMarkdown(a.name)+"**\nScrobbling: "+(a.enabled?"Enabled":"Disabled"):"No account connected.",
      !this.client.ready?"Last.fm integration is unavailable on the server.":active?"Open the authorization link, approve the standalone Last.fm scrobbler, then finish linking here (expires in 10 minutes).":undefined,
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
        if(!this.client.ready||this.accounts.get(user)){await i.editReply(this.frame(user));return;}
        if(action==="connect"){
          for(const [uid,p] of this.pending)if(p.expires<=Date.now())this.cancel(uid);
          if(!this.pending.has(user)){
            if(this.pending.size+this.busy.size>MAX_PENDING){await i.editReply(this.frame(user,"Too many pending requests. Try again later."));return;}
            const nonce=id(),{url,running}=await this.client.connect(nonce);
            const timer=setTimeout(()=>{if(this.pending.get(user)?.nonce===nonce)this.cancel(user);},TOKEN_TTL);timer.unref();
            this.pending.set(user,{url,running,nonce,timer,expires:Date.now()+TOKEN_TTL});
          }
          await i.editReply(this.frame(user));return;
        }
        const p=this.pending.get(user);
        if(!p||p.expires<=Date.now()||action!=="complete:"+p.nonce){await i.editReply(this.frame(user,"Authorization expired. Reopen the dashboard."));return;}
        clearTimeout(p.timer);
        try{
          const name=await this.client.finish(p.nonce,p.running);
          this.accounts.link(user,name,p.nonce);
          this.pending.delete(user);
          await i.editReply(this.frame(user,"Account linked. Enable scrobbling when ready."));
        }catch{this.cancel(user);await i.editReply(this.frame(user,"Linking failed. Connect again, approve the client, then finish linking."));}
        return;
      }
      if(action==="cancel")this.cancel(user);
      else if(action==="disconnect"){const a=this.accounts.get(user);this.invalidate(user);this.cancel(user);if(a){this.client.remove(a.session);this.accounts.unlink(user);}}
      else if(action==="enable"&&this.client.ready&&this.accounts.get(user))this.accounts.enabled(user,true);
      else if(action==="disable"){this.accounts.enabled(user,false);this.invalidate(user);}
      else {await i.reply({content:"Reopen Last.fm settings.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});return;}
      await i.update(this.frame(user));
    }catch(e){
      const msg="Unable to complete the Last.fm action. Reopen settings and try again.";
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
    if(!this.client.ready||!threshold||!chat.valid())return;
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
          if(a?.enabled&&a.revision===j.revision&&(!j.valid||j.valid()))await this.client.send(j.method,a,j.track,j.timestamp);
        }catch(e){
          log("warn","lastfm_request_failed");
        }
        await new Promise(resolve=>setTimeout(resolve,600));
      }
    }finally{this.sending=false;}
  }
  shutdown(){this.closed=true;for(const guild of this.tracks.keys())this.stopTrack(guild);this.jobs=[];for(const user of this.pending.keys())this.cancel(user);this.accounts.close();}
}
