import {launch,out} from './chrome.mjs'
import {writeFile,readFile,mkdir,mkdtemp,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import assert from 'node:assert/strict'

// Batch with repeated names checks deduplication, queue recovery and safe pair naming.
await mkdir('.work',{recursive:true})
const folder=await mkdtemp('.work/batch-')
const control=process.env.SOURCE||'release/Проверка M4A/До.m4a'
const alac=join(folder,'sample.m4a')
execFileSync('ffmpeg',['-v','error','-i',control,'-t','4','-ar','48000','-c:a','alac',alac])
const sample=async(path,name,mimeType)=>({name,mimeType,buffer:await readFile(path)})
const short=await sample('qa/mono-short.mp3','Дубль.mp3','audio/mpeg')
const files=[
  short,
  {name:'Ошибка.m4a',mimeType:'audio/mp4',buffer:Buffer.from('bad m4a data')},
  await sample(alac,'Дубль.M4A','audio/mp4'),
  await sample('qa/stereo-44100.flac','Стерео.flac','audio/flac'),
  await sample('qa/stereo-48000.mp3','Проверка 48 кГц.mp3','audio/mpeg'),
  {name:'Пустой.flac',mimeType:'audio/flac',buffer:Buffer.alloc(0)},
  ...Array.from({length:96},(_,i)=>({...short,name:i%2?'Дубль.mp3':'дубль.MP3'}))
]
const {page,act,snapshot,download,workers,start,install,offline,add,state,finish,log,choice}=await launch('stems-batch')
let failed=true
try {
  await start()
  assert.equal((await state()).length,0)
  await install()
  await offline()
  await add(files)
  await page.waitForSelector('[data-action=start]:enabled')
  await act('start')
  await page.waitForSelector('[data-action=pause]',{timeout:100000})
  await page.waitForFunction(()=>document.querySelectorAll('.open-btn').length>=1,null,{timeout:160000})
  await act('pause')
  await page.waitForSelector('[data-action=start]:enabled')
  await snapshot('paused',false)
  await page.reload()
  await page.waitForSelector('[data-action=start]:enabled')
  await act('start')
  await page.waitForSelector('[data-action=pause]')
  await page.waitForSelector('[data-action=pause]',{state:'detached',timeout:450000})
  const rows=await state()
  const ready=rows.filter(t=>t.phase==='done')
  const reused=rows.filter(t=>t.timings.reuse!=null).length
  log('tracks',rows.length,ready.length,reused,'demucs workers including interrupted',workers.filter(w=>w.includes('demucs.worker')).length)
  assert.equal(ready.length,100)
  assert.equal(reused,96)
  assert.ok(ready.every(t=>!t.marks.length))
  assert.equal(rows.filter(t=>t.phase==='error').length,2)
  assert.equal(ready[0].channels,1)
  assert.equal(ready[1].channels,2)
  assert.equal(ready[1].frames,4*44100)
  assert.equal(ready[2].frames,12*44100)
  assert.equal(ready[3].frames,12*44100)
  await page.selectOption('#format','mp3')
  await snapshot('complete',false)
  await download('all.zip',async()=>{await act('zip');await choice('yes')},240000)
  const summary={jobs:rows.length,ready:ready.length,reused,errors:rows.filter(t=>t.phase==='error').map(t=>t.error),
    samples:ready.slice(0,4).map(t=>({name:t.name,channels:t.channels,frames:t.frames,timings:t.timings})),workers:workers.filter(x=>x.includes('demucs.worker')).length}
  await writeFile(join(out,'stems-batch-summary.json'),JSON.stringify(summary,null,2))
  failed=false
} finally {await rm(folder,{recursive:true,force:true});await finish(failed)}
