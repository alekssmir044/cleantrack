import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,act,add,choice,snapshot,start,offline,state,finish,download,log,workers}=await launch('controls')
let failed=true
try {
  await start()
  assert.equal((await state()).length,0,'Use a new, empty test profile')
  const rows=page.locator('.track-row')
  const files=[
    ['Нулевая громкость.flac','.work/silence.flac'],
    ['Короткий фрагмент.mp3','qa/mono-short.mp3'],
    ['Продолжение очереди.mp3','qa/stereo-48000.mp3']
  ]
  const controls=[]
  for(const [name,path] of files)
    controls.push({name,mimeType:name.endsWith('flac')?'audio/flac':'audio/mpeg',buffer:await readFile(path)})
  await add(controls)
  await act('start')
  await page.waitForSelector('.install-progress',{timeout:30000})
  await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('Demucs'),null,{timeout:150000})
  await snapshot('running',false)
  await act('skip',rows.nth(1))
  await act('skip',rows.first())
  await page.waitForFunction(()=>document.querySelectorAll('.review-btn:enabled').length===1,null,{timeout:240000})
  assert.deepEqual((await state()).map(t=>t.phase),['cancelled','cancelled','review'])
  await snapshot('skipped',false)
  await offline()
  await act('retry',rows.first())
  await page.waitForFunction(()=>document.querySelectorAll('.review-btn:enabled').length===2,null,{timeout:240000})
  const list=await state()
  const t=list[0]
  assert.equal(t.frames,44100)
  assert.ok(t.analyzed && t.phase==='review' && t.vocalBlocks===1 && t.channels===1)
  assert.ok(!t.words.length && !t.marks.length && t.issues.length)
  assert.ok(!workers.some(x=>x.includes('encode.worker')))
  await act('review',rows.first())
  await page.waitForSelector('#wave')
  await snapshot('silence',false)
  await download('silence.mp3',async()=>{
    await act('download')
    await page.waitForSelector('[data-choice=all]')
    await choice('all')
  })
  await page.locator('a[href="#queue"]').first().click()
  await act('retry',rows.nth(1))
  await page.waitForFunction(()=>document.querySelectorAll('.review-btn:enabled').length===3,null,{timeout:240000})
  const result=await state()
  assert.ok(result.every(v=>v.analyzed && v.phase==='review' && !v.words.length && !v.marks.length))
  assert.deepEqual(result.map(v=>v.frames),[44100,88200,529200])
  await snapshot('complete',false)
  await download('all.zip',async()=>{await act('zip');await choice('all')})
  await writeFile(out+'/controls.json',JSON.stringify(result.map(v=>({phase:v.phase,frames:v.frames,issues:v.issues,timings:v.timings})),null,2))
  log('one click prepares and starts, active and future skips, independent retries, real silence, mono and 48 kHz')
  failed=false
} finally {await finish(failed)}
