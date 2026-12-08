import { randomBytes } from "node:crypto";
import { ActionRowBuilder, ApplicationIntegrationType, ButtonBuilder, ButtonStyle, ChannelType, ComponentType,
  SlashCommandBuilder } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, Client, DMChannel } from "discord.js";
import { privateReply } from "./owner-commands";
import { VoiceInference } from "./voice-inference";
import { prompts, suggestFromSpeech, VoiceConsent } from "./voice-skip";
import type { MusicVoice, VoiceTarget } from "./music-voice";
import { log } from "./logger";
import type { OwnerVoicePreference } from "./owner-voice-preference";

export const voiceSuggestionsCommand=new SlashCommandBuilder()
  .setName("voice-suggestions").setDescription("Your consent for automatic music skip suggestions")
  .addSubcommand(c=>c.setName("opt-in").setDescription("Allow private voice suggestions until you leave this voice channel"))
  .addSubcommand(c=>c.setName("opt-out").setDescription("Immediately stop listening to you"))
  .addSubcommand(c=>c.setName("status").setDescription("Check your voice consent in this channel"));

type Pending={
  token:string; user:string; speaker:string; channel:string; message:string; expires:number; target:VoiceTarget;
};
type Mute={ token:string; channel:string; message:string; expires:number; valid:()=>boolean };
const prefix="music-suggest:";
const mutePrefix=prefix+"off:";
const muteDuration=10*60_000;
const silent={parse:[] as []};

export class VoiceSuggestions {
  private readonly consent=new VoiceConsent();
  private readonly inference=new VoiceInference();
  private pending?:Pending;
  private readonly muteCards=new Map<string,Mute>();
  private readonly diagnostics=new Map<string,number>();
  private nextCapture=0;
  private nextPrompt=0;
  private promptIndex=0;
  private busy=false;
  get available(){return this.inference.available;}
  constructor(private readonly client:Client,private readonly voice:MusicVoice,
    private readonly guild:string,private readonly owner:string,
    private readonly ownerPreference?:OwnerVoicePreference){
    voice.onSpeaker=(speaker,channel)=>{void this.heard(speaker,channel).catch(()=>log("warn","voice_suggestion_failed"));};
  }

