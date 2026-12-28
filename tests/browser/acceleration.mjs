import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {readFile,readdir} from 'node:fs/promises'
import {base,launch} from './chrome.mjs'

// Hold each initial PCM transfer until the test has attached to the worker or
// inspected the saved checkpoint. Only the app can start a retry or choose CPU.
function observeRuns() {
  const trace=window.trace={runs:[],labels:[]}
  new MutationObserver(()=>{
    const text=document.querySelector('.track-row.active [data-progress-label]')?.innerText
    if (text && text!==trace.labels.at(-1)) trace.labels.push(text)
  }).observe(document.body,{subtree:true,childList:true,characterData:true})
  const send=Worker.prototype.postMessage
  Worker.prototype.postMessage=function(data,...args) {
    if (!data?.input || !Number.isInteger(data.from)) return send.call(this,data,...args)
    const run={from:data.from,blocks:[]}
    trace.runs.push(run)
    this.addEventListener('message',({data:msg})=>{
      if (msg.kind==='init') run.backend=msg.meta.backend
      if (msg.kind==='block') {
        run.blocks.push(msg.completed)
        if (msg.probe) run.probe=msg.probe
      }
      if (msg.kind==='error') run.error=msg.message
    })
    window.releaseInput=()=>{
      delete window.releaseInput
      send.call(this,data,...args)
    }
  }
}

// Executes inside the real Demucs worker, before model initialization.
function injectDeviceLoss() {
  const devices=new WeakMap()
  let active,running=false
  const request=GPUAdapter.prototype.requestDevice
  GPUAdapter.prototype.requestDevice=async function(...args) {
    const device=await request.apply(this,args)
    const {vendor,architecture,description,isFallbackAdapter}=device.adapterInfo||this.info
    devices.set(device.queue,{device,vendor,architecture,description,isFallbackAdapter,submits:0})
    return device
  }
  const submit=GPUQueue.prototype.submit
  GPUQueue.prototype.submit=function(...args) {
    const result=submit.apply(this,args)
    if (running && devices.has(this)) {
      active=devices.get(this)
      active.submits++
    }
    return result
  }
  const send=self.postMessage
  self.postMessage=function(msg,...args) {
    if (msg?.kind==='init') running=true
    // Demucs sends 'block' only after saveVocal has closed the OPFS file.
    if (msg?.kind==='block' && msg.completed===1 && msg.bytes>0 && active) {
      const {device,...probe}=active
      device.destroy()
      msg={...msg,probe:{...probe,bytes:msg.bytes}}
    }
    return send.call(self,msg,...args)
  }
}

async function blockInfo([id,index]) {
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(id)
  const file=await (await dir.getFileHandle('voice-'+index+'.z')).getFile()
  const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
  return {bytes:file.size,modified:file.lastModified,hash:Array.from(new Uint8Array(hash))}
}

const local=new URL(base)
assert.ok(['localhost','127.0.0.1','[::1]'].includes(local.hostname),'Local model mirror required')
if (process.env.PROFILE && existsSync(process.env.PROFILE)) {
  assert.deepEqual(await readdir(process.env.PROFILE),[],'Use a fresh profile')
}
const assets=JSON.parse(await readFile(new URL('../../src/engine/assets.json',import.meta.url)))
for (const asset of assets) {
  const head=await fetch(new URL('/model-files/'+asset.path,local),{method:'HEAD',redirect:'error'})
  assert.ok(head.ok && Number(head.headers.get('content-length'))===asset.bytes,'Missing local '+asset.path)
}

const {page,ctx,start,install,offline,add,act,state,waitForEnd,finish,log}=await launch('acceleration')
let failed=true
try {
  await ctx.route(url=>/^https?:$/.test(url.protocol) && url.origin!==local.origin,route=>route.abort())
  await start()
  assert.equal((await state()).length,0)
  await install()
  await offline()
  await add([process.env.SOURCE||'release/Проверка M4A/До.m4a'])
  await page.waitForSelector('[data-action=start]:enabled')
  await page.evaluate(observeRuns)
  const [worker]=await Promise.all([
    page.waitForEvent('worker',w=>w.url().includes('demucs.worker')),
    act('start')
  ])
  await worker.evaluate(injectDeviceLoss)
  await page.evaluate(()=>window.releaseInput())
  await page.waitForFunction(()=>window.trace.runs.length>1 || document.querySelector('.open-btn,.row-hint.fail'),null,{timeout:240000})
  const [gpu,retry]=await page.evaluate(()=>window.trace.runs)
  log('GPU checkpoint',gpu)
  assert.equal(gpu.backend,'webgpu')
  assert.ok(gpu.probe?.submits>0,'Expected hardware submissions before device loss')
  assert.ok(gpu.probe.vendor && !gpu.probe.isFallbackAdapter)
  assert.doesNotMatch(JSON.stringify(gpu.probe),/swiftshader|llvmpipe|software|lavapipe/i)
  assert.equal(retry?.from,1,'Expected automatic resume at block 2')
  const [checkpoint]=await state()
  assert.equal(checkpoint.vocalBlocks,1)
  assert.equal(checkpoint.backend,'webgpu')
  const saved=await page.evaluate(blockInfo,[checkpoint.id,0])
  assert.equal(saved.bytes,gpu.probe.bytes)

  await page.evaluate(()=>window.releaseInput())
  const [track]=await waitForEnd(300000)
  const {runs,labels}=await page.evaluate(()=>window.trace)
  log('Recovery',runs,labels,track.timings)
  assert.deepEqual(runs.map(r=>[r.backend,r.from,r.blocks]),[['webgpu',0,[1]],['wasm',1,[2]]])
  assert.match(labels.join(' '),/WebGPU.*блок 1 из 2.*CPU.*блок 2 из 2/is)
  assert.equal(track.id,checkpoint.id)
  assert.equal(track.phase,'done')
  assert.equal(track.backend,'mixed')
  assert.equal(track.vocalBlocks,2)
  const second=await page.evaluate(blockInfo,[track.id,1])
  assert.ok(second.bytes>0)
  assert.equal(track.vocalBytes,saved.bytes+second.bytes)
  assert.deepEqual(await page.evaluate(blockInfo,[track.id,0]),saved,'CPU rewrote the GPU checkpoint')
  failed=false
} finally {await finish(failed)}
