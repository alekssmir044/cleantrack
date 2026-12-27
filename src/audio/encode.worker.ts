import { createEncoder, type WasmMediaEncoder } from 'wasm-media-encoders'
import mp3URL from 'wasm-media-encoders/wasm/mp3?url'
import { errorText } from '../domain.ts'
import { SR } from '../engine/runtime.ts'
import { exportPath, getFile, reserve, writable } from '../storage/files.ts'
import type { Channels } from './windows.ts'

type Input = {kind:'start';id:string;revision:number;frames:number;channels:1|2}
type Pcm = {kind:'pcm';chunk:Channels}
let target: FileSystemWritableFileStream | undefined
let encoder: WasmMediaEncoder<'audio/mpeg'>
let job:Input
let received=0, bytes=0, lastCheck=0, clipped=0

async function write(data:Uint8Array) {
  if (!data.length) return
  const copy=data.slice()
  if (bytes-lastCheck>=4_000_000) {
    await reserve(copy.length)
    lastCheck=bytes
  }
  await target!.write(copy)
  bytes+=copy.length
}

self.onmessage=async({data}:{data:Input|Pcm})=>{
  try {
    if (data.kind==='start') {
      job=data
      // Explicit, separately cacheable WASM also works under a strict connect-src.
      encoder=await createEncoder('audio/mpeg',mp3URL)
      encoder.configure({sampleRate:SR,outputSampleRate:SR,channels:data.channels,bitrate:320})
      target=await writable(data.id,exportPath(data.revision))
    } else {
      const n=data.chunk[0].length
      if (!n || received+n>job.frames) throw new Error('Неверная длина звукового блока.')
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
      await write(encoder.encode(data.chunk))
      received+=n
    }
    if (received===job.frames) {
      await write(encoder.finalize())
      await target!.close()
      target=undefined
      const result=await getFile(job.id,exportPath(job.revision))
      if (result.size!==bytes || bytes<1000 || Math.abs(bytes/40000-job.frames/SR)>.12)
        throw new Error('MP3 записан не полностью. Повторите экспорт.')
      self.postMessage({kind:'done',bytes,clipped})
    } else {
      self.postMessage({kind:'next',from:received,to:Math.min(job.frames,received+32768)})
    }
  } catch (error) {
    await target?.abort().catch(()=>{})
    self.postMessage({kind:'error',message:errorText(error)})
  }
}
