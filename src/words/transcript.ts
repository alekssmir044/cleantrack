import { ASR_RATE, SR } from '../engine/runtime.ts'
import type { Interval, Part, Word } from '../domain.ts'
import { clamp, toFrame } from '../audio/render.ts'
import { normalize } from './lexicon.ts'

export const STEP = SR / 50 // 20 ms, in project frames
const SAMPLES = ASR_RATE / 50
export function voiceActivity(pcm:Float32Array) {
  const values = new Float32Array(Math.ceil(pcm.length/SAMPLES))
  let peak = 0
  for (let i=0; i<values.length; i++) {
    let square=0
    const end=Math.min((i+1)*SAMPLES,pcm.length)
    for (let j=i*SAMPLES;j<end;j++) square+=pcm[j]*pcm[j]
    const rms=Math.sqrt(square/(end-i*SAMPLES))
    if (!Number.isFinite(rms)) throw new Error('Вокал содержит повреждённые отсчёты.')
    peak=Math.max(peak,rms)
    values[i]=rms
  }
  const sorted=values.slice().sort()
  const ref = sorted[Math.floor(values.length*.9)] || 0
  const threshold=Math.max(.0018,Math.min(.018,Math.max(ref*.095,peak*.018)))
  const active = Uint8Array.from(values, rms => +(rms > threshold))
  // Keep fricatives just outside a voiced vowel (e.g. ф, ш, с).
  // Hysteresis cannot promote an isolated quiet breath to a new phrase.
  const weak=Math.max(.0007,threshold*.12)
  const seeds=active.slice()
  for (let i=0;i<seeds.length;i++) if (seeds[i]) {
    if (!seeds[i-1]) for (let j=i-1;j>=i-6 && values[j]>weak;j--) active[j]=1
    if (!seeds[i+1]) for (let j=i+1;j<=i+6 && values[j]>weak;j++) active[j]=1
  }
  return {active, peak, threshold, levels:values}
}
type Envelope=Pick<ReturnType<typeof voiceActivity>,'levels'|'threshold'>

// One layer of chunking only. Split on long pauses, then use a 30 s
// window with 5 s context on both sides of each 20 s step.
export function speechWindows(activity:Uint8Array, length:number):Interval[] {
  const groups:Interval[] = []
  let first=-1, last=-1, count=0
  function commit() {
    if (count < 4) return
    const start=Math.max(0,first*STEP-toFrame(.32))
    const end=Math.min(length,(last+1)*STEP+toFrame(.44))
    groups.push({start,end})
  }
  for (let i=0; i<activity.length; ++i) {
    if (!activity[i]) continue
    if (first===-1 || i-last>125) {
      commit()
      count=0
      first=i
    }
    last=i
    count++
  }
  commit()
  const parts:Interval[] = []
  for (const group of groups) {
    for (let start=group.start; start<group.end; start+=20*SR) {
      let end=Math.min(group.end,start+30*SR)
      if (end<group.end) {
        // Prefer a nearby silence to feeding an isolated syllable at 30 s
        // into the decoder. The next window already covers this context.
        let quiet=0
        for (let k=Math.floor(end/STEP)-1;k>=Math.ceil((end-2*SR)/STEP);k--) {
          quiet=activity[k]?0:quiet+1
          if (quiet>=22) {end=(k+11)*STEP;break}
        }
      }
      parts.push({start,end})
      if (end===group.end) break
    }
  }
  return parts
}

// Repairing a vocal block may shift the edge of a measured pause by a
// few frames. The source fingerprint and project clock are unchanged.
// Preserve the saved text exactly and only plan new work past its edge.
export function resumeWindows(activity:Uint8Array,length:number,completed:Interval[]) {
  const ranges=speechWindows(activity,length)
  if (completed.every((p,i)=>p.start===ranges[i]?.start && p.end===ranges[i]?.end)) return ranges
  const kept=completed.map(({start,end},i)=>{
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || end>length ||
      end<=start || end-start>SR*30 || i>0 && end<=completed[i-1].end)
      throw new Error('В сохранённых окнах есть неверное время. Сохраните правки и добавьте исходник заново.')
    return {start,end}
  })
  const edge=kept.at(-1)?.end??0
  const remaining=ranges.filter(range=>range.end>edge)
  // Prefer the next full window over an almost identical previous one
  // when the next window already covers all remaining speech.
  while (remaining[1] && remaining[1].start<=edge && remaining[0].start<edge-10*SR)
    remaining.shift()
  if (remaining[0]) remaining[0].start=Math.max(remaining[0].start,edge-10*SR)
  return [...kept,...remaining]
}

