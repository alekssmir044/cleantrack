import type { Interval, Mark, Track } from './domain.ts'
import { SR } from './engine/runtime.ts'
import { clamp, toFrame } from './audio/render.ts'

interface Snapshot { marks:Mark[]; selected?:string }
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
  private draw?:Mark
  selected?:string
  onCommit:()=>void=()=>{}

  constructor(t:Track) {this.t=t}
  get current() {return this.draw ?? this.t.marks.find(m=>m.id===this.selected)}
  get draft() {return !!this.draw}
  get canUndo() {return !!this.previous.length || !!this.draw}
  get canRedo() {return !!this.after.length && !this.draw}
  private snapshot():Snapshot {return {marks:this.t.marks,selected:this.selected}}
  private restore(state:Snapshot) {
    this.draw=undefined
    this.selected=state.selected
    this.t.marks=state.marks
    this.t.revision++
    this.onCommit()
  }
  private commit(marks:Mark[], selected?:string) {
    this.previous.push(this.snapshot())
    if (this.previous.length>80) this.previous.shift()
    this.after=[]
    this.restore({marks:marks.slice().sort((a,b)=>a.start-b.start||a.end-b.end),selected})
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
    if (this.draw) return
    const next=this.after.pop()
    if (next) {
      this.previous.push(this.snapshot())
      this.restore(next)
    }
  }
  select(id?:string) { this.draw=undefined;this.selected=id }
  next() {
    const marks=this.t.marks
    if (!marks.length) return
    this.select(marks[(marks.findIndex(m=>m.id===this.selected)+1)%marks.length].id)
  }
  newSelection(interval:Interval) {
    this.draw={id:crypto.randomUUID(),...bounds(interval,this.t.frames)}
  }
  apply() {
    if (this.draw) this.commit([...this.t.marks,this.draw],this.draw.id)
  }
  update(changes:Partial<Interval>) {
    const m=this.current
    if (!m) return
    const next={id:m.id,...bounds({...m,...changes},this.t.frames)}
    if (m.start===next.start && m.end===next.end) return
    if (this.draw) {this.draw=next;return}
    this.commit(this.t.marks.map(item=>item.id===m.id?next:item),m.id)
  }
  discardSelection() {
    if (this.draw) {this.draw=undefined;return}
    if (this.current) this.commit(this.t.marks.filter(item=>item.id!==this.selected))
  }
}
