// A real VBR MP3 with a cover and private ID3 fields. Simulate loss of a
// required model config mid-run, then restore it from an offline directory.
import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
const {page,act,start,add,choice,install,offline,state,snapshot,dictionary,download,workers,finish,log}=await launch('tagged')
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
  await dictionary()
  const file=await readFile('.work/tagged.mp3')
  const rows=async()=>(await state()).filter(t=>t.queued)
  const name='Техническое название — 48 кГц, переменный битрейт, обложка, поля комментария и текста, запись №2026-147.mp3'
  await add([{name,mimeType:'audio/mpeg',buffer:file}])
  await page.waitForSelector('[data-action=start]:enabled')
  await act('start')
  await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('Demucs'),null,{timeout:75000})
  const config=JSON.parse(await readFile('src/engine/assets.json','utf8')).find(f=>f.path==='config.json')
  assert.equal(await page.evaluate(async sha=>{
    const cache=await caches.open('cleantrack-models-v1')
    return cache.delete('/_weights/'+sha)
  },config.sha256),true)
  await page.waitForSelector('.track-row .row-hint.fail',{timeout:260000})
  const first=(await rows())[0]
  assert.equal(first.analyzed,false)
  assert.equal(first.phase,'error')
  assert.equal(first.channels,2)
  assert.ok(Math.abs(first.frames-11*44100)<=4)
  assert.equal(first.vocalBlocks,2)
  assert.equal(first.parts.length,0)
  assert.match(first.error,/Распознавание.*модел/)
  assert.equal(await page.locator('.track-row [data-action=download]').count(),0)
  assert.ok(await page.locator('[data-action=zip]').isDisabled())
  await snapshot('interrupted',false)
  await page.reload()
  await page.waitForSelector('.setup')
  await act('models')
  await page.locator('#model-folder').setInputFiles(resolve(process.env.MODELS||'.models'))
  await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы') && !document.querySelector('dialog[open]'),null,{timeout:90000})
  const produced=workers.length
  await act('retry',page.locator('.track-row').first())
  await page.waitForSelector('.review-btn:enabled',{timeout:240000})
  const final=(await rows())[0]
  assert.ok(final.analyzed && final.timings.asr>0 && final.timings.demucs>0)
  assert.equal(final.timings.demucs,first.timings.demucs)
  assert.ok(!workers.slice(produced).some(w=>w.includes('demucs.worker')))
  assert.ok(workers.slice(produced).some(w=>w.includes('asr.worker')))
  assert.deepEqual(final.marks.map(m=>m.decision),['cut','cut'])
  assert.deepEqual(final.failures,[first.error])
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('#wave')
  await snapshot('restored',false)
  await act('report')
  assert.match(await page.locator('#modal').innerText(),/Распознавание.*модел/)
  await snapshot('report',false)
  await act('close-modal')
  await download('clean.mp3',async()=>{
    await act('download')
    if(final.phase==='review') await choice('all')
  })
  const record=({frames,channels,marks,parts,timings,vocalBlocks,failures,phase,exported})=>({
    frames,channels,marks,parts:parts.length,timings,vocalBlocks,failures,phase,exported})
  await writeFile(out+'/tagged-decisions.json',JSON.stringify({failed:record(first),recovered:record((await rows())[0])},null,2))
  log('recovered without a second separation',first.error,final.frames,final.marks.map(m=>[m.start,m.end,m.decision]))
  failed=false
} finally {await finish(failed)}
