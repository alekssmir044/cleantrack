import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {SR,WINDOW,HOP,OVERLAP} from '../src/engine/runtime.ts'
import {inputBlock,windowCount,joinWindow,windowTail} from '../src/audio/windows.ts'
import {layers,envelope,editedFrames,planEdits,render,toFrame,FADE} from '../src/audio/render.ts'
import {pcm24,wavHeader,wavSize} from '../src/audio/wav.ts'
import {Player} from '../src/audio/player.ts'
import {packVocal,unpackVocal} from '../src/storage/files.ts'
import {makePeaks,validateInput} from '../src/audio/decode.ts'

const timeline=JSON.parse(readFileSync('qa/timeline-cases.json'))
const N=timeline.duration*SR
const sine=(n,hz,level=.15)=>Float32Array.from({length:n},(_,i)=>level*Math.sin(i*2*Math.PI*hz/SR))
const marker=(start,end)=>({start,end})

test('Exact format, hop and empty input',()=>{
  assert.deepEqual([SR,WINDOW,HOP,OVERLAP],[44100,343980,257985,85995])
  assert.equal(windowCount(0),0)
  assert.throws(()=>joinWindow(new Float32Array(WINDOW),undefined,0,100))
  assert.throws(()=>joinWindow(new Float32Array(WINDOW*2),undefined,1,WINDOW*2))
  assert.throws(()=>joinWindow(new Float32Array(WINDOW*2),undefined,0,0))
})

for (const length of [1,2,88200,HOP,WINDOW-1,WINDOW,WINDOW+1,2*HOP,WINDOW+HOP+1,SR*12,SR*240]) {
  test('Production overlap-add, identity, exact boundaries and restart, frames '+length,()=>{
    const l=new Float32Array(length),r=new Float32Array(length)
    for (let i=0;i<length;i++) {
      l[i]=Math.sin(i*.039)+.4*Math.cos(i*.003)
      r[i]=(i%3109-1561)/1732
    }
    const mono=length===88200
    const input=mono?[l]:[l,r]
    const count=windowCount(length)
    assert.equal(count,1+Math.ceil(Math.max(0,length-343980)/257985))
    let previous,seen=0,error=0
    for (let idx=0;idx<count;idx++) {
      const current=inputBlock(input,idx)
      const valid=Math.min(WINDOW,length-idx*HOP)
      assert.equal(current.length,2*WINDOW)
      if (valid<WINDOW) {
        assert.ok(current.subarray(valid,WINDOW).every(x=>x===0))
        assert.ok(current.subarray(valid+WINDOW).every(x=>x===0))
      }
      const {block,tail}=joinWindow(current,previous,idx,length)
      if (idx===count-1 && idx>0) {
        const restart=windowTail(inputBlock(input,idx-1))
        assert.deepEqual(joinWindow(current,restart,idx,length).block,block)
      }
      const n=block.length/2
      assert.equal(seen,idx*HOP)
      for (let i=0;i<n;i++) {
        error=Math.max(error,Math.abs(block[i]-l[i+seen]),Math.abs(block[n+i]-(mono?l:r)[i+seen]))
      }
      seen+=n
      previous=tail
    }
    assert.equal(seen,length)
    assert.equal(previous,undefined)
    assert.ok(error<1e-6,'No loss at edges or drift, max error '+error)
  })
}
test('Two differing estimates crossfade once, complementary weights, no step',()=>{
  const left=new Float32Array(OVERLAP*2).fill(-1)
  const {block}=joinWindow(new Float32Array(WINDOW*2).fill(1),left,1,HOP+WINDOW)
  assert.ok(block[0]<-.99999)
  assert.ok(block[OVERLAP-1]>.99999)
  assert.ok(Math.abs(block[Math.floor(OVERLAP/2)])<1e-6)
  for (let i=1;i<=OVERLAP;i++) assert.ok(block[i]>=block[i-1] && block[i]-block[i-1]<.00005)
})

for (const item of timeline.cases.filter(c=>!c.status)) test('Manual timeline · '+item.test,()=>{
  const list=item.inputs.map(([a,b])=>marker(toFrame(a),b==null?null:toFrame(b)))
  const edits=planEdits(list,N)
  assert.equal(editedFrames(edits),item.expectedEditedFrames)
  if (item.test.includes('touching')) assert.equal(edits.length,1)
})

