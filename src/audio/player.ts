import { SR } from '../engine/runtime.ts'
import { clamp, render, type Edit, type Sound } from './render.ts'

const BLOCK = 22050
// Both buses start on exactly the same audio clock. A/B only changes
// their gains. Refill two seconds ahead instead of rendering a whole
// duplicate track for the editor.
export class Player {
  private ctx?:AudioContext
  private voices:AudioBufferSourceNode[]=[]
  private gains?:[GainNode,GainNode]
  private sound:Sound
  private edits:Edit[]=[]
  private base=0
  private originFrame=0
  private stopAt=0
  private next=0
  private timer=0
  private version=0
  private length:number
  playing=false
  result=true
  onChange=()=>{}
  onError: (e:unknown)=>void=()=>{}

  constructor(sound:Sound) {
    this.sound=sound
    this.length=sound.original[0].length
  }
  get frame() {
    return this.playing && this.ctx ?
      clamp(this.base+Math.round(this.ctx.currentTime*SR)-this.originFrame,this.base,this.stopAt):this.base
  }
  async play(from=this.frame, to=this.length) {
    this.pause()
    const version=++this.version
    if (!this.ctx) {
      this.ctx=new AudioContext({latencyHint:'interactive',sampleRate:SR})
      this.gains=[this.ctx.createGain(),this.ctx.createGain()]
      for (const [i,g] of this.gains.entries()) {
        g.connect(this.ctx.destination)
        g.gain.value=(i===1)===this.result?1:0
      }
    }
    await this.ctx.resume()
    if (version!==this.version) return
    this.base=from>=this.length?0:clamp(Math.round(from),0,this.length)
    this.stopAt=clamp(Math.round(to),this.base+1,this.length)
    // 25 ms at 44.1 kHz is a half-sample offset. Schedule at a whole
    // audio frame so the browser does not interpolate every source.
    this.originFrame=Math.round(this.ctx.currentTime*SR)+Math.ceil(SR*.025)
    this.next=this.base
    this.playing=true
    this.timer=window.setInterval(()=>this.schedule(),180)
    this.schedule()
    this.onChange()
  }
  private schedule() {
    if (!this.ctx || !this.gains || !this.playing) return
    const now=this.frame
    if (now>=this.stopAt) {this.pause();return}
    try {
      if (this.next<now) this.next=now
      while (this.next<this.stopAt && this.next<now+SR*2.1) {
        const a=this.next, b=Math.min(a+BLOCK,this.stopAt)
        const result=render(this.sound,this.edits,a,b).channels
        for (let i=0;i<2;i++) {
          const samples=this.ctx.createBuffer(result.length,b-a,SR)
          for (let ch=0;ch<result.length;ch++) {
            const data=i===0?this.sound.original[ch]!.subarray(a,b):result[ch]!
            samples.getChannelData(ch).set(data)
          }
          const voice=this.ctx.createBufferSource()
          voice.buffer=samples
          voice.connect(this.gains[i])
          this.voices.push(voice)
          voice.onended=()=>{
            voice.disconnect()
            this.voices=this.voices.filter(node=>node!==voice)
          }
          voice.start((this.originFrame+a-this.base)/SR)
        }
        this.next=b
      }
    } catch (e) { this.pause();this.onError(e) }
  }
  pause() {
    ++this.version
    if (!this.playing) return
    this.base=this.frame
    this.playing=false
    clearInterval(this.timer)
    for (const node of this.voices) {
      node.onended=null
      node.stop()
      node.disconnect()
    }
    this.voices=[]
    this.onChange()
  }
  seek(to:number) {
    const target=clamp(Math.round(to),0,this.length)
    if (this.playing && target<this.length) void this.play(target).catch(this.onError)
    else { this.pause();this.base=target;this.onChange() }
  }
  setEdits(edits:Edit[]) {
    this.edits=edits
    if (this.playing) void this.play(this.frame,this.stopAt).catch(this.onError)
  }
  listen(result:boolean) {
    this.result=result
    if (this.ctx && this.gains) {
      const t=this.ctx.currentTime
      for (const [i,node] of this.gains.entries()) {
        node.gain.cancelScheduledValues(t)
        node.gain.setValueAtTime(node.gain.value,t)
        node.gain.linearRampToValueAtTime((i===1)===result?1:0,t+.012)
      }
    }
    this.onChange()
  }
  destroy() {
    this.onChange=()=>{}
    this.pause()
    void this.ctx?.close()
    this.ctx=undefined
  }
}
