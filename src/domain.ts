import type { Format, Layer } from './audio/render.ts'
import { windowCount } from './audio/windows.ts'

export interface Interval { start: number; end: number }
export interface Mark extends Interval {id:string}
export type Phase = 'saving' | 'queued' | 'decode' | 'separate' | 'paused'
  | 'cancelled' | 'error' | 'missing' | 'done'

export const phaseNames: Record<Phase, string> = {
  saving:'Сохранение', queued:'В очереди', decode:'Чтение аудио', separate:'Разделение дорожек',
  paused:'На паузе', cancelled:'Отменено', error:'Ошибка', missing:'Нужен исходник', done:'Готово',
}
export type Measure = 'copy' | 'decode' | 'demucsInit' | 'demucs' | 'encode' | 'reuse'
export type Backend = 'webgpu' | 'wasm'
export interface Track {
  marks: Mark[]
  id: string
  name: string
  size: number
  created: number
  updated: number
  queued: boolean
  phase: Phase
  fingerprint: string
  sourceReady: boolean
  frames: number
  channels: 1 | 2
  vocalBlocks: number
  vocalBytes: number
  backend?: Backend | 'mixed'
  analyzed: boolean
  analysisVersion?: string
  failures: string[]
  error: string
  revision: number
  exported?: {revision:number; bytes:number; limited:number; layer:Layer; format:Format}
  legacyExport?: {revision:number; bytes:number}
  timings: Partial<Record<Measure, number>>
}
export function newTrack(file: Pick<File, 'name' | 'size'>, created = Date.now()): Track {
  return {
    id: crypto.randomUUID(), name:file.name, size:file.size, created, updated:created, queued:true,
    phase:'saving', sourceReady:false, fingerprint:'', frames:0, channels:2, vocalBlocks:0, vocalBytes:0,
    analyzed:false, failures:[], marks:[], error:'', revision:0, timings:{},
  }
}
export const complete = (t:Track) => t.frames>0 && t.vocalBlocks===windowCount(t.frames)
export const canExport = (t:Track) => t.sourceReady && t.analyzed && t.phase==='done' && complete(t)
export const cached = (t:Track) => t.exported?.revision===t.revision
export function errorText(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name==='UnknownError') return 'Браузер не смог завершить операцию. Проверьте доступ к локальному хранилищу и свободное место.'
    if (error.name==='QuotaExceededError') return spaceError
    if (error.name==='NotFoundError') return 'Файл не найден. Проверьте локальную копию в «Истории».'
    if (error.name==='NotReadableError') return 'Не удалось прочитать файл. Проверьте, что он доступен на диске.'
    if (error.name==='NotAllowedError' || error.name==='SecurityError')
      return 'Браузер не разрешил доступ. Проверьте разрешения сайта и выбранную папку.'
    if (error.name==='NoModificationAllowedError' || error.name==='InvalidModificationError')
      return 'Не удалось записать файл. Проверьте, не занят ли он, или выберите другое имя.'
  }
  const text = error instanceof Error ? error.message : String(error)
  if (/bad_alloc|out of memory|allocation failed|memory access out of bounds|Array buffer allocation/i.test(text)) {
    return 'Недостаточно памяти. Закройте тяжёлые вкладки и повторите с сохранённого этапа.'
  }
  if (/no available backend|SIMD is not supported|WebAssembly (?:compilation|instantiation) failed/i.test(text)) {
    return 'Не удалось запустить WebAssembly. Обновите Chrome и перезагрузите страницу.'
  }
  if (/could not locate file|unable to load model|failed to load model|invalid protobuf/i.test(text)) {
    return 'Не удалось открыть модель. Проверьте файл в разделе «Demucs» и повторите попытку.'
  }
  return text || 'Неизвестная ошибка. Повторите попытку.'
}
export const spaceError = 'Не хватает места. Освободите место в «Истории» или на диске и повторите.'
export function abortError() { return new DOMException('Действие отменено', 'AbortError') }
export function isAbort(error: unknown) { return error instanceof DOMException && error.name === 'AbortError' }