test('Unordered manual selections merge once and clamp to whole sample positions',()=>{
  const ranges=[marker(80,125),marker(900,2000),marker(-20,80),marker(120,250),marker(120,250),
    marker(500,500),marker(NaN,100),marker(40.9,500),marker(-10,-2),marker(1001,1003)]
  const before=structuredClone(ranges)
  assert.deepEqual(planEdits(ranges,1000),[marker(0,250),marker(900,1000)])
  assert.deepEqual(ranges,before)
  assert.deepEqual(planEdits(ranges,0),[])
})

for (const layer of layers) test('Stereo layer stays aligned in player and export blocks · '+layer,()=>{
  const n=toFrame(2.77),from=toFrame(.315),to=toFrame(2.395)
  const vocal=[sine(n,701,.3),sine(n,502,.2)]
  const bg=[sine(n,253),sine(n,461)]
  const original=bg.map((ch,c)=>ch.map((x,i)=>x+vocal[c][i]))
  const sound={original,vocal}
  const snapshot=structuredClone(sound)
  const edits=planEdits([marker(from,to),marker(from+70,to)],n)
  const {channels,limited}=render(sound,edits,0,n,layer)
  assert.equal(limited,0)
  for (let ch=0;ch<2;ch++) {
    assert.notEqual(channels[ch].buffer,original[ch].buffer)
    assert.notEqual(channels[ch].buffer,vocal[ch].buffer)
    if (layer==='result') {
      assert.deepEqual(channels[ch].subarray(0,from+1),original[ch].subarray(0,from+1))
      assert.deepEqual(channels[ch].subarray(to-1),original[ch].subarray(to-1))
    } else {
      assert.deepEqual(render(sound,[],0,n,layer).channels[ch],channels[ch])
    }
    const expected=layer==='original'?original:layer==='vocals'?vocal:bg
    const a=layer==='result'?from+FADE:0
    const b=layer==='result'?to-FADE:n
    let max=0
    for (let i=a;i<b;i++) max=Math.max(max,Math.abs(channels[ch][i]-expected[ch][i]))
    assert.ok(max<1e-6,'Max absolute difference with known target '+max)
    assert.ok(channels[ch].every(Number.isFinite))
  }
  for (const step of [22050,32768,1723]) {
    for (let i=0;i<n;i+=step) {
      const end=Math.min(n,i+step)
      const sub=render(sound,edits,i,end,layer)
      for (let ch=0;ch<2;ch++) assert.deepEqual(sub.channels[ch],channels[ch].subarray(i,end))
    }
  }
  assert.deepEqual(sound,snapshot)
})

test('Mono result with no edits is exact original, full selection is exact accompaniment',()=>{
  const n=SR*3+1
  const sound={original:[sine(n,199)],vocal:[sine(n,331)]}
  const result=render(sound,[],0,n,'result')
  assert.deepEqual(result.channels,sound.original)
  const full=render(sound,[marker(0,n)],0,n,'result')
  assert.deepEqual(full,render(sound,[],0,n,'instrumental'))
  const range=render(sound,[marker(0,1200),marker(n-800,n)],0,n)
  assert.deepEqual(range.channels[0].subarray(0,700),full.channels[0].subarray(0,700))
  assert.deepEqual(range.channels[0].subarray(n-400),full.channels[0].subarray(n-400))
  assert.deepEqual(range.channels[0].subarray(1200,n-800),sound.original[0].subarray(1200,n-800))
  assert.throws(()=>render(sound,[],-1,n))
  assert.throws(()=>render(sound,[],10,n+1))
  assert.throws(()=>render({...sound,vocal:[new Float32Array()]},[],0,n,'vocals'))
})

