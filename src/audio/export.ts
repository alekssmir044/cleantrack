import { canExport, type Track } from '../domain.ts'
import { SR } from '../engine/runtime.ts'
import { runWorker } from '../engine/jobs.ts'
import { save } from '../storage/db.ts'
import { exportPath, folder, getFile, loadVocal, maybeFile, removeEntry, reserve, VocalReadError } from '../storage/files.ts'
import { releaseSamples, releaseSound } from './release.ts'
import { decode } from './decode.ts'
import { planEdits, render, type Sound, type Layer, type Format } from './render.ts'
import { wavSize } from './wav.ts'

export const estimateExport = (t:Pick<Track,'frames'|'channels'>, format:Format) =>
  format==='wav' ? wavSize(t.frames,t.channels) : Math.ceil(t.frames/SR * 40000) + 6000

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
      throw new Error('Длина или число каналов отличаются от сохранённой дорожки.')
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

// A URL handed to the browser can still refer to the OPFS file while a
// second download is starting. Retain the old file, never its audio in RAM.
type Output = NonNullable<Track['exported']>
const outputName = (f:Output)=>exportPath(f.revision,f.layer,f.format)
const GRACE = 300_000
const downloads = new Map<string,{output:Output;timer:number}>()
const activePaths = new Set<string>()
const removing = new Map<string,Promise<void>>()

function discard(t:Track,path:string) {
  const key=t.id+'/'+path
  if (activePaths.has(key) || downloads.has(key) || removing.has(key) ||
    t.exported && outputName(t.exported)===path) return
  const deletion=removeEntry(t.id,path).catch(()=>{}).finally(()=>{removing.delete(key)})
  removing.set(key,deletion)
  return deletion
}

export function retainDownload(t:Track,file:File) {
  if (!t.exported || outputName(t.exported)!==file.name) return
  const key=t.id+'/'+file.name
  const path=file.name
  clearTimeout(downloads.get(key)?.timer)
  const timer=window.setTimeout(()=>{
    downloads.delete(key)
    void discard(t,path)
  },GRACE)
  downloads.set(key,{output:t.exported,timer})
}

// A closed tab loses its deletion timers. Ignore original audio, vocal
// checkpoints, previous-version downloads, and the current cached file.
export async function clearOldExports(t:Track) {
  const dir=await folder(t.id,false)
  for await (const [path,entry] of dir.entries()) {
    if (entry.kind!=='file' || !/^out-\d+-(original|vocals|instrumental|result)\.(wav|mp3)$/.test(path) ||
      t.exported && outputName(t.exported)===path) continue
    const file=await maybeFile(t.id,path)
    if (!file) continue
    const age=Date.now()-file.lastModified
    if (age>=GRACE) await discard(t,path)
    else window.setTimeout(()=>void discard(t,path),GRACE-Math.max(0,age))
  }
}

async function commit(t:Track, output:Output, timing?:number) {
  const old=t.exported, oldTiming=t.timings.encode
  t.exported=output
  if (timing!==undefined) t.timings.encode=timing
  try { await save(t) }
  catch (error) {
    t.exported=old
    t.timings.encode=oldTiming
    throw error
  }
  if (old) await discard(t,outputName(old))
}

type Next = {kind:'next';from:number;to:number}
export async function encode(t:Track, signal:AbortSignal, progress:(value:number)=>void,
  layer:Layer, format:Format, active?:Sound):Promise<File> {
  signal.throwIfAborted()
  if (!canExport(t)) throw new Error('Сначала завершите разделение дорожек.')
  const revision=t.revision
  const path=exportPath(revision,layer,format)
  const key=t.id+'/'+path
  if (activePaths.has(key)) throw new Error('Дождитесь завершения записи дорожки.')
  activePaths.add(key)
  try {
    await removing.get(key)
    signal.throwIfAborted()
    const old=t.exported
    const cached=old && outputName(old)===path ? old : downloads.get(key)?.output
    if (cached) {
      const file=await maybeFile(t.id,path)
      signal.throwIfAborted()
      if (file && file.size===cached.bytes) {
        if (cached!==old) await commit(t,cached)
        progress(1)
        return file
      }
    }
    const start=performance.now()
    const result=await encodeFile(t,signal,progress,layer,format,path,active)
    try {
      signal.throwIfAborted()
      if (t.revision!==revision) throw new Error('Во время экспорта изменились интервалы. Повторите экспорт.')
      const {bytes,limited}=result
      await commit(t,{revision,layer,format,bytes,limited},Math.round(performance.now()-start))
    } catch (error) {
      await removeEntry(t.id,path).catch(()=>{})
      throw error
    }
    progress(1)
    return result.file
  } finally { activePaths.delete(key) }
}

async function encodeFile(t:Track, signal:AbortSignal, progress:(value:number)=>void,
  layer:Layer, format:Format, path:string, active?:Sound) {
  await reserve(estimateExport(t,format))
  signal.throwIfAborted()
  const edits=layer==='result' ? planEdits(t.marks,t.frames) : []
  const needVocal=layer==='vocals' || layer==='instrumental' || edits.length>0
  const sound=active ?? await openSound(t,needVocal,signal)
  try {
    signal.throwIfAborted()
    const worker=new Worker(new URL('./encode.worker.ts',import.meta.url),
      {type:'module',name:format==='wav'?'WAV · 24 бит':'MP3 · 320 кбит/с'})
    let limited=0, last=0
    const {bytes,clipped}=await runWorker<{kind:'done';bytes:number;clipped:number},Next>(
      worker,{kind:'start',id:t.id,path,format,frames:t.frames,channels:t.channels},signal,({from,to})=>{
        const chunk=render(sound,edits,from,to,layer)
        limited+=chunk.limited
        worker.postMessage({kind:'pcm',chunk:chunk.channels},chunk.channels.map(ch=>ch.buffer))
        if (performance.now()-last>80) {
          progress(from/t.frames)
          last=performance.now()
        }
      })
    return {file:await getFile(t.id,path),bytes,limited:limited+clipped}
  } catch (error) {
    await removeEntry(t.id,path).catch(()=>{})
    throw error
  } finally {
    if (!active) releaseSound(sound)
  }
}
