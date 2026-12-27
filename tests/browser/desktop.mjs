import {launch,out} from './chrome.mjs'
import {writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
const {page,act,start,offline,state,snapshot,finish,log}=await launch('desktop')
const sizes=[[1440,900],[1280,720],[1050,760],[960,720],[1512,982]]
const checks=[]
let failed=true
// Measure text against a solid background in real Chrome. The waveform
// and imagery, hover, titles and clipping are also reviewed visually.
async function inspect(stage) {
  const values=await page.evaluate(()=>{
    const rgb=s=>s.match(/[\d.]+/g).map(Number)
    const luminance=([r,g,b])=>[r,g,b].reduce((n,x,i)=>{
      x/=255
      return n+(x<=.04045?x/12.92:Math.pow((x+.055)/1.055,2.4))*[.2126,.7152,.0722][i]
    },0)
    const low=[],invalid=[]
    let minimum=100,count=0
    for(const node of document.querySelectorAll('body *')) {
      if(!node.getClientRects().length || node.closest(':disabled,[hidden],#toast,.skip') || node.closest('svg') || getComputedStyle(node).visibility==='hidden')continue
      if(node.matches('input,button,select,a,[role=slider]') && !node.getAttribute('aria-label') && !node.innerText?.trim() &&
        !node.getAttribute('aria-labelledby') && !node.getAttribute('title') && !node.labels?.length)invalid.push(node.outerHTML.slice(0,120))
      if(![...node.childNodes].some(n=>n.nodeType===3 && n.data.trim()))continue
      const style=getComputedStyle(node)
      let bg,valid=true
      for(let p=node;p;p=p.parentElement){
        const s=getComputedStyle(p), color=rgb(s.backgroundColor)
        if(s.backgroundImage!=='none' || +s.opacity<.99 || color[3]>0 && color[3]<.999){valid=false;break}
        if(color.length===3 || color[3]===1){bg=color;break}
      }
      if(!valid || !bg)continue
      const a=luminance(rgb(style.color)),b=luminance(bg)
      const contrast=(Math.max(a,b)+.05)/(Math.min(a,b)+.05)
      const limit=parseFloat(style.fontSize)>=24 || parseFloat(style.fontSize)>=18.66 && +style.fontWeight>=700 ? 3:4.5
      count++
      minimum=Math.min(contrast,minimum)
      if(contrast<limit)low.push([node.tagName,node.innerText.slice(0,36),style.color,bg,contrast])
    }
    const rects=[...document.querySelectorAll('header nav a,.editor-heading [data-action=download],.button-line button,.decision-bar button')].map(e=>e.getBoundingClientRect())
    const beyond=rects.filter(r=>r.left<0 || r.right>innerWidth).length
    const decisions=[...document.querySelectorAll('.decision-bar button')].map(e=>e.getBoundingClientRect().bottom)
    const decisionBottom=decisions.length?Math.ceil(Math.max(...decisions)):null
    return {width:innerWidth,height:innerHeight,totalWidth:document.documentElement.scrollWidth,
      tested:count,minimum:+minimum.toFixed(2),low,invalid,beyond,decisionBottom}
  })
  log(stage,values.width,values.tested,'min',values.minimum,'low',values.low.length,'unnamed',values.invalid.length)
  checks.push({stage,...values})
  assert.equal(values.width,values.totalWidth)
  assert.equal(values.beyond,0)
  if(stage==='edit') assert.ok(values.decisionBottom && values.decisionBottom<=values.height,
    'Decision buttons below fold at '+values.width+' × '+values.height)
}
async function skip() {
  const hash=new URL(page.url()).hash
  await page.locator('a.skip').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>document.activeElement?.id==='main')
  assert.equal(new URL(page.url()).hash,hash)
  await page.evaluate(()=>window.scrollTo(0,0))
}
async function sample(stage,all=false) {
  for (const [width,height] of all?sizes:sizes.slice(0,2)) {
    await page.setViewportSize({width,height})
    await page.waitForTimeout(100)
    await inspect(stage)
    await snapshot(stage+'-'+width,false)
  }
  await page.setViewportSize({width:1440,height:900})
}
try {
  await start()
  await offline()
  const items=await state()
  const current=items.find(t=>t.frames===44100*35 && t.queued && t.analyzed)
  assert.ok(current,'Open the QA profile created by offline.mjs with the 35 s control')
  await sample('queue')
  await act('help')
  await snapshot('guide',false)
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('dialog').isVisible(),false)
  await act('storage')
  await snapshot('storage',false)
  await act('close-modal')
  await act('review',page.locator('.track-row[data-track="'+current.id+'"]'))
  await page.waitForSelector('#wave')
  await skip()
  await sample('edit',true)
  await act('zoom-in')
  await act('zoom-in')
  await page.locator('#wave').focus()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  assert.match(await page.locator('#current-time').innerText(),/00:34,90/)
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+ArrowRight')
  assert.match(await page.locator('#current-time').innerText(),/00:01,00/)
  await act('fit')
  await page.keyboard.press('Tab')
  await snapshot('keyboard',false)
  await page.locator('nav a[href="#history"]').click()
  await page.waitForSelector('#search')
  await skip()
  await sample('history')
  await page.locator('nav a[href="#queue"]').click()
  await page.waitForSelector('.queue-panel')
  await act('archive')
  await page.waitForSelector('.dropzone')
  await sample('home',true)
  await page.locator('nav a[href="#history"]').click()
  await page.waitForSelector('#search')
  await act('toggle-queue',page.locator('.history-row[data-track="'+current.id+'"]'))
  await page.waitForFunction(()=>document.querySelector('[data-action=toggle-queue]')?.getAttribute('title')==='Убрать из очереди')
  await writeFile(out+'/desktop-measurements.json',JSON.stringify(checks,null,2))
  assert.deepEqual(checks.flatMap(r=>r.low),[])
  assert.deepEqual(checks.flatMap(r=>r.invalid),[])
  failed=false
} finally {
  if(failed)await writeFile(out+'/desktop-measurements.json',JSON.stringify(checks,null,2))
  await finish(failed)
}
