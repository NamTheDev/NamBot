import { MusicPolicy, bit } from "./policy/decisions";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  AudioPlayerStatus, createAudioPlayer, createAudioResource, entersState, joinVoiceChannel,
  NoSubscriberBehavior, StreamType, VoiceConnectionStatus,
} from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import type { VoiceChannel } from "discord.js";
import { validateTrack } from "./music-library";
import type { Track } from "./music-library";
import { log } from "./logger";

const MAX_QUEUE = 25;
const IDLE_MS = 30_000;

export function ffmpegArgs(path: string, format: string) {
  return ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe",
    "-f", format, "-i", path, "-map", "0:a:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
    "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "96k", "-application", "audio", "-f", "opus", "pipe:1"];
}

export type VoiceChatTarget = Readonly<{ guild: string; channel: string; valid():boolean }>;
export type PlaybackRequest = Readonly<{ host: string }>;

type Session = {
  channel: string;
  guild: string;
  host: string;
  hostGuard: symbol;
  trackGuard?: symbol;
  connection: VoiceConnection;
  player: AudioPlayer;
  queue: Track[];
  ready: boolean;
  generation: number;
  announced?: number;
  track?: Track;
  child?: ChildProcess;
  idle?: ReturnType<typeof setTimeout>;
};

// Join only to send music. NamBot never subscribes to incoming audio.
export function playbackJoinOptions(channel:VoiceChannel) {
  return {channelId:channel.id,guildId:channel.guild.id,adapterCreator:channel.guild.voiceAdapterCreator,
    selfDeaf:true,selfMute:false,daveEncryption:true};
}

export class MusicVoice {
  private session?: Session;
  onTrackPlaying?: (track:Track,chat:VoiceChatTarget)=>Promise<void>;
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
    s.host=target;
    s.hostGuard=Symbol();
    s.trackGuard=Symbol();
    return true;
  }

  voiceStateChanged(guild:string,user:string,channel:string|null,bot:string|undefined){
    const s=this.session;
    if(s?.guild===guild&&(user===s.host||user===bot)&&channel!==s.channel)this.stop();
  }

  async enqueue(channel:VoiceChannel,track:Track,request:PlaybackRequest):Promise<"started"|"queued"|"full"|"other-channel"|"unavailable"> {
    if(!this.root||!request.host)return "unavailable";
    const {host}=request;
    let s = this.session;
    const action=MusicPolicy.voice_enqueue(bit(!!s && s.channel!==channel.id),
      bit(!!s && s.queue.length>=MAX_QUEUE),bit(!!s && (!s.ready || !!s.track))).$;
    if (action==="OtherChannel") return "other-channel";
    if (action==="VoiceFull") return "full";
    if (action!=="StartPlayback" && action!=="Enqueue") return "unavailable";
    if (s) {
      s.queue.push(track);
      if (action==="Enqueue") return "queued";
      return await this.advance(s) ? "started" : "unavailable";
    }

    const connection = joinVoiceChannel(playbackJoinOptions(channel));
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    s = { channel: channel.id, guild: channel.guild.id, host, hostGuard:Symbol(), connection, player, queue: [track], ready: false, generation: 0 };
    const current = s;
    this.session = current;
    player.on("error", () => log("warn", "music_player_error"));
    player.on("stateChange",(_old,state)=>{
      if(state.status===AudioPlayerStatus.Playing)this.trackPlaying(current,state.resource.metadata);
    });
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

  snapshot() {
    const s = this.session;
    return { current: s?.track, queue: s?.queue.slice() ?? [] };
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
    if (s.idle) clearTimeout(s.idle);
    this.clearTrack(s);
    s.player.stop(true);
    if (s.connection.state.status !== VoiceConnectionStatus.Destroyed) s.connection.destroy();
    return true;
  }

  private chatTarget(s:Session,extra:()=>boolean):VoiceChatTarget{
    return {guild:s.guild,channel:s.channel,valid:()=>this.session===s&&s.ready&&
      s.connection.state.status===VoiceConnectionStatus.Ready&&s.connection.joinConfig.channelId===s.channel&&extra()};
  }

  private trackPlaying(s:Session,metadata:unknown){
    const track=s.track, generation=s.generation;
    if(!this.onTrackPlaying||!track||metadata!==generation||s.announced===generation)return;
    const chat=this.chatTarget(s,()=>s.generation===generation&&s.track===track&&
      s.player.state.status===AudioPlayerStatus.Playing&&s.player.state.resource.metadata===generation);
    if(!chat.valid())return;
    s.announced=generation;
    void this.onTrackPlaying(track,chat).catch(()=>log("warn","music_now_playing_failed"));
  }

  private clearTrack(s: Session) {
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
    const track = s.queue.shift();
    if (!track) {
      s.idle = setTimeout(() => {
        if (this.session === s && !s.track && !s.queue.length) this.stop();
      }, IDLE_MS);
      s.idle.unref();
      return false;
    }
    s.track = track;
    s.trackGuard=Symbol();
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
      s.player.play(createAudioResource(child.stdout,{inputType:StreamType.OggOpus,metadata:generation}));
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
