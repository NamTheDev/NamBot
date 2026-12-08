import { randomBytes } from "node:crypto";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, ChannelType, ComponentType,
  SlashCommandBuilder } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, Client, DMChannel } from "discord.js";
import { privateReply } from "./owner-commands";
import { VoiceInference } from "./voice-inference";
import { prompts, suggestFromSpeech, VoiceConsent } from "./voice-skip";
import type { MusicVoice, VoiceTarget } from "./music-voice";
import { log } from "./logger";

export const voiceSuggestionsCommand=new SlashCommandBuilder()
  .setName("voice-suggestions").setDescription("Your consent for automatic music skip suggestions")
  .addSubcommand(c=>c.setName("opt-in").setDescription("Allow private voice suggestions until you leave this voice channel"))
  .addSubcommand(c=>c.setName("opt-out").setDescription("Immediately stop listening to you"))
  .addSubcommand(c=>c.setName("status").setDescription("Check your voice consent in this channel"));

type Pending={
  token:string; user:string; speaker:string; channel:string; message:string; expires:number; target:VoiceTarget;
};
const prefix="music-suggest:";
const silent={parse:[] as []};

export class VoiceSuggestions {
  private readonly consent=new VoiceConsent();
  private readonly inference=new VoiceInference();
  private pending?:Pending;
  private nextCapture=0;
  private nextPrompt=0;
  private promptIndex=0;
  private busy=false;
  get available(){return this.inference.available;}
  constructor(private readonly client:Client,private readonly voice:MusicVoice,
    private readonly guild:string,private readonly owner:string){
    voice.onSpeaker=(speaker,channel)=>{void this.heard(speaker,channel).catch(()=>log("warn","voice_suggestion_failed"));};
  }

