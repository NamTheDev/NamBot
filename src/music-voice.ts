import { Policy, bit } from "./policy/decisions";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  AudioPlayerStatus, EndBehaviorType, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel,
  NoSubscriberBehavior, StreamType, VoiceConnectionStatus,
} from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import type { VoiceChannel } from "discord.js";
import { validateTrack } from "./music-library";
import type { Track } from "./music-library";
import { log } from "./logger";
import { captureOpus } from "./voice-audio";

const MAX_QUEUE = 25;
const IDLE_MS = 30_000;

export function ffmpegArgs(path: string, format: string) {
  return ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe",
    "-f", format, "-i", path, "-map", "0:a:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
    "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "96k", "-application", "audio", "-f", "opus", "pipe:1"];
}

export type VoiceTextOrigin = Readonly<{ guild: string; channel: string }>;
export type PlaybackRequest = Readonly<{ host: string; receive: boolean; origin?: VoiceTextOrigin }>;
type QueueEntry = { track: Track; origin?: VoiceTextOrigin };

type Session = {
  channel: string;
  guild: string;
  host: string;
  hostGuard: symbol;
  trackGuard?: symbol;
  connection: VoiceConnection;
  player: AudioPlayer;
  queue: QueueEntry[];
  ready: boolean;
  generation: number;
  track?: QueueEntry;
  child?: ChildProcess;
  idle?: ReturnType<typeof setTimeout>;
  onSpeaking?: (speaker:string)=>void;
};

export interface VoiceAttempt {
  readonly signal: AbortSignal;
  readonly host: string;
  readonly origin: VoiceTextOrigin;
  valid(): boolean;
  skip(): boolean;
  capture(): Promise<Buffer[]|undefined>;
  close(): void;
}
export class MusicVoice {
  private session?: Session;
  private attempt?: VoiceAttempt;
  onSpeaker?: (speaker:string,channel:string)=>Promise<void>;
  onHostChanged?: ()=>void;
  constructor(private readonly root: string | undefined) {}
  get channelId() { return this.session?.channel; }
  get guildId() { return this.session?.guild; }
  get hostId() { return this.session?.host; }

  guard(action:string):symbol|undefined {
    if(action==="skip")return this.session?.trackGuard;
    if(action==="stop"||action==="transfer-host")return this.session?.hostGuard;
    return undefined;
  }

  transferHost(actor:string,target:string){
    const s=this.session;
    if(!s?.track||!s.ready||s.host!==actor||!target||target===actor)return false;
    this.attempt?.close();
    s.host=target;
    s.hostGuard=Symbol();
    s.trackGuard=Symbol();
    this.onHostChanged?.();
    return true;
  }

  voiceStateChanged(guild:string,user:string,channel:string|null,bot:string|undefined){
    const s=this.session;
    if(s?.guild===guild&&(user===s.host||user===bot)&&channel!==s.channel)this.stop();
  }

