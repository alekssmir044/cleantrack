// Desktop smoke test. Use a matching preinstalled Playwright / WebKit pair.
// This is an isolated browser context and never opens an existing profile.
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const pw=process.env.PLAYWRIGHT_MODULE
const {webkit}=await import(pw?pathToFileURL(resolve(pw)).href:'playwright')
const binary=process.env.WEBKIT_BINARY
const options={headless:true,...(binary?{executablePath:binary}:{})}
const out=resolve('test-output')
await mkdir(out+'/visual',{recursive:true})
const base='http://127.0.0.1:4173/'
const browser=await webkit.launch(options)
let privateStorage
try {
  const incognito=await browser.newPage({viewport:{width:1440,height:900}})
  await incognito.goto(new URL('#queue',base).href)
  await incognito.waitForSelector('h1')
  privateStorage=await incognito.evaluate(async()=>{try{await navigator.storage.getDirectory();return true}catch{return false}})
  if(!privateStorage){
    assert.match(await incognito.locator('[role=alert]').innerText(),/хранилище.*без приватного режима/)
    assert.equal(await incognito.locator('[data-action=install]').count(),0)
    await incognito.screenshot({path:out+'/visual/webkit-private.png'})
    console.log('Private profile with refused OPFS detected before import')
  }
}finally{await browser.close()}
const ctx=await webkit.launchPersistentContext(await mkdtemp(out+'/wk-'),{...options,
  locale:'ru-RU',viewport:{width:1440,height:900},acceptDownloads:true})
const page=ctx.pages()[0]??await ctx.newPage()
const issues=[],paths=[]
page.setDefaultTimeout(25000)
ctx.on('request',req=>{
  const u=new URL(req.url())
  if(u.protocol==='blob:' || u.protocol==='data:')return
  if(u.origin!==new URL(base).origin || !['HEAD','GET'].includes(req.method())) issues.push(u.origin)
  paths.push(u.pathname)
})
page.on('pageerror',err=>{console.log('Page error',err.message);issues.push(err.message)})
page.on('console',msg=>{if(msg.type()==='error')console.log('Error',msg.text().slice(0,160))})
const act=id=>page.locator('[data-action="'+id+'"]').first().click()
const shot=id=>page.screenshot({path:out+'/visual/webkit-'+id+'.png',fullPage:false})
try{
  await page.goto(new URL('#queue',base).href)
  await page.waitForSelector('h1')
  const features=await page.evaluate(()=>({
    browser:navigator.userAgent,crossOriginIsolated,workers:!!window.Worker,compression:!!window.CompressionStream,
    streams:!!window.FileSystemFileHandle?.prototype?.createWritable,opfs:!!navigator.storage.getDirectory,locks:!!navigator.locks,
    serviceWorker:!!navigator.serviceWorker,cache:!!window.caches
  }))
  console.log(features)
  await shot('welcome')
  await act('help')
  assert.match(await page.locator('#modal').innerText(),/M4A/)
  await act('close-modal')
  await act('dictionary')
  await page.locator('#custom-word').fill('Фонарь')
  await page.locator('#custom-word').press('Enter')
  await page.waitForSelector('.custom-list li')
  await act('close-modal')
  await page.locator('#audio-files').setInputFiles(['.work/m4a/alac-1.m4a','qa/mono-short.mp3','qa/stereo-44100.flac'])
  await page.waitForFunction(()=>document.querySelectorAll('.track-row').length===3 && !document.querySelector('.track-row.active'))
  await shot('queue')
  console.log((await page.locator('.track-list').innerText()).slice(0,290))
  assert.equal(await page.locator('.row-hint.fail').count(),0)
  assert.equal(await page.locator('[data-action=start]').isEnabled(),true)
  await page.reload()
  await page.waitForSelector('.track-row')
  assert.equal(await page.locator('.track-row').count(),3)
  await page.locator('nav a[href="#history"]').click()
  await page.waitForSelector('.history-row')
  assert.equal(await page.locator('.history-row').count(),3)
  assert.match(await page.locator('body').innerText(),/alac-1\.m4a/i)
  await shot('history')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth),true)
  assert.deepEqual(issues,[])
  console.log('PASS WebKit desktop UI, 3 imports, OPFS and history after reload, paths',paths.length)
  const result={features,imports:3,reloaded:true,privateStorage,issues,paths}
  await writeFile(out+'/webkit.json',JSON.stringify(result,null,2))
  if(process.env.WEBKIT_AUDIO) {
    await page.locator('nav a[href="#queue"]').click()
    // Keep only the ALAC control for the optional WebKit compute test.
    for(let i=0;i<2;i++){
      await page.locator('.track-row [data-action=toggle-queue]').last().click()
      await page.waitForFunction(n=>document.querySelectorAll('.track-row').length===n,2-i)
    }
    await act('install')
    await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы') ||
      document.querySelector('.setup [data-action="models"]'),null,{timeout:160000})
    assert.match(await page.locator('.model-status').innerText(),/готовы/)
    console.log('Local models ready')
    const before=Date.now()
    await act('start')
    await page.waitForSelector('.review-btn:enabled,.row-hint.fail',{timeout:260000})
    assert.equal(await page.locator('.row-hint.fail').count(),0)
    result.analysisMs=Date.now()-before
    await act('review')
    await page.waitForSelector('#wave')
    assert.equal(await page.locator('#method').evaluate(el=>el.offsetHeight),40)
    await shot('editor')
    assert.match(await page.locator('#mark-list').innerText(),/Фонарь/i)
    const ready=page.waitForEvent('download',{timeout:100000})
    await act('download')
    if(await page.locator('[data-choice=all]').count()) await page.locator('[data-choice=all]').click()
    const file=await ready
    await file.saveAs(out+'/webkit-alac.mp3')
    assert.equal(await file.failure(),null)
    assert.deepEqual(issues,[])
    result.exported=true
    await writeFile(out+'/webkit.json',JSON.stringify(result,null,2))
    console.log('WebKit real ALAC, Demucs, Whisper, editor and MP3',result.analysisMs,'ms')
  }
}catch(e){
  console.log((await page.locator('body').innerText()).slice(0,930))
  await shot('failure')
  throw e
}finally{await ctx.close()}
