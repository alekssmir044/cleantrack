// Observe real Web Audio at the two output gain nodes in a disposable QA tab.
// No microphone or system capture. Do not modify the samples sent to the device.
import {launch,out} from './chrome.mjs'
import {writeFile,copyFile,unlink,constants} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {ctx,page,act,start,state,finish,download,log}=await launch('playback')
let failed=true, ownsTap=false
try {
  // The recorder is a local QA module, not part of the production cache.
  // Chrome's audio worklet requests bypass page routing. Serve this
  // same-origin fixture for the duration of this one integration test.
  await copyFile('tests/browser/output-tap.mjs','dist/qa-output-observer.mjs',constants.COPYFILE_EXCL)
  ownsTap=true
  await ctx.addInitScript(()=>{
    const connect=AudioNode.prototype.connect
    const resume=AudioContext.prototype.resume
    const outputs=[]
    let tap
    const status=window.testAudio={outputs:0,rate:0,blocks:[],times:[],skips:[]}
    AudioNode.prototype.connect=function(...args){
      const result=connect.apply(this,args)
      if(this instanceof GainNode && args[0]===this.context.destination) {
        status.rate=this.context.sampleRate
        status.outputs++
        outputs.push(this)
      }
      return result
    }
    AudioContext.prototype.resume=async function(...args) {
      await resume.apply(this,args)
      if (tap) return
      await this.audioWorklet.addModule('/qa-output-observer.mjs')
      tap=new AudioWorkletNode(this,'output-observer',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2],channelCount:2})
      tap.port.onmessage=({data})=>{
        if ('skip' in data) {status.skips.push(data);return}
        status.blocks.push(data.samples)
        status.times.push(data.frame)
      }
      for(const node of outputs)connect.call(node,tap)
      connect.call(tap,this.destination)
    }
  })
  await start()

  const t=(await state()).find(t=>t.queued && t.frames===35*44100)
  assert.ok(t.analyzed && t.marks.length===4 && t.marks.every(m=>m.decision==='cut'))
  await act('review',page.locator('.track-row[data-track="'+t.id+'"]'))
  await page.waitForSelector('#wave')
  await page.locator('#wave').focus()
  await page.keyboard.press('Home')
  await act('original')
  log('ready for playback')
  const times=[]
  const seconds=()=>page.evaluate(()=>+document.querySelector('#current-time').textContent.split(':')[1].replace(',','.'))
  await act('play')
  await page.waitForTimeout(300)
  log('observer',await page.evaluate(()=>[window.testAudio?.outputs,window.testAudio?.blocks.length,document.querySelector('#toast')?.innerText]))
  for(const [at,cmd] of [[2.3,'result'],[4.9,'original'],[7.25,'result'],[11.5,'play']]) {
    await page.waitForFunction(t=>+document.querySelector('#current-time').textContent.split(':')[1].replace(',','.')>=t,at)
    const pre=await seconds()
    await act(cmd)
    const post=await seconds()
    assert.ok(post>=pre && post<pre+.6)
    times.push({cmd,pre,post})
  }
  await page.waitForTimeout(140)
  const info=await page.evaluate(()=>{
    const {rate,outputs,blocks,times,skips}=window.testAudio
    return {rate,outputs,blocks:blocks.length,skips,startFrame:times[0],endFrame:times.at(-1)}
  })
  // The actual PCM comparison in check-playback.py is authoritative.
  log("delta history",info.skips)
  assert.equal(info.rate,44100)
  assert.equal(info.outputs,2)
  assert.ok(info.blocks>485)
  log('Audio output observed',info,times)
  await download('output.raw',()=>page.evaluate(()=>{
    const a=document.createElement('a')
    a.download='browser-output.raw'
    a.href=URL.createObjectURL(new Blob(window.testAudio.blocks))
    a.click()
    window.testAudio.blocks=[]
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  }))
  // Compare against a separately decoded source in the same browser,
  // and verify that decode independently with FFmpeg (signed 16-bit).
  await download('source.raw',()=>page.evaluate(async id=>{
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(id)
    const file=await (await dir.getFileHandle('source')).getFile()
    const ctx=new OfflineAudioContext(2,1,44100)
    const decoded=await ctx.decodeAudioData(await file.arrayBuffer())
    const left=decoded.getChannelData(0),right=decoded.getChannelData(1)
    const stereo=new Float32Array(2*44100*12)
    for(let i=0;i<stereo.length/2;i++) {
      stereo[2*i]=left[i]
      stereo[2*i+1]=right[i]
    }
    const a=document.createElement('a')
    a.download='browser-source.raw'
    a.href=URL.createObjectURL(new Blob([stereo]))
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),60000)
  },t.id))
  await writeFile(out+'/playback.json',JSON.stringify({info,times},null,2))
  failed=false
} finally {
  if(ownsTap) await unlink('dist/qa-output-observer.mjs')
  await finish(failed)
}
