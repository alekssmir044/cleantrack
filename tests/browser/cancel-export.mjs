// Run on large.mjs's disposable profile, after both parts were verified.
import {launch,out} from './chrome.mjs'
import {writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,act,choice,snapshot,start,offline,state,finish,download,log,workers}=await launch('cancel-export')
let failed=true
try {
  await start()
  await offline()
  const records=async()=>(await state()).filter(t=>t.queued)
  const list=await records()
  assert.equal(list.length,28)
  assert.ok(list.every(v=>v.name==='control-180.flac' && v.exported?.revision===v.revision))
  const temporary=()=>page.evaluate(async()=>{
    const root=await navigator.storage.getDirectory()
    let dir
    try {dir=await root.getDirectoryHandle('archives')}
    catch(e){if(e.name==='NotFoundError')return [];throw e}
    const result=[]
    for await(const [name,value] of dir) if(value.kind==='file')result.push(name)
    return result.sort()
  })
  const before=await temporary()
  const downloads=[]
  page.on('download',d=>downloads.push(d.suggestedFilename()))
  async function begin(){
    await act('zip')
    await page.waitForSelector('[data-choice=all],[data-choice=parts]')
    if (await page.locator('[data-choice=all]').count()) await choice('all')
    await page.waitForSelector('[data-choice=parts]')
  }
  async function cancel(){
    await page.waitForFunction(()=>document.querySelector('#modal[open] [data-job]')?.value>.04)
    await act('stop',page.locator('#modal'))
    await page.waitForSelector('#modal[open]',{state:'detached',timeout:45000})
    await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('отменено'))
    await page.waitForTimeout(100)
    assert.deepEqual(downloads,[])
    assert.deepEqual((await records()).map(t=>t.exported),list.map(t=>t.exported))
    assert.deepEqual((await temporary()).filter(n=>!before.includes(n)),[])
  }
  await begin()
  await choice('parts')
  await cancel()
  await snapshot('aborted',false)
  log('cancelled OPFS ZIP, no live temporary or download')
  await page.evaluate(async()=>{
    const handle=await (await navigator.storage.getDirectory()).getFileHandle('cancel-test.zip',{create:true})
    const dest=await handle.createWritable()
    await dest.write('untouched test destination')
    await dest.close()
    window.showSaveFilePicker=async()=>handle
  })
  await begin()
  await choice('direct')
  await cancel()
  const sentinel=await page.evaluate(async()=>{
    const dir=await navigator.storage.getDirectory()
    const f=await (await dir.getFileHandle('cancel-test.zip')).getFile()
    return f.size>64?'overwritten':f.text()
  })
  assert.equal(sentinel,'untouched test destination')
  log('cancelled direct ZIP without changing destination')
  await begin()
  await download('first.zip',()=>choice('parts'),160000)
  await download('last.zip',()=>choice('continue'),100000)
  assert.ok(!workers.some(w=>w.includes('encode.worker')))
  assert.deepEqual((await records()).map(t=>t.exported),list.map(t=>t.exported))
  assert.equal(downloads.length,2)
  log('successfully retried both parts from existing MP3s')
  await writeFile(out+'/cancel-export.json',JSON.stringify({cancelled:2,unchangedDestination:true,
    temporaryFilesLeft:0,reusedMp3:list.length,parts:downloads},null,2))
  failed=false
}finally{await finish(failed)}
