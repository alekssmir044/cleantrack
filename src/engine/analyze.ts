import type { Track, Measure } from '../domain.ts'
import { save } from '../storage/db.ts'
import { getFile, reserve, writeFile } from '../storage/files.ts'
import { windowCount } from '../audio/windows.ts'
import { decode, makePeaks } from '../audio/decode.ts'
import { releaseSamples } from '../audio/release.ts'
import { analysisVersion, HOP } from './runtime.ts'
import { runWorker } from './jobs.ts'
import { recordBackend, withAcceleration } from './acceleration.ts'

export interface Progress {label:string; value:number; detail?:unknown}
export type Notify = (progress:Progress)=>void
type Init = {kind:'init';ms:number;meta:unknown}
type Separation = Init | {kind:'block'; completed:number;bytes:number;ms:number}

function addTime(t:Track,key:Measure,ms:number) {
  t.timings[key]=(t.timings[key]??0)+Math.round(ms)
}

export async function separate(t:Track, signal:AbortSignal, notify:Notify) {
  t.phase='decode'
  notify({label:'Читаем аудио',value:0})
  const start=performance.now()
  const source=await getFile(t.id,'source')
  let original=await decode(source,t.name,signal)
  try {
    signal.throwIfAborted()
    const frames=original[0].length
    if (t.frames && (frames!==t.frames || original.length!==t.channels))
      throw new Error('Длина или число каналов изменились. Привяжите исходник с теми же параметрами.')
    t.frames=frames
    t.channels=original.length
    const peaks=makePeaks(original)
    await writeFile(t.id,'peaks',new Blob([peaks]),signal)
    addTime(t,'decode',performance.now()-start)
    await save(t)
    signal.throwIfAborted()
    const count=windowCount(frames)
    if (t.vocalBlocks===count) return
    // Each completed, non-final block contains one hop of stereo float32.
    await reserve((frames-t.vocalBlocks*HOP)*8 + 3_000_000)
    t.phase='separate'
    await save(t)
    const announce=(label:string,detail?:unknown)=>notify({label,detail,value:.03+.96*t.vocalBlocks/count})
    await withAcceleration(signal, async backend=>{
      // Teardown can fail even after the last block was committed.
      if (t.vocalBlocks===count) return
      const gpu=backend==='webgpu'
      const label=gpu?'WebGPU':'CPU'
      // The failed worker was terminated and owns the previous PCM. Decode
      // again only on fallback, without retaining a second copy for long tracks.
      if (!original[0].byteLength) {
        announce('Переходим на CPU')
        original=await decode(source,t.name,signal)
        if (original[0].length!==frames || original.length!==t.channels)
          throw new Error('Параметры исходника изменились. Привяжите файл заново.')
      }
      signal.throwIfAborted()
      announce(gpu?'Проверяем WebGPU':'Запускаем на CPU')
      await runWorker<{kind:'done'},Separation>(
        new Worker(new URL('./demucs.worker.ts',import.meta.url),{type:'module',name:'Demucs · разделение'}),
        {id:t.id,input:original,from:t.vocalBlocks,backend},signal,async msg=>{
          if (msg.kind==='init') {
            addTime(t,'demucsInit',msg.ms)
          } else {
            addTime(t,'demucs',msg.ms)
            recordBackend(t,backend)
            t.vocalBlocks=msg.completed
            t.vocalBytes+=msg.bytes
            await save(t)
          }
          if (t.vocalBlocks===count) announce('Сохраняем дорожки')
          else announce(`${label} · блок ${t.vocalBlocks+1} из ${count}`,msg.kind==='init'?msg.meta:undefined)
        },original.map(v=>v.buffer),gpu?90_000:0)
    })
  } finally {
    // Successful transfers already detached these buffers. If preparation
    // was cancelled earlier, release the decoded PCM before the next track.
    releaseSamples(...original)
  }
}

export async function analyze(t:Track, signal:AbortSignal, notify:Notify) {
  t.error=''
  signal.throwIfAborted()
  const repairing=t.analyzed
  if (!t.frames || t.vocalBlocks<windowCount(t.frames)) await separate(t,signal,notify)
  signal.throwIfAborted()
  if (!t.frames || t.vocalBlocks!==windowCount(t.frames)) throw new Error('Разделение не завершено. Повторите обработку.')
  // Leave manual selections intact when rebuilding a missing vocal tail.
  t.analysisVersion=analysisVersion
  t.analyzed=true
  t.revision++
  t.phase='done'
  await save(t)
  notify({label:repairing?'Дорожки восстановлены':'Дорожки готовы',value:1})
}
