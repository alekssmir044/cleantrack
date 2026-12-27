import {launch,out} from './chrome.mjs'
import {execFileSync} from 'node:child_process'
import {mkdir,readFile,writeFile,mkdtemp,rm} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {SR} from '../../src/engine/runtime.ts'
import {windowCount} from '../../src/audio/windows.ts'
const seconds=180
const aac=process.env.AAC_48==='1'
const continuous=process.env.CONTINUOUS==='1'
const stop=process.env.STOP_UTC?Date.parse(process.env.STOP_UTC):Infinity
const label=process.env.LABEL||(aac?'long-aac':'long')
await mkdir(out,{recursive:true})
const inputFile=aac?'control-180-aac.m4a':'control-180.flac'
const fixture=out+'/'+inputFile
const command=['-v','error','-y','-stream_loop','5','-i','.work/speech35.flac','-t',String(seconds),'-map_metadata','-1']
if(aac){
  const folder=await mkdtemp(out+'/long-aac-source-')
  const source=folder+'/test.wav'
  try{
    execFileSync('ffmpeg',[...command,'-ar','48000','-c:a','pcm_s24le',source])
    await rm(fixture,{force:true})
    execFileSync('afconvert',['-f','m4af','-d','aac','-b','224000',source,fixture])
    const meta=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',fixture])).streams[0]
    assert.equal(meta.codec_name,'aac')
    assert.equal(meta.sample_rate,'48000')
    assert.equal(meta.channels,2)
  }finally{await rm(folder,{recursive:true,force:true})}
}else execFileSync('ffmpeg',[...command,fixture])
const {page,act,choice,snapshot,start,install,offline,add,dictionary,state,finish,download,log}=await launch(label)
const labels=JSON.parse(await readFile('.work/labels.json','utf8')).filter(w=>w[2]==='Фонарь.')
const expected=Array.from({length:6},(_,i)=>labels.map(([a,b])=>[a+i*35,b+i*35])).flat().filter(([a,b])=>b<=seconds)
let failed=true
try {
  await start()
  await install()
  await dictionary()
  await offline()
  if (!(await state()).length) await add([fixture])
  const t0=Date.now()
  let previous='',pausedVoice=!!process.env.CONTINUE,pausedAsr=!!process.env.CONTINUE
  if (await page.locator('[data-action=start]').count()) await act('start')
  let track
  while (Date.now()-t0<2700000) {
    await page.waitForTimeout(1200)
    track=(await state())[0]
    const tag=track.phase+' '+track.vocalBlocks+' / '+windowCount(track.frames)+' '+track.parts.length+' / '+track.partCount
    if (tag!==previous) {
      log(tag,'heap MB',await page.evaluate(()=>Math.round(performance.memory.usedJSHeapSize/1e6)))
      previous=tag
    }
    if (track.analyzed) break
    if (track.error) throw Error(track.error)
    const voice=!pausedVoice && track.phase==='separate' && track.vocalBlocks>=3
    const asr=!pausedAsr && track.phase==='asr' && track.parts.length>=1
    if (Date.now()>stop) {
      await act('pause')
      await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('На паузе'))
      throw Error('Paused at test time limit. Resume the same test profile with CONTINUE=1.')
    }
    if (!continuous && (voice || asr)) {
      if (voice) pausedVoice=true
      if (asr) pausedAsr=true
      await act('pause')
      await page.waitForFunction(()=>document.querySelector('.row-status')?.textContent.includes('На паузе'))
      assert.equal(await page.locator('[data-action=download]').count(),0)
      const saved=(await state())[0]
      await snapshot(voice?'paused-voice':'paused-words',false)
      await page.reload()
      await page.waitForSelector('.track-row')
      const restored=(await state())[0]
      assert.equal(restored.phase,'paused')
      assert.equal(restored.vocalBlocks,saved.vocalBlocks)
      assert.deepEqual(restored.parts,saved.parts)
      assert.deepEqual(restored.timings,saved.timings)
      if (asr) {
        await act('review',page.locator('.track-row').first())
        await page.waitForSelector('#wave')
        assert.equal(await page.locator('[data-action=download]').isDisabled(),true)
        await snapshot('partial',false)
        await page.locator('a[href="#queue"]').first().click()
        await page.waitForSelector('.track-row')
      }
      log('verified checkpoint',saved.vocalBlocks,saved.parts.length)
      await act('start')
    }
  }
  assert.ok(track.analyzed && track.timings.demucs>0 && track.timings.asr>0)
  assert.equal(track.name,inputFile)
  assert.equal(track.channels,2)
  assert.ok(Math.abs(track.frames-SR*seconds)<=(aac?1:0),'Unexpected decoded length')
  assert.equal(track.vocalBlocks,windowCount(track.frames))
  assert.equal(track.parts.length,track.partCount)
  if(!continuous)assert.ok(pausedVoice && pausedAsr)
  const cuts=track.marks.filter(m=>m.decision==='cut').map(m=>[m.start/SR,m.end/SR])
  const overlap=([a,b],[c,d])=>Math.min(b,d)-Math.max(a,c)>=(b-a)*.75
  const misses=expected.filter(r=>!cuts.some(c=>overlap(r,c)))
  const extra=cuts.filter(c=>!expected.some(r=>overlap(r,c)))
  const partial=expected.filter(([a,b])=>!cuts.some(([c,d])=>c<=a && d>=b))
  const records={inputFile,continuous,frames:track.frames,channels:track.channels,partial,elapsed:Date.now()-t0,expected:expected.length,misses,extra,cuts,timings:track.timings,
    marks:track.marks,issues:track.issues,wordCount:track.words.length,blocks:track.vocalBlocks,parts:track.partCount,vocalBytes:track.vocalBytes}
  log('result',JSON.stringify({...records,cuts:cuts.length,marks:track.marks.length}))
  await writeFile(out+'/'+label+'-analysis.json',JSON.stringify(records,null,2))
  await writeFile(out+'/'+label+'-raw.json',JSON.stringify({words:track.words,parts:track.parts}))
  await act('review',page.locator('.track-row').first())
  await page.waitForSelector('#wave')
  await snapshot('editor',false)
  await act('fit')
  await snapshot('overview',false)
  await download('clean.mp3',async()=>{
    await act('download')
    if (track.phase==='review') await choice('all')
  },150000)
  assert.deepEqual(misses,[])
  assert.deepEqual(extra,[])
  assert.deepEqual(partial,[],'Every labelled interval should fall entirely inside a cut')
  assert.equal(cuts.length,expected.length)
  failed=false
} finally {await finish(failed)}
