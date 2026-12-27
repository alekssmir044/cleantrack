import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,act,start,add,choice,install,offline,state,snapshot,dictionary,download,workers,finish,log}=await launch('m4a')
const entries=[
  ['cover-aac','Запись с обложкой.M4A',2,11],
  ['truncated','Неполная запись.m4a',0,0],
  ['alac-48000','Запись с обложкой.m4a',2,11],
  ['coreaudio-aac','Запись с Mac · AAC.m4a',2,11],
  ['coreaudio-alac','Запись с Mac · Apple Lossless.m4a',2,11],
  ['aac-1','Голос · моно AAC.m4a',1,6],
  ['alac-1','Голос · моно ALAC.m4a',1,6],
]
const inputs=await Promise.all(entries.map(async([key,name])=>{
  const source=await readFile('.work/m4a/'+(key==='truncated'?'alac-48000':key)+'.m4a')
  return {name,mimeType:'audio/mp4',buffer:key==='truncated'?source.subarray(0,source.length-4000):source}
}))
let failed=true
try {
  await start()
  for (const id of ['audio-files','rebind-file'])
    assert.match(await page.locator('#'+id).getAttribute('accept'),/\.m4a,/)
  await install()
  await offline()
  if ((await state()).some(t=>t.queued)) {
    await act('archive')
    await page.waitForSelector('.dropzone')
  }
  await snapshot('welcome',false)
  await act('auto')
  await dictionary()
  const rows=async()=>(await state()).filter(t=>t.queued)
  await add(inputs)
  await page.waitForFunction(()=>document.querySelectorAll('.track-row').length===7 && !document.querySelector('.track-row.active'))
  const t0=Date.now()
  await act('start')
  await page.waitForSelector('[data-action=pause]')
  await snapshot('running',false)
  let completed=0
  while(completed<entries.length && Date.now()-t0<850000) {
    await page.waitForFunction(n=>document.querySelectorAll('.review-btn,.row-hint.fail').length>n,completed,{timeout:210000})
    const t=await rows()
    completed=t.filter(r=>r.phase==='error'||r.analyzed).length
    log('analyzed or rejected',completed,t.slice(0,completed).map(r=>[r.phase,r.marks.length,r.error]))
  }
  await page.waitForSelector('[data-action=zip]:enabled')
  const elapsed=Date.now()-t0
  const tracks=await rows()
  await snapshot('queue')
  assert.equal(tracks.length,entries.length)
  const record=async()=>{
    const r=(await rows()).map(({name,channels,frames,marks,phase,error,timings,vocalBlocks,failures,exported},i)=>
      ({key:entries[i][0],name,channels,frames,marks,phase,error,timings,vocalBlocks,failures,exported}))
    await writeFile(out+'/m4a-decisions.json',JSON.stringify({elapsed,tracks:r},null,2))
  }
  await record()
  for(const [index,t] of tracks.entries()){
    if(!entries[index][2]) {
      assert.equal(t.phase,'error')
      assert.match(t.error,/M4A/)
      assert.ok(!t.exported)
      continue
    }
    assert.ok(t.analyzed,t.name+' '+t.error)
    assert.equal(t.channels,entries[index][2])
    assert.ok(Math.abs(t.frames-entries[index][3]*44100)<=1,t.name+' '+t.frames)
  }
  for(const i of [0,4]) {
    const row=page.locator('.track-row[data-track="'+tracks[i].id+'"]')
    await act('review',row)
    await page.waitForSelector('#wave')
    await act('context')
    await page.waitForFunction(()=>+document.querySelector('#current-time').innerText.slice(-2)>0)
    await act('original')
    await page.waitForTimeout(320)
    await act('result')
    await page.reload()
    await page.waitForSelector('#wave')
    assert.match(await page.locator('.editor-heading h1').innerText(),/\.m4a/i)
    await snapshot(i?'alac':'aac',false)
    await download(i?'alac.mp3':'aac.mp3',async()=>{
      await act('download')
      if (tracks[i].phase==='review') await choice('all')
    })
    await page.locator('nav a[href="#queue"]').click()
    await page.waitForSelector('.track-row')
  }
  await download('all.zip',async()=>{await act('zip');await choice('all')},120000)
  await record()
  const valid=tracks.filter(t=>t.analyzed)
  for(const t of valid) assert.deepEqual(t.marks.map(m=>m.decision),Array(t.channels).fill('cut'),t.name)
  assert.ok(workers.some(w=>w.includes('alac.worker')))
  log('M4A queue ms',elapsed,'new separations',workers.filter(w=>w.includes('demucs.worker')).length,
    'new ASR',workers.filter(w=>w.includes('asr.worker')).length)
  failed=false
} finally {await finish(failed)}
