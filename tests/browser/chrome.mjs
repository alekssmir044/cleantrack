import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
const builtin = join(homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs')
const pw = process.env.PLAYWRIGHT_MODULE || (existsSync(builtin) && builtin)
const {chromium} = await import(pw?pathToFileURL(resolve(pw)).href:'playwright')
export const base=process.env.BASE || 'http://127.0.0.1:4173/'
export const out=resolve('test-output')
export const speech=process.env.SPEECH || '.work/phrase.flac'
export async function launch(label,{allowInstallRequest}={}) {
  await mkdir(join(out,'visual'),{recursive:true})
  const profile=process.env.PROFILE || await mkdtemp(join(out,'chrome-'))
  if (![out,resolve('.work')].some(root=>resolve(profile).startsWith(root+'/'))) throw Error('Disposable test profiles only')
  const ctx=await chromium.launchPersistentContext(profile,{
    channel:'chrome',headless:true,args:['--disable-background-networking','--enable-precise-memory-info'],
    viewport:{width:Number(process.env.WIDTH)||1440,height:900},locale:'ru-RU',acceptDownloads:true
  })
  const page=ctx.pages()[0], origin=new URL(base).origin
  const issues=[], requests=[],workers=[]
  const log=(...a)=>console.log(((Date.now()-t0)/1e3).toFixed(2),...a)
  const t0=Date.now()
  page.setDefaultTimeout(15000)
  page.on('pageerror',err=>{log('page error',err.message);issues.push(err.message)})
  page.on('console',m=>{
    if (m.type()==='error'||m.type()==='warning') log(m.type(),m.text().slice(0,200))
    if (/content security policy/i.test(m.text())) issues.push(m.text().slice(0,150))
  })
  page.on('worker',worker=>{workers.push(new URL(worker.url()).pathname)})
  ctx.on('requestfailed',req=>log('failed request',new URL(req.url()).origin,req.failure()?.errorText))
  ctx.on('request',req=>{
    const url=new URL(req.url())
    if (url.protocol==='data:'||url.protocol==='blob:') return
    if(url.origin!==origin && req.method()==='GET' && allowInstallRequest?.(req)) return
    if (url.origin!==origin || !['HEAD','GET'].includes(req.method())) {
      log('unexpected request',req.method(),url.origin)
      issues.push('Unexpected request to '+url.origin)
    }
    requests.push(url.pathname)
  })
  const act=(id,root=page)=>root.locator('[data-action="'+id+'"]').first().click()
  const choice=id=>page.locator('[data-choice="'+id+'"]').click()
  async function snapshot(id,fullPage=true) {
    await page.evaluate(()=>document.fonts.ready)
    await page.waitForTimeout(140)
    await page.screenshot({path:join(out,'visual',label+'-'+id+'.png'),fullPage})
    const [viewport,actual]=await page.evaluate(()=>[innerWidth,document.documentElement.scrollWidth])
    assert.equal(viewport,actual,'Horizontal overflow')
  }
  async function state() {
    return await page.evaluate(async()=>{
      const db=await new Promise((ok,fail)=>{
        const req=indexedDB.open('cleantrack')
        req.onerror=()=>fail(req.error)
        req.onsuccess=()=>ok(req.result)
      })
      const rows=await new Promise((ok,fail)=>{
        const query=db.transaction('tracks','readonly').objectStore('tracks').getAll()
        query.onsuccess=()=>ok(query.result)
        query.onerror=()=>fail(query.error)
      })
      db.close()
      return rows.sort((a,b)=>a.created-b.created)
    })
  }
  async function download(id,trigger,timeout=60000) {
    const [d]=await Promise.all([page.waitForEvent('download',{timeout}),trigger()])
    await d.saveAs(join(out,label+'-'+id))
    assert.equal(await d.failure(),null)
    log('downloaded',d.suggestedFilename())
  }
  async function start() {
    log('Profile',profile)
    await page.goto(new URL('#queue',base).href)
    await page.waitForSelector('h1',{timeout:30000})
    const info=await page.evaluate(async()=>{
      await navigator.serviceWorker.ready
      return [navigator.userAgent,crossOriginIsolated,navigator.hardwareConcurrency,await caches.keys()]
    })
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==null)
    if (process.env.REFRESH) {
      const updating=await page.evaluate(async()=>{
        const r=await navigator.serviceWorker.getRegistration()
        await r.update()
        return !!r.installing||!!r.waiting
      })
      if (updating) {
        await page.waitForFunction(async()=>{
          const r=await navigator.serviceWorker.getRegistration()
          return !!r.waiting || !r.installing
        })
      }
      // The service worker intentionally waits for every older client to
      // leave. A fixed delay can race activation on a busy machine.
      const current=await ctx.request.get(base)
      const entry=(await current.text()).match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1]
      assert.ok(entry,'Use REFRESH=1 with the production server')
      const isCurrent=()=>page.evaluate(path=>[...document.scripts].some(s=>s.getAttribute('src')===path),entry)
      for (let attempt=0;attempt<4 && !(await isCurrent());attempt++) {
        await page.goto('about:blank')
        await page.waitForTimeout(1200*(attempt+1))
        await page.goto(new URL('#queue',base).href)
        await page.waitForSelector('h1')
        await page.waitForFunction(()=>navigator.serviceWorker.controller!==null)
      }
      assert.ok(await isCurrent(),'Older shell still active. Close other test tabs before retrying.')
      log('verified shell',entry,await page.evaluate(()=>caches.keys()))
    }
    log('Chrome',info)
    assert.equal(info[1],!process.env.SINGLE)
  }
  async function install() {
    if ((await page.locator('.model-status').innerText()).includes('готовы')) return
    const t=Date.now()
    await act('install')
    await page.waitForFunction(()=>document.querySelector('.model-status')?.textContent.includes('готовы') || document.querySelector('.setup [data-action="models"]'),undefined,{timeout:100000})
    assert.match(await page.locator('.model-status').innerText(),/готовы/)
    log('installed ms',Date.now()-t)
  }
  async function offline() {
    await ctx.setOffline(true)
    const resp=await page.reload({waitUntil:'domcontentloaded'})
    assert.equal(resp.fromServiceWorker(),true,'Offline navigation must be served by service worker')
    await page.waitForSelector('h1',{timeout:20000})
    log('offline',await page.evaluate(()=>[!navigator.onLine,!!navigator.serviceWorker.controller,window.crossOriginIsolated]))
    assert.equal(await page.evaluate(()=>navigator.onLine),false)
    assert.equal(await page.evaluate(()=>crossOriginIsolated),!process.env.SINGLE)
  }
  async function add(files) {
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),act('add')])
    await chooser.setFiles(files)
    await page.waitForSelector('.track-row')
  }
  async function dictionary(word='Фонарь') {
    await act('dictionary')
    if (!((await page.locator('.custom-list').allTextContents()).join(' ').toLowerCase().includes(word.toLowerCase()))) {
      await page.locator('#custom-word').fill(word)
      await page.locator('#custom-word').press('Enter')
      await page.waitForSelector('.custom-list li')
    }
    await act('close-modal')
  }
  async function waitForEnd(timeout=200000) {
    await page.waitForSelector('.track-row.active, .review-btn, .row-hint.fail')
    await page.waitForFunction(()=>!document.querySelector('.track-row.active,[data-action=pause],.install-progress') && !!document.querySelector('.review-btn,.row-hint.fail'),null,{timeout})
    const tracks=await state()
    log('states',tracks.map(t=>[t.phase,t.error,t.marks.length]))
    return tracks
  }
  async function finish(failed) {
    if (failed) {
      log('last state',(await page.locator('body').innerText().catch(()=>'' )).slice(0,1200))
      await snapshot('failure',false).catch(()=>{})
    }
    log('network requests',requests.length,'unique URLs',new Set(requests).size,'problems',issues.length)
    await writeFile(join(out,label+'-network.json'),JSON.stringify({requests,workers,issues},null,2))
    await ctx.close()
    if (!failed) assert.deepEqual(issues,[])
  }
  return {page,ctx,act,choice,snapshot,download,state,requests,issues,workers,start,install,offline,add,dictionary,waitForEnd,finish,log}
}
