import { randomBytes } from "node:crypto";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, MessageFlags, StringSelectMenuBuilder } from "discord.js";
import type {
  APIEmbed, ButtonInteraction, ChatInputCommandInteraction, InteractionEditReplyOptions, StringSelectMenuInteraction,
} from "discord.js";
import { cleanMusicText } from "./music-library";
import type { Track } from "./music-library";
import { musicPayload } from "./music-reply";
import type { MusicReply } from "./music-reply";

type AlbumTrack=Track&{albumArtist?:string};
type Component=ButtonInteraction|StringSelectMenuInteraction;
export type AlbumSearchInteraction=ChatInputCommandInteraction|Component;
type AlbumArt={image:NonNullable<APIEmbed["image"]>;files:NonNullable<MusicReply["files"]>};
type Actions={
  may(i:AlbumSearchInteraction):boolean;
  load(i:AlbumSearchInteraction):Promise<readonly Track[]>;
  cached(i:AlbumSearchInteraction):readonly Track[];
  detail(i:AlbumSearchInteraction,id:string):Promise<MusicReply|undefined>;
  cover(i:AlbumSearchInteraction,id:string):Promise<AlbumArt|undefined>;
  queueGuard(i:AlbumSearchInteraction):symbol|undefined;
  add(i:AlbumSearchInteraction,id:string,expected:symbol|undefined,valid:()=>boolean):Promise<{reply:MusicReply;added:boolean}>;
};
type Album={key:string;title:string;artist:string;ids:string[]};
type AlbumsView={kind:"albums";page:number};
type TracksView={kind:"tracks";album:number;albumPage:number;page:number};
type View=AlbumsView|TracksView;
type Detail={token:string;message:string;album:number;id:string;expected:symbol|undefined};
type Panel={
  token:string; actor:string; guild:string; channel:string; message:string; busy:boolean;
  rev:number; albums:Album[]; view:View; offered:readonly (number|string)[]; pages:number; detail?:Detail;
};
type Frame={payload:InteractionEditReplyOptions&{embeds:[APIEmbed]};view:View;offered:readonly (number|string)[];pages:number};

const prefix="music-album:";
const maxPanels=16;
const albumLimit=25;
const trackLimit=8;
const mentions={parse:[] as []};

function tag(value:unknown,max=135){
  const text=cleanMusicText(value,max);
  return /^(?:[\\/]|[a-z]:[\\/]|(?:file|https?):\/\/)/i.test(text)?"":text;
}
const md=(value:string,max=135)=>cleanMusicText(escapeMarkdown(value),max);
const trackTitle=(track:Track)=>tag(track.title)||tag(track.label.split(" / ").at(-1))||"Untitled track";
function albumIdentity(track:AlbumTrack){
  const title=tag(track.album)||"Unknown album";
  const artist=tag(track.albumArtist)||tag(track.artist)||"Unknown artist";
  const key=JSON.stringify([title.normalize("NFC").toLowerCase(),artist.normalize("NFC").toLowerCase()]);
  return {key,title,artist};
}

function collection(tracks:readonly AlbumTrack[]):Album[]{
  const groups=new Map<string,{album:Album;tracks:AlbumTrack[]}>();
  for(const track of tracks){
    if(!/^[a-f0-9]{12}$/.test(track.id))continue;
    const identity=albumIdentity(track);
    if(!groups.has(identity.key))groups.set(identity.key,{album:{...identity,ids:[]},tracks:[]});
    groups.get(identity.key)!.tracks.push(track);
  }
  const albums:Album[]=[];
  for(const {album,tracks} of groups.values()){
    tracks.sort((a,b)=>(a.disc??1)-(b.disc??1)||(a.trackNumber??1000)-(b.trackNumber??1000)||
      trackTitle(a).localeCompare(trackTitle(b),undefined,{numeric:true})||a.id.localeCompare(b.id));
    album.ids=[...new Set(tracks.map(track=>track.id))];
    albums.push(album);
  }
  return albums.sort((a,b)=>a.title.localeCompare(b.title)||a.artist.localeCompare(b.artist)||a.key.localeCompare(b.key));
}

function currentRows(album:Album,cached:readonly AlbumTrack[]){
  const byId=new Map(cached.map(track=>[track.id,track]));
  return album.ids.flatMap((id,index)=>{
    const track=byId.get(id);
    return track&&albumIdentity(track).key===album.key?[{track,index:index+1}]:[];
  });
}

const pageIndex=(page:number,pages:number)=>Math.max(0,Math.min(page,pages-1));
const pageCount=(total:number,limit:number)=>Math.max(1,Math.ceil(total/limit));

