import { clamp, toFrame } from '../audio/render.ts'
import type { Interval, Mark, Rules, Word } from '../domain.ts'
import { classify, normalize } from './lexicon.ts'
import { timingIssue } from './transcript.ts'

export function wordBounds(words:Word[], index:number, length:number) {
  const word=words[index]
  const anchor=(value?:number|null)=>value!=null && Number.isFinite(value) ? clamp(Math.round(value),0,length):null
  const before=anchor(words[index-1]?.end)
  const after=anchor(words[index+1]?.start)
  const startTime=anchor(word.start), endTime=anchor(word.end)
  // Invalid times create a review region around a known anchor. It can
  // never change the mix until the listener accepts or corrects it.
  const proposed=startTime ?? (endTime==null ? before ?? (after==null?0:after-toFrame(.45)) : endTime-toFrame(.45))
  const a=clamp(proposed,0,Math.max(0,length-toFrame(.015)))
  const b=endTime!=null && endTime>a ? endTime : a+toFrame(.45)
  const pad=toFrame(.085)
  const left=before==null ? pad : Math.min(pad,Math.max(0,Math.round((a-before)*.5)))
  const right=after==null ? pad : Math.min(pad,Math.max(0,Math.round((after-b)*.5)))
  const start=clamp(a-left,0,Math.max(0,length-1))
  const end=clamp(b+right,start+1,length)
  return {start,end}
}

export function filter(words:Word[], gaps:Interval[], length:number, rules:Rules, old:Mark[]=[]): Mark[] {
  const retained=old.filter(m=>m.priority>0 || m.source==='selection')
  const ids=new Set(retained.map(m=>m.id))
  const result:Mark[]=[...retained]
  for (let index=0;index<words.length;index++) {
    const w=words[index], id=`w${index}`
    if (ids.has(id)) continue
    const matches=w.text.split(/\s+/).map(token=>classify(token,rules)).filter(x=>!!x)
    const match=matches[0]
    if (!match) continue
    const issue=timingIssue(w,length) || (/\s/.test(w.text.trim())?'Несколько слов с общей меткой':undefined)
    const uncertain=issue || match.uncertain || matches.length>1
    const auto=rules.mode==='auto' && !uncertain
    const reason=[match.reason,issue,rules.mode==='manual' && !uncertain?'Ручной режим':null].filter(Boolean).join(' · ')
    result.push({id,source:'word',word:index,category:match.category,...wordBounds(words,index,length),
      reason,decision:auto?'cut':'pending',method:'remove',priority:0,
      untimed:w.start==null && w.end==null})
  }
  for (const gap of gaps) {
    const id=`g${gap.start}`
    if (ids.has(id)) continue
    result.push({id,source:'activity',...gap,priority:0,method:'remove',decision:'pending',
      reason:'Слышен вокал без распознанных слов'})
  }
  const uncertain=result.filter(m=>m.decision==='pending' && !m.untimed)
  for (const mark of result) {
    if (mark.decision!=='cut' || mark.priority) continue
    if (uncertain.some(m=>m.start<mark.end && m.end>mark.start)) {
      mark.decision='pending'
      mark.reason+=' · Пересечение со спорным фрагментом'
    }
  }
  return result.sort((a,b)=>a.start-b.start || a.end-b.end)
}

// Until the final acoustic pass the seam and the timing can still change.
// Let the listener see and review candidates without silently editing PCM.
export function provisional(words:Word[], length:number, rules:Rules, old:Mark[]=[]) {
  return filter(words,[],length,rules,old).map((mark):Mark=>mark.priority?mark:{
    ...mark,decision:'pending',reason:mark.reason+' · Предварительная разметка'
  })
}

// A later ASR window can insert a missing word or resolve a duplicate.
// Manual coordinates are authoritative. Reattach a label only when the old
// token has a matching word at the same time in the more complete text.
export function reanchor(before:Word[],after:Word[],marks:Mark[]) {
  const claimed=new Set<number>()
  return marks.map((m):Mark=>{
    if (!m.priority || m.word==null) return m
    const old=before[m.word]
    let best=-1, distance=Infinity
    if (old) for (let k=0;k<after.length;k++) {
      const current=after[k]
      if (claimed.has(k) || normalize(current.text)!==normalize(old.text)) continue
      const oldAt=old.start??old.end, at=current.start??current.end
      if (oldAt==null || at==null) {
        if (oldAt===at && k===m.word) {best=k;break}
        continue
      }
      const diff=Math.abs(at-oldAt)
      if (diff<distance && diff<=toFrame(.38) &&
        (diff<toFrame(.08) || Math.min(old.end??oldAt,current.end??at)>Math.max(oldAt,at))) {
        best=k
        distance=diff
      }
    }
    if (best>=0) {
      claimed.add(best)
      return {...m,id:'w'+best,word:best}
    }
    return {...m,id:'m'+crypto.randomUUID(),source:'selection',word:undefined,category:undefined,
      reason:'Ручная правка из неполной расшифровки'}
  })
}
