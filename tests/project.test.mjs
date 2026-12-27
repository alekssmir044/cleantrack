import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,createReadStream,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {FileDigest,fingerprint} from '../src/storage/integrity.ts'
import {defaultRules,newTrack,canExport,needsReview,phaseNames,errorText,spaceError} from '../src/domain.ts'
import {batches} from '../src/storage/archive.ts'
import {analysisVersion,assignAnalysis,compatible} from '../src/engine/reuse.ts'
import {cleanNames,cleanBase,counts,report,plural,time} from '../src/report.ts'
import {SR} from '../src/engine/runtime.ts'
import {filter} from '../src/words/filter.ts'
import {EditSession} from '../src/words/edits.ts'

test('Incremental digest verifies unaligned stream segments and complete file',async()=>{
  for (const n of [0,1,55,56,63,64,65,123,128,10005,314159]){
    const data=Uint8Array.from({length:n},(_,i)=>(i*31+17)&255)
    const expected=createHash('sha256').update(data).digest('hex')
    const digest=new FileDigest()
    for (let i=0;i<n;i+=43) digest.update(data.subarray(i,i+43))
    assert.equal(digest.hex(),expected)
    assert.equal(await fingerprint(new Blob([data])),expected)
  }
})
const reference=JSON.parse(readFileSync('models.reference.json'))
const manifest=JSON.parse(readFileSync('src/engine/assets.json'))
test('Only quality weights, pinned revisions and all five Whisper assets',()=>{
  const desired=reference.models.flatMap(m=>[
    ...m.files.filter(f=>f.profiles.includes('quality')),
    ...(m.configs??[]).map(path=>({path}))
  ].map(f=>({...f,url:m.root+f.path})))
  assert.equal(manifest.length,desired.length)
  assert.equal(manifest.reduce((n,f)=>n+f.bytes,0),677969792)
  for (const expected of desired) {
    const file=manifest.find(f=>f.path===expected.path)
    assert.equal(file.url,expected.url)
    if (expected.sha256) assert.equal(file.sha256,expected.sha256)
    assert.match(file.sha256,/^[a-f0-9]{64}$/)
  }
})
test('Local weight mirror matches all pinned digests',{skip:!existsSync('.models')},async()=>{
  for(const entry of manifest){
    const sha=createHash('sha256')
    let length=0
    for await(const b of createReadStream('.models/'+entry.path)) {
      length+=b.length
      sha.update(b)
    }
    assert.equal(length,entry.bytes)
    assert.equal(sha.digest('hex'),entry.sha256)
  }
})
test('Archive names remain unique after case and Unicode normalization, safe on disk',()=>{
  const files=cleanNames(['Трек.mp3','трек.FLAC','Трек (2).mp3','../запись/ещё?.mp3','\u0000.flac','CON.mp3','Д'.repeat(280)+'.flac','Й.mp3','И\u0306.mp3'])
  assert.deepEqual(files.slice(0,2),['Трек — clean.mp3','трек (2) — clean.mp3'])
  assert.equal(new Set(files.map(x=>x.normalize('NFKC').toLowerCase())).size,files.length)
  assert.ok(files.every(x=>!/[<>:"/\\|?*\u0000]/.test(x) && !x.includes('..') && Buffer.byteLength(x)<=240 && x.endsWith(' — clean.mp3')))
  assert.equal(cleanBase('CON.mp3'),'_CON')
  assert.equal(cleanBase('.mp3'),'Трек')
  const version=cleanBase('Концерт '+('номер '.repeat(60))+'дубль 2026.flac')
  assert.ok(version.startsWith('Концерт ') && version.endsWith('дубль 2026') && version.includes('…'))
  assert.ok(Buffer.byteLength(version)<=198)
})
test('Common browser and engine failures have actionable Russian explanations',()=>{
  assert.equal(errorText(new DOMException('storage','QuotaExceededError')),spaceError)
  assert.match(errorText(new DOMException('Unknown reason (e.g. out of memory)','UnknownError')),/хранилищу/)
  for (const code of ['NotAllowedError','NotReadableError','NotFoundError','SecurityError','NoModificationAllowedError']) {
    assert.match(errorText(new DOMException('browser failure',code)),/[а-я]/)
  }
  assert.match(errorText(new Error('std::bad_alloc')),/памяти/)
  assert.match(errorText(new Error('no available backend found')),/Обновите/)
  assert.match(errorText(new Error('Could not locate file: config.json')),/Проверьте/)
})
test('Report covers each decision, measures union once, excludes the word itself',()=>{
  const t=newTrack({name:'Контроль.flac',size:50})
  t.frames=SR*5
  t.words=[{text:'идиот',start:SR,end:SR*2},{text:'сучка',start:3*SR,end:SR*4}]
  t.marks=filter(t.words,[],t.frames,defaultRules())
  const session=new EditSession(t)
  session.newSelection({start:SR,end:SR*2})
  session.update({decision:'cut'})
  const json=report(t)
  assert.equal(json['Найдено'],3)
  assert.equal(json['Применено'],2)
  assert.equal(json['Ждёт проверки'],1)
  assert.equal(json['Итоговые интервалы'].length,1)
  assert.equal(json['Изменено, кадров'],SR+2*Math.round(.085*SR))
  assert.ok(!/идиот|сучка/i.test(JSON.stringify(json)))
  assert.equal(counts(t).kept,0)
})
test('A complete analysis is required even if partial checkpoints or a prior export exist',()=>{
  const t=newTrack({name:'Трек.mp3',size:100})
  t.exported={revision:0,bytes:100,limited:0}
  for (const phase of Object.keys(phaseNames)) {
    t.phase=phase
    t.analyzed=false
    assert.ok(!canExport(t))
    t.analyzed=true
    assert.equal(canExport(t),['review','done'].includes(phase))
  }
  t.issues=['Есть замечание']
  assert.ok(needsReview(t))
  t.checked=true
  assert.ok(!needsReview(t))
})
test('Only identical, complete, same-generation sources can be reused. Decisions remain independent',()=>{
  const source=newTrack({name:'A.mp3',size:100})
  const target=newTrack({name:'Б.MP3',size:100})
  Object.assign(source,{phase:'done',frames:2*SR,analyzed:true,fingerprint:'valid',vocalBlocks:1,
    words:[{text:'фонарь',start:0,end:SR}],analysisVersion,checked:true})
  const session=new EditSession(source)
  session.selectWord(0)
  session.update({decision:'keep'})
  target.fingerprint='valid'
  assert.equal(compatible(source,target),true)
  for (const props of [{phase:'paused'},{vocalBlocks:0},{fingerprint:'other'},{size:99},
      {name:'А.flac'},{analyzed:false},{analysisVersion:'old'}]) assert.ok(!compatible({...source,...props},target))
  assert.ok(!compatible(source,{...target,vocalBlocks:1}))
  assignAnalysis(source,target,{...defaultRules(),custom:['фонарь']})
  assert.equal(target.marks[0].decision,'cut')
  assert.equal(target.checked,false)
  target.words[0].text='изменено'
  assert.equal(source.words[0].text,'фонарь')
  assert.equal(source.marks[0].decision,'keep')
  assert.ok(!compatible(source,target))
})
test('Parts keep original order with files that are larger than one part',()=>{
  const tracks=[1,1,4,10,1,1].map(n=>({frames:n*SR}))
  const groups=batches(tracks,260000)
  assert.deepEqual(groups.map(g=>g.length),[2,1,1,2])
  assert.deepEqual(groups.flat(),tracks)
  assert.deepEqual(batches([]),[])
})
test('Russian plurality, rounding across minutes and millisecond timecodes',()=>{
  assert.equal(time(SR*60-1,2),'01:00,00')
  assert.equal(time(441,3),'00:00,010')
  for (const [n,form] of [[1,'трек'],[11,'треков'],[12,'треков'],[22,'трека'],[101,'трек']])
    assert.equal(plural(n,'трек','трека','треков'),n+' '+form)
})
test('Transfer instructions document each model file, the exact revision and digest on its own row',()=>{
  const models=JSON.parse(readFileSync('src/engine/assets.json','utf8'))
  const rows=readFileSync('MODELS.md','utf8').split('\n').filter(line=>line.startsWith('| [`'))
  for (const f of models) assert.ok(rows.some(row=>row.includes(f.path) && row.includes(f.url) && row.includes(f.sha256)))
  assert.equal(rows.length,models.length)
})
