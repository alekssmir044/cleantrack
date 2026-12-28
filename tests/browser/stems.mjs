import {launch,out} from './chrome.mjs'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'

let installing=false
const {page,act,snapshot,download,workers,start,install,offline,add,waitForEnd,state,finish,log,choice}=await launch('stems',{
  allowInstallRequest(req) {
    const url=new URL(req.url())
    return installing && url.protocol==='https:' && (url.hostname==='huggingface.co' ||
      url.hostname.endsWith('.hf.co') || url.hostname.endsWith('.huggingface.co'))
  }
})
let failed=true
try {
  await start()
  const fresh=!(await state()).length
  if (fresh) {
    await snapshot('welcome')
    installing=true
    try { await install() } finally { installing=false }
  }
  const backend=process.env.BACKEND
  if (fresh && backend) {
    await act('models')
    const checkbox=page.getByRole('checkbox',{name:'Аппаратное ускорение WebGPU'})
    if (backend==='wasm' && await checkbox.isChecked()) {
      await checkbox.focus()
      await checkbox.press('Space')
    }
    assert.equal(await checkbox.isChecked(),backend==='webgpu')
    await snapshot('compute')
    await act('close-modal')
  }
  await offline()
  if (fresh && backend) {
    await act('models')
    assert.equal(await page.isChecked('#webgpu'),backend==='webgpu')
    await act('close-modal')
  }
  const getKeys=()=>page.evaluate(async()=> (await (await caches.open('cleantrack-models-v1')).keys()).map(r=>new URL(r.url).pathname))
  assert.equal((await getKeys()).length,1)
  if (fresh) {
    await add([process.env.SOURCE||'release/Проверка M4A/До.m4a'])
    await page.waitForSelector('.track-row:not(.active) .row-status')
    await act('start')
    await page.waitForSelector('[data-action=pause]')
    assert.match(await page.innerText('.queue-bottom'),/Пауза/)
    if (backend) await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('блок'),undefined,{timeout:100000})
    await snapshot('running')
    await waitForEnd()
  }
  const [track]=await state()
  assert.equal(track.phase,'done')
  if (fresh) assert.equal(track.marks.length,0)
  assert.equal(track.frames,485100)
  assert.equal(track.channels,2)
  assert.equal(track.vocalBlocks,2)
  assert.deepEqual(Object.keys(track).filter(k=>['words','rules','transcript','gaps','parts'].includes(k)),[])
  const count=workers.filter(w=>w.includes('demucs.worker')).length
  assert.ok(count===Number(fresh) || (fresh && !backend && track.backend!=='webgpu' && count===2))
  assert.ok(workers.every(w=>!w.includes('asr')))
  log('analysis ms',track.backend,track.timings)
  if (backend) {
    assert.equal(track.backend,backend)
    assert.ok((await page.innerText('.track-meta')).includes(backend==='webgpu'?'WebGPU':'CPU'))
  }
  await snapshot('queue')
  await act('open')
  await page.waitForSelector('.editor')
  await page.waitForSelector('dialog[open]',{state:'detached'})
  if(!fresh) {
    for(let i=0;i<track.marks.length;i++){await act('mark');await act('discard')}
  }
  await page.selectOption('#format','wav')
  await snapshot('editor')
  await act('play')
  await page.waitForFunction(()=>document.querySelector('#current-time')?.textContent?.startsWith('00:01,'))
  for (const layer of ['vocals','instrumental','original']) {
    await act(layer)
    assert.equal(await page.getAttribute('[data-action='+layer+']','aria-pressed'),'true')
    assert.doesNotMatch(await page.innerText('#current-time'),/^00:00,/)
  }
  await act('play')
  for(const name of ['vocals','instrumental']) await download(name+'.wav',()=>act(name+'-download'))
  await download('pair.zip',()=>act('zip'))
  const rect=await page.locator('#wave').boundingBox()
  await page.mouse.move(rect.x+rect.width*.12/11,rect.y+50)
  await page.mouse.down()
  await page.mouse.move(rect.x+rect.width*.78/11,rect.y+50,{steps:10})
  await page.mouse.up()
  await page.waitForSelector('#start')
  await page.fill('#start','0.15')
  await page.fill('#end','0.75')
  await page.press('#end','Enter')
  await snapshot('selection')
  await act('cut')
  await page.waitForSelector('.mark-row')
  assert.equal(await page.getAttribute('[data-action=result]','aria-pressed'),'true')
  await act('undo')
  assert.equal(await page.locator('.mark-row').count(),0)
  await act('redo')
  await act('context')
  await page.waitForTimeout(300)
  await act('play')
  if(await page.locator('#toast.visible').count())await act('dismiss')
  await act('zoom-in')
  await snapshot('zoom')
  await act('fit')
  for (const [width,height] of [[960,720],[1280,720],[1440,900]]) {
    await page.setViewportSize({width,height})
    await snapshot('manual-'+width)
    const rect=await page.locator('[data-action=result-download]').boundingBox()
    assert.ok(rect.y+rect.height<=height,'The complete download action should fit without scrolling')
    assert.equal(await page.locator('button:not([aria-label])').evaluateAll(bs=>bs.filter(b=>!b.textContent.trim()).length),0)
  }
  await download('result.wav',()=>act('result-download'))
  await page.selectOption('#format','mp3')
  for(const name of ['vocals','instrumental','result']) await download(name+'.mp3',()=>act(name+'-download'))
  await download('pair-mp3.zip',async()=>{await act('zip');await choice('yes')})
  const [t]=await state()
  assert.equal(t.marks.length,1)
  assert.equal(t.marks[0].start,6615)
  assert.equal(t.marks[0].end,33075)
  await writeFile(join(out,'stems-track.json'),JSON.stringify(t,null,2))
  await page.reload()
  await page.waitForSelector('.mark-row')
  assert.equal(await page.inputValue('#format'),'mp3')
  assert.deepEqual((await state())[0].marks,t.marks)
  await page.click('[href="#history"]')
  await page.waitForSelector('.history-row')
  await snapshot('history')
  assert.equal(workers.filter(w=>w.includes('demucs.worker')).length,count)
  log('Roundtrip passed',workers)
  failed=false
} finally {await finish(failed)}
