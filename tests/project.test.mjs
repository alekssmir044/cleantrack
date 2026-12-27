import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,createReadStream,existsSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {FileDigest,fingerprint} from '../src/storage/integrity.ts'
import {newTrack,canExport,complete,cached,phaseNames,errorText,spaceError} from '../src/domain.ts'
import {batches,pairSize} from '../src/storage/archive.ts'
import {analysisVersion,assignAnalysis,compatible} from '../src/engine/reuse.ts'
import {audioName,cleanBase,uniqueBases,plural,time,seconds} from '../src/report.ts'
import {SR} from '../src/engine/runtime.ts'
import {bounds,typedBounds,EditSession} from '../src/edits.ts'
import {editedFrames,planEdits} from '../src/audio/render.ts'
import {modelCache,models,totalBytes,assetKey,installedBytes} from '../src/engine/models.ts'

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
test('A single pinned Demucs download provides the full local separation model',()=>{
  assert.equal(reference.models.length,1)
  const [model]=reference.models
  assert.equal(model.repo,'StemSplitio/htdemucs-ft-vocals-onnx')
  assert.match(model.revision,/^[0-9a-f]{40}$/)
  assert.equal(model.root,'https://huggingface.co/'+model.repo+'/resolve/'+model.revision+'/')
  assert.equal(model.files.length,1)
  const [weight]=model.files
  assert.ok(weight.profiles.includes('quality'))
  assert.match(weight.sha256,/^[a-f0-9]{64}$/)
  assert.equal(weight.path,'htdemucs_ft_vocals_fp16weights.onnx')
  assert.deepEqual(manifest,[{path:weight.path,url:model.root+weight.path,sha256:weight.sha256,bytes:165612636}])
  assert.deepEqual(models,manifest)
  assert.equal(totalBytes,165612636)
})
test('Cache migration reuses Demucs, retires old downloads and preserves unrelated entries',async t=>{
  const [model]=models
  const key='/_weights/'+model.sha256
  assert.equal(assetKey(model),key)
  assert.equal(modelCache,'cleantrack-models-v1')
  const obsolete='/_weights/c0908c1ef2326f5487d1f77e56c6925f910ae56c87fa269ed885682ac851e588'
  const other='/_weights/'+'a'.repeat(64)
  const entries=new Set([key,obsolete,other])
  const headers={'Content-Length':String(model.bytes),'X-Verified-SHA256':model.sha256}
  const cache={
    async delete(k){return entries.delete(k)},
    async match(k){
      if (!entries.has(k))return
      return new Response(null,{headers})
    }
  }
  const old=Object.getOwnPropertyDescriptor(globalThis,'caches')
  t.after(()=>{
    if (old) Object.defineProperty(globalThis,'caches',old)
    else delete globalThis.caches
  })
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{
    async open(name){assert.equal(name,modelCache);return cache}
  }})
  assert.equal(await installedBytes(),model.bytes)
  assert.deepEqual(entries,new Set([key,other]))
  headers['Content-Length']=String(model.bytes-1)
  assert.equal(await installedBytes(),0)
  headers['Content-Length']=String(model.bytes)
  headers['X-Verified-SHA256']='0'.repeat(64)
  assert.equal(await installedBytes(),0)
  headers['X-Verified-SHA256']=model.sha256
  entries.delete(key)
  assert.equal(await installedBytes(),0)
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
test('Pairs and edited exports have distinct safe names for MP3, FLAC and M4A inputs',()=>{
  const long='Д'.repeat(280)
  const bases=uniqueBases(['Трек.mp3','трек.FLAC','Трек (2).m4a','../запись/ещё?.mp3',
    '\u0000.flac','CON.mp3',long+'.flac',long+'.M4A','Й.mp3','И\u0306.m4a','Ｘ.mp3','x.M4A'])
  assert.deepEqual(bases.slice(0,2),['Трек','трек (2)'])
  assert.equal(audioName(bases[0],'vocals','wav'),'Трек — Вокал.wav')
  assert.equal(audioName(bases[0],'instrumental','wav'),'Трек — Инструментал.wav')
  assert.equal(audioName(bases[1],'result','mp3'),'трек (2) — С правками.mp3')
  for (const format of ['wav','mp3']) {
    const files=bases.flatMap(base=>['vocals','instrumental','result'].map(layer=>audioName(base,layer,format)))
    assert.equal(new Set(files.map(x=>x.normalize('NFKC').toLowerCase())).size,files.length)
    assert.ok(files.every(x=>!/[<>:"/\\|?*\p{Cc}\p{Cf}]/u.test(x) &&
      !x.includes('..') && Buffer.byteLength(x)<=240 && x.endsWith('.'+format)))
  }
  assert.equal(cleanBase('Голос.M4A'),'Голос')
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
  assert.match(errorText(new Error('Could not locate file: '+manifest[0].path)),/Проверьте/)
})
function separated(frames=5*SR) {
  const track=newTrack({name:'Дорожка.m4a',size:100})
  Object.assign(track,{phase:'done',frames,sourceReady:true,analyzed:true,fingerprint:'valid',
    vocalBlocks:1,vocalBytes:8192,analysisVersion})
  return track
}
function add(session,start,end) {
  session.newSelection({start,end})
  session.apply()
  return session.selected
}
test('Draft changes stay out of the committed edit list and preserve saved selections',()=>{
  const t=separated()
  const e=new EditSession(t)
  let commits=0
  e.onCommit=()=>commits++
  e.newSelection({start:0,end:SR})
  e.update({end:SR*2})
  assert.ok(e.draft && e.canUndo && !e.canRedo)
  assert.equal(e.current.end,SR*2)
  assert.equal(t.marks.length,0)
  assert.equal(t.revision,0)
  e.undo()
  assert.ok(!e.draft && !e.canUndo && !e.canRedo)
  const keep=add(e,SR,2*SR)
  e.newSelection({start:0,end:SR})
  e.discardSelection()
  assert.equal(e.current.id,keep)
  assert.equal(t.marks.length,1)
  e.update({start:SR})
  e.apply()
  assert.equal(commits,1)
  assert.equal(t.revision,1)
})
test('Intersecting and adjacent manual selections render once but remain independently editable',()=>{
  const t=separated()
  const e=new EditSession(t)
  const right=add(e,2*SR,3*SR)
  const left=add(e,0,SR)
  const bridge=add(e,SR,2*SR)
  add(e,SR/2,SR)
  add(e,4*SR,5*SR)
  assert.deepEqual(t.marks.map(m=>m.start),[0,SR/2,SR,2*SR,4*SR])
  const ranges=()=>planEdits(t.marks,t.frames)
  assert.deepEqual(ranges(),[{start:0,end:3*SR},{start:4*SR,end:5*SR}])
  assert.equal(editedFrames(ranges()),4*SR)
  e.next()
  assert.equal(e.current.id,left)
  e.select(bridge)
  e.next()
  assert.equal(e.current.id,right)
  e.select(bridge)
  e.discardSelection()
  assert.equal(editedFrames(ranges()),3*SR)
  assert.equal(e.current,undefined)
  e.undo()
  assert.equal(e.current.id,bridge)
  assert.equal(editedFrames(ranges()),4*SR)
  e.redo()
  assert.equal(editedFrames(ranges()),3*SR)
})
test('Undo and redo restore exact handles, invalidate cached audio and branch on new commits',()=>{
  const t=separated()
  const e=new EditSession(t)
  const id=add(e,1357,SR+13)
  const initial=structuredClone(e.current)
  t.exported={revision:t.revision,layer:'result',format:'wav',bytes:100,limited:0}
  assert.ok(cached(t))
  e.update({end:2*SR+19})
  assert.ok(!cached(t))
  const edited=structuredClone(e.current)
  assert.deepEqual(edited,{...initial,end:2*SR+19})
  e.undo()
  assert.deepEqual(e.current,initial)
  assert.equal(t.revision,3)
  assert.ok(e.canRedo && !cached(t))
  e.newSelection({start:3*SR,end:4*SR})
  e.redo()
  assert.ok(e.draft && !e.canRedo)
  e.undo()
  assert.ok(!e.draft && e.canRedo)
  e.redo()
  assert.deepEqual(e.current,edited)
  assert.equal(t.revision,4)
  e.undo()
  e.update({start:42})
  assert.equal(e.current.id,id)
  assert.ok(!e.canRedo)
  e.redo()
  assert.deepEqual(e.current,{...initial,start:42})
  e.undo()
  e.undo()
  assert.equal(e.current,undefined)
  assert.deepEqual(t.marks,[])
  assert.ok(!e.canUndo && e.canRedo)
})
test('Moving an interval past another keeps its identity and chronological navigation',()=>{
  const t=separated()
  const e=new EditSession(t)
  const first=add(e,0,SR)
  const second=add(e,2*SR,3*SR)
  e.select(first)
  e.update({start:3*SR,end:4*SR})
  assert.deepEqual(t.marks.map(m=>m.id),[second,first])
  assert.equal(e.current.id,first)
  e.next()
  assert.equal(e.current.id,second)
  e.undo()
  assert.deepEqual(t.marks.map(m=>m.id),[first,second])
  assert.equal(e.current.id,first)
  e.redo()
  assert.deepEqual(t.marks.map(m=>m.id),[second,first])
  assert.equal(e.current.id,second)
})
test('Long sessions bound undo memory while retaining the last 80 operations',()=>{
  const t=separated()
  const e=new EditSession(t)
  add(e,0,SR)
  for(let i=1;i<=82;i++) e.update({end:SR+i})
  for(let i=0;i<80;i++) e.undo()
  assert.ok(!e.canUndo)
  assert.equal(e.current.end,SR+2)
  for(let i=0;i<80;i++) e.redo()
  assert.ok(!e.canRedo)
  assert.equal(e.current.end,SR+82)
})
test('Manual bounds clip at sample edges and honour the minimum even for a shorter file',()=>{
  const min=Math.round(.015*SR)
  assert.deepEqual(bounds({start:-99,end:SR+10},SR),{start:0,end:SR})
  assert.deepEqual(bounds({start:SR,end:SR+1},SR),{start:SR-min,end:SR})
  assert.deepEqual(bounds({start:4.7,end:1},SR),{start:5,end:5+min})
  assert.deepEqual(bounds({start:1,end:3},29),{start:0,end:29})
  assert.throws(()=>bounds({start:NaN,end:100},SR),/границы/)
  assert.throws(()=>bounds({start:0,end:NaN},SR),/границы/)
})
test('Typed seconds allow commas and preserve untouched sample-accurate neighbours',()=>{
  const n=12*SR
  const m={start:6173,end:16361}
  assert.deepEqual(typedBounds(m,n,seconds(m.start),seconds(m.end)),m)
  assert.deepEqual(typedBounds(m,n,'0,125','0.371'),{start:5513,end:16361})
  assert.deepEqual(typedBounds(m,n,'0.140','0,500'),{start:6173,end:22050})
  assert.deepEqual(typedBounds(m,n,'5.700','6.300'),{start:251370,end:277830})
  for (const [a,b] of [['-1','1'],['1',''],['abc','2'],['1','0.2'],['2','2.001'],['10','12.003'],
    ['','1'],['1e-2','1'],['0','NaN'],['0','Infinity'],['0,01.2','2']]) {
    assert.equal(typedBounds(m,n,a,b),undefined)
  }
  for (const length of [n-14,n+17])
    assert.deepEqual(typedBounds(m,length,'1','12.000'),{start:SR,end:length})
})
test('Only a complete separation with an available source can export, regardless of earlier downloads',()=>{
  const t=separated()
  t.exported={revision:t.revision,layer:'vocals',format:'mp3',bytes:100,limited:0}
  for (const phase of Object.keys(phaseNames)) {
    assert.equal(canExport({...t,phase}),phase==='done')
    assert.ok(!canExport({...t,phase,analyzed:false}))
    assert.ok(!canExport({...t,phase,sourceReady:false}))
  }
  assert.ok(complete(t))
  for (const patch of [{vocalBlocks:0},{vocalBlocks:2},{frames:0},{frames:SR*10}]) {
    assert.ok(!complete({...t,...patch}))
    assert.ok(!canExport({...t,...patch}))
  }
})
test('Only complete, identical, same-generation stems can be reused. Edits and exports stay independent',()=>{
  const source=separated()
  const target=newTrack({name:'Копия.M4A',size:source.size})
  add(new EditSession(source),0,SR)
  source.exported={revision:source.revision,layer:'result',format:'wav',bytes:100,limited:0}
  Object.assign(target,{sourceReady:true,fingerprint:source.fingerprint})
  assert.equal(compatible(source,target),true)
  for (const props of [{phase:'paused'},{vocalBlocks:0},{fingerprint:'other'},{size:99},
      {name:'А.flac'},{analyzed:false},{analysisVersion:'old'}]) assert.ok(!compatible({...source,...props},target))
  assert.ok(!compatible(source,{...target,vocalBlocks:1}))
  assert.throws(()=>assignAnalysis(source,{...target,fingerprint:'other'}))
  assignAnalysis(source,target)
  assert.ok(canExport(target))
  for (const key of ['frames','channels','vocalBlocks','vocalBytes','analysisVersion'])
    assert.equal(target[key],source[key])
  assert.equal(target.exported,undefined)
  assert.deepEqual(target.marks,[])
  add(new EditSession(target),SR,2*SR)
  assert.equal(source.marks[0].start,0)
  assert.equal(source.marks.length,1)
  assert.equal(target.marks[0].start,SR)
  assert.ok(!compatible(source,target))
})
test('ZIP parts preserve track order and never split oversized stem pairs',()=>{
  for (const format of ['wav','mp3']) for (const channels of [1,2]) {
    const tracks=[1,1,4,10,1,1].map(n=>({frames:n*SR,channels}))
    const limit=2*pairSize(tracks[0],format)
    const groups=batches(tracks,format,limit)
    assert.deepEqual(groups.map(g=>g.length),[2,1,1,2])
    assert.deepEqual(groups.flat(),tracks)
    assert.deepEqual(batches([],format),[])
    assert.equal(batches(tracks.slice(0,2),format,limit-1).length,2)
  }
})
test('Russian plurality, rounding across minutes and millisecond timecodes',()=>{
  assert.equal(time(SR*60-1,2),'01:00,00')
  assert.equal(time(441,3),'00:00,010')
  for (const [n,form] of [[1,'трек'],[11,'треков'],[12,'треков'],[22,'трека'],[101,'трек']])
    assert.equal(plural(n,'трек','трека','треков'),n+' '+form)
})
test('Transfer instructions give the pinned model URL, byte length and digest on one row',()=>{
  const rows=readFileSync('MODELS.md','utf8').split('\n').filter(line=>line.startsWith('| [`'))
  assert.equal(rows.length,manifest.length)
  for (const f of manifest) {
    assert.ok(rows.some(row=>row.includes(f.path) && row.includes(f.url) && row.includes(f.sha256) &&
      row.replace(/\s/g,'').includes(String(f.bytes))))
  }
})
