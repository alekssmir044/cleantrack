import {readFile,readdir,stat} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {headers} from '../scripts/local-files.mjs'
const base=process.env.BASE||'http://127.0.0.1:4173/'
const query=(path,init)=>fetch(new URL(path,base),init)
const index=await query('/')
assert.equal(index.status,200)
const html=await index.text()
assert.match(html,/Чистый трек/)
assert.equal(index.headers.get('x-cleantrack'),'stems-v2')
assert.equal(await (await query('/start')).text(),html)
const entry=await query('/stems')
assert.equal(entry.headers.get('x-cleantrack'),'stems-v2')
assert.equal(await entry.text(),html)
for(const suffix of ['', '?source=bookmark']) {
  const legacy=await query('/mix.html'+suffix,{redirect:'manual'})
  assert.equal(legacy.status,302)
  assert.equal(legacy.headers.get('location'),'/'+suffix)
}
assert.equal(index.headers.get('cache-control'),'no-store')
assert.match(index.headers.get('permissions-policy'),/microphone=\(\)/)
for (const [k,v] of Object.entries(headers)) assert.equal(index.headers.get(k),v)
const publicFiles=await readdir('dist',{recursive:true})
const served=[]
for(const path of publicFiles.sort()) {
  const item=await stat('dist/'+path)
  if (!item.isFile())continue
  assert.ok(!/(^|\/)(samples|qa|test-output|\.work|\.models)\b|\.(?:mp3|m4a|wav|flac|aiff?|onnx|map)$/i.test(path))
  const response=await query('/'+path,{method:'HEAD'})
  assert.equal(response.status,200,path)
  assert.equal(+response.headers.get('content-length'),item.size)
  assert.equal(response.headers.get('cross-origin-embedder-policy'),'require-corp')
  if(path.endsWith('.wasm'))assert.equal(response.headers.get('content-type'),'application/wasm')
  if(path.endsWith('.mjs'))assert.match(response.headers.get('content-type'),/^text\/javascript/)
  const csp=response.headers.get('content-security-policy')
  if(path.includes('install.worker-'))assert.match(csp,/https:\/\/huggingface.co/)
  else {
    assert.match(csp,/connect-src 'self';/)
    assert.ok(!csp.includes('https:'))
  }
  served.push(path)
}
const sw=await (await query('/sw.js')).text()
assert.ok(!sw.includes('__VERSION__') && !sw.includes('__SHELL_FILES__'))
for (const path of served.filter(f=>f!=='sw.js')) assert.ok(sw.includes('"/'+path+'"'))
for(const path of ['/.models/config.json','/src/main.ts','/qa/mono-short.mp3','/samples/song.mp3','/samples/voice.m4a',
    '/.work/phrase.flac','/test-output/editor-all.zip','/package-lock.json','/model-files/unknown.bin']) {
  assert.equal((await query(path)).status,404,path)
}
assert.equal((await query('/',{method:'POST'})).status,405)
const models=JSON.parse(await readFile('src/engine/assets.json','utf8'))
let mirrored=0
for(const f of models) {
  const res=await query('/model-files/'+f.path,{method:'HEAD'})
  if (res.status===200) {mirrored++;assert.equal(+res.headers.get('content-length'),f.bytes)}
  else assert.equal(res.status,404)
}
console.log('PASS',base,served.length,'production files including sw.js.',mirrored,'mirrored model assets. MIME, isolation, cache manifest and static-only policy verified.')
