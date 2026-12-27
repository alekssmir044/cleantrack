import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultRules} from '../src/domain.ts'
import {SR,ASR_RATE} from '../src/engine/runtime.ts'
import {toFrame} from '../src/audio/render.ts'
import {normalize} from '../src/words/lexicon.ts'
import {filter} from '../src/words/filter.ts'
import {normalizePart,voiceActivity,speechWindows,stitchWords,alignToVoice,analysisResult,flagTiming,missedVoice,timingIssue,STEP} from '../src/words/transcript.ts'

const N=12*SR
const word=(text,a,b)=>({text,start:a==null?null:toFrame(a),end:b==null?null:toFrame(b)})
test('Global offsets converted once, silent gaps preserved, authentic repeats kept, seam duplicates removed',()=>{
  const first=normalizePart({start:0,end:30*SR},{text:'раз фонарь фонарь',chunks:[
    {text:'раз',timestamp:[0,.24]},{text:'Фонарь',timestamp:[24.78,25.12]},{text:'фонарь',timestamp:[25.2,25.54]}]})
  const last=normalizePart({start:20*SR,end:40*SR},{text:'фонарь фонарь два',chunks:[
    {text:'фонарь,',timestamp:[4.8,5.13]},{text:'фонарь',timestamp:[5.23,5.56]},{text:'два',timestamp:[19.42,20]}]})
  const words=stitchWords([first,last])
  assert.deepEqual(words.map(w=>normalize(w.text)),['раз','фонарь','фонарь','два'])
  assert.equal(words[0].start,0)
  assert.equal(words[1].start,toFrame(24.78))
  assert.equal(words[2].start,toFrame(25.23))
  assert.equal(words[3].end,40*SR)
  assert.equal(first.words[2].start,toFrame(25.2))
})
test('Ambiguous overlap, untimed text stays in place, no zero-length decoder padding at a seam',()=>{
  const first={start:0,end:toFrame(29.6),words:[word('слово',0,.2),word('без',null,null),word('времени',1,1.3),word('идиот',23,23.5),word('лишнее',29.98,29.98)]}
  const second={start:20*SR,end:33*SR,words:[word('идет',23.02,23.43),word('конец',32.2,32.8)]}
  const words=stitchWords([first,second])
  assert.deepEqual(words.map(w=>w.text),['слово','без','времени','идиот','идет','конец'])
  assert.ok(words[3].issue && words[4].issue)
  assert.equal(filter(words,[],33*SR,defaultRules())[0].decision,'pending')
  assert.equal(first.words.length,5)
  assert.equal(first.words[3].issue,undefined)
})
test('VAD handles silence, short breaths, long pauses, dense activity and missing text',()=>{
  const silence=voiceActivity(new Float32Array(2*ASR_RATE))
  assert.equal(silence.peak,0)
  assert.deepEqual(speechWindows(silence.active,2*SR),[])
  const none=analysisResult([],silence.active,2*SR)
  assert.ok(none.issues.length && !none.words.length && !none.gaps.length)
  const active=new Uint8Array(12*50)
  active.fill(1,1,3)
  active.fill(1,50,68)
  active.fill(1,76,94)
  active.fill(1,280,320)
  const windows=speechWindows(active,N)
  assert.equal(windows.length,2)
  assert.deepEqual(missedVoice(active,[word('слово',5.6,6.4)],N),[{start:46*STEP,end:98*STEP}])
  const empty=analysisResult([{start:0,end:N,words:[],text:''}],active,N)
  assert.ok(empty.issues.length && empty.gaps.length===2)
  assert.ok(filter([],empty.gaps,N,defaultRules()).every(m=>m.decision==='pending'))
  assert.throws(()=>voiceActivity(Float32Array.of(0,NaN)))
  const dense=speechWindows(new Uint8Array(50*92).fill(1),92*SR)
  assert.deepEqual(dense.map(r=>[r.start/SR,r.end/SR]),[[0,30],[20,50],[40,70],[60,90],[80,92]])
  assert.equal(dense.at(-1).end,92*SR)
})
test('Acoustic anchors adjust small local lag only, invalid times stay unreliable',()=>{
  const active=new Uint8Array(600)
  active.fill(1,100,120)
  const words=[word('фонарь',2.2,2.6),word('звук',3,3.4),word('нет',null,null)]
  alignToVoice(words,active,N)
  assert.deepEqual([words[0].start,words[0].end],[toFrame(2),toFrame(2.4)])
  flagTiming(words,active,N)
  assert.ok(!words[0].issue && words[1].issue && words[2].issue)
  assert.ok(timingIssue(word('абв',1,1),N))
  const overlap=[word('да',2,2.3),word('нет',2.1,2.4)]
  flagTiming(overlap,active,N)
  assert.ok(overlap.every(w=>w.issue))
})
test('Thirty seconds plus a pause is covered without any hidden secondary stride',()=>{
  const active=new Uint8Array(50*65).fill(1)
  active.fill(0,1420,1480)
  const ranges=speechWindows(active,65*SR)
  assert.ok(ranges[0].end<30*SR && ranges[0].end>=28*SR)
  for (let k=0;k<active.length;k++) {
    if (active[k]) assert.ok(ranges.some(r=>k*STEP>=r.start && k*STEP<r.end))
  }
  assert.ok(ranges.every(r=>r.end-r.start<=30*SR))
})
test('A partial result cannot contain zero-width words in the padded tail of a window',()=>{
  const clipped={start:0,end:toFrame(29.6),words:[word('слово',0,.2),...Array.from({length:42},()=>word('повтор',29.98,29.98))]}
  const partial=stitchWords([clipped])
  assert.equal(partial.length,1)
  assert.equal(clipped.words.length,43)
  assert.equal(partial[0].text,'слово')
})
test('Keep the last audible word when its end spills over, discard only decoder padding',()=>{
  const range={start:toFrame(160),end:toFrame(180)}
  const sample=normalizePart(range,{text:'Последнее слово. Повтор фразы',chunks:[
    {text:'Последнее',timestamp:[19.3,19.65]},
    {text:'слово.',timestamp:[19.78,20.26]},
    {text:'Повтор',timestamp:[22.3,22.7]},
    {text:'фразы',timestamp:[29.98,0]}]})
  const result=analysisResult([sample],new Uint8Array(9000).fill(1),range.end)
  assert.equal(result.transcript,'Последнее слово.')
  assert.equal(sample.words.length,4)
  assert.ok(result.issues.length)
  assert.equal(filter(result.words,[],range.end,{...defaultRules(),custom:['слово']})[0].decision,'pending')
})
test('A previous word touching the next onset across a long pause cannot hide a consonant',()=>{
  const active=new Uint8Array(50*6)
  active.fill(1,78,122)
  active.fill(1,178,199)
  active.fill(1,262,283)
  const words=[word('шум',1.9,2.28),word('воды.',2.28,3.6),word('Фонарь.',3.7,4.82)]
  alignToVoice(words,active,6*SR)
  flagTiming(words,active,6*SR)
  assert.ok(words[1].end<=toFrame(2.46))
  assert.equal(words[2].start,toFrame(3.56))
  const m=filter(words,[],6*SR,{...defaultRules(),custom:['фонарь']})[0]
  assert.equal(m.decision,'cut')
  assert.ok(m.start<toFrame(3.51) && m.end>toFrame(4.01))
  assert.ok(m.start>words[1].end)
})
test('Continuous sound without the measured pause does not move adjacent timestamps',()=>{
  const active=new Uint8Array(50*6).fill(1)
  const words=[word('первое',2.28,3.6),word('второе',3.7,4.82)]
  const before=structuredClone(words)
  alignToVoice(words,active,6*SR)
  assert.deepEqual(words,before)
})
test('Resume after a slight change in the measured pause preserves saved text and covers the suffix',async()=>{
  const {resumeWindows}=await import('../src/words/transcript.ts')
  const active=new Uint8Array(50*92).fill(1)
  const kept=[{start:0,end:toFrame(29.72),text:'Сохранено',words:[]}]
  const original=structuredClone(kept)
  const ranges=resumeWindows(active,92*SR,kept)
  assert.deepEqual(ranges.map(r=>[r.start/SR,r.end/SR]),[[0,29.72],[20,50],[40,70],[60,90],[80,92]])
  assert.deepEqual(kept,original)
  for(let i=0;i<active.length;i++) assert.ok(ranges.some(r=>r.start<=i*STEP && i*STEP<r.end))
  assert.throws(()=>resumeWindows(active,92*SR,[{start:-5,end:0}]))
  assert.throws(()=>resumeWindows(active,92*SR,[{start:0,end:93*SR}]))
  const same=resumeWindows(active,92*SR,ranges.slice(0,2))
  assert.deepEqual(same,ranges)
})
test('Quiet final closure and release need acoustic evidence on both sides',()=>{
  const length=3*SR
  const get=(text,nextAt,burst,after=0)=>{
    const active=new Uint8Array(150)
    active.fill(1,8,28)
    const levels=new Float32Array(active.length)
    levels.fill(.1,8,28)
    levels.set(burst,30)
    levels[36]=after
    const parts=[{start:0,end:length,text:'',words:[word(text,.16,.56),word('следом',nextAt,nextAt+.3)]}]
    const result=analysisResult(parts,active,length,{levels,threshold:.012})
    assert.equal(parts[0].words[0].end,toFrame(.56))
    return result.words[0].end
  }
  const release=[.003,.005,.003]
  for(const name of ['мост.','Снег','помочь','голод']) assert.equal(get(name,1,release),toFrame(.66))
  assert.equal(get('шаг',1,[]),toFrame(.56))
  assert.equal(get('шаг',1,[.005]),toFrame(.56))
  assert.equal(get('мир',1,release),toFrame(.56))
  assert.equal(get('шаг',.7,release),toFrame(.56))
  assert.equal(get('шаг',1,release,.012),toFrame(.56))
  assert.equal(get('шаг',1,[.004,.0125,.004]),toFrame(.56))
})
