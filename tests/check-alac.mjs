import {inspectM4a} from '../src/audio/m4a.ts'
import {decodeAlac} from '../src/audio/alac.ts'
import {readFileSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
const results=[]
for(const name of readdirSync('.work/m4a').filter(s=>s.includes('alac')&&s.endsWith('.m4a')).sort()){
  const f='.work/m4a/'+name,bytes=readFileSync(f),cfg=inspectM4a(bytes)
  for(const rate of new Set([cfg.rate,44100])) {
    const t=performance.now()
    const pcm=decodeAlac(bytes,cfg,rate)
    const took=Math.round(performance.now()-t)
    const ref=execFileSync('ffmpeg',['-v','error','-i',f,'-map','0:a:0','-ar',String(rate),'-f','f32le','-'],{maxBuffer:2e8})
    const expected=new Float32Array(ref.buffer,ref.byteOffset,ref.length/4)
    assert.equal(pcm.length,cfg.channels)
    assert.equal(expected.length,pcm[0].length*pcm.length)
    let max=0,rms=0
    for (let i=0;i<expected.length;i++){
      const err=Math.abs(pcm[i%cfg.channels][Math.floor(i/cfg.channels)]-expected[i])
      max=Math.max(max,err)
      rms+=err*err
    }
    rms=Math.sqrt(rms/expected.length)
    console.log(name,cfg.rate,'→',rate,cfg.bits,pcm[0].length,took,'ms',max,rms)
    if(rate===cfg.rate) assert.equal(max,0)
    else assert.ok(rms<.00002 && max<.003)
    results.push({name,sourceRate:cfg.rate,bits:cfg.bits,channels:cfg.channels,outputRate:rate,frames:pcm[0].length,ms:took,max,rms})
  }
}
assert.ok(results.length>=10)
mkdirSync('test-output',{recursive:true})
writeFileSync('test-output/alac.json',JSON.stringify(results,null,2))