function navigate(id:(name:string)=>string,page:number,pages:number,onAlbum:boolean){
  const row=new ActionRowBuilder<ButtonBuilder>();
  if(onAlbum)row.addComponents(new ButtonBuilder().setCustomId(id("back")).setLabel("Albums").setStyle(ButtonStyle.Secondary));
  if(pages>1)row.addComponents(
    new ButtonBuilder().setCustomId(id("prev")).setLabel("Previous").setStyle(ButtonStyle.Secondary).setDisabled(page===0),
    new ButtonBuilder().setCustomId(id("next")).setLabel("Next").setStyle(ButtonStyle.Secondary).setDisabled(page+1===pages),
  );
  return row.components.length?[row]:[];
}

export class MusicAlbumSearch {
  private readonly panels=new Map<string,Panel>();
  constructor(private readonly guild:string,private readonly actions:Actions){}

  invalidate(actor:string){
    for(const [key,panel] of this.panels)if(panel.actor===actor)this.panels.delete(key);
  }

  private may(i:AlbumSearchInteraction){return i.guildId===this.guild&&this.actions.may(i);}
  private live(i:Component,panel:Panel,message=panel.message){
    return this.panels.get(panel.token)===panel&&i.user.id===panel.actor&&
      i.guildId===panel.guild&&i.channelId===panel.channel&&i.message.id===message&&this.may(i);
  }

