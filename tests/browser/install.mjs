import {launch,out} from './chrome.mjs'
import {readFile,mkdir,writeFile,mkdtemp} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
if (process.env.PROFILE) throw Error('Run using a disposable test profile only')
const {page,ctx,start,finish,snapshot,offline,log,act}=await launch('install')
let failed=true
try {
  await start()
  await act('install')
  await page.waitForSelector('.install-progress')
  await page.waitForFunction(()=>+document.querySelector('.install-progress').value>3000000)
  await snapshot('progress')
  await act('stop')
  await page.waitForFunction(()=>document.querySelector('.install-state')?.textContent.includes('остановлена'))
  log('cancelled')
  await snapshot('cancelled')
  await offline()
  await act('models')
  await page.locator('#model-folder').setInputFiles(resolve(process.env.MODELS||'.models'))
  await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы') ||
    document.querySelector('#modal .install-state')?.textContent.includes('отклонён'),undefined,{timeout:50000})
  const info=await page.evaluate(async()=>{
    const store=await caches.open('cleantrack-models-v1')
    const keys=await store.keys()
    return Promise.all(keys.map(async key=>{
      const r=await store.match(key)
      return [r.headers.get('X-Verified-SHA256'),Number(r.headers.get('Content-Length'))]
    }))
  })
  const assets=JSON.parse(await readFile('src/engine/assets.json','utf8'))
  assert.deepEqual(info.sort(),assets.map(f=>[f.sha256,f.bytes]).sort())
  log('local offline directory verified',info.length)
  await act('models')
  await snapshot('ready')
  await act('close-modal')
  const last=assets.at(-1)
  await page.evaluate(async sha=>{
    const cache=await caches.open('cleantrack-models-v1')
    if (!await cache.delete('/_weights/'+sha)) throw Error('No such test asset')
  },last.sha256)
  await page.reload()
  await page.waitForSelector('.setup')
  const folder=await mkdtemp(join(out,'bad-config-'))
  await mkdir(resolve(folder),{recursive:true})
  await writeFile(join(folder,last.path),Buffer.alloc(last.bytes,65))
  await act('models')
  await page.locator('#model-folder').setInputFiles(folder)
  await page.waitForFunction(()=>document.querySelector('#modal .install-state')?.textContent.includes('отклонён'))
  log('corrupt config blocked',await page.locator('#modal .install-state').innerText())
  await snapshot('rejected')
  assert.equal(await page.evaluate(async()=>(await (await caches.open('cleantrack-models-v1')).keys()).length),assets.length-1)
  await page.locator('#model-folder').setInputFiles(resolve(process.env.MODELS||'.models'))
  await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы'))
  await page.reload()
  await page.waitForSelector('.model-status')
  assert.match(await page.locator('.model-status').innerText(),/готовы/)
  // Deliberately corrupt one disposable model record while retaining the
  // original length and verification headers. No real user cache is touched.
  await page.evaluate(async({sha256,bytes})=>{
    const cache=await caches.open('cleantrack-models-v1')
    const key='/_weights/'+sha256
    const saved=await cache.match(key)
    await cache.put(key,new Response(new Uint8Array(bytes),{headers:saved.headers}))
  },last)
  await act('models')
  await page.locator('#modal [data-action=verify-models]').click()
  await page.waitForFunction(()=>document.querySelector('#modal .install-state')?.textContent.includes('не прошёл проверку'),null,{timeout:40000})
  log('cached content tampering detected without network')
  await page.locator('#model-folder').setInputFiles(resolve(process.env.MODELS||'.models'))
  await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы'))
  await act('models')
  await page.locator('#modal [data-action=verify-models]').click()
  await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('прошли проверку SHA-256'),null,{timeout:40000})
  const other=await ctx.newPage()
  await other.goto(page.url())
  await other.waitForSelector('[role=alert]')
  assert.match(await other.locator('body').innerText(),/уже открыт/)
  await other.close()
  log('resumed, persisted and second tab blocked')
  failed=false
} finally {await finish(failed)}