  async enqueue(channel:VoiceChannel,track:Track,request:PlaybackRequest):Promise<"started"|"queued"|"full"|"other-channel"|"unavailable"> {
    if(!this.root||!request.host)return "unavailable";
    const {host,receive,origin}=request;
    const entry:QueueEntry={track,origin};
    let s = this.session;
    const action=Policy.voice_enqueue(bit(!!s && s.channel!==channel.id),
      bit(!!s && s.queue.length>=MAX_QUEUE),bit(!!s && (!s.ready || !!s.track))).$;
    if (action==="OtherChannel") return "other-channel";
    if (action==="VoiceFull") return "full";
    if (action!=="StartPlayback" && action!=="Enqueue") return "unavailable";
    if (s) {
      s.queue.push(entry);
      if (action==="Enqueue") return "queued";
      return await this.advance(s) ? "started" : "unavailable";
    }

    const connection = joinVoiceChannel({
      channelId: channel.id, guildId: channel.guild.id, adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: !receive, selfMute: false, daveEncryption: true,
    });
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    s = { channel: channel.id, guild: channel.guild.id, host, hostGuard:Symbol(), connection, player, queue: [entry], ready: false, generation: 0 };
    const current = s;
    this.session = current;
    if(receive){
      current.onSpeaking=speaker=>{
        if(this.session===current&&current.ready&&current.player.state.status===AudioPlayerStatus.Playing)
          void this.onSpeaker?.(speaker,current.channel);
      };
      connection.receiver.speaking.on("start",current.onSpeaking);
    }
    player.on("error", () => log("warn", "music_player_error"));
    player.on(AudioPlayerStatus.Idle, () => {
      if (this.session !== current) return;
      this.clearTrack(current);
      void this.advance(current);
    });
    connection.on("error", () => {
      log("warn", "music_voice_error");
      if (this.session === current) this.stop();
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (this.session === current) this.stop();
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      if (this.session === current) this.stop();
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
      if (this.session !== current) return "unavailable";
      connection.subscribe(player);
      current.ready = true;
      return await this.advance(current) ? "started" : "unavailable";
    } catch {
      log("warn", "music_voice_unavailable");
      if (this.session === current) this.stop();
      return "unavailable";
    }
  }

  prepareVoiceCommand(speaker:string, eligible:()=>boolean):VoiceAttempt|undefined {
    const s=this.session, origin=s?.track?.origin;
    if(this.attempt||!s||s.host!==speaker||!origin||origin.guild!==s.guild||!s.ready||s.connection.joinConfig.selfDeaf||
      s.player.state.status!==AudioPlayerStatus.Playing||!eligible())return;
    const generation=s.generation, controller=new AbortController();
    let started=false;
    const stillCurrent=()=>this.session===s&&s.host===speaker&&s.generation===generation&&!!s.track&&s.ready&&
      s.connection.state.status===VoiceConnectionStatus.Ready&&s.player.state.status===AudioPlayerStatus.Playing&&eligible();
    const valid=()=>!controller.signal.aborted&&this.attempt===attempt&&stillCurrent();
    const attempt:VoiceAttempt={
      signal:controller.signal,host:s.host,origin,valid,
      skip:()=>valid()&&this.skip(),
      capture:async()=>{
        if(started||!valid())return;
        started=true;
        const stream=s.connection.receiver.subscribe(speaker,{end:{behavior:EndBehaviorType.AfterSilence,duration:450}});
        return await captureOpus(stream,valid,controller.signal);
      },
      close:()=>{if(this.attempt===attempt)this.attempt=undefined;controller.abort();}
    };
    this.attempt=attempt;
    return attempt;
  }

  privacyChanged() {
    if(this.attempt&&!this.attempt.valid())this.attempt.close();
  }

  snapshot() {
    const s = this.session;
    return { current: s?.track?.track, queue: s?.queue.map(entry=>entry.track) ?? [] };
  }

  skip() {
    const s = this.session;
    if (!s?.track) return false;
    this.clearTrack(s);
    if (!s.player.stop(true)) void this.advance(s);
    return true;
  }

  stop() {
    const s = this.session;
    if (!s) return false;
    this.session = undefined;
    this.onHostChanged?.();
    if(s.onSpeaking)s.connection.receiver.speaking.off("start",s.onSpeaking);
    if (s.idle) clearTimeout(s.idle);
    this.clearTrack(s);
    s.player.stop(true);
    if (s.connection.state.status !== VoiceConnectionStatus.Destroyed) s.connection.destroy();
    return true;
  }

  private clearTrack(s: Session) {
    this.attempt?.close();
    s.generation++;
    const child = s.child;
    s.child = undefined;
    s.track = undefined;
    s.trackGuard=undefined;
    child?.kill("SIGKILL");
  }

  private async advance(s: Session): Promise<boolean> {
    const root = this.root;
    if (this.session !== s || s.track || !s.ready || !root) return false;
    if (s.idle) clearTimeout(s.idle);
    const entry = s.queue.shift();
    if (!entry) {
      s.idle = setTimeout(() => {
        if (this.session === s && !s.track && !s.queue.length) this.stop();
      }, IDLE_MS);
      s.idle.unref();
      return false;
    }
    s.track = entry;
    s.trackGuard=Symbol();
    const {track}=entry;
    const generation = ++s.generation;
    try {
      const file = await validateTrack(root, track);
      if (this.session !== s || s.generation !== generation) return false;
      const child = spawn("ffmpeg", ffmpegArgs(file, track.format), { stdio: ["ignore", "pipe", "ignore"] });
      s.child = child;
      const fail = () => {
        if (this.session !== s || s.generation !== generation) return;
        log("warn", "music_transcode_failed");
        this.clearTrack(s);
        if (!s.player.stop(true)) void this.advance(s);
      };
      child.once("error", fail);
      child.once("exit", code => { if (code !== 0) fail(); });
      s.player.play(createAudioResource(child.stdout, { inputType: StreamType.OggOpus }));
      return true;
    } catch {
      if (this.session === s && s.generation === generation) {
        log("warn", "music_track_unavailable");
        this.clearTrack(s);
        void this.advance(s);
      }
      return false;
    }
  }
}
