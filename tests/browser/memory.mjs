// Use a real analysed 180 s control. The first cycle is a warm-up.
// CDP is used for metrics only, without forcing a garbage collection.
import {launch,out} from './chrome.mjs'
import {writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,ctx,start,offline,state,act,log,finish,workers}=await launch('memory')
let failed=true
try {
  await start()
  await offline()
  const t=(await state()).find(t=>t.queued && t.frames===180*44100 && t.name==='control-180.flac')
  assert.ok(t.analyzed)
  const cdp=await ctx.newCDPSession(page)
  const readings=[]
  const record=async(type)=>{
    await page.waitForTimeout(210)
    const pageMetrics=await page.evaluate(()=>({used:Math.round(performance.memory.usedJSHeapSize/1e6*10)/10}))
    const metrics=await cdp.send('Runtime.getHeapUsage')
    const native=+(metrics.backingStorageSize/1e6).toFixed(1)
    const entry={type,jsMB:pageMetrics.used,buffersMB:native}
    log(entry)
    readings.push(entry)
    return entry
  }
  await record('startup')
  const row=page.locator('.track-row[data-track="'+t.id+'"]')
  const back=page.locator('a[href="#queue"]').first()
  // Cancellation during decompression should release both the source and stem.
  await act('review',row)
  await page.waitForSelector('#modal[open] [data-action=stop]')
  await act('stop')
  await page.waitForSelector('#modal[open]',{state:'detached'})
  assert.equal(await page.locator('#wave').count(),0)
  await back.click()
  await row.waitFor()
  await record('cancel')
  for(let i=0;i<5;i++){
    await act('review',row)
    await page.waitForSelector('#wave',{timeout:60000})
    const open=await record('open')
    await act('context')
    await page.waitForTimeout(230)
    await act('original')
    await page.waitForTimeout(100)
    await act('result')
    await back.click()
    await row.waitFor()
    const closed=await record('close')
    if(Number.isFinite(open.buffersMB) && open.buffersMB>120)
      assert.ok(open.buffersMB-closed.buffersMB>100,'Expected immediate release of both PCM tracks')
  }
  await writeFile(out+'/memory.json',JSON.stringify(readings,null,2))
  assert.ok(!workers.some(x=>/asr\.worker|demucs\.worker/.test(x)))
  failed=false
} finally {await finish(failed)}
