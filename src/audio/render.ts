import type { Interval } from '../domain.ts'
import type { Channels } from './windows.ts'
import { SR } from '../engine/runtime.ts'

export const layers = ['original','vocals','instrumental','result'] as const
export type Layer = typeof layers[number]
export type Format = 'mp3' | 'wav'
export type Edit = Interval
export interface Sound { original: Channels; vocal: Channels }
export const clamp = (x:number, lo:number, hi:number) => Math.min(hi, Math.max(lo, x))
export const toFrame = (sec:number) => Math.round(sec * SR)
export const editedFrames = (edits: readonly Edit[]) => edits.reduce((sum,e) => sum + e.end-e.start, 0)
export const FADE = toFrame(.008)

// Convert manual selections to disjoint, half-open spans. Touching selections
// share one envelope so there is no brief return of the vocal in the middle.
export function planEdits(marks: readonly Interval[], length: number): Edit[] {
  if (!Number.isSafeInteger(length) || length<=0) return []
  const ranges = marks.filter(({start,end}) =>
    Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start < end && end > 0 && start < length
  ).map(({start,end}) => ({start:Math.max(0,start), end:Math.min(length,end)}))
    .sort((a,b) => a.start-b.start)
  const edits: Edit[] = []
  for (const range of ranges) {
    const previous = edits.at(-1)
    if (previous && previous.end >= range.start) previous.end = Math.max(previous.end,range.end)
    else edits.push(range)
  }
  return edits
}

export function envelope(i: number, edit: Interval, length=Infinity) {
  if (i<edit.start || i>=edit.end) return 0
  // At the outer ends of the recording there is no adjacent original
  // audio to crossfade with. Selecting the whole file yields the full stem.
  const edge = Math.min(edit.start===0 ? Infinity : i-edit.start,
    edit.end===length ? Infinity : edit.end-1-i)
  const fade = Math.min(FADE, Math.floor((edit.end-edit.start-1)/2))
  if (edge >= fade) return 1
  return .5 - .5 * Math.cos(Math.PI * edge / fade)
}

// Playback and both encoders render the same absolute sample positions.
// Return owned buffers so exporting a chunk never transfers editor storage.
export function render(sound: Sound, edits: readonly Edit[], from: number, to: number, layer: Layer='result') {
  const {original,vocal} = sound
  const length = original[0].length
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from<0 || to<from || to>length)
    throw new Error('Неверные границы звукового блока.')
  if (layer==='original' || layer==='result' && !edits.length)
    return {channels:original.map(ch=>ch.slice(from,to)) as Channels, limited:0}

  if (vocal.length!==original.length || vocal.some(ch=>ch.length!==length))
    throw new Error('Дорожки различаются по длине или числу каналов.')

  const channels = original.map(ch => ch.slice(from, to)) as Channels
  let limited = 0
  if (layer==='vocals' || layer==='instrumental') {
    for (let ch=0; ch<channels.length; ch++) {
      const out = channels[ch]!, voice = vocal[ch]!
      for (let i=0; i<out.length; i++) {
        const sample = layer==='vocals' ? voice[from+i] : out[i]-voice[from+i]
        if (!Number.isFinite(sample)) throw new Error('Неверные отсчёты при обработке вокала.')
        if (Math.abs(sample)>1) limited++
        out[i] = clamp(sample,-1,1)
      }
    }
  } else {
    for (const e of edits) {
      if (e.start >= to) break
      if (e.end <= from) continue
      const end = Math.min(e.end,to)
      for (let i=Math.max(e.start,from); i<end; i++) {
        const m = envelope(i,e,length)
        if (!m) continue
        for (let ch=0; ch<channels.length; ch++) {
          const sample = original[ch]![i] - m*vocal[ch]![i]
          if (!Number.isFinite(sample)) throw new Error('Неверные отсчёты при обработке вокала.')
          if (Math.abs(sample)>1) limited++
          channels[ch]![i-from] = clamp(sample,-1,1)
        }
      }
    }
  }
  return {channels, limited}
}
