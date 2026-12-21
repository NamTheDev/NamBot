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
import { isYouTubeTrack, mediaEnvironment, youtubeDlArgs, type MusicSource } from "./music-youtube";

import { MAX_QUEUE, type MusicQueueStore } from "./music-queue-store";
const IDLE_MS = 30_000;

export function ffmpegArgs(path: string, format: string) {
  return ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file,pipe",
    "-f", format, "-i", path, "-map", "0:a:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
    "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "96k", "-application", "audio", "-f", "opus", "pipe:1"];
}

export function streamFfmpegArgs() {
  return ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "pipe",
    "-i", "pipe:0", "-map", "0:a:0", "-map_metadata", "-1", "-vn", "-sn", "-dn",
    "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "96k", "-application", "audio",
    "-t", "3600", "-f", "opus", "pipe:1"];
}

export type VoiceOptions = Readonly<{
  source?: MusicSource;
  blocked?: () => boolean;
  allowedRoom?: (channel: VoiceChannel) => boolean;
  allowedListener?: (user: string, bot: string | undefined) => boolean;
}>;
export type VoiceChatTarget = Readonly<{ guild: string; channel: string; valid():boolean }>;
export type PlaybackRequest = Readonly<{ host: string; resume?: boolean }>;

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
  fetcher?: ChildProcess;
  startup?: ReturnType<typeof setTimeout>;
  room?: VoiceChannel;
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
  private pending: Track[];
  private pendingGuard?: symbol;
  constructor(private readonly root: string | undefined, private readonly store?: MusicQueueStore, private readonly options: VoiceOptions = {}) {
    this.pending = store?.load() ?? [];
    if (this.pending.length) this.pendingGuard = Symbol();
  }

  private saveQueue(queue: Track[]): boolean {
    try {
      this.store?.save(queue);
      this.pending = queue.slice();
      this.pendingGuard = queue.length ? Symbol() : undefined;
      return true;
    } catch {
      log("warn", "music_queue_write_failed");
      return false;
    }
  }

  shutdown() {
    this.stop(false);
    this.store?.close();
  }
  get channelId() { return this.session?.channel; }
  get guildId() { return this.session?.guild; }
  get hostId() { return this.session?.host; }

  guard(action:string):symbol|undefined {
    if(action==="skip")return this.session?.trackGuard;
    if(action==="stop")return this.session?.hostGuard ?? this.pendingGuard;
    if(action==="transfer-host")return this.session?.hostGuard;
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
    if(s?.guild!==guild)return;
    if((user===s.host||user===bot)&&channel!==s.channel){this.stop(user===s.host);return;}
    if(channel===s.channel&&this.options.allowedListener&&!this.options.allowedListener(user,bot))this.stop(false);
  }

  async enqueue(channel:VoiceChannel,track:Track,request:PlaybackRequest):Promise<"started"|"queued"|"full"|"other-channel"|"unavailable"> {
    const youtube=this.options.source==="youtube";
    if((!youtube&&!this.root)||!request.host||youtube!==isYouTubeTrack(track)||track.source==="youtube"&&!youtube)
      return "unavailable";
    if(this.options.blocked?.())return "other-channel";
    if(this.options.allowedRoom&&!this.options.allowedRoom(channel))return "unavailable";
    const {host}=request;
    let s = this.session;
    if (request.resume && (s || this.pending[0] !== track)) return "unavailable";
    const action=MusicPolicy.voice_enqueue(bit(!!s && s.channel!==channel.id),
      bit(!!s && s.queue.length>=MAX_QUEUE),bit(!!s && (!s.ready || !!s.track))).$;
    if (action==="OtherChannel") return "other-channel";
    if (action==="VoiceFull") return "full";
    if (action!=="StartPlayback" && action!=="Enqueue") return "unavailable";
    if (s) {
      const next = [...s.queue, track];
      if (!this.saveQueue(next)) return "unavailable";
      s.queue.push(track);
      if (action==="Enqueue") return "queued";
      return await this.advance(s) ? "started" : "unavailable";
    }

    if (!request.resume && this.pending.length >= MAX_QUEUE) return "full";
    const initial = request.resume ? this.pending.slice() : [track, ...this.pending];
    // Preserve the requested track if a restart happens while connecting.
    if (!request.resume && !this.saveQueue(initial)) return "unavailable";
    const connection = joinVoiceChannel(playbackJoinOptions(channel));
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
    s = { channel: channel.id, guild: channel.guild.id, host, hostGuard:Symbol(), connection, player, queue: initial, ready: false, generation: 0, room:channel };
    const current = s;
    this.session = current;
    player.on("error", () => log("warn", "music_player_error"));
    player.on("stateChange",(_old,state)=>{
      if(state.status===AudioPlayerStatus.Playing){
        if(current.startup)clearTimeout(current.startup);
        current.startup=undefined;
        this.trackPlaying(current,state.resource.metadata);
      }
    });
    player.on(AudioPlayerStatus.Idle, () => {
      if (this.session !== current) return;
      this.clearTrack(current);
      void this.advance(current);
    });
    connection.on("error", () => {
      log("warn", "music_voice_error");
      if (this.session === current) this.stop(false);
    });
    connection.on(VoiceConnectionStatus.Destroyed, () => {
      if (this.session === current) this.stop(false);
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      if (this.session === current) this.stop(false);
    });
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
      if (this.session !== current) return "unavailable";
      connection.subscribe(player);
      current.ready = true;
      return await this.advance(current) ? "started" : "unavailable";
    } catch {
      log("warn", "music_voice_unavailable");
      if (this.session === current) this.stop(false);
      return "unavailable";
    }
  }

  snapshot() {
    const s = this.session;
    return { current: s?.track, queue: s?.queue.slice() ?? this.pending.slice() };
  }

  skip() {
    const s = this.session;
    if (!s?.track) return false;
    this.clearTrack(s);
    if (!s.player.stop(true)) void this.advance(s);
    return true;
  }

  stop(clearQueue = true) {
    const s = this.session;
    if (!s && (!clearQueue || !this.pending.length)) return false;
    if (clearQueue && !this.saveQueue([])) {
      // Stop audio even if the disk is unavailable; retain the saved queue.
      if (s) this.stop(false);
      return false;
    }
    if (!s) return true;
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
    const child = s.child, fetcher=s.fetcher;
    if(s.startup)clearTimeout(s.startup);
    s.startup=undefined;
    s.child = undefined;
    s.fetcher=undefined;
    s.track = undefined;
    s.trackGuard=undefined;
    child?.kill("SIGKILL");
    fetcher?.kill("SIGKILL");
  }

  private async advance(s: Session): Promise<boolean> {
    const root = this.root;
    const youtube=this.options.source==="youtube";
    if (this.session !== s || s.track || !s.ready || (!youtube&&!root)) return false;
    if(this.options.allowedRoom&&(!s.room||!this.options.allowedRoom(s.room))){this.stop(false);return false;}
    if (s.idle) clearTimeout(s.idle);
    const track = s.queue[0];
    if (!track) {
      s.idle = setTimeout(() => {
        if (this.session === s && !s.track && !s.queue.length) this.stop(false);
      }, IDLE_MS);
      s.idle.unref();
      return false;
    }
    if (!this.saveQueue(s.queue.slice(1))) {
      this.stop(false);
      return false;
    }
    s.queue.shift();
    s.track = track;
    s.trackGuard=Symbol();
    const generation = ++s.generation;
    try {
      const file = youtube ? undefined : await validateTrack(root!, track);
      if (this.session !== s || s.generation !== generation) return false;
      if(this.options.allowedRoom&&(!s.room||!this.options.allowedRoom(s.room))){this.stop(false);return false;}
      const args = youtube ? streamFfmpegArgs() : ffmpegArgs(file!, track.format);
      const child = spawn("ffmpeg", args, { env:mediaEnvironment(), stdio: [youtube?"pipe":"ignore", "pipe", "ignore"] });
      s.child = child;
      const fail = () => {
        if (this.session !== s || s.generation !== generation) return;
        log("warn", "music_transcode_failed");
        this.clearTrack(s);
        if (!s.player.stop(true)) void this.advance(s);
      };
      child.once("error", fail);
      child.once("exit", code => { if (code !== 0) fail(); });
      if(youtube){
        const fetcher=spawn("yt-dlp",youtubeDlArgs(track),{env:mediaEnvironment(),stdio:["ignore","pipe","ignore"]});
        s.fetcher=fetcher;
        fetcher.once("error",fail);
        fetcher.once("exit", code=>{if(code!==0)fail();});
        child.stdin!.on("error",fail);
        fetcher.stdout.on("error",fail);
        fetcher.stdout.pipe(child.stdin!);
        s.startup=setTimeout(fail,35_000).unref();
      }
      s.player.play(createAudioResource(child.stdout!,{inputType:StreamType.OggOpus,metadata:generation}));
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
