// Reopen the disposable 100-file profile after Chrome exits and, if a new
// build is available, a service worker update. No audio or decisions change.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {launch,out} from './chrome.mjs'
assert.ok(process.env.PROFILE && process.env.REFRESH,'Supply the disposable PROFILE used in unique.mjs, and REFRESH=1')
const manifest=JSON.parse(await readFile('.work/unique/list.json','utf8'))
const {page,act,snapshot,start,offline,state,choice,workers,download,log,finish}=await launch('reopen')
let failed=true
try {
  await start()
  const previous=await state()
  assert.equal(previous.length,100)
  assert.ok(previous.every((t,i)=>t.analyzed && t.sourceReady && t.exported?.revision===t.revision &&
    t.fingerprint===manifest[i].checksum))
  const version=(await readFile('dist/sw.js','utf8')).match(/PREFIX \+ '([0-9a-f]{20})'/)[1]
  const shell=await page.evaluate(async version=>{
    const names=await caches.keys()
    const active='cleantrack-shell-'+version
    const cache=await caches.open(active)
    const assets=await cache.keys()
    const weights=await caches.open('cleantrack-models-v1')
    return {names,assets:assets.length,models:(await weights.keys()).length,active}
  },version)
  assert.ok(shell.names.includes(shell.active))
  assert.equal(shell.names.filter(v=>v.startsWith('cleantrack-shell-')).length,1)
  assert.equal(shell.assets,JSON.parse((await readFile('dist/sw.js','utf8')).match(/const FILES = new Set\((\[.*\])\)/)[1]).length)
  assert.equal(shell.models,8)
  await offline()
  await page.waitForSelector('.track-row')
  assert.equal(await page.locator('.track-row').count(),100)
  const target=previous[50]
  await page.locator('a[href="#history"]').first().click()
  await page.waitForSelector('#search')
  await page.locator('#search').fill(target.name)
  await page.waitForFunction(()=>document.querySelectorAll('.history-row').length===1)
  await snapshot('history',false)
  await act('review',page.locator('.history-row'))
  await page.waitForSelector('#wave')
  assert.equal(await page.locator('.editor-heading h1').innerText(),target.name)
  const pending=target.marks.filter(m=>m.decision==='pending')
  if(pending.length){
    await act('pending-only')
    await page.waitForFunction(n=>document.querySelectorAll('#mark-list .mark-row').length===n,pending.length)
    await page.locator('#mark-list .mark-row').first().click()
  }
  await snapshot('editor',false)
  const res=await page.reload()
  assert.equal(res.fromServiceWorker(),true)
  await page.waitForSelector('#wave')
  await download('saved.mp3',async()=>{
    await act('download')
    if(target.phase==='review')await choice('all')
  })
  const output=await readFile(out+'/reopen-saved.mp3')
  const original=execFileSync('python3',['-c',[
    'import zipfile,sys',
    'z=zipfile.ZipFile(sys.argv[1])',
    'sys.stdout.buffer.write(z.read([n for n in z.namelist() if n.endswith(".mp3")][50]))',
  ].join('\n'),out+'/unique-results.zip'])
  assert.deepEqual(output,original)
  const saved=await state()
  assert.equal(saved.length,100)
  for(const [i,t] of saved.entries()){
    assert.deepEqual(t.marks,previous[i].marks)
    assert.deepEqual(t.exported,previous[i].exported)
    assert.deepEqual(t.timings,previous[i].timings)
  }
  assert.ok(workers.every(w=>!/(demucs|asr|encode|install)\.worker-/.test(w)),String(workers))
  const result={shell,tracks:saved.length,unchanged:saved.length,selected:51,
    pending:pending.length,byteMatch:true,bytes:output.length,workers}
  log('PASS',result)
  await writeFile(out+'/reopen.json',JSON.stringify(result,null,2))
  failed=false
} finally { await finish(failed) }
