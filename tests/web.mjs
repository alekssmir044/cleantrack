// Verify the exact production artifact over HTTPS without sending files.
import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {headers} from '../scripts/local-files.mjs'
const run=promisify(execFile)
const base=new URL(process.env.BASE || 'https://cleantrack-39gp.onrender.com/')
assert.equal(base.protocol,'https:')
assert.equal(base.pathname,'/')
async function get(path,method='GET'){
  const url=new URL(path,base)
  const {stdout}=await run('curl',['--max-time','90','--retry','2','--silent','--show-error','--compressed',
    '--proto','=https', ...(method==='HEAD'?['--head']:[]), '--write-out','%{http_code}',url.href],
    {encoding:'buffer',maxBuffer:30_000_000})
  return [Number(stdout.subarray(-3).toString()),stdout.subarray(0,-3)]
}
const files=(await readdir('dist',{recursive:true,withFileTypes:true})).filter(e=>e.isFile()).map(e=>e.parentPath+'/'+e.name)
const pending=files.map(f=>[f.slice('dist'.length),f])
for(const path of ['/','/start','/stems']) pending.push([path,'dist/index.html'])
async function check(){
  while(pending.length){
    const [path,file]=pending.shift()
    const [status,data]=await get(path)
    assert.equal(status,200,path)
    assert.ok(data.equals(await readFile(file)),path+' differs from production build')
    if(!/\.(?:m?js|wasm)$/.test(path) && path!=='/') continue
    const [headStatus,raw]=await get(path,'HEAD')
    assert.equal(headStatus,200,path)
    const lines=raw.toString().toLowerCase().split(/\r?\n/)
    for(const [name,value] of Object.entries(headers)) assert.ok(lines.includes(name.toLowerCase()+': '+value),name+' missing on '+path)
    if(path.endsWith('.wasm'))assert.ok(lines.includes('content-type: application/wasm'))
    if(path.endsWith('.js') || path.endsWith('.mjs')) assert.ok(lines.some(l=>/^content-type: (text|application)\/javascript/.test(l)))
    assert.ok(lines.some(l=>l.startsWith('content-security-policy:') && l.includes("worker-src 'self'") && l.includes("'wasm-unsafe-eval'")))
  }
}
await Promise.all([check(),check(),check()])
for(const path of ['/src/main.ts','/render.yaml','/qa/mono-short.mp3','/package.json'])assert.equal((await get(path,'HEAD'))[0],404,path)
console.log('PASS',base.origin,files.length,'matching files, 3 entry points, isolation, WASM and JS types, private files excluded')
