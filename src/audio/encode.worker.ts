import { createEncoder, type WasmMediaEncoder } from 'wasm-media-encoders'
import mp3URL from 'wasm-media-encoders/wasm/mp3?url'
import { errorText } from '../domain.ts'
import { SR } from '../engine/runtime.ts'
import { getFile, reserve, writable } from '../storage/files.ts'
import type { Channels } from './windows.ts'
import type { Format } from './render.ts'
import { pcm24, wavHeader, wavSize } from './wav.ts'

type Input = {kind:'start';id:string;path:string;format:Format;frames:number;channels:1|2}
type Pcm = {kind:'pcm';chunk:Channels}
let target: FileSystemWritableFileStream | undefined
let encoder: WasmMediaEncoder<'audio/mpeg'> | undefined
let job:Input
let received=0, bytes=0, lastCheck=0, clipped=0

async function write(data:Uint8Array<ArrayBuffer>) {
  if (!data.length) return
  if (bytes-lastCheck>=4_000_000) {
    await reserve(data.length)
    lastCheck=bytes
  }
  await target!.write(data)
  bytes+=data.length
}

self.onmessage=async({data}:{data:Input|Pcm})=>{
  try {
    if (data.kind==='start') {
      job=data
      if (job.format==='mp3') {
        encoder=await createEncoder('audio/mpeg',mp3URL)
        encoder.configure({sampleRate:SR,outputSampleRate:SR,channels:job.channels,bitrate:320})
      }
      target=await writable(job.id,job.path)
      if (job.format==='wav') await write(wavHeader(job.frames,job.channels))
    } else {
      const n=data.chunk[0].length
      if (!n || received+n>job.frames || data.chunk.length!==job.channels || data.chunk.some(ch=>ch.length!==n))
        throw new Error('Неверная длина звукового блока.')
      for (const channel of data.chunk) {
        for (let i=0;i<channel.length;i++) {
          const value=channel[i]
          if (!Number.isFinite(value)) throw new Error('Неверный отсчёт перед кодированием.')
          if (Math.abs(value)>1) {
            channel[i]=Math.sign(value)
            clipped++
          }
        }
      }
      // MP3 bytes are a view into encoder memory, WAV bytes are already owned.
      await write(encoder ? encoder.encode(data.chunk).slice() : pcm24(data.chunk))
      received+=n
    }
    if (received===job.frames) {
      if (encoder) await write(encoder.finalize().slice())
      else if (bytes%2) await write(new Uint8Array(1))
      await target!.close()
      target=undefined
      const result=await getFile(job.id,job.path)
      const valid=job.format==='wav'
        ? bytes===wavSize(job.frames,job.channels)
        : bytes>=1000 && Math.abs(bytes/40000-job.frames/SR)<=.12
      if (result.size!==bytes || !valid)
        throw new Error(job.format.toUpperCase()+' записан не полностью. Повторите экспорт.')
      self.postMessage({kind:'done',bytes,clipped})
    } else {
      self.postMessage({kind:'next',from:received,to:Math.min(job.frames,received+32768)})
    }
  } catch (error) {
    await target?.abort().catch(()=>{})
    self.postMessage({kind:'error',message:errorText(error)})
  }
}
