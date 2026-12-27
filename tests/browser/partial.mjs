import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,act,add,choice,snapshot,start,install,offline,dictionary,state,finish,download,log}=await launch('partial')
let failed=true
const saved=()=>page.waitForFunction(()=>document.querySelector('#save-state')?.textContent==='Сохранено')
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
  const file=await readFile('.work/speech35.flac')
  const rows=async()=>(await state()).filter(t=>t.queued)
  await add([{name:'Продолжение с паузы.flac',mimeType:'audio/flac',buffer:file}])
  await page.waitForSelector('[data-action=start]:enabled')
  await act('start')
  await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('Слова · 2 из'),null,{timeout:360000})
  await act('pause')
  await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('На паузе'))
  await page.reload()
  const first=(await rows())[0]
  assert.equal(first.parts.length,1)
  assert.ok(first.marks.length>1 && first.marks.every(m=>m.decision==='pending' && !m.priority))
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('#wave')
  await snapshot('speech',true)
  assert.equal(await page.locator('[data-action=download]').isDisabled(),true)
  assert.match(await page.locator('#summary').innerText(),/1 из 2/)
  await act('keep')
  await saved()
  const kept=(await rows())[0].marks.find(m=>m.decision==='keep')
  assert.ok(kept.priority===1 && kept.start<44100)
  await page.reload()
  await page.waitForSelector('#wave')
  assert.ok((await rows())[0].marks.some(m=>m.decision==='keep' && m.id===kept.id))
  await page.locator('#summary a').click()
  await page.waitForSelector('[data-action=start]:enabled')
  await act('start')
  await page.waitForSelector('.review-btn:enabled',{timeout:240000})
  const final=(await rows())[0]
  assert.ok(final.analyzed && final.parts.length===2)
  assert.deepEqual(final.parts[0],first.parts[0])
  assert.equal(final.marks.filter(m=>m.decision==='cut').length,3)
  assert.equal(final.marks.filter(m=>m.decision==='keep').length,1)
  assert.deepEqual(final.marks.find(m=>m.decision==='keep'),kept)
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('#wave')
  await snapshot('restored',true)
  await download('clean.mp3',async()=>{
    await act('download')
    if (final.phase==='review') await choice('all')
  })
  await writeFile(out+'/partial-marks.json',JSON.stringify(final.marks,null,2))
  log('real pause + reload + keep + reload + resume, remaining three words censored')
  failed=false
} finally {await finish(failed)}
