import { errorText, type Backend } from '../domain.ts'
import { inputBlock, joinWindow, windowCount, windowTail, type Channels } from '../audio/windows.ts'
import { saveVocal } from '../storage/files.ts'
import { readModel } from './models.ts'
import { openSeparator } from './separator.ts'

interface Input { id:string; input:Channels; from:number; backend:Backend }
self.onmessage=async({data}:{data:Input})=>{
  const {id,input,from,backend}=data
  let inference=false
  try {
    const length=input[0].length
    const count=windowCount(length)
    const start=performance.now()
    const response=await readModel('htdemucs_ft_vocals_fp16weights.onnx')
    const bytes=new Uint8Array(await response.arrayBuffer())
    inference=true
    const model=await openSeparator(bytes,backend)
    try {
      self.postMessage({kind:'init',ms:performance.now()-start,meta:model.metadata})
      // On resume, recompute just one preceding overlap, without writing
      // over any completed vocal blocks.
      const resumedAt=performance.now()
      let tail = from ? windowTail(await model.vocals(inputBlock(input,from-1))) : undefined
      for (let i=from; i<count; i++) {
        const t=i===from?resumedAt:performance.now()
        const voice=await model.vocals(inputBlock(input,i))
        const next=joinWindow(voice,tail,i,length)
        tail=next.tail
        inference=false
        const bytes=await saveVocal(id,i,next.block)
        inference=true
        self.postMessage({kind:'block',completed:i+1,bytes,ms:performance.now()-t})
      }
    } finally { await model.close() }
    self.postMessage({kind:'done'})
  } catch (e) { self.postMessage({kind:'error',inference,message:errorText(e)}) }
}
