import { isAbort, type Track } from '../domain.ts'
import { maybeFile, reserve, unpackVocal, vocalPath, writeFile } from '../storage/files.ts'
import { HOP, analysisVersion } from './runtime.ts'
import { windowCount } from '../audio/windows.ts'
import { PEAK_STRIDE } from '../audio/decode.ts'
import { releaseSamples } from '../audio/release.ts'
import { save } from '../storage/db.ts'
import type { Notify } from './analyze.ts'

export { analysisVersion }

export function compatible(source:Track,target:Track) {
  return source!==target && source.analyzed && source.phase==='done' &&
    !!source.fingerprint && source.fingerprint===target.fingerprint && source.size===target.size &&
    source.name.toLowerCase().endsWith(target.name.slice(target.name.lastIndexOf('.')).toLowerCase()) &&
    source.analysisVersion===analysisVersion && source.vocalBlocks===windowCount(source.frames) &&
    source.frames>0 && !target.analyzed && !target.vocalBlocks
}

// The two projects own distinct files. Only copy separation metadata,
// never edits or exports made using the original track.
export function assignAnalysis(source:Track,target:Track) {
  if (!compatible(source,target)) throw new Error('Для этого исходника нужно разделить дорожки заново.')
  target.frames=source.frames
  target.channels=source.channels
  target.vocalBlocks=source.vocalBlocks
  target.vocalBytes=source.vocalBytes
  target.revision++
  target.analysisVersion=analysisVersion
  target.analyzed=true
  target.phase='done'
}

export async function reuse(source:Track,target:Track,signal:AbortSignal,notify:Notify) {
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
    notify({label:'Копируем готовые дорожки',value:(i+1)/source.vocalBlocks})
  }
  signal.throwIfAborted()
  assignAnalysis(source,target)
  target.timings.reuse=Math.round(performance.now()-started)
  target.error=''
  await save(target)
  return true
}
