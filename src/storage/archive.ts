import { BlobReader, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js'
import { cached, canExport, errorText, isAbort, type Track } from '../domain.ts'
import { cleanNames, report } from '../report.ts'
import { encode, estimateMp3 } from '../audio/export.ts'
import { getFile, removeEntry, reserve, writable } from './files.ts'
import { save } from './db.ts'
import type { Notify } from '../engine/analyze.ts'

export const ZIP_PART = 200_000_000
export function batches(tracks:Track[], max=ZIP_PART) {
  const groups:Track[][]=[]
  let bytes=0
  for (const t of tracks) {
    const size=estimateMp3(t)+65536
    if (!groups.length || bytes+size>max) {groups.push([]);bytes=0}
    groups.at(-1)!.push(t)
    bytes+=size
  }
  return groups
}
export async function archive(tracks:Track[],signal:AbortSignal,notify:Notify,
  direct?:FileSystemFileHandle, slot='batch.zip', names=cleanNames(tracks.map(t=>t.name)),
  failures:{track:Track;position:number}[]=[]) {
  if (!tracks.length || !tracks.every(canExport)) throw new Error('В архив можно добавить только завершённые треки.')
  // Both the stored MP3 (if not already available) and the temporary
  // archive need room. Direct output only needs the former.
  await reserve(tracks.reduce((n,t)=>n+(cached(t)?0:estimateMp3(t))+(direct?0:estimateMp3(t)+65536),0))
  const target=direct ? await direct.createWritable() : await writable('archives',slot)
  const zip=new ZipWriter(target,{useWebWorkers:false,level:0,keepOrder:true,bufferedWrite:false})
  const omitted:string[]=[]
  let added=0
  try {
    for (let i=0;i<tracks.length;i++) {
      const t=tracks[i]
      signal.throwIfAborted()
      let file:File
      try {
        file=await encode(t,signal,p=>notify({label:`MP3 · ${i+1} из ${tracks.length}`,value:(i+.85*p)/tracks.length}))
      } catch (error) {
        if (isAbort(error)) throw error
        t.failures.push('Экспорт — '+errorText(error))
        await save(t)
        omitted.push(`${names[i]} — ${errorText(error)}`)
        await zip.add('Сбои/'+names[i].slice(0,-4)+'.json',new TextReader(JSON.stringify(report(t),null,2)),{level:0,signal})
        continue
      }
      signal.throwIfAborted()
      notify({label:`В архив · ${i+1} из ${tracks.length}`,value:(i+.9)/tracks.length})
      await zip.add(names[i],new BlobReader(file),{level:0,signal})
      await zip.add('Отчёты/'+names[i].slice(0,-4)+'.json',new TextReader(JSON.stringify(report(t),null,2)),{level:0,signal})
      added++
    }
    if (!added) throw new Error('Нет готовых MP3. Проверьте место на диске и отчёты об ошибках.')
    for (const {track,position} of failures) {
      signal.throwIfAborted()
      await zip.add(`Сбои/Трек ${position}.json`,new TextReader(JSON.stringify({
        'Номер в очереди':position,'Экспорт':'MP3 не создан',...report(track)
      },null,2)),{level:0,signal})
    }
    if (omitted.length) await zip.add('Не выгружено.txt',new TextReader(omitted.join('\n')),{level:0,signal})
    signal.throwIfAborted()
    await zip.close()
    notify({label:'Архив готов',value:1})
    return {added,omitted,file:direct?undefined:await getFile('archives',slot)}
  } catch(error) {
    await target.abort().catch(()=>{})
    if (!direct) await removeEntry('archives',slot).catch(()=>{})
    throw error
  }
}
