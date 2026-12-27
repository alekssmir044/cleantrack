import assert from 'node:assert/strict'
import test from 'node:test'
import {migrateTrack} from '../src/storage/migration.ts'
import {analysisVersion,WINDOW} from '../src/engine/runtime.ts'

function prior(extra={}) {
  return {
    id:'existing',name:'Запись.m4a',size:840000,created:50,updated:90,queued:false,
    fingerprint:'f'.repeat(64),sourceReady:true,frames:WINDOW+1,channels:2,
    vocalBlocks:2,vocalBytes:110200,phase:'review',revision:7,analyzed:true,
    checked:false,parts:[{text:'old'}],words:[{text:'old'}],transcript:'old',rules:{custom:['old']},
    gaps:[],partCount:1,issues:['old'],error:'old',failures:['old'],marks:[],
    timings:{demucs:500,asr:50,asrInit:15,filter:2,encode:30,decode:10,copy:5},
    exported:{revision:6,bytes:546789,limited:42},...extra
  }
}
const range=(start,end,priority,decision='cut')=>({start,end,priority,decision})
const bounds=t=>t.marks.map(m=>[m.start,m.end])

test('Only separation metadata enters the new project. A stale MP3 remains a separate legacy file',()=>{
  const record=prior()
  const before=structuredClone(record)
  const t=migrateTrack(record)
  assert.deepEqual(t,{
    id:record.id,name:record.name,size:record.size,created:50,updated:90,queued:false,
    phase:'done',fingerprint:record.fingerprint,sourceReady:true,frames:WINDOW+1,channels:2,
    vocalBlocks:2,vocalBytes:110200,analyzed:true,analysisVersion,marks:[],
    timings:{copy:5,decode:10,demucs:500},error:'',failures:[],revision:8,
    legacyExport:{revision:6,bytes:546789}
  })
  assert.deepEqual(record,before)
  assert.equal(migrateTrack(prior({exported:undefined})).legacyExport,undefined)
})

test('Later restores split earlier manual cuts. Explicit cuts survive irrespective of source and method',()=>{
  const record=prior({marks:[
    {...range(10,1600,1),source:'word',method:'beep',word:2},
    range(800,1000,3),
    {...range(2000,3100,4),source:'selection',method:'reverse'},
    range(700,1100,2,'keep'),range(2500,3500,5,'keep'),
    range(4000,4200,0),range(4200,4400,7,'pending'),
    {...range(4400,4600,8),untimed:true}
  ]})
  const t=migrateTrack(record)
  assert.deepEqual(bounds(t),[[10,700],[800,1000],[1100,1600],[2000,2500]])
  assert.equal(new Set(t.marks.map(m=>m.id)).size,t.marks.length)
  for (const mark of t.marks) assert.deepEqual(Object.keys(mark).sort(),['end','id','start'])
})

test('Manual ranges stay within the original sample grid, with newer decisions winning ties',()=>{
  const t=migrateTrack(prior({frames:5000,vocalBlocks:1,channels:1,marks:[
    range(-22,700,1),range(700,1400,2),range(1400,2800,2),range(700,2800,2,'keep'),
    range(4100,9000,3),range(1777,1777,4),range(4000,3000,5),range(1500.2,1700,6),
    range(NaN,5000,8),range(2000,2200,undefined)
  ]}))
  assert.equal(t.channels,1)
  assert.deepEqual(bounds(t),[[0,700],[4100,5000]])
})

test('A complete separation is usable even after an interrupted or failed later stage',()=>{
  for (const phase of ['done','review','asr','error','paused','cancelled','separate']) {
    const t=migrateTrack(prior({phase,analyzed:false}))
    assert.equal(t.phase,'done')
    assert.equal(t.error,'')
    assert.equal(t.analyzed,true)
    assert.equal(t.analysisVersion,analysisVersion)
  }
})

test('Incomplete checkpoints stay resumable and cannot be mistaken for ready projects',()=>{
  for (const phase of ['separate','decode','paused','done','queued','cancelled','error']) {
    const t=migrateTrack(prior({phase,vocalBlocks:1,vocalBytes:1887,queued:true,marks:[range(5,1500,1)]}))
    assert.equal(t.analyzed,false)
    assert.equal(t.analysisVersion,undefined)
    assert.equal(t.queued,true)
    assert.equal(t.phase,['queued','cancelled','error'].includes(phase)?phase:'paused')
    assert.equal(t.vocalBlocks,1)
    assert.equal(t.vocalBytes,1887)
    assert.deepEqual(bounds(t),[[5,1500]])
  }
  for (const props of [{frames:0,vocalBlocks:0},{vocalBlocks:3}]) {
    const t=migrateTrack(prior(props))
    assert.equal(t.analyzed,false)
    assert.equal(t.vocalBlocks,0)
    assert.equal(t.vocalBytes,0)
  }
})

test('Missing originals can be rebound without losing edits or finished vocal blocks',()=>{
  const t=migrateTrack(prior({sourceReady:false,phase:'missing',marks:[range(200,1500,1)]}))
  assert.equal(t.analyzed,true)
  assert.equal(t.sourceReady,false)
  assert.equal(t.phase,'missing')
  assert.equal(t.fingerprint,'f'.repeat(64))
  assert.deepEqual(bounds(t),[[200,1500]])
  assert.equal(t.legacyExport.bytes,546789)
})

test('A damaged legacy selection or cache descriptor does not prevent the project upgrade',()=>{
  const t=migrateTrack(prior({
    revision:undefined,marks:[null,range(1,1000,1)],exported:{revision:-1,bytes:500}
  }))
  assert.equal(t.phase,'done')
  assert.deepEqual(bounds(t),[[1,1000]])
  assert.equal(t.legacyExport,undefined)
  assert.equal(t.revision,1)
  assert.deepEqual(migrateTrack(prior({marks:'invalid'})).marks,[])
})