  private currentChannel(id:string){
    const c=this.client.guilds.cache.get(this.guild)?.voiceStates.cache.get(id)?.channel;
    return c?.type===ChannelType.GuildVoice?c.id:"";
  }
  private eligible(id:string,channel:string){return this.currentChannel(id)===channel&&this.consent.inChannel(id,channel);}
  voiceStateChanged(user:string,channel:string|null){
    this.consent.move(user,channel);
    this.voice.privacyChanged();
    if(this.pending&&!this.pending.target.valid())this.pending=undefined;
  }
  async command(i:ChatInputCommandInteraction) {
    if(i.user.bot||i.guildId!==this.guild||i.commandGuildId!==this.guild||
      i.authorizingIntegrationOwners[ApplicationIntegrationType.GuildInstall]!==this.guild){
      await i.reply(privateReply("Voice consent is only available in the configured server."));return;
    }
    const action=i.options.getSubcommand(), channel=this.currentChannel(i.user.id);
    if(action==="opt-out"){
      this.consent.revoke(i.user.id);
      this.voice.privacyChanged();
      if(this.pending?.speaker===i.user.id)this.pending=undefined;
      await i.reply(privateReply("Opted out. NamBot won’t process your voice."));return;
    }
    if(action==="status"){
      await i.reply(privateReply(this.consent.inChannel(i.user.id,channel)?"Opted in for this voice channel until you leave or opt out.":"Not opted in."));return;
    }
    if(action!=="opt-in"||!channel){
      await i.reply(privateReply("Join a regular voice channel first."));return;
    }
    if(!this.available){await i.reply(privateReply("Local voice suggestions are unavailable."));return;}
    if(this.consent.inChannel(i.user.id,channel)){await i.reply(privateReply("Already opted in for this voice channel."));return;}
    const token="music-consent:"+i.id;
    const row=new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(token).setLabel("Allow my voice suggestions").setStyle(ButtonStyle.Primary));
    await i.reply({...privateReply("While NamBot is playing music, it may transcribe your short voice clips locally and DM you a skip suggestion. No retained audio or transcripts. If you confirm a suggestion, the owner can approve your skip request. Consent ends when you leave this channel or opt out."),components:[row]});
    const message=await i.fetchReply();
    const choice=await message.awaitMessageComponent({componentType:ComponentType.Button,time:45_000,
      filter:b=>b.user.id===i.user.id&&b.customId===token}).catch(()=>undefined);
    if(!choice){await i.editReply({content:"No consent was granted.",components:[],allowedMentions:silent}).catch(()=>{});return;}
    if(this.currentChannel(i.user.id)!==channel){
      await choice.update({content:"Voice channel changed. No consent was granted.",components:[],allowedMentions:silent});return;
    }
    this.consent.enable(i.user.id,channel);
    await choice.update({content:"Opted in for this voice channel. Say “skip this song” while music is playing, or opt out any time.",components:[],allowedMentions:silent});
  }
  private async dm(user:string):Promise<DMChannel>{
    const member=await this.client.users.fetch(user);
    const dm=await member.createDM();
    if(dm.type!==ChannelType.DM||dm.recipient?.id!==user)throw new Error("Private route unavailable");
    return dm;
  }
  private async prompt(user:string,speaker:string,target:VoiceTarget,body:string){
    if(!target.valid())return;
    const dm=await this.dm(user);
    if(!target.valid())return;
    const token=prefix+randomBytes(12).toString("hex");
    const row=new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(token).setLabel(user===this.owner?"Skip this track":"Ask owner to skip").setStyle(ButtonStyle.Secondary));
    const mention=user===speaker;
    const message=await dm.send({content:(mention?"<@"+user+"> ":"")+body,components:[row],
      allowedMentions:mention?{parse:[],users:[user]}:silent});
    if(target.valid()){
      this.pending={token,user,speaker,channel:dm.id,message:message.id,expires:Date.now()+30_000,target};return true;
    }
    await message.edit({components:[]}).catch(()=>{});
    return false;
  }
  private async heard(speaker:string,channel:string){
    if(!this.available||this.busy||Date.now()<Math.max(this.nextCapture,this.nextPrompt)||!this.eligible(speaker,channel))return;
    if(this.pending&&this.pending.expires>Date.now()&&this.pending.target.valid())return;
    this.pending=undefined;
    const attempt=this.voice.prepareSuggestion(speaker,()=>this.eligible(speaker,channel));
    if(!attempt)return;
    this.busy=true;
    this.nextCapture=Date.now()+2500;
    try{
      const clip=await attempt.capture();
      if(!clip||!attempt.valid())return;
      const text=await this.inference.transcribe(clip,attempt.signal);
      clip.length=0;
      if(Date.now()<this.nextPrompt||!attempt.valid())return;
      const suggest=await suggestFromSpeech(text,attempt.valid,this.inference.modelAvailable?
        phrase=>this.inference.suggest(phrase,attempt.signal):undefined);
      if(!suggest||!attempt.valid())return;
      this.nextPrompt=Date.now()+20_000;
      const body=prompts[this.promptIndex++%prompts.length]!;
      if(await this.prompt(speaker,speaker,attempt.target,body))log("info","voice_skip_suggested");
    } catch {
      if(!attempt.signal.aborted)log("warn","voice_suggestion_unavailable");
    } finally {
      attempt.close();this.busy=false;
    }
  }
  async button(i:ButtonInteraction):Promise<boolean>{
    if(!i.customId.startsWith(prefix))return false;
    const p=this.pending;
    if(i.guildId!==null||!p||p.token!==i.customId||p.user!==i.user.id||p.channel!==i.channelId||p.message!==i.message.id){
      await i.reply({content:"This suggestion is not yours or has expired.",allowedMentions:silent}).catch(()=>{});return true;
    }
    this.pending=undefined;
    if(p.expires<=Date.now()||!p.target.valid()){
      await i.update({content:"Suggestion expired. Nothing skipped.",components:[],allowedMentions:silent});return true;
    }
    if(p.user===this.owner){
      await i.deferUpdate();
      const skipped=p.expires>Date.now()&&p.target.skip();
      if(skipped)log("info","voice_skip_confirmed");
      await i.editReply({content:skipped?"Skipped the current track.":"The track changed. Nothing skipped.",components:[],allowedMentions:silent});
      return true;
    }
    this.busy=true;
    try{
      await i.deferUpdate();
      if(p.expires<=Date.now()||!p.target.valid()){
        await i.editReply({content:"The track changed. Nothing skipped.",components:[],allowedMentions:silent});return true;
      }
      const sent=await this.prompt(this.owner,p.speaker,p.target,"An opted-in listener asked to skip the current track. Approve?");
      await i.editReply({content:sent?"Asked the owner to approve.":"The request expired. Nothing skipped.",components:[],allowedMentions:silent});
    }catch{
      await i.editReply({content:"Couldn’t send the request. Nothing skipped.",components:[],allowedMentions:silent}).catch(()=>{});
    }finally{this.busy=false;}
    return true;
  }
}
