import { audioSuffix } from './audio/formats.ts'
import type {Format, Layer} from './audio/render.ts'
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

// Keep enough space for UTF-8 suffixes and the file extension on disk.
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
export const layerNames={original:'Оригинал',vocals:'Вокал',instrumental:'Инструментал',result:'С правками'} as const
export const audioName=(base:string, layer:Layer, format:Format)=>`${base} — ${layerNames[layer]}.${format}`
export function uniqueBases(names:string[]) {
  const used=new Set<string>()
  return names.map(name=>{
    const base=cleanBase(name)
    let filename=base, number=1
    while (used.has(filename.normalize('NFKC').toLowerCase())) filename=`${base} (${++number})`
    used.add(filename.normalize('NFKC').toLowerCase())
    return filename
  })
}
