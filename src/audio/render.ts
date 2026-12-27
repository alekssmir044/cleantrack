import type { Interval, Mark, Method } from '../domain.ts'
import type { Channels } from './windows.ts'
import { SR } from '../engine/runtime.ts'

export interface Edit extends Interval { method: Method }
export const clamp = (x:number, lo:number, hi:number) => Math.min(hi, Math.max(lo, x))
export const toFrame = (sec:number) => Math.round(sec * SR)

export function planEdits(marks: readonly Mark[], length: number): Edit[] {
  // A known yellow region shields the original from an automatic edit,
  // even when an adjacent word's padding crosses into it. Only a deliberate
  // manual decision (priority >= 1) can override that protection.
  const intervals = marks.filter(m =>
    !m.untimed && (m.decision === 'cut' || m.decision === 'pending' || m.decision === 'keep' && m.priority > 0) &&
    Number.isInteger(m.start) && Number.isInteger(m.end) && m.start < m.end &&
    m.end > 0 && m.start < length
  ).map(m => ({ ...m, priority:m.decision==='pending'?.5:m.priority,
    start:Math.max(0,m.start), end:Math.min(length,m.end) }))
  const events = intervals.flatMap((m, i) => [{at:m.start, i, add:true}, {at:m.end, i, add:false}])
    .sort((a,b) => a.at-b.at)
  const active = new Set<number>()
  const edits: Edit[] = []
  let from = 0
  for (const {at,i,add} of events) {
    if (from < at && active.size) {
      let best = -1
      for (const j of active) {
        if (best < 0 || intervals[j].priority > intervals[best].priority ||
            intervals[j].priority === intervals[best].priority && j > best) best = j
      }
      const m = intervals[best]
      if (m.decision === 'cut') {
        const previous = edits.at(-1)
        if (previous?.end === from && previous.method === m.method) previous.end = at
        else edits.push({start:from, end:at, method:m.method})
      }
    }
    if (add) active.add(i)
    else active.delete(i)
    from = at
  }
  return edits
}

export const editedFrames = (edits: Edit[]) => edits.reduce((sum,e) => sum + e.end-e.start, 0)
export interface Sound { original: Channels; vocal: Channels }
export const FADE = toFrame(.008)

export function envelope(i: number, edit: Interval) {
  const edge = Math.min(i - edit.start, edit.end - 1 - i)
  const fade = Math.min(FADE, Math.floor((edit.end - edit.start - 1) / 2))
  if (edge < 0) return 0
  if (edge >= fade) return 1
  return .5 - .5 * Math.cos(Math.PI * edge / fade)
}

// The player and the MP3 worker use the very same absolute frame positions,
// including reverse reads across chunk boundaries. No global gain change.
export function render(sound: Sound, edits: readonly Edit[], from: number, to: number) {
  const channels = sound.original.map(ch => ch.slice(from, to)) as Channels
  let limited = 0
  for (const e of edits) {
    if (e.start >= to) break
    if (e.end <= from) continue
    const n = Math.min(e.end,to)
    for (let i=Math.max(e.start,from); i<n; i++) {
      const m = envelope(i,e)
      if (m === 0) continue
      const tone = e.method === 'beep' ? .105 * Math.sin(2 * Math.PI * 920 * (i - e.start) / SR) : 0
      const reverse = e.start + (e.end - 1 - i)
      for (let ch=0; ch<channels.length; ch++) {
        const voice = sound.vocal[ch]!
        const sample = sound.original[ch]![i] + m * (tone + (e.method === 'reverse' ? voice[reverse] : 0) - voice[i])
        if (!Number.isFinite(sample)) throw new Error('Неверные отсчёты при обработке вокала')
        if (Math.abs(sample) > 1) limited++
        channels[ch]![i-from] = clamp(sample,-1,1)
      }
    }
  }
  return {channels, limited}
}
