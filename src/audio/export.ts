import { cached, canExport, type Track } from '../domain.ts'
import { SR } from '../engine/runtime.ts'
import { runWorker } from '../engine/jobs.ts'
import { save } from '../storage/db.ts'
import { exportPath, getFile, loadVocal, maybeFile, removeEntry, reserve, VocalReadError } from '../storage/files.ts'
import { releaseSamples, releaseSound } from './release.ts'
import { decode } from './decode.ts'
import { planEdits, render, type Sound } from './render.ts'

export const estimateMp3 = (t:Track) => Math.ceil(t.frames/SR * 40000) + 6000

export async function openSound(t:Track,needVocal=true,signal?:AbortSignal):Promise<Sound> {
  const f=await maybeFile(t.id,'source')
  if (!f || f.size!==t.size) {
    t.phase='missing'
    t.sourceReady=false
    t.error='Нет локальной копии. Привяжите исходник в «Истории».'
    await save(t)
    throw new Error(t.error)
  }
  const original=await decode(f,t.name,signal)
  try {
    if (original[0].length!==t.frames || original.length!==t.channels)
      throw new Error('Длина или число каналов отличаются от сохранённой разметки.')
    signal?.throwIfAborted()
    const vocal=needVocal ? await loadVocal(t.id,t.frames,t.channels,signal) : [new Float32Array()] as [Float32Array]
    return {original,vocal}
  } catch (error) {
    releaseSamples(...original)
    if (error instanceof VocalReadError) {
      t.phase='error'
      t.vocalBlocks=error.blocks
      t.vocalBytes=error.bytes
      t.error=error.message
      t.failures.push(t.error)
      await save(t)
    }
    throw error
  }
}

type Next = {kind:'next';from:number;to:number}
export async function encode(t:Track, signal:AbortSignal, progress:(value:number)=>void, active?:Sound) {
  if (!canExport(t)) throw new Error('Анализ не завершён. Завершите его перед экспортом.')
  const revision=t.revision
  const old=t.exported
  if (cached(t)) {
    const file=await maybeFile(t.id,exportPath(revision))
    if (file && file.size===old?.bytes) {progress(1);return file}
  }
  const start=performance.now()
  signal.throwIfAborted()
  await reserve(estimateMp3(t))
  const edits=planEdits(t.marks,t.frames)
  const sound=active ?? await openSound(t,!!edits.length,signal)
  try {
    signal.throwIfAborted()
    const worker=new Worker(new URL('./encode.worker.ts',import.meta.url),{type:'module',name:'MP3 · 320 кбит/с'})
    let limited=0, last=0
    const {bytes,clipped}=await runWorker<{kind:'done';bytes:number;clipped:number},Next>(
      worker,{kind:'start',id:t.id,revision,frames:t.frames,channels:t.channels},signal,({from,to})=>{
        const chunk=render(sound,edits,from,to)
        limited+=chunk.limited
        worker.postMessage({kind:'pcm',chunk:chunk.channels},chunk.channels.map(ch=>ch.buffer))
        if (performance.now()-last>80) {
          progress(from/t.frames)
          last=performance.now()
        }
      })
    if (t.revision!==revision) throw new Error('Во время экспорта изменилась разметка. Повторите экспорт.')
    t.exported={revision,bytes,limited:limited+clipped}
    t.timings.encode=Math.round(performance.now()-start)
    await save(t)
    if (old && old.revision!==revision) await removeEntry(t.id,exportPath(old.revision))
    progress(1)
    return getFile(t.id,exportPath(revision))
  } finally {
    if (!active) releaseSound(sound)
  }
}
