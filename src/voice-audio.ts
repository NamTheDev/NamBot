import type { Readable } from "node:stream";

const MAX_SAMPLES = 48_000 * 4;
const MIN_SAMPLES = 48_000 * 0.45;
const MAX_BYTES = 128 * 1024;
const CRC = Uint32Array.from({length:256}, (_,byte) => {
  let x = byte << 24;
  for (let i=0;i<8;i++) x = (x << 1) ^ ((x >>> 31) ? 0x04c11db7 : 0);
  return x >>> 0;
});

export function opusSamples(packet: Uint8Array): number {
  const toc=packet[0];
  if (toc===undefined || packet.length>4096) throw new Error("Invalid Opus packet");
  const n=(toc&3)===0 ? 1 : (toc&3)===3 ? (packet[1]??0)&63 : 2;
  const k=(toc>>>3)&3;
  const per=toc&128 ? 120<<k : (toc&96)===96 ? (toc&8 ? 960 : 480) : k===3 ? 2880 : 480<<k;
  const total=n*per;
  if (!total || total>5760) throw new Error("Invalid Opus duration");
  return total;
}

function page(packet: Buffer, serial: number, sequence: number, granule: number, flags: number) {
  const segments=Math.floor(packet.length/255)+1;
  const frame=Buffer.alloc(27+segments+packet.length);
  frame.write("OggS",0,"ascii"); frame[5]=flags;
  frame.writeBigUInt64LE(BigInt(granule),6); frame.writeUInt32LE(serial,14); frame.writeUInt32LE(sequence,18);
  frame[26]=segments;
  for(let n=0;n<segments;n++) frame[27+n]=Math.min(255,packet.length-n*255);
  packet.copy(frame,27+segments);
  let crc=0;
  for(const byte of frame) crc=((crc<<8)^CRC[((crc>>>24)^byte)&255]!)>>>0;
  frame.writeUInt32LE(crc,22);
  return frame;
}

export function muxOpus(packets: readonly Buffer[]): Buffer {
  if (!packets.length || packets.length>2000) throw new Error("No bounded voice clip");
  const head=Buffer.alloc(19);
  head.write("OpusHead",0,"ascii"); head[8]=1; head[9]=2; head.writeUInt32LE(48_000,12);
  const tags=Buffer.alloc(16); tags.write("OpusTags",0,"ascii");
  const serial=0x4e414d42;
  const pages=[page(head,serial,0,0,2),page(tags,serial,1,0,0)];
  let samples=0,bytes=0;
  for(const [i,p] of packets.entries()){
    samples+=opusSamples(p);bytes+=p.length;
    if(samples>MAX_SAMPLES||bytes>MAX_BYTES) throw new Error("Voice clip too long");
    pages.push(page(p,serial,i+2,samples,i+1===packets.length?4:0));
  }
  return Buffer.concat(pages);
}

export function pcmToWav(pcm: Buffer): Buffer {
  if (!pcm.length || (pcm.length&1) || pcm.length>128_000) throw new Error("Invalid PCM clip");
  const header=Buffer.alloc(44);
  header.write("RIFF",0,"ascii"); header.writeUInt32LE(36+pcm.length,4);
  header.write("WAVEfmt ",8,"ascii"); header.writeUInt32LE(16,16); header.writeUInt16LE(1,20);
  header.writeUInt16LE(1,22); header.writeUInt32LE(16_000,24); header.writeUInt32LE(32_000,28);
  header.writeUInt16LE(2,32); header.writeUInt16LE(16,34);
  header.write("data",36,"ascii"); header.writeUInt32LE(pcm.length,40);
  return Buffer.concat([header,pcm]);
}

export function captureOpus(stream: Readable, allowed: () => boolean, signal: AbortSignal, ms=6500): Promise<Buffer[]|undefined> {
  return new Promise(resolve=>{
    let done=false,samples=0,bytes=0;
    const packets:Buffer[]=[];
    const finish=(ok:boolean)=>{
      if(done)return;
      done=true;clearTimeout(timer);signal.removeEventListener("abort",abort);
      stream.off("data",onPacket);stream.off("end",onEnd);stream.off("close",abort);
      // Retain a guard for a late receiver error during destroy.
      stream.destroy();
      resolve(ok&&allowed()&&!signal.aborted&&samples>=MIN_SAMPLES ? packets : undefined);
    };
    const abort=()=>finish(false);
    const onEnd=()=>finish(true);
    const onPacket=(chunk:unknown)=>{
      if(!allowed() || !Buffer.isBuffer(chunk)){abort();return;}
      try{samples+=opusSamples(chunk);bytes+=chunk.length;}catch{abort();return;}
      if(samples>MAX_SAMPLES||bytes>MAX_BYTES){abort();return;}
      packets.push(Buffer.from(chunk));
    };
    const timer=setTimeout(abort,ms);
    signal.addEventListener("abort",abort,{once:true});
    stream.on("error",abort).once("end",onEnd).once("close",abort).on("data",onPacket);
    if(signal.aborted||!allowed())abort();
  });
}
