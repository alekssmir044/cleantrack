// Requires npm run dev. The temporary root file contains text, never audio.
import {launch,base,out} from './chrome.mjs'
import assert from 'node:assert/strict'
import {writeFile,rm} from 'node:fs/promises'
assert.equal(base,'http://127.0.0.1:5199/','Run with BASE=http://127.0.0.1:5199/')
const summary={denied:[],isolation:null,local:true,issues:[],requests:0}
const file='check-audio-'+process.pid+'.M4A'
await writeFile(file,'local dev check',{flag:'wx'})
try{
  for(const path of [file,'.models/config.json','qa/mono-short.mp3','.work/m4a/coreaudio-heaac.m4a',
    'test-output/unique-progress.json','release/CleanTrack.zip']) {
    const res=await fetch(new URL(path,base))
    await res.body?.cancel()
    assert.ok([403,404].includes(res.status),path+' should not be served')
    summary.denied.push({status:res.status,path:path===file?'/*.M4A':'/'+path})
  }
}finally{await rm(file)}
const {page,finish,requests}=await launch('dev')
let failed=true
try{
  const response=await page.goto(new URL('#queue',base).href)
  assert.equal(response.headers()['cross-origin-opener-policy'],'same-origin')
  assert.equal(response.headers()['cross-origin-embedder-policy'],'require-corp')
  await page.waitForSelector('h1',{timeout:30000})
  assert.equal(await page.locator('#audio-files').count(),1)
  summary.isolation=await page.evaluate(()=>crossOriginIsolated)
  assert.equal(summary.isolation,true)
  summary.requests=requests.length
  failed=false
}finally{await finish(failed)}
console.log('PASS',summary)
await writeFile(out+'/dev.json',JSON.stringify(summary,null,2))
