// Requires the separate long-aac profile from long.mjs. Tests manual
// decisions at the true end of an AAC track whose length rounds to 180 s.
import {launch,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
assert.ok(process.env.PROFILE,'Supply the disposable three-minute AAC test profile')
const {page,act,choice,snapshot,start,offline,state,download,log,workers,finish}=await launch('review-end')
let failed=true
try {
  await start()
  await offline()
  const records=await state()
  assert.equal(records.length,1)
  const [before]=records
  assert.ok(before.analyzed && before.name==='control-180-aac.m4a')
  const rawIndex=before.words.length-1
  const last=before.words[rawIndex]
  assert.ok(last.start<before.frames && last.start>before.frames-44100)
  await act('review')
  await page.waitForSelector('#wave')
  await page.locator('#word-'+rawIndex).click()
  const end=page.locator('#end')
  await end.focus()
  await end.selectText()
  await end.pressSequentially('180,000',{delay:30})
  log('numeric field after entering Russian comma',await end.inputValue())
  assert.equal(Number(await end.inputValue()),180)
  await end.press('Enter')
  assert.notEqual(await end.getAttribute('aria-invalid'),'true')
  await page.locator('#method').selectOption('beep')
  await act('cut')
  await page.waitForFunction(()=>document.querySelector('#save-state')?.textContent==='Сохранено')
  const [changed]=await state()
  const edited=changed.marks.find(m=>m.word===rawIndex)
  assert.ok(edited && edited.method==='beep' && edited.decision==='cut')
  assert.ok(edited.start>=0 && edited.start<edited.end)
  assert.equal(edited.end,before.frames)
  assert.ok(changed.revision>changed.exported.revision)
  await snapshot('bounded',false)
  await act('undo')
  await page.waitForFunction(()=>document.querySelector('#save-state')?.textContent==='Сохранено')
  const [reverted]=await state()
  assert.deepEqual(reverted.marks,before.marks)
  assert.ok(reverted.revision>changed.revision)
  await download('clean.mp3',async()=>{
    await act('download')
    if(reverted.phase==='review')await choice('all')
  })
  const file=await readFile(out+'/review-end-clean.mp3')
  assert.ok(file.equals(await readFile(out+'/long-aac-clean.mp3')))
  assert.ok(!workers.some(s=>/(asr|demucs)\.worker-/.test(s)))
  assert.equal(workers.filter(s=>s.includes('encode.worker-')).length,1)
  const summary={trackFrames:before.frames,index:rawIndex,rawEnd:last.end,issue:last.issue,
    enteredSeconds:180,range:[edited.start,edited.end],unchangedAfterUndo:true,
    mp3Bytes:file.length,identical:true,workers}
  log('PASS',summary)
  await writeFile(out+'/review-end.json',JSON.stringify(summary,null,2))
  failed=false
} finally { await finish(failed) }
