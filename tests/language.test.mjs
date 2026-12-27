import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {defaultRules,newTrack,canExport,pending,cached,needsReview,analyzedState} from '../src/domain.ts'
import {SR} from '../src/engine/runtime.ts'
import {toFrame,editedFrames,planEdits} from '../src/audio/render.ts'
import {normalize,isCustomWord,classify} from '../src/words/lexicon.ts'
import {filter,wordBounds} from '../src/words/filter.ts'
import {EditSession,bounds} from '../src/words/edits.ts'
import {counts,report} from '../src/report.ts'
import {normalizePart,analysisResult} from '../src/words/transcript.ts'

const inputs=JSON.parse(readFileSync('qa/lexicon-cases.json'))
const N=12*SR
const word=(text,a=2,b=2.4)=>({text,start:a==null?null:toFrame(a),end:b==null?null:toFrame(b)})
function makeReady(words=[],rules=defaultRules()) {
  const t=newTrack({name:'input.flac',size:128})
  Object.assign(t,{frames:N,analyzed:true,sourceReady:true,words,rules,marks:filter(words,[],N,rules)})
  t.phase=analyzedState(t)
  return t
}
test('Five categories are enabled by default',()=>{
  const r=defaultRules()
  assert.deepEqual(r.enabled,inputs.defaults)
  assert.ok(r.sensitive && r.mode==='auto' && !r.custom.length)
})
for (const [i,c] of inputs.cases.entries()) test('QA lexical decision '+(i+1)+' · '+c.want,()=>{
  const rules=defaultRules()
  if (c.disable) rules.enabled=rules.enabled.filter(cat=>!c.disable.includes(cat))
  if (c.custom) rules.custom=c.custom.map(normalize)
  const w=word(c.word,...(c.timestamp??[]))
  const marks=filter([w],[],N,rules)
  assert.equal(marks.length,c.want==='none'?0:1)
  if (marks.length) {
    const m=marks[0]
    assert.equal(m.decision,c.want==='red'?'cut':'pending')
    if (c.category) assert.equal(m.category,c.category)
    assert.ok(m.reason && !m.reason.includes('%'))
    assert.ok(m.start>=0 && m.end<=N && m.start<m.end)
  }
  assert.equal(!!planEdits(marks,N).length,c.want==='red')
  assert.equal(w.text,c.word)
})
test('Unicode, letter case, confusables, accents and punctuation',()=>{
  for (const raw of ['«ФОНАРЬ!»','Фона́рь','\u200Bфонарь…','Фо\u00ADнарь!']) assert.equal(normalize(raw),'фонарь')
  assert.equal(normalize('Е\u0308лка'),'елка')
  assert.ok(isCustomWord('где-то'))
  for (const raw of ['','а б','word','123','?','-да','я'.repeat(65)]) assert.equal(isCustomWord(raw),false)
  const rules=defaultRules()
  for (const raw of ['ОХУ‑Е‑ЛИ','БЛ*ДЬ','пиздeц','идиот,подожди','Бля-я-я']) {
    assert.equal(classify(raw,rules)?.uncertain,true,raw)
    assert.equal(classify(raw,{...rules,sensitive:false}),undefined)
  }
  for (const raw of ['тимьян','сукно','рубля','подстрахуй','команда','учебник','школа','малина','колебание','кораблях','алкоголь','вейпы','дым','табак','виски','сигареты','наркотик','вино','beer','wine']) {
    assert.equal(classify(raw,rules),undefined,raw)
  }
})
test('A possible final vowel substitution is audible, conservative and category-specific',()=>{
  const rules=defaultRules()
  for (const [raw,category] of [['Порна.','sexual'],['дебило','insult'],['убийство','violence']]) {
    const m=filter([word(raw)],[],N,rules)
    assert.equal(m.length,1,raw)
    assert.equal(m[0].category,category)
    if (raw==='убийство') {
      assert.equal(m[0].decision,'cut')
      continue
    }
    assert.equal(m[0].decision,'pending')
    assert.match(m[0].reason,/созвучие/)
    assert.deepEqual(planEdits(m,N),[])
    assert.equal(classify(raw,{...rules,sensitive:false}),undefined)
    assert.equal(classify(raw,{...rules,enabled:rules.enabled.filter(c=>c!==category)}),undefined)
  }
  for (const raw of ['сукно','место','команда','игра','полено','облако','собако','слово','спорна']) {
    assert.equal(classify(raw,{...rules,custom:['слова']}),undefined,raw)
  }
})
test('Invalid, unknown or shared timestamps never authorize automatic cuts',()=>{
  for (const item of [word('идиот',null,null),word('идиот',1,null),word('идиот',NaN,4),word('идиот',5,4),
      word('идиот',-.25,.25),word('идиот',1,20),word('идиот',.2,.22),word('идиот',3,6),word('вот идиот')]) {
    const marks=filter([item],[],N,defaultRules())
    assert.equal(marks[0].decision,'pending')
    assert.ok(Number.isInteger(marks[0].start) && marks[0].start>=0 && marks[0].end<=N && marks[0].end>marks[0].start)
    assert.equal(editedFrames(planEdits(marks,N)),0)
  }
})
test('No invented timestamp for a whole untimed transcript',()=>{
  const p=normalizePart({start:0,end:N},{text:'слово идиот слово',chunks:[]})
  const result=analysisResult([p],new Uint8Array(600),N)
  assert.ok(result.issues.length)
  assert.ok(result.words.every(w=>w.start===null && w.end===null))
  const t=makeReady(result.words)
  const session=new EditSession(t)
  assert.equal(report(t)['Отметки'][0]['Начало'],null)
  assert.throws(()=>session.update({decision:'cut'}))
  assert.equal(pending(t),1)
  session.update({start:toFrame(1),end:toFrame(1.5)})
  session.update({decision:'cut'})
  assert.equal(counts(t).frames,SR/2)
  assert.equal(report(t)['Отметки'][0]['Начало'],'00:01,000')
})
test('Padding constrained by adjacent words and track edges',()=>{
  const words=[word('раз',0,.3),word('два',.4,.7),word('три',.74,.96)]
  assert.deepEqual(wordBounds(words,1,SR),{start:toFrame(.35),end:toFrame(.72)})
  assert.equal(wordBounds(words,0,SR).start,0)
  assert.equal(wordBounds(words,2,SR).end,SR)
  const alone=wordBounds([word('раз')],0,N)
  assert.equal(alone.start,2*SR-toFrame(.085))
  assert.equal(alone.end,toFrame(2.4)+toFrame(.085))
  assert.throws(()=>bounds({start:NaN,end:100},N))
})
test('Manual mode, pending review and revision invalidate previous MP3',()=>{
  const t=makeReady([word('идиот'),word('сучка',3,3.35)],{...defaultRules(),mode:'manual'})
  assert.equal(t.phase,'review')
  assert.equal(pending(t),2)
  assert.ok(canExport(t) && needsReview(t))
  assert.equal(counts(t).frames,0)
  const s=new EditSession(t)
  t.exported={revision:t.revision,bytes:1,limited:0}
  assert.equal(cached(t),true)
  s.update({method:'beep'})
  assert.equal(counts(t).frames,0)
  assert.equal(cached(t),false)
  s.update({decision:'cut'})
  assert.equal(planEdits(t.marks,N)[0].method,'beep')
  assert.throws(()=>s.finishReview())
  s.next(true)
  s.update({decision:'keep'})
  assert.equal(t.phase,'done')
  assert.deepEqual([counts(t).applied,counts(t).kept,pending(t)],[1,1,0])
  s.finishReview()
  assert.ok(t.checked)
  s.undo()
  assert.equal(t.checked,false)
  s.undo()
  assert.equal(pending(t),1)
  s.redo()
  s.redo()
  assert.ok(t.checked)
  assert.equal(needsReview(t),false)
})
test('Refilter uses saved words, preserves decisions, selection, boundaries and undo state',()=>{
  const t=makeReady([word('фонарь'),word('идиот',4,4.35),word('сучка',9,9.3)])
  const s=new EditSession(t)
  s.selectWord(1)
  s.update({decision:'keep'})
  s.selectWord(2)
  s.update({decision:'cut',method:'reverse',start:toFrame(8.99)})
  s.newSelection({start:1,end:2205})
  s.update({method:'beep'})
  assert.ok(s.draft && t.marks.length===2)
  s.update({decision:'cut'})
  assert.equal(t.marks.length,3)
  const old=structuredClone(t.marks), oldWords=t.words
  s.refilter({...defaultRules(),enabled:[],custom:['фонарь']})
  assert.deepEqual(t.marks.filter(m=>m.priority),old)
  assert.equal(t.marks.length,4)
  assert.equal(t.words,oldWords)
  assert.equal(t.marks.find(m=>m.word===0).decision,'cut')
  s.undo()
  assert.deepEqual(t.marks,old)
  assert.deepEqual(t.rules.custom,[])
  s.redo()
  assert.deepEqual(t.rules.custom,['фонарь'])
  s.refilter(defaultRules())
  assert.deepEqual(t.marks,old)
  s.select(t.marks.find(m=>m.source==='selection').id)
  s.discardSelection()
  assert.equal(t.marks.length,2)
  s.undo()
  assert.equal(t.marks.length,3)
})
test('Two distinct manual choices suggest the same word just once without editing the dictionary',()=>{
  const t=makeReady([word('Фонарь!'),word('фонарь',5,5.5),word('ФОНАРЬ',7,7.3)])
  const s=new EditSession(t)
  const offered=[]
  s.onRemember=w=>offered.push(w)
  s.selectWord(0)
  s.update({decision:'cut'})
  s.update({decision:'cut'})
  assert.deepEqual(offered,[])
  for (const i of [1,2]) {
    s.selectWord(i)
    s.update({decision:'cut'})
  }
  assert.deepEqual(offered,['фонарь'])
  assert.deepEqual(t.rules.custom,[])
})
test('Manual review during ASR pause stays attached to the same word or becomes a manual interval',async()=>{
  const {reanchor}=await import('../src/words/filter.ts')
  const before=[word('раз',1,1.3),word('слово',4,4.2),word('два',5.1,5.5)]
  const t=makeReady(before)
  const session=new EditSession(t)
  session.selectWord(1)
  session.update({decision:'cut',method:'reverse'})
  const original=t.marks[0]
  const after=[before[0],word('слово',2,2.4),word('СЛОВО!',4.12,4.34),before[2]]
  const attached=reanchor(before,after,t.marks)
  assert.deepEqual(attached[0],{...original,word:2,id:'w2'})
  const detached=reanchor(before,[after[0],after[1],after[3]],t.marks)
  assert.equal(detached[0].word,undefined)
  assert.equal(detached[0].source,'selection')
  assert.deepEqual(planEdits(detached,N),planEdits(attached,N))
})
test('An ambiguous overlap downgrades the coincident automatic candidate to review',()=>{
  const list=filter([word('идиот',2,2.4),word('сучка',2.35,2.74)],[],N,defaultRules())
  assert.equal(list.length,2)
  assert.ok(list.every(m=>m.decision==='pending'))
  assert.match(list[0].reason,/Пересечение/)
  assert.equal(planEdits(list,N).length,0)
})
test('Withdrawn cuts do not trigger a dictionary suggestion',()=>{
  for (const action of ['undo','keep']) {
    const t=makeReady([word('Фонарь!'),word('фонарь',5,5.5),word('ФОНАРЬ',7,7.3)])
    const s=new EditSession(t)
    const offered=[]
    s.onRemember=w=>offered.push(w)
    s.selectWord(0)
    s.update({decision:'cut'})
    if (action==='undo') s.undo()
    else s.update({decision:'keep'})
    s.selectWord(1)
    s.update({decision:'cut'})
    assert.deepEqual(offered,[])
    s.selectWord(2)
    s.update({decision:'cut'})
    assert.deepEqual(offered,['фонарь'])
  }
})
test('Provisional matches remain audible until final alignment and retain deliberate edits',async()=>{
  const {provisional}=await import('../src/words/filter.ts')
  const t=makeReady([word('идиот',.2,.62),word('идиот',.87,1.35)])
  t.analyzed=false
  t.phase='paused'
  t.marks=provisional(t.words,t.frames,t.rules)
  assert.ok(t.marks.every(m=>m.decision==='pending' && m.reason.includes('Предварительная')))
  assert.equal(editedFrames(planEdits(t.marks,N)),0)
  const s=new EditSession(t)
  s.update({decision:'keep'})
  t.marks=provisional(t.words,t.frames,t.rules,t.marks)
  assert.deepEqual(t.marks.map(m=>m.decision),['keep','pending'])
  assert.equal(canExport(t),false)
  const final=filter(t.words,[],N,t.rules,t.marks)
  assert.deepEqual(final.map(m=>m.decision),['keep','cut'])
  assert.ok(!final[1].reason.includes('Предварительная'))
})
test('Numeric edits validate both fields together, preserving sample-accurate neighbours',async()=>{
  const {typedBounds}=await import('../src/words/edits.ts')
  const m={start:6173,end:16361}
  assert.deepEqual(typedBounds(m,N,'0.140','0.371'),m)
  assert.deepEqual(typedBounds(m,N,'0,125','0.371'),{start:5513,end:16361})
  assert.deepEqual(typedBounds(m,N,'5.700','6.300'),{start:251370,end:277830})
  for(const [a,b] of [['-1','1'],['1',''],['abc','2'],['1','0.2'],['2','2.001'],['10','12.003']])
    assert.equal(typedBounds(m,N,a,b),undefined)
  const nonIntegral=N-14
  assert.deepEqual(typedBounds(m,nonIntegral,'1','12.000'),{start:44100,end:nonIntegral})
})
