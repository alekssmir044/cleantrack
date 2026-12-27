// Independent decoder-only test on long M4As. Use the actual application
// module in a dev server. No test hooks are included in the release build.
import {launch,base,out} from './chrome.mjs'
import {execFileSync} from 'node:child_process'
import {openSync,closeSync,readSync,statSync} from 'node:fs'
import {writeFile,mkdtemp,rm} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import assert from 'node:assert/strict'
assert.equal(base,'http://127.0.0.1:5199/','Use the Vite dev server on port 5199')
const folder=await mkdtemp(resolve('.work/length-'))
const source=join(folder,'test.wav')
const duration=180,rate=44100
const marks=[.16,5.84,29.88,59.9,92.75,118.88,149.95,174.78,179.75].map(t=>Math.round(t*rate))
const samples=4096
const results=[]
try{
  execFileSync('ffmpeg',['-v','error','-stream_loop','5','-i','.work/speech35.flac','-t',String(duration),
    '-map_metadata','-1','-ar','48000','-c:a','pcm_s24le',source])
  for(const name of ['aac','alac']) {
    const file=join(folder,name+'.m4a')
    const reference=join(folder,'ref-'+name+'.f32')
    execFileSync('afconvert',['-f','m4af','-d',name,...(name==='aac'?['-b','224000']:[]),source,file])
    const meta=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',file])).streams[0]
    assert.equal(meta.sample_rate,'48000')
    assert.equal(meta.channels,2)
    assert.equal(meta.codec_name,name)
    console.log(name,meta.profile||meta.bits_per_raw_sample,meta.duration,statSync(file).size)
    execFileSync('ffmpeg',['-nostdin','-v','error','-i',file,'-map','0:a:0','-ar',String(rate),'-f','f32le',reference])
    const fd=openSync(reference,'r')
    try{
      assert.ok(Math.abs(statSync(reference).size/8-rate*duration)<=1)
      const {page,finish}=await launch('length-'+name)
      let failed=true
      try{
        await page.goto(new URL('#queue',base).href)
        await page.waitForSelector('h1',{timeout:60000})
        await page.evaluate(()=>{
          const picker=document.createElement('input')
          picker.type='file'
          picker.id='local-decoder-check'
          picker.hidden=true
          document.body.append(picker)
        })
        await page.locator('#local-decoder-check').setInputFiles(file)
        const pcm=await page.evaluate(async({marks,samples})=>{
          const {decode}=await import('/src/audio/decode.ts')
          const f=document.getElementById('local-decoder-check').files[0]
          const before=performance.now()
          const [l,r]=await decode(f,f.name)
          const ms=Math.round(performance.now()-before)
          return {ms,frames:[l.length,r.length],points:marks.map(p=>[l,r].map(x=>Array.from(x.subarray(p,p+samples))))}
        },{marks,samples})
        console.log(name,'frames',pcm.frames,'decode ms',pcm.ms)
        assert.ok(pcm.frames.every(n=>Math.abs(n-rate*duration)<=1))
        const windows=[]
        const margin=64
        const ref=new Float32Array((samples+2*margin)*2)
        for(const [idx,at] of marks.entries()) {
          assert.equal(readSync(fd,ref,0,ref.byteLength,(at-margin)*8),ref.byteLength)
          for(const [ch,x] of pcm.points[idx].entries()){
            assert.equal(x.length,samples)
            let best={lag:null,rms:Infinity}
            for(let d=-margin;d<=margin;d++){
              let err=0
              for(let i=0;i<samples;i++)err+=(x[i]-ref[(margin+i+d)*2+ch])**2
              const rms=Math.sqrt(err/samples)
              if(rms<best.rms)best={lag:d,rms}
            }
            windows.push({frame:at,channel:ch+1,...best})
          }
        }
        console.log(name,'alignments',windows.map(x=>x.lag),'RMS max',Math.max(...windows.map(x=>x.rms)))
        results.push({codec:name,profile:meta.profile||meta.bits_per_raw_sample,sourceRate:48000,
          frames:pcm.frames,ms:pcm.ms,samplesPerWindow:samples,windows})
        await writeFile(out+'/m4a-length.json',JSON.stringify(results,null,2))
        assert.ok(windows.every(x=>x.lag===0 && x.rms<(name==='alac' ? .0001 : .002)))
        failed=false
      }finally{await finish(failed)}
    }finally{closeSync(fd)}
  }
}finally{await rm(folder,{recursive:true,force:true})}