test('Envelope endpoints, clipping only inside the cut, reject invalid samples',()=>{
  const mark=marker(100,3100)
  assert.equal(FADE,353)
  for (const i of [99,100,3099,3100]) assert.equal(envelope(i,mark),0)
  for (let i=100;i<100+FADE;i++) assert.ok(envelope(i+1,mark)>=envelope(i,mark))
  assert.equal(envelope(453,mark),1)
  const original=[new Float32Array(5000).fill(1.05)], vocal=[new Float32Array(5000).fill(-.1)]
  const result=render({original,vocal},[mark],0,5000)
  assert.equal(result.channels[0][0],original[0][0])
  assert.equal(result.channels[0][500],1)
  assert.equal(result.limited,2998)
  vocal[0][500]=NaN
  assert.throws(()=>render({original,vocal},[mark],0,5000))
})
test('Stereo OPFS checkpoint is lossless and damaged bytes are rejected',async()=>{
  const values=sine(2*HOP+4,533).subarray(2,2*HOP+2)
  values[16]=-0
  const blob=await packVocal(values)
  assert.deepEqual(await unpackVocal(blob,HOP),values)
  await assert.rejects(unpackVocal(blob,HOP-1))
  await assert.rejects(unpackVocal(blob.slice(0,1300),HOP))
  values[7]=NaN
  await assert.rejects(unpackVocal(await packVocal(values),HOP))
})
test('Compact waveform uses extrema of both channels and preserves the last partial bucket',()=>{
  const left=new Float32Array(1025),right=left.slice()
  left[512]=.5
  right[18]=-1
  right[1024]=1
  assert.deepEqual([...makePeaks([left,right])],[-32767,0,0,16384,0,32767])
  left[2]=NaN
  assert.throws(()=>makePeaks([left]))
})
test('Reject empty audio, wrong type, damaged stream and unsupported containers',()=>{
  for (const [data,name] of [[[],'x.mp3'],[[1,2,3],'x.mp3'],[[0,0,1],'a.flac'],[[1],'x.wav'],[[73,68,51],'a.mp3']])
    assert.throws(()=>validateInput(new Uint8Array(data),name))
})
test('QA headers, non-zero offsets, partial MP3 frame and mismatched extension',{skip:!existsSync('qa/stereo-44100.flac')},()=>{
  for (const name of ['stereo-44100.flac','stereo-48000.mp3','mono-short.mp3']) {
    const bytes=readFileSync('qa/'+name)
    const v=validateInput(bytes,name)
    if (name.endsWith('.flac')) assert.equal(v,N)
    else {
      assert.throws(()=>validateInput(bytes.subarray(0,-75),name))
      assert.throws(()=>validateInput(bytes,'other.flac'))
    }
  }
})
test('Info catches an MP3 truncated on an exact frame boundary',{skip:!existsSync('qa/stereo-48000.mp3')},()=>{
  const mp3=readFileSync('qa/stereo-48000.mp3')
  assert.throws(()=>validateInput(mp3.subarray(0,mp3.length-576*25),'cut.mp3'),/меньше кадров/)
})
test('Owned previews and decoded export buffers can be released without touching other tracks',async()=>{
  const {releaseSound}=await import('../src/audio/release.ts')
  const shared=new Float32Array(400)
  const sound={original:[shared.subarray(0,200),shared.subarray(200)],vocal:[new Float32Array(500)]}
  const unrelated=shared.slice()
  releaseSound(sound)
  releaseSound(sound)
  assert.equal(unrelated.length,400)
  if (ArrayBuffer.prototype.transfer) {
    assert.equal(sound.original[0].length,0)
    assert.equal(sound.vocal[0].length,0)
  }
})

for (const channels of [1,2]) test('WAV has exact lengths and packed signed PCM, channels '+channels,()=>{
  const n=65537
  const sound=[sine(n,253,.98),sine(n,461,.4)].slice(0,channels)
  const header=Buffer.from(wavHeader(n,channels))
  const bytes=3*channels*n
  assert.equal(header.length,44)
  assert.equal(header.toString('ascii',0,4),'RIFF')
  assert.equal(header.readUInt32LE(4),36+bytes+bytes%2)
  assert.equal(header.toString('ascii',8,16),'WAVEfmt ')
  assert.equal(header.readUInt32LE(16),16)
  assert.equal(header.readUInt16LE(20),1)
  assert.equal(header.readUInt16LE(22),channels)
  assert.equal(header.readUInt32LE(24),SR)
  assert.equal(header.readUInt32LE(28),SR*3*channels)
  assert.equal(header.readUInt16LE(32),3*channels)
  assert.equal(header.readUInt16LE(34),24)
  assert.equal(header.toString('ascii',36,40),'data')
  assert.equal(header.readUInt32LE(40),bytes)
  assert.equal(wavSize(n,channels),44+bytes+bytes%2)
  const blocks=[]
  for (let a=0;a<n;a+=32768) blocks.push(pcm24(sound.map(ch=>ch.subarray(a,a+32768))))
  const packed=Buffer.concat(blocks)
  assert.deepEqual(packed,Buffer.from(pcm24(sound)))
  assert.equal(packed.length,bytes)
  let max=0
  for (let i=0;i<n;i++) for (let c=0;c<channels;c++) {
    const value=packed.readIntLE(3*(i*channels+c),3)/8388608
    max=Math.max(max,Math.abs(value-sound[c][i]))
  }
  assert.ok(max<=.5/8388608)
})

