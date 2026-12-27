import type { AlacTrack } from './m4a.ts'
import type { Channels } from './windows.ts'
import { SR } from '../engine/runtime.ts'

// Independent TypeScript implementation of the mono/stereo Apple Lossless
// bitstream. The format references and attribution are in MODELS.md.
function invalid():never {throw new Error('Неполный или повреждённый блок Apple Lossless в M4A.')}
const signed=(value:number,width:number)=>(value<<(32-width))>>(32-width)

class Bits {
  private cursor=0
  private data:Uint8Array
  constructor(data:Uint8Array){this.data=data}
  private head() {
    const p=this.cursor>>>3,d=this.data
    return ((d[p]<<24)|(d[p+1]<<16)|(d[p+2]<<8)|d[p+3])<<(this.cursor&7)
  }
  read(count:number):number {
    if (count>24) return this.read(count-16)*65536+this.read(16)
    if (!count) return 0
    const word=this.head()
    this.cursor+=count
    if (this.cursor>8*this.data.length) invalid()
    return word>>>(32-count)
  }
  rice(k:number,limit:number,escape:number) {
    const ones=Math.clz32(~this.head())
    if (ones>=9) {
      this.cursor+=9
      return this.read(escape)
    }
    this.cursor+=ones+1
    if (k===1) return ones
    const top=this.read(k-1)
    return ones*((1<<Math.min(k,limit))-1) + (top?2*top+this.read(1)-1:0)
  }
}

interface Predictor {
  order:number
  shift:number
  extra:boolean
  factor:number
  weights:Int16Array
}
function predictor(input:Bits):Predictor {
  const mode=input.read(4),shift=input.read(4)
  const factor=input.read(3),order=input.read(5)
  const weights=new Int16Array(order)
  for(let i=0;i<order;i++) weights[i]=input.read(16)
  return {order,shift,extra:mode!==0,factor,weights}
}

function differences(input:Bits,config:AlacTrack,params:Predictor,width:number,channel:Int32Array,n:number) {
  let mean=config.mb,afterRun=0
  const adaptation=(config.pb*params.factor)>>>2
  for(let i=0;i<n;) {
    const k=Math.min(config.kb,31-Math.clz32(3+(mean>>>9)))
    const raw=input.rice(k,config.kb,width)
    const value=raw+afterRun
    channel[i++]=(value>>>1)^-(value&1)
    mean=raw>65535?65535:mean+adaptation*value-((adaptation*mean)>>>9)
    afterRun=0
    if (mean<128 && i<n) {
      const power=Math.clz32(mean)-24+((mean+16)>>>6)
      const length=input.rice(power,config.kb,16)
      if(i+length>n) invalid()
      channel.fill(0,i,i+length)
      i+=length
      afterRun=Number(length<65535)
      mean=0
    }
  }
}

function reconstruct(x:Int32Array,n:number,width:number,{order,shift,extra,weights}:Predictor) {
  const integrate=(end:number)=>{
    for (let i=1;i<end;i++) x[i]=signed(x[i]+x[i-1],width)
  }
  if(extra) integrate(n)
  if(!order) return
  if(order===31) {integrate(n);return}
  if(!shift || order>=n) invalid()
  integrate(order+1)
  const rounding=1<<(shift-1)
  for (let i=order+1;i<n;i++) {
    const origin=x[i-1-order],error=x[i]
    let estimate=rounding
    for (let j=0;j<order;j++) estimate+=Math.imul(x[i-1-j]-origin,weights[j])
    x[i]=signed(origin+(estimate>>shift)+error,width)
    if (!error) continue
    const direction=error<0?-1:1
    let debt=error
    // Adapt from the oldest tap towards the newest while error has
    // the same sign. The arithmetic shift is significant for negatives.
    for(let j=order-1;j>=0 && debt*direction>0;j--) {
      const delta=x[i-1-j]-origin
      const step=Math.sign(delta)*direction
      weights[j]+=step
      debt-=(order-j)*((step*delta)>>shift)
    }
  }
}

