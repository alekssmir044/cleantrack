import { type Track, type Part, type Rules, type Measure, analyzedState } from '../domain.ts'
import { save } from '../storage/db.ts'
import { getFile, reserve, writeFile } from '../storage/files.ts'
import { windowCount } from '../audio/windows.ts'
import { decode, makePeaks } from '../audio/decode.ts'
import { stitchWords, type analysisResult } from '../words/transcript.ts'
import { filter, provisional, reanchor } from '../words/filter.ts'
import { analysisVersion } from './reuse.ts'
import { runWorker } from './jobs.ts'

export interface Progress {label:string; value:number; detail?:unknown}
export type Notify = (progress:Progress)=>void
type Init = {kind:'init';ms:number;meta:unknown}
type Separation = Init | {kind:'block'; completed:number;bytes:number;ms:number}
type Recognition = Init | {kind:'repair';blocks:number;bytes:number} | {kind:'plan'; count:number} | {kind:'part';part:Part;ms:number}
type RecognitionResult = {kind:'done'; result:ReturnType<typeof analysisResult>}

function addTime(t:Track,key:Measure,ms:number) {
  t.timings[key]=(t.timings[key]??0)+Math.round(ms)
}

export async function separate(t:Track, signal:AbortSignal, notify:Notify) {
  t.phase='decode'
  notify({label:'Читаем аудио',value:0})
  const start=performance.now()
  const original=await decode(await getFile(t.id,'source'),t.name,signal)
  signal.throwIfAborted()
  const frames=original[0].length
  if (t.frames && (frames!==t.frames || original.length!==t.channels))
    throw new Error('Длина или число каналов изменились. Привяжите исходник с теми же параметрами.')
  t.frames=frames
  t.channels=original.length
  const peaks=makePeaks(original)
  await writeFile(t.id,'peaks',new Blob([peaks]))
  addTime(t,'decode',performance.now()-start)
  await save(t)
  signal.throwIfAborted()
  const count=windowCount(frames)
  if (t.vocalBlocks>=count) return
  await reserve(Math.ceil(frames*8*(count-t.vocalBlocks)/count) + 3_000_000)
  t.phase='separate'
  await save(t)
  const announce=(label:string,detail?:unknown)=>notify({label,detail,value:.03+.61*t.vocalBlocks/count})
  announce('Запускаем Demucs')
  signal.throwIfAborted()
  await runWorker<{kind:'done'},Separation>(
    new Worker(new URL('./demucs.worker.ts',import.meta.url),{type:'module',name:'Demucs · вокал'}),
    {id:t.id,input:original,from:t.vocalBlocks},signal,async msg=>{
      if (msg.kind==='init') {
        addTime(t,'demucsInit',msg.ms)
      } else {
        addTime(t,'demucs',msg.ms)
        t.vocalBlocks=msg.completed
        t.vocalBytes+=msg.bytes
        await save(t)
      }
      announce(`Вокал · ${Math.min(count,t.vocalBlocks+1)} из ${count}`,msg.kind==='init'?msg.meta:undefined)
    },original.map(v=>v.buffer))
}

async function recognize(t:Track, signal:AbortSignal, notify:Notify) {
  t.phase='asr'
  await save(t)
  signal.throwIfAborted()
  const announce=(label:string,detail?:unknown)=>notify({
    label,detail,value:.64+.34*t.parts.length/Math.max(1,t.partCount)
  })
  announce('Готовим вокал для Whisper')
  const {result}=await runWorker<RecognitionResult,Recognition>(
    new Worker(new URL('./asr.worker.ts',import.meta.url),{type:'module',name:'Whisper · русский язык'}),
    {id:t.id,frames:t.frames,parts:t.parts},signal,async msg=>{
      if (msg.kind==='repair') {
        t.vocalBlocks=msg.blocks
        t.vocalBytes=msg.bytes
        return
      }
      if (msg.kind==='plan') {
        t.partCount=msg.count
        announce(msg.count?'Запускаем Whisper':'Проверяем активность вокала',msg)
        return
      }
      if (msg.kind==='init') addTime(t,'asrInit',msg.ms)
      else {
        addTime(t,'asr',msg.ms)
        t.parts.push(msg.part)
        const words=stitchWords(t.parts)
        t.marks=provisional(words,t.frames,t.rules!,reanchor(t.words,words,t.marks))
        t.words=words
        t.transcript=t.words.map(w=>w.text).join(' ')
        await save(t)
      }
      announce(`Слова · ${Math.min(t.parts.length+1,t.partCount)} из ${t.partCount}`,msg.kind==='init'?msg.meta:undefined)
    })
  t.marks=reanchor(t.words,result.words,t.marks)
  Object.assign(t,result)
}

export async function analyze(t:Track, rules:Rules, signal:AbortSignal, notify:Notify) {
  t.error=''
  t.rules ??= structuredClone(rules)
  if (!t.frames || t.vocalBlocks<windowCount(t.frames)) await separate(t,signal,notify)
  signal.throwIfAborted()
  if (t.analyzed) {
    // Restore a missing/corrupt vocal tail without repeating recognition
    // or invalidating the user's edits and review decisions.
    t.phase=analyzedState(t)
    t.revision++
    await save(t)
    notify({label:'Вокал восстановлен',value:1})
    return
  }
  // The Demucs worker and its WASM heap have been released before this call.
  await recognize(t,signal,notify)
  signal.throwIfAborted()
  notify({label:'Сверяем со словарём',value:.99})
  const now=performance.now()
  t.marks=filter(t.words,t.gaps,t.frames,t.rules,t.marks)
  addTime(t,'filter',performance.now()-now)
  t.analysisVersion=analysisVersion
  t.analyzed=true
  t.checked=false
  t.revision++
  t.phase=analyzedState(t)
  await save(t)
  notify({label:t.phase==='done'?'Готово':'Нужна проверка',value:1})
}
