import { ChannelType, EmbedBuilder, PermissionFlagsBits } from "discord.js";
import type { Client } from "discord.js";
import { log } from "./logger";
import type { MusicReply } from "./music-command";
import type { MusicVoice, VoiceTextOrigin } from "./music-voice";
import type { VoiceControlPreference } from "./voice-control-preference";
import { isVoiceSkip } from "./voice-skip";
import { VoiceTranscriber } from "./voice-transcriber";

type VoiceAck=()=>Promise<void>;
type ResolveAck=(origin:VoiceTextOrigin)=>Promise<VoiceAck|undefined>;
type Transcriber=Pick<VoiceTranscriber,"available"|"transcribe">;
type Playback=Pick<MusicVoice,"onSpeaker"|"onHostChanged"|"prepareVoiceCommand"|"privacyChanged"|"hostId"|"channelId">;
export type VoiceControlMode="opt-in"|"opt-out"|"status"|"usage";

export function isVoiceControlMode(value:string|null|undefined):value is VoiceControlMode{
  return value==="opt-in"||value==="opt-out"||value==="status"||value==="usage";
}

export function resolveVoiceAck(client:Client,guild:string):ResolveAck {
  return async origin=>{
    if(origin.guild!==guild||!client.user)return;
    const channel=await client.channels.fetch(origin.channel);
    if(channel?.type!==ChannelType.GuildText||channel.guildId!==guild||channel.id!==origin.channel||
      !channel.permissionsFor(client.user)?.has([PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages]))return;
    return async()=>{await channel.send({content:"Skipped the current track.",allowedMentions:{parse:[]}});};
  };
}

const instructions="While you host playback, say only `skip`. NamBot acknowledges a successful skip in the text channel where that track was requested.";

function usage():MusicReply{
  const embed=new EmbedBuilder().setColor(0x5865f2).setTitle("Voice control")
    .setDescription("Only the current playback host can use voice control, and only after opting in.")
    .addFields(
      {name:"Opt in",value:"Use `/music voice-control opt-in` or choose **Opt in** in `/music dashboard`. Start playback from a regular server text channel. Only the opted-in host’s short clips are transcribed locally; audio and transcripts aren’t kept."},
      {name:"Skip the current track",value:"While you host and the music is playing, say just **skip**, one word. A successful skip is confirmed in the original text channel for that track, not in a DM."},
      {name:"Check or turn it off",value:"Use `/music voice-control status` to check your setting. `/music voice-control opt-out` stops processing your voice immediately."},
      {name:"Transfer hosting",value:"Use `/music transfer-host` to choose someone in the same voice channel. They must opt in separately. Hosting does not grant bot-owner permissions."},
    );
  return {content:"",visible:false,embeds:[embed.toJSON()]};
}

export class VoiceControl {
  private nextCapture=0;
  private busy=false;
  private guestConsent?:string;
  private readonly diagnostics=new Map<string,number>();
  get available(){return this.transcriber.available;}
  get enabled(){return this.isOptedIn(this.voice.hostId??this.owner);}

  constructor(private readonly voice:Playback,private readonly owner:string,private readonly preference:VoiceControlPreference,
    private readonly memberInVoice:(speaker:string,channel:string)=>boolean,private readonly acknowledgement:ResolveAck,
    private readonly transcriber:Transcriber=new VoiceTranscriber()){
    voice.onSpeaker=(speaker,channel)=>speaker===this.voice.hostId
      ?this.heard(speaker,channel).catch(()=>log("warn","voice_control_failed"))
      :Promise.resolve();
    voice.onHostChanged=()=>{this.guestConsent=undefined;};
  }

  private isOptedIn(speaker:string){
    return speaker===this.owner?this.preference.enabled():this.guestConsent===speaker;
  }

  configure(mode:VoiceControlMode,actor:string):MusicReply {
    const isOwner=actor===this.owner;
    const channel=this.voice.channelId;
    if(!isOwner&&(!channel||this.voice.hostId!==actor||!this.memberInVoice(actor,channel))){
      return {content:"Only the configured owner or current playback host can change their voice control setting.",visible:false};
    }
    if(mode==="usage")return usage();
    if(mode==="opt-out"){
      let saved=true;
      if(isOwner)saved=this.preference.setEnabled(false);
      else this.guestConsent=undefined;
      this.voice.privacyChanged();
      log(saved?"info":"warn",saved?"voice_control_opted_out":"voice_control_opt_out_not_saved");
      return saved
        ?{content:"Voice controls are off for you. NamBot is no longer processing your voice.",visible:false}
        :{content:"Voice controls are off for now, but the opt-out could not be saved. Check the setting before the next restart.",visible:false};
    }
    if(mode==="opt-in"){
      if(!this.available)return {content:"Local speech recognition is unavailable. Voice controls were not changed.",visible:false};
      if(isOwner&&!this.preference.setEnabled(true))return {content:"Couldn’t save the opt-in. Check the local voice setting.",visible:false};
      if(!isOwner)this.guestConsent=actor;
      log("info","voice_control_opted_in");
      const duration=isOwner?"while you host":"while you host this session";
      return {content:"Voice controls are on for you "+duration+". NamBot may transcribe your short clips locally while music plays; it keeps neither audio nor transcripts. "+instructions,visible:false};
    }
    if(!this.available)return {content:"Local speech recognition is unavailable.",visible:false};
    return {content:this.isOptedIn(actor)?"You’re opted in. "+instructions
      :"Voice controls are off for you. Use `/music voice-control opt-in` to enable them.",visible:false};
  }

  private diagnostic(event:"voice_capture_started"|"voice_capture_empty"|"voice_control_no_match"){
    const now=Date.now();
    if(now<(this.diagnostics.get(event)??0))return;
    this.diagnostics.set(event,now+30_000);
    log("info",event);
  }

  private async heard(speaker:string,channel:string){
    if(this.busy||Date.now()<this.nextCapture||!this.available)return;
    const eligible=()=>this.voice.hostId===speaker&&this.isOptedIn(speaker)&&this.memberInVoice(speaker,channel);
    if(!eligible())return;
    const attempt=this.voice.prepareVoiceCommand(speaker,eligible);
    if(!attempt)return;
    if(attempt.host!==speaker){attempt.close();return;}
    this.busy=true;
    this.nextCapture=Date.now()+2500;
    try {
      this.diagnostic("voice_capture_started");
      const packets=await attempt.capture();
      if(!attempt.valid())return;
      if(!packets){this.diagnostic("voice_capture_empty");return;}
      let text:string;
      try{text=await this.transcriber.transcribe(packets,attempt.signal);}
      finally{packets.length=0;}
      if(!attempt.valid())return;
      if(!isVoiceSkip(text)){this.diagnostic("voice_control_no_match");return;}
      const acknowledge=await this.acknowledgement(attempt.origin).catch(()=>undefined);
      if(!attempt.valid())return;
      if(!acknowledge){log("warn","voice_control_origin_unavailable");return;}
      if(!attempt.skip())return;
      this.nextCapture=Date.now()+2500;
      log("info","voice_track_skipped");
      await acknowledge().catch(()=>log("warn","voice_control_ack_failed"));
    } catch {
      if(!attempt.signal.aborted)log("warn","voice_transcription_failed");
    } finally {attempt.close();this.busy=false;}
  }
}
