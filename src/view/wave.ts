import { PEAK_STRIDE } from '../audio/decode.ts'
import { clamp, toFrame, type Sound } from '../audio/render.ts'
import { SR } from '../engine/runtime.ts'
import type { Interval, Mark, Track } from '../domain.ts'
import { time } from '../report.ts'
import { find, tool } from './ui.ts'

export const waveMarkup=`<div class="scope">
    <canvas id="wave" role="slider" aria-label="Позиция в треке" tabindex="0" aria-valuemin="0"></canvas>
    <div id="playhead" aria-hidden="true"></div>
    <button id="left-grip" role="slider" class="grip left" aria-label="Начало выделения" title="Начало выделения" hidden></button>
    <button id="right-grip" role="slider" class="grip right" aria-label="Конец выделения" title="Конец выделения" hidden></button>
  </div>
  <div class="scope-tools">
    <div class="zoom-tools">${tool('zoom-out','Уменьшить масштаб','minus')}<output id="zoom">1×</output>${tool('zoom-in','Увеличить масштаб','plus')}${tool('fit','Показать весь трек','fit')}</div>
    <div id="overview" hidden title="Обзор всей записи. Переместите рамку, чтобы прокрутить волну.">
      <canvas id="overview-wave" aria-hidden="true"></canvas>
      <span id="overview-viewport" aria-hidden="true"></span>
      <input type="range" min="0" max="1" step="1" value="0" id="pan" aria-label="Прокрутить волну">
    </div>
    <span id="export-state" role="status"></span>
    <span id="wave-guide">Потяните по волне, чтобы выделить фрагмент</span>
  </div>`

type Side='start'|'end'
interface Drag {side?:Side; x:number; at:number; original?:Mark; pointer:number; changed:boolean}
const cut='#933152', draft='#986008'
const voices='#b24d6c', backing='#286b80'

// The backing is derived on the fly. No third song-sized PCM buffer.
function extrema(sound:Sound, start:number, end:number) {
  let lo=0, hi=0, low=0, high=0
  for (let ch=0;ch<sound.original.length;ch++) {
    const mix=sound.original[ch]!, v=sound.vocal[ch]!
    for (let i=start;i<end;i++) {
      const a=v[i], b=mix[i]-a
      lo=Math.min(lo,a);hi=Math.max(hi,a)
      low=Math.min(low,b);high=Math.max(high,b)
    }
  }
  return [lo,hi,low,high]
}
export function stemPeaks(sound:Sound) {
  const size=sound.original[0].length
  const peaks=new Float32Array(4*Math.ceil(size/PEAK_STRIDE))
  for(let i=0;i<size;i+=PEAK_STRIDE)
    peaks.set(extrema(sound,i,Math.min(i+PEAK_STRIDE,size)),4*i/PEAK_STRIDE)
  return peaks
}

export class Wave {
  private host:HTMLElement
  private canvas:HTMLCanvasElement
  private cursor:HTMLElement
  private grips:Record<Side,HTMLButtonElement>
  private pan:HTMLInputElement
  private overview:HTMLElement
  private mini:HTMLCanvasElement
  private view:HTMLElement
  private miniWidth=0
  private miniMarks?:Mark[]
  private observer:ResizeObserver
  private track:Track
  private peaks:Float32Array
  private sound:Sound
  private start=0
  private span:number
  private position=0
  private width=0
  private height=0
  private current?:Mark
  private preview?:Interval
  private drag?:Drag
  seek:(i:number)=>void=()=>{}
  select:(id:string)=>void=()=>{}
  commit:(area:Interval,isNew:boolean)=>void=()=>{}
  reflect:(area:Interval)=>void=()=>{}

