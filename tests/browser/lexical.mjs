import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,act,choice,snapshot,start,install,offline,state,add,dictionary,waitForEnd,finish,download,log}=await launch('lexical')
let failed=true
try {
  await start()
  await install()
  await offline()
  if ((await state()).some(t=>t.queued)) {
    await act('archive')
    await page.waitForSelector('.dropzone')
  }
  await act('auto')
  await act('dictionary')
  for (;;) {
    const n=await page.locator('[data-action=delete-word]').count()
    if(!n)break
    await act('delete-word')
    await page.waitForFunction(count=>document.querySelectorAll('[data-action=delete-word]').length<count,n)
  }
  await act('close-modal')
  await add(['.work/lexical.flac'])
  const started=Date.now()
  await act('start')
  const tracks=await waitForEnd(480000)
  const t=tracks.at(-1)
  assert.ok(t.analyzed && !t.rules.custom.length && t.rules.mode==='auto' && t.rules.enabled.length===5 && t.rules.sensitive)
  log('analysis seconds',(Date.now()-started)/1e3)
  const labels=JSON.parse(await readFile('.work/lexical-labels.json','utf8'))
  const hit=(r,m)=>r.decision && Math.min(m.end,r.end)-Math.max(m.start,r.start)>(r.decision==='contains-ambiguous'?.02:.52)*(r.end-r.start)
  const marked=labels.filter(l=>l.decision).map(l=>{
    const decisions=t.marks.filter(m=>hit(l,m)).map(m=>m.decision)
    const expected=l.decision==='cut'?'cut':'pending'
    return {start:l.start,end:l.end,expected,decisions,match:decisions.includes(expected)}
  })
  const unexpected=t.marks.filter(m=>!labels.some(l=>hit(l,m)))
  const extraCuts=t.marks.filter(m=>m.decision==='cut' && !labels.some(l=>l.decision==='cut'&&hit(l,m)))
  const targets=marked.filter(r=>r.expected==='cut')
  const coverage={
    expected:targets.length, automatic:targets.filter(r=>r.decisions.includes('cut')).length,
    proposed:targets.filter(r=>r.decisions.length).length, ambiguous:marked.filter(r=>r.expected==='pending' && r.match).length,
    extraAutomatic:extraCuts.length,extraProposed:unexpected.length
  }
  const stats={timings:t.timings,frames:t.frames,blocks:t.vocalBlocks,parts:t.partCount,issues:t.issues,marked,unexpected,extraCuts,marks:t.marks,coverage}
  log('recognition',t.words.map(w=>w.text).join(' '))
  log('decisions',t.marks.map(m=>[t.words[m.word]?.text,m.decision,m.category,m.reason]))
  log('labelled coverage',coverage)
  await writeFile(out+'/lexical-stats.json',JSON.stringify(stats,null,2))
  await writeFile(out+'/lexical-raw.json',JSON.stringify({parts:t.parts,words:t.words}))
  await act('review',page.locator('.track-row[data-track="'+t.id+'"]'))
  await page.waitForSelector('#wave')
  const first=t.marks.find(m=>m.decision==='pending')
  const lead=Math.max(first.start-44100*1.5,0)
  const target=t.words.findIndex(w=>w.start<=lead && w.end>lead)
  if(target>=0) assert.equal(await page.locator('#word-'+target+'.speaking').count(),1)
  await snapshot('review')
  await act('fit')
  await snapshot('all')
  await page.locator('.mark-row').first().click()
  await act('download')
  await choice('review')
  assert.equal(await page.locator('.mark-row[aria-pressed=true]').getAttribute('data-id'),first.id)
  assert.equal(await page.locator('[data-action=context]:focus').count(),1)
  await download('clean.mp3',async()=>{
    await act('download')
    if(t.phase==='review')await choice('all')
  })
  assert.equal(coverage.ambiguous,3)
  assert.equal(coverage.expected,4)
  assert.ok(coverage.automatic>=3)
  assert.equal(coverage.proposed,coverage.expected)
  assert.equal(extraCuts.length,0)
  assert.equal(unexpected.length,0)
  for(const label of labels.filter(l=>l.decision==='cut')) {
    const m=t.marks.find(m=>hit(label,m))
    assert.ok(m.start<=label.start && m.end>=label.end,'Missing start or end of the spoken word')
    if(m.decision==='pending') {
      await page.locator('.mark-row[data-id="'+m.id+'"]').click()
      await act('cut')
      await page.waitForFunction(()=>document.querySelector('#save-state')?.textContent==='Сохранено')
    }
  }
  await download('reviewed.mp3',async()=>{
    await act('download')
    await choice('all')
  })
  const reviewed=(await state()).at(-1)
  assert.equal(reviewed.marks.filter(m=>m.decision==='cut').length,4)
  assert.equal(reviewed.marks.filter(m=>m.decision==='pending').length,3)
  failed=false
} finally {await finish(failed)}
