import { audioSuffix, inputFormats } from './formats.ts'
import { inspectM4a } from './m4a.ts'
import { runWorker } from '../engine/jobs.ts'
import { SR } from '../engine/runtime.ts'
import type { Channels } from './windows.ts'

export const PEAK_STRIDE = 512
export function makePeaks(input: Channels) {
  const left = input[0], right = input[1] ?? left
  const peaks = new Int16Array(2 * Math.ceil(left.length / PEAK_STRIDE))
  for (let i=0; i<left.length; i+=PEAK_STRIDE) {
    const n = Math.min(left.length, i+PEAK_STRIDE)
    let max = 0, min = 0
    for (let j=i; j<n; ++j) {
      max = Math.max(max, left[j], right[j])
      min = Math.min(min, left[j], right[j])
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error('Файл содержит некорректные отсчёты')
    peaks[2*i/PEAK_STRIDE] = Math.max(-32767, Math.round(min*32767))
    peaks[2*i/PEAK_STRIDE+1] = Math.min(32767, Math.round(max*32767))
  }
  return peaks
}

function mp3Frame(d: Uint8Array, i: number) {
  const version = (d[i+1] >> 3) & 3
  const layer = (d[i+1] >> 1) & 3
  const rate = (d[i+2] >> 2) & 3
  const bit = d[i+2] >> 4
  if (d[i] !== 255 || (d[i+1] & 224) !== 224 || version === 1 ||
      layer !== 1 || rate === 3 || bit === 0 || bit === 15) return 0
  const bitrate = (version === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
    [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bit]
  const hz = [44100,48000,32000][rate] / (version===3 ? 1 : version===2 ? 2 : 4)
  return Math.floor((version===3 ? 144000 : 72000) * bitrate / hz) + ((d[i+2]>>1)&1)
}

export function validateInput(data: Uint8Array, filename:string) {
  if (!data.length) throw new Error('Пустой файл. Выберите другой MP3, FLAC или M4A.')
  if (!audioSuffix.test(filename)) throw new Error(`Поддерживаются только ${inputFormats}.`)
  if (/\.m4a$/i.test(filename)) return inspectM4a(data)
  let i = 0
  while (data[i]===73 && data[i+1]===68 && data[i+2]===51) {
    const bytes = data.subarray(i+6,i+10).reduce((a,b)=>a*128+(b&127),0)
    i += bytes + 10 + (data[i+3]===4 && data[i+5]&16 ? 10 : 0)
  }
  if (/\.flac$/i.test(filename)) {
    if (data.length < i+42 || String.fromCharCode(...data.subarray(i,i+4)) !== 'fLaC' ||
        (data[i+4]&127) !== 0) throw new Error('Повреждён заголовок FLAC.')
    const header = new DataView(data.buffer,data.byteOffset+i+18,8)
    const rate = header.getUint32(0) >>> 12
    const frames = (header.getUint32(0)&15)*2**32 + header.getUint32(4)
    if (!rate) throw new Error('Не указана частота FLAC.')
    return frames ? Math.round(frames * SR / rate) : undefined
  }
  const end = Math.min(i+8192, data.length-3)
  while (i<end) {
    const size = mp3Frame(data,i)
    if (size && (i+size===data.length || mp3Frame(data,i+size))) break
    ++i
  }
  if (i>=end) throw new Error('Не найдено звуковых кадров MP3. Проверьте файл.')
  const start = i
  // Xing/Info is optional. Its frame count catches files truncated at a
  // valid frame boundary where a decoder would silently return a prefix.
  const mpeg1=((data[start+1]>>3)&3)===3
  const mono=(data[start+3]>>6)===3
  const info=start+4+(mpeg1?(mono?17:32):(mono?9:17))
  let declared=0,frames=0
  if (info+12<=data.length && ['Info','Xing'].includes(String.fromCharCode(...data.subarray(info,info+4)))) {
    const header=new DataView(data.buffer,data.byteOffset+info+4,8)
    if (header.getUint32(0)&1) declared=header.getUint32(4)
  }
  while (i+4<=data.length) {
    const size = mp3Frame(data,i)
    if (!size) break
    i += size
    frames++
  }
  if (declared && frames<declared) throw new Error('В MP3 меньше кадров, чем указано в заголовке. Проверьте копию файла.')
  if (i > data.length) throw new Error('Последний кадр MP3 оборван. Проверьте копию файла.')
  if (data.length-i > 4096 && i-start < data.length * .8 &&
      !/^(?:TAG|APETAGEX|ID3)/.test(String.fromCharCode(...data.subarray(i,i+8)))) {
    throw new Error('Поток MP3 прерван или повреждён.')
  }
}

export async function decode(file: Blob, name: string, signal?:AbortSignal): Promise<Channels> {
  const bytes = await file.arrayBuffer()
  signal?.throwIfAborted()
  const expected = validateInput(new Uint8Array(bytes), name)
  if (typeof expected==='object' && expected.codec==='alac') {
    const result=await runWorker<{kind:'done';channels:Channels},never>(
      new Worker(new URL('./alac.worker.ts',import.meta.url),{type:'module',name:'M4A · Apple Lossless'}),
      {bytes,config:expected},signal??new AbortController().signal,()=>{},[bytes,expected.packets.buffer])
    return result.channels
  }
  const context = new OfflineAudioContext(2, 1, SR)
  let audio: AudioBuffer
  try { audio = await context.decodeAudioData(bytes) }
  catch {
    if (typeof expected==='object')
      throw new Error('Браузер не смог прочитать звук M4A. Проверьте файл AAC без защиты или откройте его в Chrome на Mac.')
    throw new Error('Браузер не смог прочитать аудио. Проверьте целостность MP3 или FLAC.')
  }
  signal?.throwIfAborted()
  if (!audio.length || audio.sampleRate !== SR) throw new Error('Не удалось получить аудио 44,1 кГц.')
  if (audio.numberOfChannels > 2) throw new Error('Нужен монофайл или стереофайл.')
  // AAC priming/padding depends on the encoder. Check for incomplete
  // decoding without applying a second trim after Web Audio gapless edits.
  if (typeof expected==='object' && expected.seconds && audio.length+SR*expected.primingAllowance<expected.seconds*SR)
    throw new Error('Прочитана только часть M4A. Проверьте файл.')
  if (typeof expected==='number' && Math.abs(audio.length-expected)>4) throw new Error('Прочитана только часть FLAC. Проверьте файл.')
  const left = audio.getChannelData(0)
  return audio.numberOfChannels === 1 ? [left] : [left, audio.getChannelData(1)]
}
