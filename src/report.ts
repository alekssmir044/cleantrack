import { audioSuffix } from './audio/formats.ts'
import { cached, canExport, categories, methods, needsReview, pending, phaseNames, type Track } from './domain.ts'
import { editedFrames, planEdits } from './audio/render.ts'
import { SR } from './engine/runtime.ts'

export function time(frame:number, precision=0) {
  const scale=10**precision
  const t=Math.max(0,Math.round(frame*scale/SR))
  const sec=Math.floor(t/scale)
  const part=precision ? ','+String(t%scale).padStart(precision,'0') : ''
  return `${String(Math.floor(sec/60)).padStart(2,'0')}:${String(sec%60).padStart(2,'0')}${part}`
}
export function seconds(frame:number) { return (frame/SR).toFixed(3).replace('.',',') }
export function bytes(n:number) {
  const i=n>=1e9?3:n>=1e6?2:n>=1e3?1:0
  return (n/1000**i).toLocaleString('ru-RU',{maximumFractionDigits:1})+'\u00a0'+['Б','КБ','МБ','ГБ'][i]
}
export function plural(n:number, one:string, few:string, many:string) {
  const mod=n%10
  return n+' '+(n%100>=11 && n%100<=14 ? many : mod===1?one:mod>=2 && mod<=4?few:many)
}
export const tracksLabel = (n:number) => plural(n,'трек','трека','треков')

export function counts(t:Track) {
  const edits=planEdits(t.marks,t.frames)
  return {
    found:t.marks.length, applied:t.marks.filter(m=>m.decision==='cut').length,
    kept:t.marks.filter(m=>m.decision==='keep').length, pending:pending(t),
    frames:editedFrames(edits), edits,
  }
}
export function report(t:Track) {
  const c=counts(t)
  const mode=t.checked?'Проверено вручную':needsReview(t)?'Нужна проверка':'Автоматический анализ'
  return {
    'Состояние':canExport(t)?mode:phaseNames[t.phase],
    'Длительность':time(t.frames,3), 'Частота, Гц':SR, 'Каналы':t.channels,
    'Найдено':c.found,'Применено':c.applied,'Оставлено':c.kept,'Ждёт проверки':c.pending,
    'Изменено, кадров':c.frames,'Изменено, с':+(c.frames/SR).toFixed(6),
    'Ограничено пиков при экспорте':cached(t)?t.exported?.limited:undefined,
    'Отметки':t.marks.map(m=>({
      'Начало':m.untimed?null:time(m.start,3),'Конец':m.untimed?null:time(m.end,3),
      'Решение':({cut:'Убираем',keep:'Оставлено',pending:'Проверить'})[m.decision],
      'Способ':methods[m.method],
      'Источник':m.category==='custom'?'Личный словарь':m.category?categories[m.category]:
        m.source==='activity'?'Активность без текста':'Вручную',
      'Причина':m.reason,
    })),
    'Итоговые интервалы':c.edits.map(e=>({
      'С кадра':e.start,'До кадра исключительно':e.end,'Способ':methods[e.method]
    })),
    'Использован анализ идентичного файла':t.timings.reuse!=null,
    'Замечания':t.issues, 'Сбои':t.failures, 'Время этапов, мс':t.timings,
    'Ограничения':'Возможны пропуски и остатки вокала. Готовый MP3 повторно не распознаётся.',
  }
}

// Keep enough space for UTF-8 suffixes and the report extension on disk.
export function cleanBase(name:string) {
  let result=name.normalize('NFC').replace(audioSuffix,'')
    .replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]+/gu,' ').replace(/\.{2,}/g,'.')
    .replace(/^[.\s]+|[.\s]+$/g,'').replace(/\s+/g,' ')
  const encoder=new TextEncoder()
  if (encoder.encode(result).length>198) {
    // Keep an identifying suffix (mix, take or year) on long names.
    const characters=Array.from(result)
    let start='',end=''
    for (const ch of characters) {
      if (encoder.encode(start+ch).length>122) break
      start+=ch
    }
    for (const ch of characters.reverse()) {
      if (encoder.encode(ch+end).length>73) break
      end=ch+end
    }
    result=start.trimEnd()+'…'+end.trimStart()
  }
  result=result || 'Трек'
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(result)) result='_'+result
  return result
}
export function cleanNames(names:string[]) {
  const used=new Set<string>()
  return names.map(name=>{
    const base=cleanBase(name)
    let filename=base+' — clean.mp3', number=1
    while (used.has(filename.normalize('NFKC').toLowerCase())) filename=`${base} (${++number}) — clean.mp3`
    used.add(filename.normalize('NFKC').toLowerCase())
    return filename
  })
}
