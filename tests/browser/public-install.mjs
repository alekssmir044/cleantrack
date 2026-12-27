// Optional first preparation in a clean, empty test profile at a second
// loopback origin with no .models mirror. Never imports audio.
import {launch,base,out} from './chrome.mjs'
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

assert.equal(process.env.PUBLIC_MODELS,'1','This test downloads the pinned 678 MB profile. Explicitly enable PUBLIC_MODELS=1.')
assert.equal(base,'http://127.0.0.1:4192/','Use the separate unpacked release server with no model mirror')
const assets=JSON.parse(await readFile('src/engine/assets.json'))
const requests=[]
const allowed=new Set(assets.map(f=>f.url))
const reconnect=process.env.RECONNECT==='1'
const label=reconnect?'public-retry':'public-install'
const selected=assets.find(f=>f.path==='preprocessor_config.json')
let reset=false
let installing=false
function allowInstallRequest(req) {
  if (!installing || req.method()!=='GET' || req.postData()!==null) return false
  let root=req
  while(root.redirectedFrom()) root=root.redirectedFrom()
  const url=new URL(req.url())
  return allowed.has(root.url()) && url.protocol==='https:' && /^(?:[a-z0-9-]+\.)*(?:huggingface\.co|hf\.co)$/.test(url.hostname)
}
const {ctx,page,act,start,offline,state,snapshot,finish,log}=await launch(label,{
  allowInstallRequest(req){
    if (!allowInstallRequest(req)) return false
    const site=new URL(req.url()).hostname
    const index=assets.findIndex(a=>a.url===req.url())
    requests.push({site,index})
    log('model request',site,index>=0?assets[index].path:'redirect')
    return true
  }
})
let failed=true
try {
  await start()
  assert.equal((await state()).length,0)
  if(reconnect) {
    // Only the disposable public-install profile at the isolated origin.
    // Re-fetch one 339 byte JSON file and leave all heavy weights intact.
    assert.ok(process.env.PROFILE)
    const count=await page.evaluate(async sha=>{
      const cache=await caches.open('cleantrack-models-v1')
      await cache.delete('/_weights/'+sha)
      return (await cache.keys()).length
    },selected.sha256)
    assert.equal(count,assets.length-1)
    await page.reload()
    await page.waitForSelector('.setup')
  }
  assert.ok(!await page.locator('.model-status').innerText().then(s=>s.includes('готовы')))
  await ctx.route('**/*',route=>{
    const req=route.request()
    if(new URL(req.url()).origin===new URL(base).origin)return route.continue()
    if(allowInstallRequest(req)){
      if(reconnect && req.url()===selected.url && !reset) {
        reset=true
        return route.abort('connectionreset')
      }
      return route.continue()
    }
    return route.abort('blockedbyclient')
  })
  const before=Date.now()
  installing=true
  await act('install')
  if(reconnect) {
    await page.waitForFunction(()=>document.querySelector('.install-state')?.textContent.includes('Повторяем подключение'))
    const message=await page.locator('.install-state').first().innerText()
    assert.ok(message.replace(/\s+/g,' ').includes('осталось '+selected.bytes+' Б'),message)
    log('unrounded remaining bytes',selected.bytes)
    await snapshot('connecting',false)
  }
  await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы') ||
    document.querySelector('.setup [data-action="models"]'),null,{timeout:720000})
  installing=false
  const elapsed=Date.now()-before
  assert.match(await page.locator('.model-status').innerText(),/готовы/)
  log('public install ms',elapsed)
  await offline()
  await act('models')
  await act('verify-models')
  await page.waitForSelector('#modal[open]',{state:'detached',timeout:120000})
  const verified=await page.evaluate(async list=>{
    const cache=await caches.open('cleantrack-models-v1')
    const found=[]
    for(const f of list) {
      const item=await cache.match('/_weights/'+f.sha256)
      if(!item || item.headers.get('X-Verified-SHA256')!==f.sha256 ||
           +item.headers.get('Content-Length')!==f.bytes) throw Error(f.path)
      await item.body?.cancel()
      found.push(f.path)
    }
    return found
  },assets)
  assert.equal(verified.length,8)
  const indices=requests.map(r=>r.index).filter(n=>n>=0)
  assert.ok(indices.length>0)
  if(reconnect) {
    assert.ok(reset)
    assert.ok(indices.length>=2 && indices.every(i=>assets[i].url===selected.url))
  }
  await snapshot('verified',false)
  await writeFile(out+'/'+label+'.json',JSON.stringify({elapsed,requests,verified,reset},null,2))
  log('offline disk verification passed',verified.length,'models and related files')
  failed=false
} finally {await finish(failed)}