test('WAV limits signed endpoints and rejects invalid RIFF sizes and samples',()=>{
  const values=Float32Array.of(-2,-1,-1/8388608,0,1/8388608,1,2)
  const packed=Buffer.from(pcm24([values]))
  assert.deepEqual(Array.from(values,(_,i)=>packed.readIntLE(i*3,3)),
    [-8388608,-8388608,-1,0,1,8388607,8388607])
  assert.throws(()=>pcm24([Float32Array.of(NaN)]))
  assert.throws(()=>wavHeader(0,1))
  assert.throws(()=>wavHeader(2**30,2))
  assert.throws(()=>wavHeader(1,3))
})

test('Switching layers keeps the shared playback clock and scheduled samples',async()=>{
  const previousWindow=globalThis.window,previousAudio=globalThis.AudioContext
  const starts=[],nodes=[],stops=[]
  let clock
  globalThis.window=globalThis
  globalThis.AudioContext=class {
    currentTime=0
    constructor(){clock=this}
    createGain() {
      const gain={value:0,cancelScheduledValues(){},setValueAtTime(v){this.value=v},
        linearRampToValueAtTime(v){this.value=v}}
      nodes.push(gain)
      return {gain,connect(){}}
    }
    createBuffer(channels,length,hz) {
      assert.equal(hz,SR)
      const data=Array.from({length:channels},()=>new Float32Array(length))
      return {getChannelData:c=>data[c]}
    }
    createBufferSource() {
      return {connect(){},disconnect(){},stop(t){stops.push(t)},start(t){starts.push({t,buffer:this.buffer})}}
    }
    resume(){}
    close(){}
  }
  const n=2*SR
  const sound={original:[sine(n,417)],vocal:[sine(n,215)]}
  const edits=[marker(200,8500)]
  const player=new Player(sound)
  try {
    assert.equal(player.layer,'original')
    player.setEdits(edits)
    await player.play(173,SR)
    const start=Math.ceil(.025*SR)
    assert.equal(starts.length,8)
    for (const [i,layer] of layers.entries()) {
      const {t,buffer}=starts[i]
      assert.equal(t,start/SR)
      assert.deepEqual(buffer.getChannelData(0),render(sound,edits,173,173+22050,layer).channels[0])
      clock.currentTime=(start+1530*(i+1))/SR
      const frame=player.frame
      assert.equal(frame,173+1530*(i+1))
      player.listen(layer)
      assert.equal(player.layer,layer)
      assert.equal(player.frame,frame)
      assert.deepEqual(nodes.map(node=>node.value),layers.map(l=>Number(l===layer)))
      assert.equal(starts.length,8)
      assert.equal(player.playing,true)
    }
    const before=player.frame
    player.setEdits([])
    assert.equal(player.frame,before)
    assert.equal(player.playing,true)
    assert.equal(starts.length,10,'only two remaining result blocks were replaced')
    assert.deepEqual(stops,[starts[8].t,starts[8].t])
    const replacement=starts[8].buffer.getChannelData(0)
    const at=Math.round(starts[8].t*SR)-start+173
    assert.equal(replacement[0],render(sound,edits,at,at+1).channels[0][0])
    assert.deepEqual(replacement.subarray(600),sound.original[0].subarray(at+600,at+replacement.length))
    player.setEdits(edits)
    assert.equal(stops.length,4,'rapid changes do not stop earlier sources twice')
    assert.equal(player.frame,before)
    assert.equal(player.playing,true)
    player.pause()
    const frame=player.frame
    player.listen('vocals')
    assert.equal(player.frame,frame)
    assert.equal(player.playing,false)
  } finally {
    player.destroy()
    if (previousWindow===undefined) delete globalThis.window
    else globalThis.window=previousWindow
    if (previousAudio===undefined) delete globalThis.AudioContext
    else globalThis.AudioContext=previousAudio
  }
})
