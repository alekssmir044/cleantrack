import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { headers, staticFile, seedFile, runtimeFiles, ortDir } from './scripts/local-files.mjs'

// Transformers imports the WebGPU entry by default. Compile both workers against
// the same WASM-only JS interface, factory and binary from the pinned package.
export default defineConfig({
  resolve: { alias: [
    {find:/^onnxruntime-web\/(webgpu|wasm)$/, replacement:join(ortDir,'ort.wasm.min.mjs')}
  ] },
  optimizeDeps:{exclude:['@huggingface/transformers','onnxruntime-web']},
  worker: { format: 'es' },
  server: {
    host:'127.0.0.1', port:5199, strictPort:true, hmr:false, headers,
    watch:{ignored:['**/.original/**','**/.work/**','**/.models/**','**/test-output/**','**/samples/**','**/qa/**']},
    fs:{deny:['**/.original/**','**/.work/**','**/*.{mp3,MP3,flac,FLAC,m4a,M4A,wav,WAV,aif,aiff,zip,onnx}','**/.env*','**/*.{crt,pem}','**/.git/**','**/.models/**','**/samples/**','**/qa/**','**/test-output/**']}
  },
  preview: { host:'127.0.0.1', headers },
  build: { target:'es2022', cssTarget:'chrome120', chunkSizeWarningLimit:1800 },
  plugins:[{
    name:'local-runtime',
    configureServer(server){
      server.middlewares.use((req,res,next)=>{
        for(const [k,v] of Object.entries(headers))res.setHeader(k,v)
        const pathname=req.url.split('?')[0]
        if (pathname==='/mix.html') return res.writeHead(302,{Location:'/'+req.url.slice(pathname.length),'Cache-Control':'no-store'}).end()
        if (seedFile(req,res,pathname)) return
        const part=runtimeFiles.find(f=>pathname==='/runtime/'+f)
        if(part) return staticFile(req,res,join(ortDir,part),part.endsWith('.mjs')?'text/javascript':'application/wasm')
        next()
      })
    },
    generateBundle(){
      for(const file of runtimeFiles)this.emitFile({type:'asset',fileName:'runtime/'+file,source:readFileSync(join(ortDir,file))})
    }
  }]
})