function unpack(input:Bits,config:AlacTrack,pcm:Int32Array[],low:Uint16Array) {
  const {channels,bits,frameLength}=config
  const element=input.read(3)
  if(element!==channels-1 && !(element===3 && channels===1)) invalid()
  input.read(4)
  if(input.read(12)!==0) invalid()
  const partial=input.read(1),off=input.read(2)*8,plain=input.read(1)
  const n=partial?input.read(32):frameLength
  if(!n || n>frameLength || off===24 || off>=bits)invalid()
  if(plain) {
    for(let i=0;i<n;i++) for(let c=0;c<channels;c++) pcm[c][i]=signed(input.read(bits),bits)
  } else {
    const width=bits-off+channels-1
    const shift=input.read(8),weight=signed(input.read(8),8)
    if(shift>31 || width>32) invalid()
    const headers=pcm.map(()=>predictor(input))
    if(off) for(let j=0;j<n*channels;j++) low[j]=input.read(off)
    for (let c=0;c<channels;c++) {
      differences(input,config,headers[c],width,pcm[c],n)
      reconstruct(pcm[c],n,width,headers[c])
    }
    if(weight && channels===2) {
      const [m,s]=pcm
      for(let i=0;i<n;i++) {
        const right=m[i]-(Math.imul(weight,s[i])>>shift)
        m[i]=right+s[i]
        s[i]=right
      }
    }
    for(let c=0;c<channels;c++) {
      const x=pcm[c]
      for(let i=0;i<n;i++) x[i]=signed((x[i]<<off) | (off?low[i*channels+c]:0),bits)
    }
  }
  if (input.read(3)!==7) invalid()
  return n
}

// Work at the native sampling rate only for a single packet and filter
// history. Even 96 kHz files allocate just one 44.1 kHz PCM for the track.
// The output position comes from the absolute sample index, never a float
// accumulated across packet boundaries.
function rateConverter(rate:number,capacity:number) {
  const ratio=Math.max(1,rate/SR)
  const radius=Math.ceil(48*ratio)
  const cutoff=.945/ratio
  const weights=new Map<number,Float64Array>()
  function phase(p:number) {
    // Limit the coefficient cache for unusual source rates.
    const index=Math.round(p*2048/SR)
    const previous=weights.get(index)
    if(previous)return previous
    const taps=new Float64Array(2*radius)
    let sum=0
    for(let i=0;i<taps.length;i++) {
      const a=Math.PI*(i-radius+1-index/2048)
      const window=.42+.5*Math.cos(a/radius)+.08*Math.cos(2*a/radius)
      taps[i]=window*(a?Math.sin(a*cutoff)/a:cutoff)
      sum+=taps[i]
    }
    for (let i=0;i<taps.length;i++)taps[i]/=sum
    weights.set(index,taps)
    return taps
  }
  return (out:Float32Array)=>{
    const memory=new Float32Array(capacity+2*radius)
    let written=0,accepted=0
    return (block:Int32Array,first:number,end:number,scale:number,last:boolean)=>{
      const offset=accepted-2*radius
      const count=end-first
      for(let i=0;i<count;i++)memory[2*radius+i]=block[first+i]*scale
      accepted+=count
      while(written<out.length) {
        const pos=written*rate
        const base=Math.floor(pos/SR)
        if(!last && base+radius>=accepted)break
        const start=base-radius+1-offset
        const kernel=phase(pos-base*SR)
        const limit=Math.min(kernel.length,accepted-offset-start)
        let sum=0
        for(let i=0;i<limit;i++)sum+=memory[start+i]*kernel[i]
        out[written++]=sum
      }
      memory.copyWithin(0,count,count+2*radius)
      if(last && written!==out.length)invalid()
    }
  }
}

export function decodeAlac(data:Uint8Array,config:AlacTrack,targetRate=SR):Channels {
  const {channels,packets,skip,take,frameLength,rate,total,bits}=config
  const size=Math.round(take*targetRate/rate)
  if (targetRate!==SR && targetRate!==rate) invalid()
  if(size<=0 || skip+take>total || size*channels*4>2**30)
    throw new Error('Недопустимая длительность M4A или недостаточно памяти. Разделите запись на части.')
  const output:Channels=channels===1?[new Float32Array(size)]:[new Float32Array(size),new Float32Array(size)]
  const pcm=output.map(()=>new Int32Array(frameLength))
  const low=new Uint16Array(channels*frameLength)
  const scale=2**(1-bits)
  const processors=targetRate===rate?undefined:output.map(rateConverter(rate,frameLength))
  let totalRead=0
  for (let j=0;j<packets.length;j+=2) {
    const start=packets[j],bytes=packets[j+1]
    const n=unpack(new Bits(data.subarray(start,start+bytes)),config,pcm,low)
    if (totalRead+n>total) invalid()
    const a=Math.max(0,skip-totalRead),b=Math.min(n,skip+take-totalRead)
    if (a<b) for(let c=0;c<channels;c++) {
      if(processors)processors[c](pcm[c],a,b,scale,totalRead+b===skip+take)
      else for(let i=a;i<b;i++)output[c][totalRead+i-skip]=pcm[c][i]*scale
    }
    totalRead+=n
  }
  if (totalRead!==total)invalid()
  return output
}
