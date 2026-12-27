import test from 'node:test'
import assert from 'node:assert/strict'
import {connectModel} from '../src/engine/connect.ts'
const noDelay=async()=>{}
const url='https://invalid.invalid/one-model'
test('Only reconnect on transient errors before receiving the file, preserving privacy options',async t=>{
  const steps=[],waits=[]
  let requests=0
  t.mock.method(globalThis,'fetch',async(u,o)=>{
    assert.equal(u,url)
    assert.equal(o.credentials,'omit')
    assert.equal(o.referrerPolicy,'no-referrer')
    assert.ok(o.signal && !o.signal.aborted)
    if(++requests===1)throw new TypeError('Failed to fetch')
    if(requests===2)return new Response('unavailable',{status:502})
    return new Response('complete')
  })
  const stream=await connectModel(url,{credentials:'omit',referrerPolicy:'no-referrer'},s=>steps.push(s),async n=>waits.push(n))
  assert.equal(await new Response(stream).text(),'complete')
  assert.deepEqual(steps,[1,2])
  assert.deepEqual(waits,[1200,3000])
})
test('Limit failed handshakes and never retry expired, missing or throttled model URLs automatically',async t=>{
  let status=500
  const spy=t.mock.method(globalThis,'fetch',async()=>new Response('error',{status}))
  await assert.rejects(connectModel(url,{},()=>{},noDelay),/HTTP 500/)
  assert.equal(spy.mock.callCount(),3)
  for(status of [403,404,429]) {
    const n=spy.mock.callCount()
    await assert.rejects(connectModel(url,{},()=>assert.fail(),noDelay),new RegExp('HTTP '+status))
    assert.equal(spy.mock.callCount(),n+1)
  }
})
