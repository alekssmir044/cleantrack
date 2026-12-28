// A local, relocatable source + production package. Generated models,
// recordings, profiles and transient caches are intentionally excluded.
import {ZipWriter,BlobReader} from '@zip.js/zip.js'
import {createWriteStream,openAsBlob} from 'node:fs'
import {lstat,mkdir,readdir,rename,rm,stat} from 'node:fs/promises'
import {Writable} from 'node:stream'
import {extname} from 'node:path'

const files=['.gitignore','.npmrc','index.html','package.json','package-lock.json','tsconfig.json','vite.config.mjs',
  'models.reference.json','MODELS.md','README.md','QA.md','Чистый трек.command','render.yaml',
  'qa/timeline-cases.json','qa/check-export.py','qa/window-reference.mjs']
const allowed=new Set('.html .js .mjs .cjs .ts .css .json .txt .svg .woff2 .md .wasm .py .png'.split(' '))
async function list(dir) {
  for(const entry of await readdir(dir,{withFileTypes:true})) {
    if(entry.name.startsWith('.') || entry.name==='__pycache__')continue
    const path=dir+'/'+entry.name
    if(entry.isDirectory()) await list(path)
    else if(entry.isFile() && allowed.has(extname(path)))files.push(path)
    else throw Error('Проверьте состав поставки. Неизвестный файл '+path)
  }
}
for(const dir of ['src','public','dist','licenses','scripts','tests','docs']) await list(dir)
await mkdir('release',{recursive:true})
const temp='release/cleantrack-'+process.pid+'.tmp'
const dest='release/CleanTrack.zip'
const stream=createWriteStream(temp,{flags:'wx'})
const writer=new ZipWriter(Writable.toWeb(stream),{useWebWorkers:false,level:6,bufferedWrite:false})
try {
  for (const path of files.sort()) {
    const meta=await lstat(path)
    const maxBytes=path==='dist/runtime/ort-wasm-simd-threaded.asyncify.wasm'?27e6:16e6
    if(!meta.isFile() || meta.size>maxBytes || path.includes('..')) throw Error('Неожиданный файл '+path)
    await writer.add('CleanTrack/'+path,new BlobReader(await openAsBlob(path)),{
      unixMode:path.endsWith('.command')?0o100755:0o100644,lastModDate:meta.mtime
    })
  }
  await writer.close()
  await rename(temp,dest)
  console.log(`${dest} · ${files.length} файлов · ${((await stat(dest)).size/1e6).toFixed(2)} МБ`)
} catch (error) {
  stream.destroy()
  await rm(temp,{force:true})
  throw error
}
