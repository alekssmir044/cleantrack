import { analyzedState, isAbort, type Rules, type Track } from '../domain.ts'
import { maybeFile, reserve, unpackVocal, vocalPath, writeFile } from '../storage/files.ts'
import { HOP } from './runtime.ts'
import { windowCount } from '../audio/windows.ts'
import { PEAK_STRIDE } from '../audio/decode.ts'
import { releaseSamples } from '../audio/release.ts'
import { filter } from '../words/filter.ts'
import { save } from '../storage/db.ts'
import type { Notify } from './analyze.ts'

// Bump when model digests, decode, windowing or timestamp alignment change.
// Rules, word choices, review decisions and exports are never reused.
export const analysisVersion='ht-2ef0d75_whisper-65caa70_pcm44100_align5'

export function compatible(source:Track,target:Track) {
  return source!==target && source.analyzed && (source.phase==='done' || source.phase==='review') &&
    !!source.fingerprint && source.fingerprint===target.fingerprint && source.size===target.size &&
    source.name.toLowerCase().endsWith(target.name.slice(target.name.lastIndexOf('.')).toLowerCase()) &&
    source.analysisVersion===analysisVersion && source.vocalBlocks===windowCount(source.frames) &&
    source.frames>0 && !target.analyzed && !target.vocalBlocks && !target.parts.length
}

export function assignAnalysis(source:Track,target:Track,rules:Rules) {
  if (!compatible(source,target)) throw new Error('Для этого исходника требуется отдельный анализ.')
  const base=structuredClone({
    frames:source.frames,channels:source.channels,vocalBlocks:source.vocalBlocks,vocalBytes:source.vocalBytes,
    partCount:source.partCount,parts:source.parts,words:source.words,gaps:source.gaps,issues:source.issues,
    transcript:source.transcript,rules:target.rules??rules
  })
  Object.assign(target,base)
  target.marks=filter(base.words,base.gaps,base.frames,base.rules)
  target.revision++
  target.checked=false
  target.analysisVersion=analysisVersion
  target.analyzed=true
  target.phase=analyzedState(target)
}

export async function reuse(source:Track,target:Track,rules:Rules,signal:AbortSignal,notify:Notify) {
  const started=performance.now()
  if (!compatible(source,target)) return false
  notify({label:'Проверяем совпадение исходников',value:0})
  const peaks=await maybeFile(source.id,'peaks')
  if (!peaks || peaks.size!==Math.ceil(source.frames/PEAK_STRIDE)*4) return false
  await reserve(source.vocalBytes+peaks.size)
  signal.throwIfAborted()
  await writeFile(target.id,'peaks',peaks,signal)
  // The target must still work when the first copy is removed. Validate
  // and copy one compressed block at a time, never a queue of raw audio.
  for (let i=0;i<source.vocalBlocks;i++) {
    signal.throwIfAborted()
    const file=await maybeFile(source.id,vocalPath(i))
    if (!file?.size) return false
    const frames=i===source.vocalBlocks-1 ? source.frames-i*HOP : HOP
    try { releaseSamples(await unpackVocal(file,frames)) }
    catch (error) {
      if (isAbort(error)) throw error
      return false
    }
    await writeFile(target.id,vocalPath(i),file,signal)
    notify({label:'Копируем сохранённый анализ',value:(i+1)/source.vocalBlocks})
  }
  signal.throwIfAborted()
  assignAnalysis(source,target,rules)
  target.timings.reuse=Math.round(performance.now()-started)
  target.error=''
  await save(target)
  return true
}
