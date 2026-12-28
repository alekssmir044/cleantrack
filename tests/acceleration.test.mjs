import test,{afterEach} from 'node:test'
import assert from 'node:assert/strict'
import {acceleration,recordBackend,setAcceleration,withAcceleration} from '../src/engine/acceleration.ts'
import {hardwareAdapter,monitorDevice} from '../src/engine/device.ts'
import {runWorker,WorkerFailure} from '../src/engine/jobs.ts'
import {newTrack} from '../src/domain.ts'

const inject=adapter=>Object.defineProperty(navigator,'gpu',{configurable:true,value:{requestAdapter:async()=>adapter}})
afterEach(()=>{
  delete navigator.gpu
  setAcceleration(true)
})
const signal=new AbortController().signal

test('No WebGPU API or manual disable goes directly to CPU',async()=>{
  const runs=[]
  const run=async backend=>{runs.push(backend)}
  await withAcceleration(signal,run)
  inject({})
  await withAcceleration(signal,run)
  setAcceleration(false)
  await withAcceleration(signal,run)
  assert.deepEqual(runs,['wasm','webgpu','wasm'])
})

test('Reject missing, fallback and software GPU adapters',async()=>{
  for (const adapter of [null,{isFallbackAdapter:true},{info:{isFallbackAdapter:true}},
    {info:{description:'Google SwiftShader'}},{info:{architecture:'llvmpipe'}}]) {
    inject(adapter)
    await assert.rejects(hardwareAdapter(),/WebGPU/)
  }
  const real={info:{vendor:'apple',architecture:'metal-3'}}
  inject(real)
  assert.equal(await hardwareAdapter(),real)
})

test('A pending adapter request in a hidden tab cannot stall the queue',async()=>{
  inject(new Promise(()=>{}))
  await assert.rejects(hardwareAdapter(10),/WebGPU/)
})

test('Retry only once and bypass broken driver for the rest of the batch',async()=>{
  inject({})
  const runs=[]
  const run=async backend=>{
    runs.push(backend)
    if (backend==='webgpu') throw new WorkerFailure('lost')
  }
  await withAcceleration(signal,run)
  assert.ok(acceleration().unavailable)
  await withAcceleration(signal,run)
  assert.deepEqual(runs,['webgpu','wasm','wasm'])
  setAcceleration(true)
  assert.ok(acceleration().active)
  await assert.rejects(withAcceleration(signal,async()=>{throw new WorkerFailure('failed twice')}),/failed twice/)
})

test('Do not retry storage errors, pause or cancellation',async()=>{
  inject({})
  const control=new AbortController()
  let calls=0
  await assert.rejects(withAcceleration(signal,async()=>{calls++;throw Error('disk')}),/disk/)
  await assert.rejects(withAcceleration(control.signal,async()=>{
    calls++
    control.abort()
    throw new WorkerFailure()
  }),{name:'AbortError'})
  await assert.rejects(withAcceleration(control.signal,async()=>{calls++}),{name:'AbortError'})
  assert.equal(calls,2)
  assert.ok(acceleration().active)
})

test('Device loss interrupts pending readback and prevents saving the next block',async()=>{
  const loss=Promise.withResolvers()
  const device=Object.assign(new EventTarget(),{lost:loss.promise})
  const guard=monitorDevice(device)
  assert.equal(await guard(async()=>17),17)
  const pending=guard(()=>new Promise(()=>{}))
  loss.resolve()
  await assert.rejects(pending,/видеокартой/)
  await assert.rejects(guard(async()=>0),/видеокартой/)
})

test('Uncaptured GPU errors reject the ongoing readback',async()=>{
  const device=Object.assign(new EventTarget(),{lost:new Promise(()=>{})})
  const guard=monitorDevice(device)
  await assert.rejects(guard(async()=>{
    device.dispatchEvent(new Event('uncapturederror'))
    return 0
  }),/видеокартой/)
})

test('Only completed blocks contribute to backend history, including legacy CPU blocks',()=>{
  const t=newTrack({name:'sample.m4a',size:10})
  recordBackend(t,'webgpu')
  assert.equal(t.backend,'webgpu')
  t.vocalBlocks++
  recordBackend(t,'wasm')
  assert.equal(t.backend,'mixed')
  recordBackend(t,'webgpu')
  assert.equal(t.backend,'mixed')
  delete t.backend
  recordBackend(t,'webgpu')
  assert.equal(t.backend,'mixed')
})

test('Watchdog kills a stalled worker, disk failure is never flagged as retryable',async()=>{
  let terminated=0
  const worker={terminate(){terminated++},postMessage(){}}
  await assert.rejects(runWorker(worker,{},signal,()=>{},[],10),WorkerFailure)
  for(const inference of [false,true]) {
    const pending=runWorker(worker,{},signal,()=>{},[],1000)
    worker.onmessage({data:{kind:'error',inference,message:'failed'}})
    await assert.rejects(pending,err=>(err instanceof WorkerFailure)===inference)
  }
  assert.equal(terminated,3)
})
