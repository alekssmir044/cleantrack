import assert from 'node:assert/strict'
import { readFile,writeFile } from 'node:fs/promises'
import { launch,out,speech } from './chrome.mjs'

const count=Number(process.env.COUNT||100), label=process.env.LABEL||'stress'
const tone=await readFile('qa/mono-short.mp3')
const voice=await readFile(speech)
const valid=Array.from({length:count},(_,i)=>[0,Math.floor(count/2),count-1].includes(i)?
  {name:'Голос.flac',mimeType:'audio/flac',buffer:voice}:
  {name:'Монофонический сигнал.mp3',mimeType:'audio/mpeg',buffer:tone})
// Six different sources, including three distinct spoken clips. The
// other inputs exercise exact duplicate reuse and safe naming.
if (count<12) throw Error('COUNT must be at least 12')
valid[1]={name:'Контрольный сигнал.flac',mimeType:'audio/flac',buffer:await readFile('qa/stereo-44100.flac')}
valid[2]={name:'Контрольный сигнал.mp3',mimeType:'audio/mpeg',buffer:await readFile('qa/stereo-48000.mp3')}
valid[Math.floor(count/2)].buffer=await readFile(process.env.SPEECH6||'.work/speech6.flac')
valid[count-1].buffer=await readFile(process.env.SPEECH11||'.work/speech11.flac')
const files=valid.slice()
files.splice(2,0,{name:'Повреждён.mp3',mimeType:'audio/mpeg',buffer:Buffer.from('bad')})
files.splice(count-2,0,{name:'Пустой.flac',mimeType:'audio/flac',buffer:Buffer.alloc(0)})
const {page,act,choice,snapshot,start,install,offline,add,dictionary,state,finish,download,log}=await launch(label)
let failed=true
try {
  await start()
  await install()
  await dictionary()
  await offline()
  if (!(await state()).length) await add(files)
  await page.waitForFunction(count=>document.querySelectorAll('.track-row').length===count && !document.querySelector('.track-row.active'),files.length,{timeout:120000})
  assert.equal((await state()).filter(t=>t.sourceReady).length,files.length-1)
  await snapshot('import',false)
  const t0=Date.now(),samples=[]
  if (await page.locator('[data-action=start]:enabled').count()) await act('start')
  let previous=-1,changed=Date.now()
  for (;;) {
    const stats=await page.evaluate(async()=>{
      const rows=[...document.querySelectorAll('.track-row')]
      return {
        running:!!document.querySelector('[data-action=pause]'),
        complete:document.querySelectorAll('.review-btn').length, errors:document.querySelectorAll('.row-hint.fail').length,
        index:rows.findIndex(r=>r.classList.contains('active')),
        heap:performance.memory?.usedJSHeapSize, bytes:(await navigator.storage.estimate()).usage
      }
    })
    if (stats.complete!==previous) {
      previous=stats.complete
      changed=Date.now()
      const sec=+( (Date.now()-t0)/1000 ).toFixed(2)
      samples.push({sec,...stats})
      log('complete',previous,'of',count,'errors',stats.errors,'heap MB',Math.round(stats.heap/1e6),'total s',sec)
      await writeFile(out+'/'+label+'-memory.json',JSON.stringify(samples,null,2))
      if (previous===5 || previous===count-1) await snapshot('active-'+previous,false)
    }
    if (!stats.running && stats.complete+stats.errors===files.length) break
    if (Date.now()-changed>420000) throw Error('More than seven minutes without completing a short track')
    await page.waitForTimeout(700)
  }
  const elapsed=Date.now()-t0
  const tracks=await state()
  const analyzed=tracks.filter(t=>t.analyzed)
  log('analyzed',analyzed.length,'wall ms',elapsed,'failures',tracks.filter(t=>t.phase==='error').map(t=>t.failures))
  assert.equal(analyzed.length,count)
  assert.equal(tracks.filter(t=>t.phase==='error').length,2)
  assert.equal(analyzed.filter(t=>t.timings.demucs>0).length,6)
  assert.equal(analyzed.filter(t=>t.timings.reuse!=null).length,count-6)
  assert.equal(new Set(analyzed.map(t=>t.fingerprint)).size,6)
  const recognized=analyzed.filter(t=>t.timings.asr>0)
  assert.equal(recognized.length,3)
  assert.deepEqual(recognized.map(t=>t.marks.filter(m=>m.decision==='cut').length),[2,1,2])
  await snapshot('completed',false)
  await download('results.zip',async()=>{
    await act('zip')
    await snapshot('warning',false)
    await choice('all')
  },240000)
  const exported=await state()
  assert.equal(exported.filter(t=>t.exported?.revision===t.revision).length,count)
  await writeFile(out+'/'+label+'-timings.json',JSON.stringify({elapsed,tracks:exported.map(({phase,timings,frames,channels,revision,exported,vocalBlocks,issues})=>({phase,timings,frames,channels,revision,exported,vocalBlocks,issues}))},null,2))
  await page.reload()
  await page.waitForSelector('.track-row')
  assert.equal(await page.locator('.track-row').count(),count+2)
  assert.equal(await page.locator('.review-btn').count(),count)
  failed=false
} finally {await finish(failed)}
