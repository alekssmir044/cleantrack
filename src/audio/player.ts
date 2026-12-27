import { SR } from '../engine/runtime.ts'
import { clamp, layers, render, type Edit, type Layer, type Sound } from './render.ts'

const BLOCK = 22050
const LEAD = Math.ceil(SR*.025)
const CROSSFADE = Math.ceil(SR*.012)
// All layers run on exactly the same audio clock. Changing the monitor
// only crossfades gains. Buffer a few seconds per layer, not whole songs.
export class Player {
  private ctx?:AudioContext
  private voices=new Map<AudioBufferSourceNode, Layer | 'retiring'>()
  private gains=new Map<Layer,GainNode>()
  private sound:Sound
  private edits:readonly Edit[]=[]
  private base=0
  private originFrame=0
  private stopAt=0
  private next=0
  private nextChange=0
  private timer=0
  private version=0
  private length:number
  private monitor:Layer
  playing=false
  onChange=()=>{}
  onError: (e:unknown)=>void=()=>{}

  constructor(sound:Sound, layer:Layer='original') {
    this.sound=sound
    this.monitor=layer
    this.length=sound.original[0].length
  }
  get layer() { return this.monitor }
  get frame() {
    return this.playing && this.ctx ?
      clamp(this.base+Math.round(this.ctx.currentTime*SR)-this.originFrame,this.base,this.stopAt):this.base
  }
  async play(from=this.frame, to=this.length) {
    this.pause()
    const version=++this.version
    if (!this.ctx) {
      this.ctx=new AudioContext({latencyHint:'interactive',sampleRate:SR})
      for (const layer of layers) {
        const node=this.ctx.createGain()
        this.gains.set(layer,node)
        node.connect(this.ctx.destination)
        node.gain.value=layer===this.monitor?1:0
      }
    }
    await this.ctx.resume()
    if (version!==this.version) return
    this.base=from>=this.length?0:clamp(Math.round(from),0,this.length)
    this.stopAt=clamp(Math.round(to),this.base+1,this.length)
    // 25 ms at 44.1 kHz is a half-sample offset. Schedule at a whole
    // audio frame so the browser does not interpolate every source.
    this.originFrame=Math.round(this.ctx.currentTime*SR)+LEAD
    this.nextChange=this.base
    this.next=this.base
    this.playing=true
    this.timer=window.setInterval(()=>this.schedule(),180)
    this.schedule()
    this.onChange()
  }
  private schedule() {
    if (!this.ctx || !this.playing) return
    const now=this.frame
    if (now>=this.stopAt) {this.pause();return}
    try {
      if (this.next<now) this.next=now
      while (this.next<this.stopAt && this.next<now+SR*2.1) {
        const a=this.next, b=Math.min(a+BLOCK,this.stopAt)
        for (const layer of layers) this.startBlock(layer,a,b)
        this.next=b
      }
    } catch (e) { this.pause();this.onError(e) }
  }
  private startBlock(layer:Layer,a:number,b:number,previous?:readonly Edit[]) {
    const ctx=this.ctx!
    const samples=ctx.createBuffer(this.sound.original.length,b-a,SR)
    if (layer==='original' || layer==='result' && !this.edits.length) {
      this.sound.original.forEach((ch,c)=>samples.getChannelData(c).set(ch.subarray(a,b)))
    } else {
      const {channels}=render(this.sound,this.edits,a,b,layer)
      channels.forEach((ch,c)=>samples.getChannelData(c).set(ch))
    }
    if (previous) {
      const n=Math.min(b-a,CROSSFADE)
      const before=render(this.sound,previous,a,a+n).channels
      before.forEach((ch,c)=>{
        const out=samples.getChannelData(c)
        for (let i=0;i<n;i++) out[i]=ch[i]+(out[i]-ch[i])*(i/n)
      })
    }
    const voice=ctx.createBufferSource()
    voice.buffer=samples
    voice.connect(this.gains.get(layer)!)
    this.voices.set(voice,layer)
    voice.onended=()=>{
      voice.disconnect()
      this.voices.delete(voice)
    }
    voice.start((this.originFrame+a-this.base)/SR)
  }
  pause() {
    ++this.version
    if (!this.playing) return
    this.base=this.frame
    this.playing=false
    clearInterval(this.timer)
    for (const node of this.voices.keys()) {
      node.onended=null
      node.stop()
      node.disconnect()
    }
    this.voices.clear()
    this.onChange()
  }
  seek(to:number) {
    const target=clamp(Math.round(to),0,this.length)
    if (this.playing && target<this.length) void this.play(target).catch(this.onError)
    else { this.pause();this.base=target;this.onChange() }
  }
  setEdits(edits:readonly Edit[]) {
    const previous=this.edits
    this.edits=edits
    if (!this.playing || !this.ctx) return
    // Replace just the already scheduled result blocks. The clock, cursor
    // and three unedited layers carry on, even during undo or boundary moves.
    const from=Math.max(this.nextChange,this.frame+LEAD)
    if (from>=this.next) return
    try {
      const when=(this.originFrame+from-this.base)/SR
      for (const [node,layer] of this.voices) {
        if (layer!=='result') continue
        node.stop(when)
        this.voices.set(node,'retiring')
      }
      for (let a=from; a<this.next; a+=BLOCK) {
        this.startBlock('result',a,Math.min(a+BLOCK,this.next),a===from?previous:undefined)
      }
      this.nextChange=from+CROSSFADE
    } catch (e) { this.pause();this.onError(e) }
  }
  listen(layer:Layer) {
    if (layer===this.monitor) return
    this.monitor=layer
    if (this.ctx) {
      const t=this.ctx.currentTime
      for (const [key,node] of this.gains) {
        const previous=node.gain.value
        node.gain.cancelScheduledValues(t)
        node.gain.setValueAtTime(previous,t)
        if (this.playing) node.gain.linearRampToValueAtTime(key===layer?1:0,t+.012)
        else node.gain.setValueAtTime(key===layer?1:0,t)
      }
    }
    this.onChange()
  }
  destroy() {
    this.onChange=()=>{}
    this.pause()
    void this.ctx?.close()
    this.ctx=undefined
    this.gains.clear()
  }
}
