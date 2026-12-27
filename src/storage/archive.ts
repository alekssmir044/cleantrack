import { BlobReader, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js'
import { canExport, errorText, isAbort, type Track } from '../domain.ts'
import { audioName, layerNames } from '../report.ts'
import { encode, estimateExport, openSound } from '../audio/export.ts'
import type { Format, Sound } from '../audio/render.ts'
import { releaseSound } from '../audio/release.ts'
import { getFile, removeEntry, reserve, writable } from './files.ts'
import { save } from './db.ts'
import type { Notify } from '../engine/analyze.ts'

export const ZIP_PART = 200_000_000
export const pairSize=(track:Track, format:Format)=>estimateExport(track,format)*2+2048
export function batches(tracks:Track[], format:Format, max=ZIP_PART) {
  const groups:Track[][]=[]
  let bytes=0
  for (const t of tracks) {
    const size=pairSize(t,format)
    if (!groups.length || bytes+size>max) {groups.push([]);bytes=0}
    groups.at(-1)!.push(t)
    bytes+=size
  }
  return groups
}

// A pair is always the full-length, unedited vocal and instrumental. Only one
// decoded song is held in memory. Add each file before encoding the next one.
export async function archive(tracks:Track[],signal:AbortSignal,notify:Notify,format:Format,
  names:string[],slot:string,direct?:FileSystemFileHandle,active?:Sound) {
  if (!tracks.length || !tracks.every(canExport)) throw new Error('Сначала завершите разделение дорожек.')
  await reserve(tracks.reduce((n,t)=>n+(direct?0:pairSize(t,format))+estimateExport(t,format),0))
  signal.throwIfAborted()
  const target=direct ? await direct.createWritable() : await writable('archives',slot)
  const zip=new ZipWriter(target,{useWebWorkers:false,level:0,keepOrder:true,bufferedWrite:false})
  const omitted:string[]=[]
  let added=0, limited=0
  try {
    for (let i=0;i<tracks.length;i++) {
      const t=tracks[i]
      signal.throwIfAborted()
      let sound:Sound
      notify({label:`Открываем · ${i+1} из ${tracks.length}`,value:i/tracks.length})
      try { sound=active ?? await openSound(t,true,signal) }
      catch (error) {
        if (isAbort(error)) throw error
        omitted.push(names[i]+' — '+errorText(error))
        continue
      }
      try {
        for (const [j,layer] of (['vocals','instrumental'] as const).entries()) {
          signal.throwIfAborted()
          const label=`${layerNames[layer]} · ${i+1} из ${tracks.length}`
          const file=await encode(t,signal,p=>notify({label,value:(i+(j+p*.85)/2)/tracks.length}),layer,format,sound)
          limited+=t.exported?.limited??0
          signal.throwIfAborted()
          await zip.add(audioName(names[i],layer,format),new BlobReader(file),{level:0,signal})
        }
        added++
      } catch (error) {
        if (!isAbort(error)) {
          t.failures.push('Запись дорожек — '+errorText(error))
          await save(t)
        }
        // Never deliver a ZIP with an incomplete pair.
        throw error
      } finally { if (!active) releaseSound(sound) }
    }
    if (!added) throw new Error(omitted[0] || 'Нет готовых дорожек. Проверьте исходники.')
    if (omitted.length) await zip.add('Не выгружено.txt',new TextReader(omitted.join('\n')),{level:0,signal})
    signal.throwIfAborted()
    await zip.close()
    notify({label:'Архив готов',value:1})
    return {added,omitted,limited,file:direct?undefined:await getFile('archives',slot)}
  } catch(error) {
    await target.abort().catch(()=>{})
    if (!direct) await removeEntry('archives',slot).catch(()=>{})
    throw error
  }
}
