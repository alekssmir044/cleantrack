import { errorText } from '../domain.ts'
import { fingerprint } from './integrity.ts'
import { getFile, reserve, writable } from './files.ts'

self.onmessage = async ({data}:{data:{id:string;file:File;expected:string}}) => {
  const {id,file,expected}=data
  try {
    let last=0
    const hash=await fingerprint(file,bytes=>{
      if (performance.now()-last>90) {
        self.postMessage({kind:'progress',value:bytes/file.size*.5})
        last=performance.now()
      }
    })
    if (expected && expected!==hash) throw new Error('SHA-256 не совпадает. Выберите тот же исходный файл.')
    self.postMessage({kind:'fingerprint',hash})
    await reserve(file.size)
    const out=await writable(id,'source')
    let bytes=0
    await file.stream().pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk)
        bytes+=chunk.byteLength
        if (performance.now()-last>90) {
          self.postMessage({kind:'progress',value:.5+.5*bytes/file.size})
          last=performance.now()
        }
      }
    })).pipeTo(out)
    if ((await getFile(id,'source')).size!==file.size) throw new Error('Исходник сохранился не полностью.')
    self.postMessage({kind:'done',hash})
  } catch (error) { self.postMessage({kind:'error',message:errorText(error)}) }
}