  constructor(host:HTMLElement, track:Track, sound:Sound) {
    this.host=host
    this.track=track
    this.sound=sound
    this.peaks=stemPeaks(sound)
    this.span=track.frames
    this.canvas=find('#wave',host)
    this.cursor=find('#playhead',host)
    this.grips={start:find('#left-grip',host),end:find('#right-grip',host)}
    this.pan=find('#pan',host)
    this.overview=find('#overview',host)
    this.mini=find('#overview-wave',host)
    this.view=find('#overview-viewport',host)
    this.pan.oninput=()=>{this.start=+this.pan.value;this.draw()}
    this.pan.onkeydown=e=>{
      if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return
      e.preventDefault()
      const delta=e.shiftKey?SR:toFrame(.1)
      const direction=e.key==='ArrowRight'||e.key==='ArrowUp'?1:-1
      this.start=clamp(this.start+direction*delta,0,this.track.frames-this.span)
      this.draw()
    }
    const surface=find('.scope',host)
    surface.onpointerdown=e=>this.down(e)
    surface.onpointermove=e=>this.move(e)
    surface.onpointerup=e=>this.up(e)
    surface.onpointercancel=()=>{this.drag=undefined;this.preview=undefined;this.draw();if(this.current)this.reflect(this.current)}
    surface.onkeydown=e=>this.key(e)
    this.observer=new ResizeObserver(()=>this.resize())
    this.observer.observe(this.canvas)
    this.resize()
  }
  destroy() {
    this.observer.disconnect()
    this.pan.oninput=this.pan.onkeydown=null
    const surface=this.canvas.parentElement
    if (surface) surface.onpointerdown=surface.onpointermove=surface.onpointerup=surface.onpointercancel=surface.onkeydown=null
  }

