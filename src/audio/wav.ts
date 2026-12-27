import { SR } from '../engine/runtime.ts'
import type { Channels } from './windows.ts'

const WIDTH = 3
const SCALE = 1 << 23

// RIFF chunks are word-aligned. The data chunk does not count its pad
// byte, but the outer RIFF header and the on-disk file size include it.
export function wavSize(frames:number, channels:1|2) {
  const bytes = frames * channels * WIDTH
  const size = 44 + bytes + (bytes % 2)
  if (!Number.isSafeInteger(frames) || frames<1 || channels!==1 && channels!==2)
    throw new Error('Неверные параметры дорожки WAV.')
  if (size-8 > 0xffffffff) throw new Error('Размер WAV превышает 4 ГБ. Выберите MP3.')
  return size
}

export function wavHeader(frames:number, channels:1|2) {
  const size = wavSize(frames,channels)
  const data = new Uint8Array(44)
  const view = new DataView(data.buffer)
  const text = new TextEncoder()
  const block = WIDTH * channels
  data.set(text.encode('RIFF'),0)
  view.setUint32(4,size-8,true)
  data.set(text.encode('WAVEfmt '),8)
  view.setUint32(16,16,true)
  view.setUint16(20,1,true) // Linear PCM
  view.setUint16(22,channels,true)
  view.setUint32(24,SR,true)
  view.setUint32(28,SR*block,true)
  view.setUint16(32,block,true)
  view.setUint16(34,8*WIDTH,true)
  data.set(text.encode('data'),36)
  view.setUint32(40,frames*block,true)
  return data
}

// Stereo is interleaved L,R. Keep all channels aligned to the same
// 24-bit scale. There is no per-layer normalization or resampling.
export function pcm24(channels:Channels) {
  const n = channels[0].length
  const data = new Uint8Array(n*channels.length*WIDTH)
  let p = 0
  for (let i=0; i<n; i++) {
    for (let c=0; c<channels.length; c++) {
      const sample = channels[c]![i]
      if (!Number.isFinite(sample)) throw new Error('Некорректный отсчёт WAV.')
      const v = Math.max(-SCALE, Math.min(SCALE-1, Math.round(sample*SCALE)))
      data[p++] = v
      data[p++] = v >> 8
      data[p++] = v >> 16
    }
  }
  return data
}
