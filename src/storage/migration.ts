import { windowCount } from '../audio/windows.ts'
import type { Interval, Mark, Phase, Track } from '../domain.ts'
import { analysisVersion } from '../engine/runtime.ts'

interface LegacyMark extends Interval {
  priority: number
  decision: string
  untimed?: boolean
}

interface LegacyTrack extends Pick<Track,
  'id' | 'name' | 'size' | 'created' | 'updated' | 'queued' | 'fingerprint' |
  'sourceReady' | 'frames' | 'channels' | 'vocalBlocks' | 'vocalBytes' | 'revision'> {
  phase: string
  error?: string
  marks?: LegacyMark[]
  exported?: {revision:number; bytes:number}
  timings?: Track['timings']
}

// Only an explicit user decision had a positive priority. Replay those in
// order, preserving independent selections and clipping earlier cuts wherever
// the user later restored a section. New selections all remove vocals.
function manualCuts(track:LegacyTrack): Mark[] {
  if (!Array.isArray(track.marks) || !Number.isSafeInteger(track.frames) || track.frames<=0) return []
  const manual = track.marks.filter(m =>
    m && !m.untimed && Number.isSafeInteger(m.priority) && m.priority > 0 &&
    Number.isSafeInteger(m.start) && Number.isSafeInteger(m.end)
  ).sort((a,b)=>a.priority-b.priority)

  let ranges:Interval[] = []
  for (const mark of manual) {
    const start=Math.max(0,mark.start)
    const end=Math.min(track.frames,mark.end)
    if (start>=end) continue
    if (mark.decision==='cut') {
      ranges.push({start,end})
    } else if (mark.decision==='keep') {
      ranges=ranges.flatMap(r=>{
        if (r.end<=start || end<=r.start) return [r]
        const parts:Interval[]=[]
        if (r.start<start) parts.push({start:r.start,end:start})
        if (end<r.end) parts.push({start:end,end:r.end})
        return parts
      })
    }
  }
  return ranges.sort((a,b)=>a.start-b.start || a.end-b.end)
    .map((range,i)=>({id:'manual-'+i,...range}))
}

function phaseAfterUpgrade(old:LegacyTrack, complete:boolean): Phase {
  if (!old.sourceReady && (old.fingerprint || old.phase==='missing')) return 'missing'
  if (complete) return old.sourceReady ? 'done' : 'missing'
  switch (old.phase) {
    case 'error': case 'cancelled': case 'queued': return old.phase
    default: return 'paused'
  }
}

// V1 already used the same frame rate, model and lossless OPFS blocks.
// Completion is independent of the status of the former post-processing step.
export function migrateTrack(old:LegacyTrack): Track {
  const {id,name,size,created,updated,queued,fingerprint,sourceReady,frames,channels}=old
  const count=windowCount(frames)
  const vocalBlocks=Number.isSafeInteger(old.vocalBlocks) && old.vocalBlocks>0 &&
    old.vocalBlocks<=count ? old.vocalBlocks : 0
  const analyzed=count>0 && vocalBlocks===count
  const phase=phaseAfterUpgrade(old,analyzed)
  const timings:Track['timings']={}
  for (const key of ['copy','decode','demucsInit','demucs','reuse'] as const) {
    const value=old.timings?.[key]
    if (value!=null && Number.isFinite(value) && value>=0) timings[key]=value
  }
  const error=phase==='missing' ? 'Локальная копия недоступна. Выберите тот же файл.' :
    phase==='error' ? old.error || 'Не удалось обработать файл. Повторите попытку.' : ''
  const track:Track={
    id,name,size,created,updated,queued,phase,fingerprint,sourceReady,frames,channels,
    vocalBlocks,vocalBytes:vocalBlocks ? old.vocalBytes : 0,analyzed,
    marks:manualCuts(old),timings,error,failures:error ? [error] : [],
    revision:Number.isSafeInteger(old.revision) && old.revision>=0 ? old.revision+1 : 1,
  }
  if (analyzed) track.analysisVersion=analysisVersion
  const file=old.exported
  if (file && Number.isSafeInteger(file.revision) && file.revision>=0 &&
      Number.isSafeInteger(file.bytes) && file.bytes>0) {
    track.legacyExport={revision:file.revision,bytes:file.bytes}
  }
  return track
}