export function timingIssue(word:Word, length:number) {
  const {start,end}=word
  if (start==null || end==null || !Number.isInteger(start) || !Number.isInteger(end))
    return 'Whisper не указал обе границы'
  if (end<=start || start<0 || end>length) return 'Неверные границы слова'
  if (end-start<toFrame(.06) || end-start>toFrame(1.65)) return 'Неточная длительность слова'
  return word.issue
}
interface RawWord {text:string; timestamp?:readonly (number | null)[]}
export function normalizePart(range:Interval, result:{text:string;chunks?:RawWord[]}):Part {
  const {start,end}=range
  const frame=(value: number | null | undefined)=>
    value!=null && Number.isFinite(value) ? start + toFrame(value) : null
  const chunks=result.chunks?.filter(x=>x.text.trim()) ?? []
  const words:Word[]=[]
  for (const c of chunks) {
    const a=frame(c.timestamp?.[0]), b=frame(c.timestamp?.[1])
    const word:Word={text:c.text.trim(),start:a,end:b}
    if (a!=null && a<start || b!=null && b>end+STEP) word.issue='Метка за границей окна'
    if (b!=null && b>end && b<=end+STEP) word.end=end
    if (/\s/.test(word.text)) word.issue='Несколько слов с общей меткой'
    word.issue=timingIssue(word,end)
    words.push(word)
  }
  if (!words.length && result.text.trim()) {
    for (const text of result.text.trim().split(/\s+/)) words.push({text,start:null,end:null,issue:'Нет границ слова'})
  }
  return {start,end,text:result.text.trim(),words}
}
function valid(word:Word):word is Word & Interval {
  return word.start!=null && word.end!=null && Number.isSafeInteger(word.start) && Number.isSafeInteger(word.end) && word.start>=0 && word.end>word.start
}
function sameTime(a:Word & Interval,b:Word & Interval) {
  const overlap=Math.min(a.end,b.end)-Math.max(a.start,b.start)
  return overlap>0 && (overlap/Math.min(a.end-a.start,b.end-b.start)>.42 ||
    Math.abs(a.start-b.start)+Math.abs(a.end-b.end)<toFrame(.125))
}

export function stitchWords(parts:Part[]) {
  const merged:Word[]=[]
  for (let p=0; p<parts.length; p++) {
    const original=parts[p], prev=parts[p-1], next=parts[p+1]
    // A clipped phrase may produce many identical zero-width tokens on
    // the exact last frame of an overlap. Keep the unmodified raw part.
    const words=original.words.filter((w,i,all)=>{
      // An interval starting on the synthetic padding has no samples in
      // this window, even if its end time is reversed. Keep a last word
      // that really starts inside the recording, flagged if it runs over.
      if (w.start!=null && w.end!=null && w.start>=original.end) return false
      if (w.start!=null && w.start===w.end && (w.start>=original.end-STEP*2 || w.start<=original.start+STEP*2)) {
        const previous=all[i-1]
        if (previous?.start===w.start && previous.end===w.end && previous.text===w.text) return false
      }
      const seam=next && w.start!=null && w.start>=next.start && w.start>=original.end-STEP*2
      if (!seam || w.start!==w.end) return true
      const duplicate=(x?:Word)=>x && x.start===w.start && x.end===w.end && x.text===w.text
      const repeated=duplicate(all[i-1]) || duplicate(all[i+1])
      if (repeated && next.words.some(x=>valid(x) && x.start<=w.start!+STEP && x.end>w.start!)) return false
      return !duplicate(all[i-1])
    })
    const part={...original,words}
    if (!prev || prev.end<=part.start) {
      merged.push(...part.words.map(w=>({...w})))
      continue
    }
    const before=merged.length
    const used=new Set<number>()
    const pivot=(part.start+prev.end)/2
    for (const w of part.words) {
      if (!valid(w) || w.start>=prev.end) { merged.push({...w}); continue }
      let other=-1
      let minDistance=Infinity
      for (let i=before-1; i>=0; i--) {
        const candidate=merged[i]
        if (!valid(candidate) || used.has(i)) continue
        if (candidate.end<=part.start) break
        if (normalize(w.text)!==normalize(candidate.text) || !sameTime(w,candidate)) continue
        const distance=Math.abs(w.start-candidate.start)+Math.abs(w.end-candidate.end)
        if (distance<minDistance) { other=i; minDistance=distance }
      }
      if (other>=0) {
        const prior=merged[other]
        if ((!w.issue && prior.issue) || (!!w.issue===!!prior.issue && w.start>=pivot)) merged[other]={...w}
        used.add(other)
      } else {
        // Keep a word unique to one pass, including backing vocals. If the
        // competing transcript covers the same time, require a manual check.
        const conflict=merged.slice(0,before).find(candidate=>valid(candidate) &&
          candidate.end>part.start && sameTime(w,candidate) && normalize(w.text)!==normalize(candidate.text))
        if (conflict) conflict.issue='Разные слова на стыке окон'
        merged.push({...w,issue:conflict?'Разные слова на стыке окон':w.issue})
      }
    }
  }
  // Keep words without a clock in their local text order, including
  // a fully untimed part between two timed parts. The sort key is never
  // written back as a synthetic timestamp.
  let previous=-Infinity
  const ordering=new Map<Word,number>()
  for (const word of merged) {
    const frame=word.start??word.end
    if (frame!=null && Number.isFinite(frame)) previous=frame
    ordering.set(word,previous)
  }
  return merged.sort((a,b)=>ordering.get(a)!-ordering.get(b)!)
}