  private resize() {
    this.width=this.canvas.clientWidth
    this.height=this.canvas.clientHeight
    const scale=Math.min(3,window.devicePixelRatio || 1)
    this.canvas.width=Math.round(this.width*scale)
    this.canvas.height=Math.round(this.height*scale)
    this.canvas.getContext('2d')?.setTransform(scale,0,0,scale,0,0)
    this.draw()
  }
  private x(frame:number) {return this.width*(frame-this.start)/this.span}
  private frame(e:PointerEvent) {
    const rect=this.canvas.getBoundingClientRect()
    return clamp(Math.round(this.start+(e.clientX-rect.left)*this.span/rect.width),0,this.track.frames)
  }
  private center(frame:number) {
    this.start=clamp(Math.round(frame-this.span/2),0,this.track.frames-this.span)
  }
  private down(e:PointerEvent) {
    if (e.button!==0 || !e.isPrimary || this.drag) return
    const side=e.target===this.grips.start?'start':e.target===this.grips.end?'end':undefined
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    this.drag={side,x:e.clientX,at:this.frame(e),pointer:e.pointerId,changed:false,original:this.current}
  }
  private move(e:PointerEvent) {
    const d=this.drag
    if (!d || e.pointerId!==d.pointer || Math.abs(d.x-e.clientX)<(d.side?1:4) && !d.changed) return
    const frame=this.frame(e)
    d.changed=true
    const short=Math.min(this.track.frames,toFrame(.015))
    if (d.side && d.original) {
      const {start,end}=d.original
      const delta=frame-d.at
      this.preview=d.side==='start'?{start:clamp(start+delta,0,end-short),end}:
        {start,end:clamp(end+delta,start+short,this.track.frames)}
    } else {
      this.preview={start:Math.min(d.at,frame),end:Math.max(d.at,frame)}
    }
    this.reflect(this.preview)
    this.draw()
  }
  private up(e:PointerEvent) {
    const d=this.drag
    if (!d || d.pointer!==e.pointerId) return
    const next=this.preview
    this.preview=undefined
    this.drag=undefined
    if (d.changed && next) this.commit(next,!d.side)
    else if (!d.side) {
      const at=this.frame(e)
      const mark=this.track.marks.find(m=>m.start<=at && at<m.end)
      if (mark && mark.id!==this.current?.id) this.select(mark.id)
      this.seek(at)
    }
  }
  private key(e:KeyboardEvent) {
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(e.key)) return
    e.preventDefault()
    const forward=e.key==='ArrowRight'||e.key==='ArrowUp'
    const side=e.target===this.grips.start?'start':e.target===this.grips.end?'end':undefined
    const step=side?(e.shiftKey ? .05 : .01):(e.shiftKey?1:.1)
    const current=side&&this.current?this.current[side]:this.position
    const target=e.key==='Home'?0:e.key==='End'?this.track.frames:current+(forward?1:-1)*toFrame(step)
    const at=clamp(target,0,this.track.frames)
    if (side && this.current) {
      const {start,end}=this.current
      this.commit(side==='start'?{start:Math.min(at,end-toFrame(.015)),end}:{start,end:Math.max(at,start+toFrame(.015))},false)
    } else this.seek(at)
  }
  setCurrent(mark:Mark|undefined,focus=false) {
    this.current=mark
    if (mark && focus && (this.x(mark.start)<0 || this.x(mark.end)>this.width || this.x(mark.end)-this.x(mark.start)<28)) {
      this.span=Math.min(this.track.frames,Math.max(toFrame(6),Math.round(4*(mark.end-mark.start))))
      this.center((mark.start+mark.end)/2)
    }
    this.draw()
  }
  zoom(factor:number) {
    const original=this.span
    const floor=Math.min(toFrame(.45),this.track.frames)
    this.span=clamp(Math.round(this.span*factor),floor,this.track.frames)
    const mark=this.current
    const focus=mark && this.start<=mark.start && mark.start<this.start+original?
      (mark.start+mark.end)/2:this.position
    this.center(focus)
    this.draw()
  }
  setPosition(at:number, follow:boolean) {
    this.position=at
    if (follow && !this.drag && (this.x(at)<0 || this.x(at)>this.width)) {
      this.center(at+this.span*.28)
      this.draw()
    }
    const px=this.x(at)
    this.cursor.hidden=px<0 || px>this.width
    this.cursor.style.transform=`translateX(${Math.round(px)}px)`
    this.canvas.setAttribute('aria-valuenow',(at/SR).toFixed(2))
    this.canvas.setAttribute('aria-valuetext',time(at,2))
    this.canvas.setAttribute('aria-valuemax',(this.track.frames/SR).toFixed(2))
  }
  private get color() {return this.current && this.track.marks.includes(this.current)?cut:draft}
  private handles() {
    const mark=this.preview??this.current
    for (const side of ['start','end'] as const) {
      const el=this.grips[side]
      const x=mark?this.x(mark[side]):-10
      el.hidden=!mark || x<0 || x>this.width
      if (!mark || el.hidden) continue
      el.style.left=`${clamp(x,1,this.width-1)}px`
      el.style.setProperty('--grip',this.color)
      el.setAttribute('aria-valuemin','0')
      el.setAttribute('aria-valuemax',(this.track.frames/SR).toFixed(3))
      el.setAttribute('aria-valuenow',(mark[side]/SR).toFixed(3))
      el.setAttribute('aria-valuetext',time(mark[side],3))
    }
  }
  private drawOverview() {
    const width=this.mini.clientWidth, height=this.mini.clientHeight
    const ratio=Math.min(3,window.devicePixelRatio || 1)
    if (!width || !height) return
    const total=this.track.frames
    const windowSize=this.span/total
    this.view.style.left=100*this.start/total+'%'
    this.view.style.width=100*windowSize+'%'
    this.pan.style.setProperty('--thumb',Math.max(3,windowSize*width)+'px')
    // Only the viewport moves while panning. Peaks and all edits are
    // redrawn on resize or when the track's immutable mark list changes.
    if (this.miniWidth===width*ratio && this.miniMarks===this.track.marks) return
    this.miniWidth=width*ratio
    this.miniMarks=this.track.marks
    this.mini.width=Math.round(width*ratio)
    this.mini.height=Math.round(height*ratio)
    const ctx=this.mini.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio,0,0,ratio,0,0)
    const n=this.peaks.length/4
    ctx.fillStyle='#43788d'
    for (let x=0;x<width;x+=2) {
      let amplitude=0
      const end=Math.min(n,Math.ceil((x+2)*n/width))
      for (let i=Math.floor(x*n/width);i<end;i++)
        amplitude=Math.max(amplitude,this.peaks[4*i+1],-this.peaks[4*i],this.peaks[4*i+3],-this.peaks[4*i+2])
      const h=Math.max(1,(height-4)*Math.sqrt(Math.min(1,amplitude)))
      ctx.fillRect(x,(height-h)/2,1.5,h)
    }
    for (const mark of this.track.marks) {
      ctx.fillStyle=cut
      const x=width*mark.start/total
      ctx.fillRect(x,2,Math.max(2,width*(mark.end-mark.start)/total),height-4)
    }
  }
  private draw() {
    const ctx=this.canvas.getContext('2d')
    const w=this.width,h=this.height
    if (!ctx || !w || !h) return
    ctx.clearRect(0,0,w,h)
    const lane=(h-24)/2
    const step=[.05,.1,.2,.5,1,2,5,10,15,30,60,120,240,600,1200,2400].find(n=>n*SR*w/this.span>76)??3600
    const stride=toFrame(step)
    ctx.font='11px "Cascadia Mono", "JetBrains Mono", Consolas, SFMono-Regular, monospace'
    ctx.lineWidth=1
    for (let at=Math.ceil(this.start/stride)*stride;at<=this.start+this.span;at+=stride) {
      const x=Math.round(this.x(at))
      ctx.fillStyle='#423d6624'
      ctx.fillRect(x,24,1,h-24)
      ctx.fillStyle='#5c5779'
      if (x<w-54) ctx.fillText(time(at,step<.1?2:step<1?1:0),x+5,16)
    }
    const mid=24+lane
    ctx.fillStyle='#fffaf394'
    ctx.fillRect(0,mid,w,lane)
    ctx.fillStyle='#423d6644'
    ctx.fillRect(0,mid,w,1)
    ctx.fillRect(0,mid-lane/2,w,1)
    ctx.fillRect(0,mid+lane/2,w,1)
    const bw=this.span/w < PEAK_STRIDE ? 1 : 2
    const n=this.peaks.length/4
    // At high zoom, use the actual audio, not repeated overview bins.
    const raw=this.span/w*bw<PEAK_STRIDE
    const scale=(lane-10)*.5
    for (let x=0;x<w;x+=bw) {
      const a=this.start+x*this.span/w
      const b=this.start+(x+bw)*this.span/w
      let lo=0,hi=0,low=0,high=0
      if (raw) {
        ;[lo,hi,low,high]=extrema(this.sound,Math.floor(a),Math.min(this.track.frames,Math.ceil(b)))
      } else {
        const end=Math.min(n,Math.ceil(b/PEAK_STRIDE))
        for (let j=Math.floor(a/PEAK_STRIDE);j<end;j++) {
          lo=Math.min(lo,this.peaks[j*4]);hi=Math.max(hi,this.peaks[j*4+1])
          low=Math.min(low,this.peaks[j*4+2]);high=Math.max(high,this.peaks[j*4+3])
        }
      }
      const draw=(y:number,min:number,max:number,color:string)=>{
        ctx.fillStyle=color
        const top=Math.sqrt(Math.min(1,max))*scale, bottom=Math.sqrt(Math.min(1,-min))*scale
        ctx.fillRect(x,y-top,bw===1?1:1.55,Math.max(1,top+bottom))
      }
      draw(mid-lane/2,lo,hi,voices)
      draw(mid+lane/2,low,high,backing)
    }
    const mark=this.current
    const region=(span:Interval,color:string,selected:boolean)=>{
      const a=this.x(span.start),b=this.x(span.end)
      if (b<0 || a>w) return
      ctx.fillStyle=color+(selected?'52':'36')
      ctx.fillRect(a,24,Math.max(2,b-a),lane)
      ctx.fillStyle=color
      ctx.fillRect(a,23,Math.max(2,b-a),selected?4:2)
      if (!selected) ctx.fillRect(a,24,1,lane)
    }
    for (const item of this.track.marks) {
      if (item.id!==mark?.id) region(item,cut,false)
    }
    const area=this.preview??mark
    if (area) region(area,this.drag?.side || !this.drag ? this.color : draft,true)
    this.setPosition(this.position,false)
    this.handles()
    const zoom=this.track.frames/this.span
    find('#zoom',this.host).textContent=`${Math.round(zoom*10)/10}×`
    this.overview.hidden=zoom<=1
    if (zoom>1) this.drawOverview()
    this.pan.max=String(this.track.frames-this.span)
    this.pan.value=String(this.start)
    this.pan.setAttribute('aria-valuetext',time(this.start,2))
    find('#wave-guide',this.host).hidden=zoom>1
    find<HTMLButtonElement>('[data-action="zoom-out"]',this.host).disabled=zoom<=1
    find<HTMLButtonElement>('[data-action="zoom-in"]',this.host).disabled=this.span<=toFrame(.45)
  }
}
