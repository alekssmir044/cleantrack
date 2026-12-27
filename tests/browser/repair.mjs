import {launch,base,speech} from './chrome.mjs'
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {ctx,page,act,choice,snapshot,start,install,offline,add,dictionary,state,finish,download,log,workers}=await launch('repair')
let failed=true
const file={name:'Контроль целостности.flac',mimeType:'audio/flac',buffer:await readFile(speech)}
const actBind=async input=>{
  const [dialog]=await Promise.all([page.waitForEvent('filechooser'),act('bind')])
  await dialog.setFiles([input])
}
const missing=async()=>page.waitForSelector('[data-action=bind]:enabled')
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
  const cdp=await ctx.newCDPSession(page)
  const origin=new URL(base).origin
  const space=await page.evaluate(()=>navigator.storage.estimate())
  await cdp.send('Storage.overrideQuotaForOrigin',{origin,quotaSize:space.usage+100000})
  try {
    await add([file])
    await missing()
    const info=(await state()).at(-1)
    assert.equal(info.phase,'missing')
    assert.match(info.error,/не хватает места/i)
    assert.ok(info.fingerprint.length===64)
    log('quota denied safely before source copy')
    await snapshot('quota',false)
  } finally {await cdp.send('Storage.overrideQuotaForOrigin',{origin})}
  const bad={...file,buffer:Buffer.from(file.buffer)}
  bad.buffer[200]^=1
  await actBind(bad)
  await page.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('SHA-256 не совпадает'))
  assert.equal((await state()).at(-1).sourceReady,false)
  await missing()
  await actBind(file)
  await page.waitForSelector('[data-action=start]:enabled')
  await act('start')
  await page.waitForSelector('.review-btn:enabled',{timeout:240000})
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('#wave')
  await page.locator('#method').selectOption('beep')
  await act('cut')
  await act('finish')
  await page.waitForFunction(()=>document.querySelector('#save-state')?.textContent==='Сохранено')
  const t=(await state()).at(-1)
  assert.ok(t.checked && t.analyzed && t.name===file.name && t.marks[0].method==='beep')
  await download('before.mp3',()=>act('download'))
  await page.locator('a[href="#queue"]').first().click()
  await page.waitForSelector('.review-btn')
  await page.evaluate(async id=>{
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(id)
    await dir.removeEntry('source')
  },t.id)
  await page.reload()
  await missing()
  await actBind(file)
  await page.waitForSelector('.review-btn:enabled')
  log('source reattached, manual choice retained')
  const rebound=(await state()).at(-1)
  assert.equal(rebound.fingerprint,t.fingerprint)
  assert.deepEqual(rebound.marks,t.marks)
  assert.ok(rebound.checked && rebound.sourceReady)
  await page.evaluate(async id=>{
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(id)
    const w=await (await dir.getFileHandle('voice-0.z')).createWritable()
    await w.write(new Uint8Array(20))
    await w.close()
  },t.id)
  const before=workers.length
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('[data-action=retry]:enabled')
  assert.match(await page.locator('.row-hint').innerText(),/вокала/)
  await snapshot('damaged',false)
  await act('retry')
  await page.waitForSelector('.review-btn:enabled',{timeout:200000})
  const fixed=(await state()).at(-1)
  assert.ok(fixed.vocalBlocks===t.vocalBlocks && fixed.checked && fixed.revision>t.revision)
  assert.deepEqual(fixed.marks,t.marks)
  assert.deepEqual(fixed.parts,t.parts)
  assert.equal(fixed.timings.asr,t.timings.asr)
  assert.ok(workers.slice(before).some(w=>w.includes('demucs.worker')))
  assert.ok(!workers.slice(before).some(w=>w.includes('asr.worker')))
  log('corrupt vocal repaired without re-transcription')
  await page.evaluate(async id=>{
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(id)
    await dir.removeEntry('peaks')
  },t.id)
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('#wave')
  await download('after.mp3',()=>act('download'))
  await page.locator('a[href="#history"]').click()
  await page.waitForSelector('#search')
  await page.locator('#search').fill(file.name)
  const row=page.locator('.history-row[data-track="'+t.id+'"]')
  await act('delete',row)
  await act('close-modal')
  assert.equal(await row.count(),1)
  await act('delete',row)
  await choice('delete')
  await row.waitFor({state:'detached'})
  assert.ok(!(await state()).some(r=>r.id===t.id))
  assert.ok(await page.evaluate(async id=>{
    try {await (await navigator.storage.getDirectory()).getDirectoryHandle(id);return false}
    catch(e){return e.name==='NotFoundError'}
  },t.id))
  log('confirmed deletion removed only the test project')
  failed=false
} finally {await finish(failed)}