// Whisper's DTW can lag audible boundaries, especially after pauses.
// Match a phrase to *measured* leading and trailing silence. Correct a
// small local offset/skew only when both anchors agree with the token
// alignment. Preserve the relative timing of the words, including pauses.
// The raw word frames remain in the persisted ASR parts.
export function alignToVoice(words:Word[], active:Uint8Array, length:number) {
  const regions:Interval[]=[]
  let last=-100
  for (let k=0;k<active.length;k++) {
    if (!active[k]) continue
    const end=Math.min(length,(k+1)*STEP)
    if (k-last>7) regions.push({start:k*STEP,end})
    else regions[regions.length-1].end=end
    last=k
  }
  const spans=regions.filter(r=>r.end-r.start>=toFrame(.1))
  // Some end times include the pause up to the following word. Restrict
  // a trailing silent stretch before matching both edges of the phrase.
  for (let i=0;i<words.length;i++) {
    const w=words[i]
    if (!valid(w) || w.issue) continue
    let j=Math.min(active.length-1,Math.ceil(w.end/STEP)-1)
    // An end timestamp can run through a long pause and include the first
    // few frames of the next word. Do not assign that onset to the prior
    // word. Require a nearby next token, a measured gap, and audible energy
    // for the previous word before moving the boundary.
    const next=words[i+1]
    if (next && valid(next) && !next.issue && next.start>=w.end-STEP*2 && next.start-w.end<toFrame(.35)) {
      const k=spans.findIndex(r=>r.start>=w.end-toFrame(.18) && r.start<=w.end+STEP &&
        Math.abs(next.start-r.start)<=toFrame(.26) && r.end>next.start+STEP)
      if (k>0 && spans[k].start-spans[k-1].end>=toFrame(.36) &&
        spans[k-1].end-w.start>toFrame(.09) && w.end-spans[k-1].end>=toFrame(.34))
        j=Math.ceil(spans[k-1].end/STEP)-1
    }
    while (j>0 && !active[j]) j--
    const end=(j+1)*STEP
    if (w.end-end>=toFrame(.26) && end-w.start>toFrame(.09)) w.end=end
  }
  const aligned=new Set<Word>()
  let index=0
  for (const region of spans) {
    const {start,end}=region
    while (index<words.length && (words[index].end??Infinity)<start-toFrame(.08)) index++
    let best:{a:number;b:number;score:number}|undefined
    for (let a=index;a<words.length;a++) {
      const first=words[a]
      if (!valid(first) || first.issue || aligned.has(first)) continue
      if (first.start>start+toFrame(.34)) break
      const deltaA=start-first.start
      if (Math.abs(deltaA)>toFrame(.34)) continue
      for (let b=a;b<words.length;b++) {
        const final=words[b]
        if (!valid(final) || final.issue || aligned.has(final)) break
        const deltaB=end-final.end
        if (deltaB < -toFrame(.34)) break
        if (deltaB>toFrame(.34)) continue
        const ratio=(end-start)/(final.end-first.start)
        const isolated=a===b && (words[a-1]?.end==null || start-words[a-1].end!>toFrame(.12)) &&
          (words[b+1]?.start==null || words[b+1].start!-end>toFrame(.12))
        if (ratio<(isolated ? .48 : .73) || ratio>(isolated?1.9:1.3) || Math.abs(deltaA-deltaB)>toFrame(.22)) continue
        // Prefer visible timing gaps over splitting an existing word pair.
        const prev=words[a-1], next=words[b+1]
        const open=prev?.end!=null && first.start-prev.end<toFrame(.065)
        const close=next?.start!=null && next.start-final.end<toFrame(.065)
        const score=Math.abs(deltaA)+Math.abs(deltaB)+toFrame(.19)*(+open + +close)
        if (!best || score<best.score) best={a,b,score}
      }
    }
    if (!best) continue
    const {a,b}=best
    const first=words[a].start!, final=words[b].end!
    if (Math.max(Math.abs(first-start),Math.abs(final-end))<toFrame(.05)) continue
    if (words[a-1]?.end!=null && words[a-1].end!>start+toFrame(.04)) continue
    if (words[b+1]?.start!=null && words[b+1].start!<end-toFrame(.04)) continue
    const adjust=(frame:number)=>start+Math.round((frame-first)*(end-start)/(final-first))
    for (let j=a;j<=b;j++) {
      const w=words[j]
      w.start=adjust(w.start!)
      w.end=adjust(w.end!)
      aligned.add(w)
    }
  }
}

