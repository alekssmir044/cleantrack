// Run only after long.mjs in its disposable profile. Use the actual 180 s
// control and compressed stem. Do not copy or inject project metadata.
import {launch} from './chrome.mjs'
import {statfs} from 'node:fs/promises'
import assert from 'node:assert/strict'
const disk=await statfs('.')
if (disk.bsize*disk.bavail<8e9) throw Error('This test needs a few GB of free headroom')
const target=28
const {page,act,choice,snapshot,start,offline,state,finish,download,log,workers}=await launch('large')
let failed=true
try {
  await start()
  await offline()
  const records=async()=>(await state()).filter(t=>t.queued)
  const initial=await records()
  const t=initial[0]
  assert.ok(t.name==='control-180.flac' && t.frames===180*44100 && t.analyzed && t.timings.asr>0)
  assert.ok(initial.every(x=>x.name===t.name && x.size===t.size) && initial.length<=target)
  if (initial.length<target) {
    // Repeated File objects reference the same immutable QA blob. The
    // app still hashes, copies, verifies and stores each independent track.
    const dt=await page.evaluateHandle(async({id,name,n})=>{
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(id)
      const source=await (await dir.getFileHandle('source')).getFile()
      const transfer=new DataTransfer()
      for(let i=0;i<n;++i) transfer.items.add(new File([source],name,{type:'audio/flac'}))
      return transfer
    },{id:t.id,name:t.name,n:target-initial.length})
    await page.dispatchEvent('.queue','drop',{dataTransfer:dt})
    await dt.dispose()
    await page.waitForFunction(n=>document.querySelectorAll('.track-row').length===n && !document.querySelector('.track-row.active'),target,{timeout:210000})
  }
  if(await page.locator('[data-action=start]:enabled').count()) {
    await act('start')
    await page.waitForFunction(n=>document.querySelectorAll('.review-btn').length===n && !document.querySelector('[data-action=pause]'),target,{timeout:600000})
  }
  const list=await records()
  assert.equal(list.length,target)
  assert.ok(list.every(v=>v.fingerprint===t.fingerprint && v.analyzed && v.marks.length===t.marks.length))
  assert.ok(list.slice(1).every(v=>v.timings.reuse!=null))
  assert.ok(!workers.some(path=>/asr\.worker|demucs\.worker/.test(path)))
  log(target,'independent copies ready')
  async function begin() {
    await act('zip')
    await page.waitForSelector('[data-choice=all],[data-choice=parts]')
    if (await page.locator('[data-choice=all]').count()) await choice('all')
    await page.waitForSelector('[data-choice=parts]')
  }
  // Retain Chrome's real FileSystemWritableFileStream and real zip.js.
  // Only selection of the destination is automated, using an OPFS handle.
  await page.evaluate(()=>{
    window.showSaveFilePicker=async options=>{
      if(!options.suggestedName.endsWith('.zip')) throw Error('Invalid request')
      return (await navigator.storage.getDirectory()).getFileHandle('large-direct.zip',{create:true})
    }
  })
  await begin()
  await snapshot('options',false)
  const startZip=Date.now()
  await choice('direct')
  await page.waitForSelector('#modal[open] [data-action=stop]')
  await page.waitForSelector('#modal[open]',{state:'detached',timeout:450000})
  const bytes=await page.evaluate(async()=>{
    const handle=await (await navigator.storage.getDirectory()).getFileHandle('large-direct.zip')
    return (await handle.getFile()).size
  })
  assert.ok(bytes>2e8)
  const encoded=await records()
  const before=workers.length
  assert.ok(encoded.every(row=>row.exported?.revision===row.revision && row.exported.bytes>7200000))
  log('streamed ZIP',bytes,'bytes',Date.now()-startZip,'ms')
  await download('full.zip',()=>page.evaluate(async()=>{
    const h=await (await navigator.storage.getDirectory()).getFileHandle('large-direct.zip')
    const a=document.createElement('a')
    a.download='direct.zip'
    a.href=URL.createObjectURL(await h.getFile())
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  }),90000)
  await begin()
  await download('part1.zip',()=>choice('parts'),160000)
  await snapshot('next',false)
  await download('part2.zip',()=>choice('continue'),100000)
  assert.ok(!workers.slice(before).some(w=>w.includes('encode.worker')))
  const after=await records()
  assert.deepEqual(after.map(v=>v.exported),encoded.map(v=>v.exported))
  log('two parts, no repeated MP3 encoding')
  failed=false
} finally {await finish(failed)}
