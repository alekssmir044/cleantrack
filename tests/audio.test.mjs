import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {SR,ASR_RATE,WINDOW,HOP,OVERLAP} from '../src/engine/runtime.ts'
import {inputBlock,windowCount,joinWindow,windowTail,downsample} from '../src/audio/windows.ts'
import {envelope,editedFrames,planEdits,render,toFrame,FADE} from '../src/audio/render.ts'
import {packVocal,unpackVocal} from '../src/storage/files.ts'
import {makePeaks,validateInput} from '../src/audio/decode.ts'

const timeline=JSON.parse(readFileSync('qa/timeline-cases.json'))
const N=timeline.duration*SR
const sine=(n,hz,level=.15)=>Float32Array.from({length:n},(_,i)=>level*Math.sin(i*2*Math.PI*hz/SR))
function marker(start,end,method='remove',priority=0,decision='cut') {
  return {start,end,method,decision,priority}
}

test('Exact format, hop and empty input',()=>{
  assert.deepEqual([SR,ASR_RATE,WINDOW,HOP,OVERLAP],[44100,16000,343980,257985,85995])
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

test('16 kHz conversion preserves time, DC and passband with alias rejection',()=>{
  for (const n of [1,44100,44101,343980,SR*35+17]) {
    const y=downsample(new Float32Array(n).fill(.25))
    assert.equal(y.length,Math.max(1,Math.round(n*160/441)))
    assert.ok(y.every(Number.isFinite))
    if (y.length>60) assert.ok(y.subarray(30,-30).every(v=>Math.abs(v-.25)<1e-6))
  }
  for (const hz of [253,461,1000,3750,11900]) {
    const y=downsample(sine(SR*2,hz,.5))
    let maxError=0
    for (let i=50;i<y.length-50;i++) {
      const ref=hz>8000?0:Math.sin(2*Math.PI*i*hz/16000)*.5
      maxError=Math.max(maxError,Math.abs(y[i]-ref))
    }
    assert.ok(maxError<.0005,`Frequency ${hz}, maximum error ${maxError}`)
  }
  const impulse=new Float32Array(44100*35)
  for (const i of [1,25,34]) impulse[SR*i]=1
  const result=downsample(impulse)
  for (const i of [1,25,34]) assert.ok(result[ASR_RATE*i]>.3)
})

for (const item of timeline.cases) test('QA timeline · '+item.test,()=>{
  const list=item.inputs.map(([a,b])=>marker(toFrame(a),b==null?null:toFrame(b),'remove',
    ['accepted','rejected'].includes(item.status)?1:0,item.status==='yellow'?'pending':item.status==='rejected'?'keep':'cut'))
  const edits=planEdits(list,N)
  assert.equal(editedFrames(edits),item.expectedEditedFrames)
  if (item.test.includes('touching')) assert.equal(edits.length,1)
})

test('Manual ranges win, later decisions override, kept ranges protect audio',()=>{
  assert.deepEqual(planEdits([
    marker(-20,4100),marker(200,1200,'beep',2),marker(250,300,'reverse',3),marker(900,1020,'beep',4,'keep'),
    marker(100,300,'beep',15,'pending'),marker(0,200),marker(N+20,N+30),marker(NaN,100)
  ],2000),[
    {start:0,end:100,method:'remove'},{start:200,end:250,method:'beep'},
    {start:250,end:300,method:'reverse'},{start:300,end:900,method:'beep'},
    {start:1020,end:1200,method:'beep'},{start:1200,end:2000,method:'remove'}
  ])
})

for (const method of ['remove','beep','reverse']) test('Known foreground + stereo background · '+method,()=>{
  const n=toFrame(2.77),from=toFrame(.315),to=toFrame(2.395)
  const vocal=[sine(n,701,.3),sine(n,502,.2)]
  const bg=[sine(n,253),sine(n,461)]
  const original=bg.map((ch,c)=>ch.map((x,i)=>x+vocal[c][i]))
  const snapshot=original.map(x=>x.slice())
  const edits=planEdits([marker(from,to,method),marker(from+70,to,method)],n)
  const sound={original,vocal}
  const {channels,limited}=render(sound,edits,0,n)
  assert.equal(limited,0)
  for (let ch=0;ch<2;ch++) {
    assert.deepEqual(channels[ch].subarray(0,from+1),snapshot[ch].subarray(0,from+1))
    assert.deepEqual(channels[ch].subarray(to-1),snapshot[ch].subarray(to-1))
    let max=0
    for (let i=from+FADE;i<to-FADE;i++) {
      const expected=bg[ch][i]+(method==='beep'?.105*Math.sin(2*Math.PI*920*(i-from)/SR):
        method==='reverse'?vocal[ch][from+to-1-i]:0)
      max=Math.max(max,Math.abs(channels[ch][i]-expected))
    }
    assert.ok(max<1e-6,'Max absolute difference with known target '+max)
    assert.ok(channels[ch].every(Number.isFinite))
  }
  for (const step of [22050,32768,1723]) {
    for (let i=0;i<n;i+=step) {
      const end=Math.min(n,i+step)
      const sub=render(sound,edits,i,end)
      for (let ch=0;ch<2;ch++) assert.deepEqual(sub.channels[ch],channels[ch].subarray(i,end))
    }
  }
  assert.deepEqual(original,snapshot)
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
test('Yellow regions remain original against automatic overlap. Explicit decisions take priority',()=>{
  const red=marker(100,3000)
  const yellow=marker(700,1400,'beep',0,'pending')
  for (const pairs of [[red,yellow],[yellow,red]]) {
    assert.deepEqual(planEdits(pairs,4000),[
      {start:100,end:700,method:'remove'},{start:1400,end:3000,method:'remove'}
    ])
    const edits=planEdits([...pairs,marker(810,1310,'beep',2)],4000)
    assert.equal(edits.length,3)
    assert.deepEqual(edits[1],{start:810,end:1310,method:'beep'})
  }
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