export function flagTiming(words:Word[], active:Uint8Array, length:number) {
  let prev:Word | undefined
  for (const word of words) {
    word.issue=timingIssue(word,length)
    if (!valid(word)) continue
    const a=Math.max(0,Math.floor(word.start/STEP)-2)
    const b=Math.min(active.length,Math.ceil(word.end/STEP)+2)
    if (!active.subarray(a,b).includes(1)) word.issue ??= 'На метке почти не слышно вокала'
    if (prev && valid(prev) && prev.end>word.start+toFrame(.08)) {
      word.issue ??= 'Перекрытие границ соседних слов'
      prev.issue ??= 'Перекрытие границ соседних слов'
    }
    prev=word
  }
}

// Review substantial uncovered runs, grouping short interruptions and
// ignoring isolated breaths. Never assign a word to an energy peak.
export function missedVoice(active:Uint8Array, words:Word[], length:number) {
  const uncovered=active.slice()
  for (const w of words) {
    if (!valid(w) || w.end-w.start>toFrame(1.8)) continue
    uncovered.fill(0, Math.max(0,Math.floor(w.start/STEP)-8),Math.ceil(w.end/STEP)+8)
  }
  const groups:Interval[]=[]
  let first=-1, last=-1, hits=0
  function commit() {
    if (first<0 || hits<15 || last-first<16) return
    const start=clamp((first-4)*STEP,0,length)
    const end=clamp((last+5)*STEP,0,length)
    if (end>start) groups.push({start,end})
  }
  for (let k=0;k<uncovered.length;k++) {
    if (!uncovered[k]) continue
    if (first===-1 || k-last>18) {
      commit()
      first=k
      hits=0
    }
    hits++
    last=k
  }
  commit()
  return groups
}

// A final stop consonant may have a brief closure followed by a much
// quieter release. Keep it when it is actually present in the stem.
// The measured gap must be followed by a short burst, then silence.
// This pass cannot create words or change the recognition windows.
function includeRelease(words:Word[], activity:Uint8Array, frames:number, levels:Envelope) {
  const {levels:rms,threshold}=levels
  const weak=Math.max(.0007,threshold*.12)
  for (let i=0;i<words.length;i++) {
    const word=words[i],next=words[i+1]
    if (!valid(word) || word.issue || !/[пбтдкгцч]ь?$/.test(normalize(word.text))) continue
    if (next && (next.start==null || next.start-word.end<toFrame(.27))) continue
    const end=Math.ceil(word.end/STEP)
    if (!activity[end-1] || activity[end] || end+8>=rms.length) continue
    let start=end
    while (start<end+4 && rms[start]<=weak) start++
    if (start===end || start>end+3) continue
    let stop=start, peak=0
    while (stop<end+8 && rms[stop]>weak) peak=Math.max(peak,rms[stop++])
    if (stop-start<2 || stop>=end+8 || peak<weak*1.6 || peak>=threshold) continue
    if (rms.subarray(stop,stop+6).some(v=>v>weak)) continue
    word.end=Math.min(frames,stop*STEP)
  }
}

export function analysisResult(parts:Part[], activity:Uint8Array, frames:number, envelope?:Envelope) {
  const words=stitchWords(parts)
  alignToVoice(words,activity,frames)
  if (envelope) includeRelease(words,activity,frames,envelope)
  flagTiming(words,activity,frames)
  const gaps=missedVoice(activity,words,frames)
  const issues:string[]=[]
  if (!parts.length) issues.push('Достаточно громкого вокала нет. Распознавание пропущено. Прослушайте трек вручную.')
  else if (!words.length) issues.push('Whisper не вернул слов. Проверьте вокал и выделите пропуски вручную.')
  else {
    if (parts.some(p=>!p.words.length)) issues.push('На части вокала нет текста. Проверьте пропуски.')
    if (!words.some(w=>valid(w))) issues.push('Whisper не вернул времён слов. Выделите фрагменты на волне.')
    else if (words.some(w=>!valid(w) || w.end>frames)) issues.push('У части слов нет надёжных границ. Проверьте их на слух.')
    if (!words.some(w=>/[а-яё]/i.test(w.text))) issues.push('Русские слова не распознаны. Проверьте звук вручную.')
  }
  return { words, gaps, issues, transcript:words.map(w=>w.text).join(' ') }
}