  private frame(panel:Panel,view:View,cached:readonly Track[],rev:number):Frame{
    const id=(name:string)=>prefix+panel.token+":"+rev+":"+name;
    if(view.kind==="albums"){
      const pages=pageCount(panel.albums.length,albumLimit), page=pageIndex(view.page,pages);
      const start=page*albumLimit;
      const albums=panel.albums.slice(start,start+albumLimit);
      const menu=new StringSelectMenuBuilder().setCustomId(id("album")).setPlaceholder("Choose an album").setMinValues(1).setMaxValues(1)
        .addOptions(...albums.map((album,slot)=>({
          label:tag(album.title,100),value:String(slot),
          description:tag(album.artist+" · "+album.ids.length+" "+(album.ids.length===1?"track":"tracks"),100),
        })));
      const description=albums.map((album,slot)=>(start+slot+1)+". "+md(album.title,96)+" · "+md(album.artist,45)).join("\n");
      return {view:{...view,page},pages,offered:albums.map((_album,slot)=>start+slot),payload:{
        content:"",embeds:[{title:"Albums",color:0x5268c5,description,
          footer:{text:"Page "+(page+1)+" of "+pages+" · "+panel.albums.length+" albums"}}],
        attachments:[],components:[
          new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu),...navigate(id,page,pages,false),
        ],allowedMentions:mentions,
      }};
    }
    const album=panel.albums[view.album]!;
    const rows=currentRows(album,cached),pages=pageCount(rows.length,trackLimit),page=pageIndex(view.page,pages);
    const visible=rows.slice(page*trackLimit,(page+1)*trackLimit);
    const actions=navigate(id,page,pages,true);
    const picker=new StringSelectMenuBuilder().setCustomId(id("track")).setPlaceholder("View Track").setMinValues(1).setMaxValues(1);
    if(visible.length)picker.addOptions(...visible.map(({track,index},slot)=>({
      label:tag(index+". "+trackTitle(track),100),value:String(slot),
    })));
    const description=visible.map(({track,index})=>index+". "+md(trackTitle(track))).join("\n");
    return {view:{...view,page},pages,offered:visible.map(({track})=>track.id),payload:{
      content:"",embeds:[{title:md(album.title),color:0x5268c5,
        description:description||"These tracks are no longer in the index.",
        footer:{text:"Page "+(page+1)+" of "+pages+" · "+rows.length+" tracks"}}],
      attachments:[],components:visible.length?[new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(picker),...actions]:actions,
      allowedMentions:mentions,
    }};
  }

  async show(i:ChatInputCommandInteraction|ButtonInteraction):Promise<void>{
    if(!this.may(i)){await i.reply({content:"Not authorized.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});return;}
    await i.deferReply({flags:MessageFlags.Ephemeral});
    const tracks=await this.actions.load(i);
    if(!this.may(i)){await i.editReply({content:"Not authorized.",allowedMentions:mentions});return;}
    const albums=collection(tracks);
    if(!albums.length){await i.editReply({content:"No albums found in the local music library.",allowedMentions:mentions});return;}
    const channel=i.channelId;
    if(!channel)return;
    const panel:Panel={token:randomBytes(12).toString("hex"),actor:i.user.id,guild:this.guild,channel,
      message:"",busy:false,rev:1,albums,view:{kind:"albums",page:0},offered:[],pages:1};
    const frame=this.frame(panel,panel.view,tracks,panel.rev);
    const message=await i.editReply(frame.payload);
    if(!this.may(i))return;
    panel.message=message.id;
    panel.offered=frame.offered;
    panel.pages=frame.pages;
    for(const [key,old] of this.panels)if(old.actor===panel.actor)this.panels.delete(key);
    while(this.panels.size>=maxPanels)this.panels.delete(this.panels.keys().next().value!);
    this.panels.set(panel.token,panel);
  }

  private async deny(i:Component){
    await i.reply({content:"This search is unavailable or expired. Open Albums from /music again.",
      flags:MessageFlags.Ephemeral,allowedMentions:mentions});
  }

  private async addToQueue(i:Component,match:RegExpExecArray){
    const panel=this.panels.get(match[1]!),detail=panel?.detail;
    if(!i.isButton()||!panel||!detail||detail.token!==match[2]||panel.busy||!this.live(i,panel,detail.message)){
      await this.deny(i);return;
    }
    panel.busy=true;
    try{
      await i.deferReply({flags:MessageFlags.Ephemeral});
      if(!this.live(i,panel,detail.message)||panel.detail!==detail)return;
      if(!currentRows(panel.albums[detail.album]!,this.actions.cached(i)).some(({track})=>track.id===detail.id)){
        await i.editReply({content:"That track is no longer in the index.",allowedMentions:mentions});
        return;
      }
      const valid=()=>this.live(i,panel,detail.message)&&panel.detail===detail;
      const result=await this.actions.add(i,detail.id,detail.expected,valid);
      if(!valid())return;
      if(result.added)panel.detail=undefined;
      await i.editReply(musicPayload(result.reply));
    }finally{panel.busy=false;}
  }

  async handle(i:Component):Promise<boolean>{
    if(!i.customId.startsWith(prefix))return false;
    const queue=/^music-album:([a-f0-9]{24}):queue:([a-f0-9]{16})$/.exec(i.customId);
    if(queue){await this.addToQueue(i,queue);return true;}
    const match=/^music-album:([a-f0-9]{24}):([1-9]\d{0,6}):(album|track|prev|next|back)$/.exec(i.customId);
    const panel=match?this.panels.get(match[1]!):undefined;
    if(!match||!panel||panel.busy||Number(match[2])!==panel.rev||!this.live(i,panel)){
      await this.deny(i);return true;
    }
    const action=match[3], view=panel.view;
    let next:View|undefined, trackId:string|undefined;
    if(i.isStringSelectMenu()&&i.values.length===1&&/^(0|[1-9]\d?)$/.test(i.values[0]!)){
      const selected=panel.offered[Number(i.values[0])];
      if(action==="album"&&view.kind==="albums"&&typeof selected==="number"&&panel.albums[selected]){
        next={kind:"tracks",album:selected,albumPage:view.page,page:0};
      }else if(action==="track"&&view.kind==="tracks"&&typeof selected==="string")trackId=selected;
    }else if(i.isButton()){
      const page=view.page+(action==="prev"?-1:1);
      if((action==="prev"||action==="next")&&page>=0&&page<panel.pages)next={...view,page};
      else if(action==="back"&&view.kind==="tracks")next={kind:"albums",page:view.albumPage};
    }
    if(!next&&!trackId){await this.deny(i);return true;}
    panel.busy=true;
    try{
      await i.deferUpdate();
      if(!this.live(i,panel))return true;
      if(trackId&&view.kind==="tracks"){
        const album=panel.albums[view.album]!;
        const available=()=>currentRows(album,this.actions.cached(i)).some(({track})=>track.id===trackId);
        const result=available()?await this.actions.detail(i,trackId):undefined;
        if(!this.live(i,panel))return true;
        if(!result||!available()){
          await i.followUp({content:"That track is no longer in the index.",flags:MessageFlags.Ephemeral,allowedMentions:mentions});
        }else{
          const token=randomBytes(8).toString("hex"),expected=this.actions.queueGuard(i);
          const button=new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder()
            .setCustomId(prefix+panel.token+":queue:"+token).setLabel("Add to queue").setStyle(ButtonStyle.Primary));
          const sent=await i.followUp({...musicPayload(result),components:[button],flags:MessageFlags.Ephemeral});
          if(this.live(i,panel))panel.detail={token,message:sent.id,album:view.album,id:trackId,expected};
        }
      }else if(next){
        const rev=panel.rev+1;
        const cached=this.actions.cached(i),frame=this.frame(panel,next,cached,rev);
        if(next.kind==="tracks"){
          const first=currentRows(panel.albums[next.album]!,cached)[0]?.track;
          const art=first?await this.actions.cover(i,first.id):undefined;
          if(!this.live(i,panel))return true;
          if(art){
            frame.payload.embeds[0].image=art.image;
            frame.payload.files=art.files;
          }
        }
        panel.rev=rev;
        panel.view=frame.view;
        panel.offered=frame.offered;
        panel.pages=frame.pages;
        await i.editReply(frame.payload);
      }
    }finally{panel.busy=false;}
    return true;
  }
}
