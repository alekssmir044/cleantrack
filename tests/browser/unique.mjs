import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const manifest=JSON.parse(await readFile('.work/unique/list.json','utf8'))
assert.equal(manifest.length,100)
assert.equal(new Set(manifest.map(t=>t.checksum)).size,100)
const {page,act,choice,snapshot,start,install,offline,state,add,dictionary,download,log,workers,finish}=await launch('unique')
const data=[],started=Date.now()
const deadline=process.env.STOP_UTC?Date.parse(process.env.STOP_UTC):Infinity
const saved=async rows=>writeFile(out+'/unique-progress.json',JSON.stringify({elapsed:Date.now()-started,samples:data,
  stages:rows.map(({phase,timings,frames,channels,revision,exported,vocalBlocks,issues,marks,error},i)=>
    ({index:i+1,speech:manifest[i].voice,format:manifest[i].name.split('.').at(-1),phase,timings,frames,channels,revision,exported,vocalBlocks,issues,applied:marks.filter(m=>m.decision==='cut').length,error}))},null,2))
let failed=true
try {
  await start()
  if(!(await state()).length)await snapshot('welcome',false)
  await install()
  await dictionary()
  await offline()
  if(!(await state()).length) await add(manifest.map(t=>'.work/unique/'+t.name))
  await page.waitForFunction(()=>document.querySelectorAll('.track-row').length===100 && !document.querySelector('.track-row.active'),null,{timeout:160000})
  const inputs=await state()
  assert.deepEqual(inputs.map(t=>t.fingerprint),manifest.map(t=>t.checksum))
  assert.ok(inputs.every(t=>t.sourceReady))
  await snapshot('import',false)
  const t0=Date.now()
  if(await page.locator('[data-action=start]:enabled').count())await act('start')
  let previous=-1,changed=t0
  for(;;) {
    const stats=await page.evaluate(async()=>{
      const rows=Array.from(document.querySelectorAll('.track-row'))
      return {
        running:!!document.querySelector('[data-action=pause]'),
        complete:document.querySelectorAll('.review-btn').length, errors:document.querySelectorAll('.row-hint.fail').length,
        index:rows.findIndex(r=>r.classList.contains('active')),
        heap:performance.memory?.usedJSHeapSize, bytes:(await navigator.storage.estimate()).usage
      }
    })
    if(stats.complete+stats.errors!==previous) {
      previous=stats.complete+stats.errors
      changed=Date.now()
      const sec=+((changed-t0)/1000).toFixed(2)
      data.push({sec,...stats})
      log('complete',stats.complete,'of 100, errors',stats.errors,'heap MB',Math.round(stats.heap/1e6),'total s',sec)
      if(previous%5===0 || stats.errors || previous<=2) await saved(await state())
      if([0,5,50,98].includes(previous)) {
        await snapshot('active-'+previous,false)
        if(previous===5 || previous===50) {
          await act('jump')
          await page.waitForFunction(()=>{
            const r=document.querySelector('.track-row.active')?.getBoundingClientRect()
            return r && r.top>=0 && r.bottom<=innerHeight
          })
          await snapshot('located-'+previous,false)
          await page.evaluate(()=>window.scrollTo(0,0))
        }
      }
    }
    if(!stats.running && previous===100)break
    if(Date.now()>deadline || Date.now()-changed>420000) {
      if(stats.running) {
        await act('pause')
        await page.waitForSelector('[data-action=pause]',{state:'detached',timeout:45000})
      }
      await saved(await state())
      throw Error('Paused at test time limit. Resume by running in the same disposable profile.')
    }
    await page.waitForTimeout(1000)
  }
  const elapsed=Date.now()-t0
  const tracks=await state()
  const valid=tracks.filter(t=>t.analyzed)
  log('analyzed',valid.length,'ms',elapsed,'ASR',tracks.filter(t=>t.timings.asr>0).length,
    'failures',tracks.filter(t=>t.phase==='error').map(t=>[t.name,t.error]))
  await snapshot('completed',false)
  const z0=Date.now()
  await download('results.zip',async()=>{
    await act('zip')
    await snapshot('warning',false)
    await choice('all')
  },240000)
  const exportMs=Date.now()-z0
  const exported=await state()
  await saved(exported)
  const status=JSON.parse(await readFile(out+'/unique-progress.json','utf8'))
  await writeFile(out+'/unique.json',JSON.stringify({...status,analysisMs:elapsed,exportMs,
    uniqueFingerprints:new Set(exported.map(t=>t.fingerprint)).size,demucs:valid.filter(t=>t.timings.demucs>0).length,
    whisper:valid.filter(t=>t.timings.asr>0).length,workers:workers.length},null,2))
  await page.reload()
  await page.waitForSelector('.track-row')
  assert.equal(await page.locator('.track-row').count(),100)
  assert.equal(valid.length,100)
  assert.equal(valid.filter(t=>t.timings.demucs>0).length,100)
  assert.ok(valid.every(t=>t.timings.reuse==null))
  assert.ok(exported.every(t=>t.exported?.revision===t.revision))
  for(const [index,t] of exported.entries()) {
    assert.equal(t.channels,manifest[index].channels)
    if(manifest[index].voice)assert.ok(t.timings.asr>0,t.name)
  }
  assert.equal(await page.locator('.review-btn').count(),100)
  log('100 different audio files persisted, 100 independent analyses and 100 exports, ZIP ms',exportMs)
  failed=false
}finally{await finish(failed)}
