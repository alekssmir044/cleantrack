export const categories = {
  obscenity: 'Мат и производные',
  insult: 'Оскорбления',
  sexual: 'Сексуальная лексика',
  violence: 'Насилие и угрозы',
  discrimination: 'Дискриминация',
} as const
export type Category = keyof typeof categories
export type Mode = 'auto' | 'manual'
export const methods = { remove: 'Убрать вокал', beep: 'Писк', reverse: 'Реверс' } as const
export type Method = keyof typeof methods
export type Rules = { mode: Mode; enabled: Category[]; custom: string[]; sensitive: boolean }
export function defaultRules(): Rules {
  return { mode:'auto', enabled: Object.keys(categories) as Category[], custom:[], sensitive:true }
}

export interface Interval { start: number; end: number }
export interface Word {
  text: string
  start: number | null
  end: number | null
  issue?: string
}
export interface Part extends Interval {
  words: Word[]
  text: string
}
export type Decision = 'cut' | 'keep' | 'pending'
export interface Mark extends Interval {
  id: string
  source: 'word' | 'activity' | 'selection'
  word?: number
  category?: Category | 'custom'
  reason: string
  decision: Decision
  method: Method
  // Zero for an automatic mark. A later manual decision wins where ranges overlap.
  priority: number
  untimed?: boolean
}
export interface Review {
  marks: Mark[]
  checked: boolean
}
export type Phase = 'saving' | 'queued' | 'decode' | 'separate' | 'asr' | 'paused'
  | 'cancelled' | 'error' | 'missing' | 'review' | 'done'

export const phaseNames: Record<Phase, string> = {
  saving:'Сохранение', queued:'В очереди', decode:'Чтение аудио', separate:'Выделение вокала',
  asr:'Распознавание', paused:'На паузе', cancelled:'Отменено', error:'Ошибка',
  missing:'Нужен исходник', review:'Нужна проверка', done:'Готово',
}
export type Measure = 'copy' | 'decode' | 'demucsInit' | 'demucs' | 'asrInit' | 'asr' | 'filter' | 'encode' | 'reuse'
export interface Track extends Review {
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
  parts: Part[]
  partCount: number
  words: Word[]
  gaps: Interval[]
  transcript: string
  analyzed: boolean
  analysisVersion?: string
  issues: string[]
  failures: string[]
  error: string
  rules?: Rules
  revision: number
  exported?: {revision: number; bytes: number; limited: number}
  timings: Partial<Record<Measure, number>>
}
export function newTrack(file: Pick<File, 'name' | 'size'>, created = Date.now()): Track {
  return {
    id: crypto.randomUUID(), name:file.name, size:file.size, created, updated:created, queued:true,
    phase:'saving', sourceReady:false, fingerprint:'', frames:0, channels:2, vocalBlocks:0, vocalBytes:0,
    parts:[], partCount:0, words:[], gaps:[], transcript:'', analyzed:false, issues:[], failures:[],
    marks:[], checked:false, error:'', revision:0, timings:{},
  }
}
export const pending = (t: Review) => t.marks.filter(m => m.decision === 'pending').length
export const needsReview = (t: Track) => pending(t) > 0 || !t.checked && t.issues.length > 0
export const analyzedState = (t: Track): Phase => needsReview(t) ? 'review' : 'done'
export const canExport = (t: Track) => t.analyzed && (t.phase === 'done' || t.phase === 'review')
export const cached = (t: Track) => t.exported?.revision === t.revision
export const changeReview = (t: Track, next: Review) => {
  t.marks = next.marks
  t.checked = next.checked
  t.revision++
  if (t.analyzed && t.sourceReady) t.phase = analyzedState(t)
}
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
    return 'Не удалось запустить WebAssembly. Обновите Chrome и перезагрузите страницу по локальному адресу.'
  }
  if (/could not locate file|unable to load model|failed to load model|invalid protobuf/i.test(text)) {
    return 'Не удалось открыть модель. Проверьте файлы в разделе «Модели» и повторите попытку.'
  }
  return text || 'Неизвестная ошибка. Повторите попытку.'
}
export const spaceError = 'Не хватает места. Освободите место в «Истории» или на диске и повторите.'
export function abortError() { return new DOMException('Действие отменено', 'AbortError') }
export function isAbort(error: unknown) { return error instanceof DOMException && error.name === 'AbortError' }