  private currentChannel(id:string){
    const c=this.client.guilds.cache.get(this.guild)?.voiceStates.cache.get(id)?.channel;
    return c?.type===ChannelType.GuildVoice?c.id:"";
  }
  private authorization(id:string,channel:string) {
    const grant=this.consent.binding(id,channel);
    const auto=id===this.owner&&this.ownerPreference?.enabled()===true;
    return ()=>this.currentChannel(id)===channel&&(auto?this.ownerPreference?.enabled()===true:grant());
  }
  private stopSuggestions(user:string) {
    const saved=user!==this.owner||(this.ownerPreference?.disable()??true);
    this.consent.revoke(user);
    this.muteCards.delete(user);
    if(this.pending?.speaker===user)this.pending=undefined;
    this.voice.privacyChanged();
    log("info","voice_suggestions_disabled");
    if(!saved)log("warn","voice_suggestions_disable_not_saved");
    return saved;
  }
  private diagnostic(event:"voice_capture_started"|"voice_capture_empty"|"voice_suggestion_no_match"){
    const now=Date.now();
    if(now<(this.diagnostics.get(event)??0))return;
    this.diagnostics.set(event,now+30_000);
    log("info",event);
  }
  voiceStateChanged(user:string,channel:string|null){
    this.consent.move(user,channel);
    const mute=this.muteCards.get(user);
    if(mute&&!mute.valid())this.muteCards.delete(user);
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
      const saved=this.stopSuggestions(i.user.id);
      await i.reply(privateReply(saved?"Suggestions off. NamBot won’t process your voice.":"Suggestions off until NamBot restarts; couldn’t save the setting."));return;
    }
    if(action==="status"){
      const automatic=i.user.id===this.owner&&this.ownerPreference?.enabled();
      await i.reply(privateReply(automatic?"Automatic suggestions are on for you.":this.consent.inChannel(i.user.id,channel)?"Opted in until you leave or opt out.":"Suggestions are off."));return;
    }
    if(action!=="opt-in"||!channel){
      await i.reply(privateReply("Join a regular voice channel first."));return;
    }
    if(!this.available){await i.reply(privateReply("Local voice suggestions are unavailable."));return;}
    if(this.authorization(i.user.id,channel)()){await i.reply(privateReply("Suggestions are already on for you."));return;}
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
    log("info","voice_consent_granted");
    await choice.update({content:"Opted in for this voice channel. Say “skip this song” while music is playing, or opt out any time.",components:[],allowedMentions:silent});
  }
  private async dm(user:string):Promise<DMChannel>{
    const member=await this.client.users.fetch(user);
    const dm=await member.createDM();
    if(dm.type!==ChannelType.DM||dm.recipient?.id!==user)throw new Error("Private route unavailable");
    return dm;
  }
  private async prompt(user:string,speaker:string,target:VoiceTarget,body:string,muteValid?:()=>boolean){
    if(!target.valid())return;
    const dm=await this.dm(user);
    if(!target.valid())return;
    const token=prefix+randomBytes(12).toString("hex");
    const row=new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(token).setLabel(user===this.owner?"Skip this track":"Ask owner to skip").setStyle(ButtonStyle.Secondary));
    const mention=user===speaker;
    const muteToken=mention&&muteValid?mutePrefix+randomBytes(12).toString("hex"):undefined;
    if(muteToken)row.addComponents(new ButtonBuilder().setCustomId(muteToken).setLabel("Don’t suggest anymore").setStyle(ButtonStyle.Secondary));
    const message=await dm.send({content:(mention?"<@"+user+"> ":"")+body,components:[row],
      allowedMentions:mention?{parse:[],users:[user]}:silent});
    if(target.valid()){
      const now=Date.now();
      this.pending={token,user,speaker,channel:dm.id,message:message.id,expires:now+30_000,target};
      if(muteToken&&muteValid){
        for(const [id,card] of this.muteCards)if(card.expires<=now)this.muteCards.delete(id);
        this.muteCards.set(user,{token:muteToken,channel:dm.id,message:message.id,expires:now+muteDuration,valid:muteValid});
      }
      return true;
    }
    await message.edit({components:[]}).catch(()=>{});
    return false;
  }
  private async heard(speaker:string,channel:string){
    const authorized=this.authorization(speaker,channel);
    if(!this.available||this.busy||Date.now()<Math.max(this.nextCapture,this.nextPrompt)||!authorized())return;
    if(this.pending&&this.pending.expires>Date.now()&&this.pending.target.valid())return;
    this.pending=undefined;
    const attempt=this.voice.prepareSuggestion(speaker,authorized);
    if(!attempt)return;
    this.busy=true;
    this.nextCapture=Date.now()+2500;
    try{
      this.diagnostic("voice_capture_started");
      const clip=await attempt.capture();
      if(!attempt.valid())return;
      if(!clip){this.diagnostic("voice_capture_empty");return;}
      const text=await this.inference.transcribe(clip,attempt.signal);
      clip.length=0;
      if(Date.now()<this.nextPrompt||!attempt.valid())return;
      const suggest=await suggestFromSpeech(text,attempt.valid,this.inference.modelAvailable?
        phrase=>this.inference.suggest(phrase,attempt.signal):undefined);
      if(!attempt.valid())return;
      if(!suggest){this.diagnostic("voice_suggestion_no_match");return;}
      this.nextPrompt=Date.now()+20_000;
      const body=prompts[this.promptIndex++%prompts.length]!;
      if(await this.prompt(speaker,speaker,attempt.target,body,authorized))log("info","voice_skip_suggested");
    } catch {
      if(!attempt.signal.aborted)log("warn","voice_suggestion_unavailable");
    } finally {
      attempt.close();this.busy=false;
    }
  }
  private muteComponents(p:Pending){
    const card=this.muteCards.get(p.speaker);
    return card&&p.user===p.speaker&&card.message===p.message&&card.expires>Date.now()&&card.valid()
      ?[new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(card.token)
        .setLabel("Don’t suggest anymore").setStyle(ButtonStyle.Secondary))]:[];
  }
  async button(i:ButtonInteraction):Promise<boolean>{
    if(!i.customId.startsWith(prefix))return false;
    if(i.customId.startsWith(mutePrefix)){
      const card=this.muteCards.get(i.user.id);
      if(i.guildId!==null||!card||card.token!==i.customId||card.channel!==i.channelId||
        card.message!==i.message.id||card.expires<=Date.now()||!card.valid()){
        await i.reply({content:"This button is not yours or has expired.",allowedMentions:silent}).catch(()=>{});
        return true;
      }
      const saved=this.stopSuggestions(i.user.id);
      await i.update({content:saved?"Suggestions off. NamBot won’t process your voice.":"Suggestions off until NamBot restarts; couldn’t save the setting.",components:[],allowedMentions:silent});
      return true;
    }
    const p=this.pending;
    if(i.guildId!==null||!p||p.token!==i.customId||p.user!==i.user.id||p.channel!==i.channelId||p.message!==i.message.id){
      await i.reply({content:"This suggestion is not yours or has expired.",allowedMentions:silent}).catch(()=>{});return true;
    }
    this.pending=undefined;
    if(p.expires<=Date.now()||!p.target.valid()){
      await i.update({content:"Suggestion expired. Nothing skipped.",components:this.muteComponents(p),allowedMentions:silent});return true;
    }
    if(p.user===this.owner){
      await i.deferUpdate();
      const skipped=p.expires>Date.now()&&p.target.skip();
      if(skipped)log("info","voice_skip_confirmed");
      await i.editReply({content:skipped?"Skipped the current track.":"The track changed. Nothing skipped.",components:this.muteComponents(p),allowedMentions:silent});
      return true;
    }
    this.busy=true;
    try{
      await i.deferUpdate();
      if(p.expires<=Date.now()||!p.target.valid()){
        await i.editReply({content:"The track changed. Nothing skipped.",components:this.muteComponents(p),allowedMentions:silent});return true;
      }
      const sent=await this.prompt(this.owner,p.speaker,p.target,"An opted-in listener asked to skip the current track. Approve?");
      await i.editReply({content:sent?"Asked the owner to approve.":"The request expired. Nothing skipped.",components:this.muteComponents(p),allowedMentions:silent});
    }catch{
      await i.editReply({content:"Couldn’t send the request. Nothing skipped.",components:this.muteComponents(p),allowedMentions:silent}).catch(()=>{});
    }finally{this.busy=false;}
    return true;
  }
}
