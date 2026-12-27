import { changeReview, pending, type Decision, type Interval, type Mark, type Method, type Review, type Rules, type Track } from '../domain.ts'
import { SR } from '../engine/runtime.ts'
import { clamp, toFrame } from '../audio/render.ts'
import { filter, wordBounds } from './filter.ts'
import { isCustomWord, normalize } from './lexicon.ts'

interface Snapshot extends Review { selected?:string; rules?:Rules }
export function bounds(pair:Interval,length:number) {
  const size=Math.min(length,toFrame(.015))
  const start=clamp(Math.round(pair.start),0,length-size)
  const end=clamp(Math.round(pair.end),start+size,length)
  if (!Number.isFinite(start+end)) throw new Error('Проверьте границы выделения.')
  return {start,end}
}
// Keep the neighbour's exact frame when editing a rounded display value.
export function typedBounds(current:Interval, length:number, start:string, end:string):Interval|undefined {
  const parse=(raw:string,previous:number)=>{
    const value=raw.trim().replace(',','.')
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return NaN
    const n=Number(value)
    if (n===Number((previous/SR).toFixed(3))) return previous
    return n===Number((length/SR).toFixed(3)) ? length : toFrame(n)
  }
  const a=parse(start,current.start), b=parse(end,current.end)
  if (a>=0 && b<=length && b-a>=Math.min(length,toFrame(.015))) return {start:a,end:b}
}

export class EditSession {
  t:Track
  private previous:Snapshot[]=[]
  private after:Snapshot[]=[]
  private serial=0
  private offered=new Set<string>()
  private manualWords=new Map<string,Set<number>>()
  private draw?:Mark
  selected?:string
  onCommit:()=>void=()=>{}
  onRemember:(word:string)=>void=()=>{}

  constructor(t:Track) {
    this.t=t
    for (const m of t.marks) {
      this.serial=Math.max(this.serial,m.priority)
      if (m.priority && m.decision==='cut') this.record(m)
    }
    this.selected=(t.marks.find(m=>m.decision==='pending')??t.marks[0])?.id
  }
  get current() {return this.draw ?? this.t.marks.find(m=>m.id===this.selected)}
  get draft() {return !!this.draw}
  get canUndo() {return !!this.previous.length || !!this.draw}
  get canRedo() {return !!this.after.length}
  private snapshot():Snapshot {
    return {marks:this.t.marks,checked:this.t.checked,selected:this.selected,rules:this.t.rules}
  }
  private restore(state:Snapshot) {
    this.draw=undefined
    this.selected=state.selected
    this.t.rules=state.rules
    changeReview(this.t,state)
    this.onCommit()
  }
  private commit(marks:Mark[], selected?:string, checked=false, rules=this.t.rules) {
    this.previous.push(this.snapshot())
    if (this.previous.length>60) this.previous.shift()
    this.after=[]
    this.restore({marks:marks.slice().sort((a,b)=>a.start-b.start||a.end-b.end),selected,checked,rules})
  }
  undo() {
    if (this.draw) {this.draw=undefined;return}
    const prior=this.previous.pop()
    if (prior) {
      this.after.push(this.snapshot())
      this.restore(prior)
    }
  }
  redo() {
    const next=this.after.pop()
    if (next) {
      this.previous.push(this.snapshot())
      this.restore(next)
    }
  }
  select(id?:string) { this.draw=undefined;this.selected=id }
  next(onlyPending=false) {
    const marks=this.t.marks, current=marks.findIndex(m=>m.id===this.selected)
    const ordered=marks.slice(current+1).concat(marks.slice(0,current+1))
    const next=onlyPending?ordered.find(m=>m.decision==='pending'):ordered[0]
    if (next?.id===this.selected && !this.draw) return
    if (next) this.select(next.id)
    return next
  }
  selectWord(index:number) {
    const existing=this.t.marks.find(m=>m.word===index)
    if (existing) {this.select(existing.id);return}
    this.newSelection(wordBounds(this.t.words,index,this.t.frames),index)
  }
  newSelection(interval:Interval,index?:number) {
    this.draw={
      id:index==null?'m'+crypto.randomUUID():'w'+index,word:index,source:index==null?'selection':'word',
      ...bounds(interval,this.t.frames),reason:index==null?'Выделено вручную':'Слово выбрано вручную',
      method:'remove',decision:'pending',priority:0,
      untimed:index!=null && this.t.words[index]?.start==null && this.t.words[index]?.end==null
    }
  }
  private record(m:Mark) {
    if (m.word==null) return
    const word=normalize(this.t.words[m.word]?.text??'')
    if (!isCustomWord(word) || m.category==='custom') return
    const ids=this.manualWords.get(word) ?? new Set<number>()
    ids.add(m.word)
    this.manualWords.set(word,ids)
    // An undo, or changing the first occurrence back to «Оставить»,
    // cancels that occurrence. Count only live, deliberate decisions.
    const count=this.t.marks.filter(item=>item.decision==='cut' && item.priority>0 &&
      item.word!=null && ids.has(item.word)).length
    if (count>1 && !this.offered.has(word)) {
      this.offered.add(word)
      this.onRemember(word)
    }
  }
  update(changes:Partial<Interval & {method:Method;decision:Decision}>) {
    const m=this.current
    if (!m) return
    const next={...m,...changes,...bounds({...m,...changes},this.t.frames)}
    if (next.start!==m.start || next.end!==m.end) next.untimed=false
    if (next.untimed && next.decision==='cut') throw new Error('Времени слова нет. Сначала укажите границы на слух.')
    if (this.draw && !changes.decision) {this.draw=next; return}
    next.priority=++this.serial
    const list=this.t.marks.filter(item=>item.id!==next.id)
    list.push(next)
    this.commit(list,next.id)
    if (changes.decision==='cut') this.record(next)
  }
  discardSelection() {
    if (this.draw) {this.draw=undefined;return}
    const m=this.current
    if (!m || m.source!=='selection') return
    const list=this.t.marks.filter(item=>item.id!==m.id)
    this.commit(list,list.find(item=>item.start>=m.start)?.id??list[0]?.id)
  }
  refilter(rules:Rules) {
    const t=this.t
    const marks=filter(t.words,t.gaps,t.frames,rules,t.marks)
    this.commit(marks,(marks.find(m=>m.decision==='pending')??marks[0])?.id,false,structuredClone(rules))
  }
  finishReview() {
    if (pending(this.t) || !this.t.analyzed) throw new Error('Сначала завершите анализ и разберите спорные места.')
    this.commit(this.t.marks,this.selected,true)
  }
}
