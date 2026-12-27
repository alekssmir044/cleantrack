import { errorText, type Part } from '../domain.ts'
import { loadVocal, VocalReadError } from '../storage/files.ts'
import { releaseSamples } from '../audio/release.ts'
import { downsample } from '../audio/windows.ts'
import { ASR_RATE, SR } from './runtime.ts'
import { readModel } from './models.ts'
import { openRecognizer } from './recognizer.ts'
import { analysisResult, normalizePart, resumeWindows, voiceActivity } from '../words/transcript.ts'

interface Input { id:string; frames:number; parts:Part[] }
async function prepare(id:string, frames:number) {
  const [mono] = await loadVocal(id,frames,1)
  try {return downsample(mono)} finally {releaseSamples(mono)}
}
self.onmessage=async({data}:{data:Input})=>{
  const {id,frames,parts}=data
  try {
    const pcm=await prepare(id,frames)
    const envelope=voiceActivity(pcm)
    const {active,peak,threshold}=envelope
    const ranges=resumeWindows(active,frames,parts)
    self.postMessage({kind:'plan',count:ranges.length,peak,threshold})
    if (parts.length<ranges.length) {
      const t=performance.now()
      const model=await openRecognizer(readModel)
      try {
        self.postMessage({kind:'init',ms:performance.now()-t,meta:model.metadata})
        for (let i=parts.length; i<ranges.length; i++) {
          const start=performance.now()
          const range=ranges[i]
          const a=Math.round(range.start*ASR_RATE/SR)
          const b=Math.round(range.end*ASR_RATE/SR)
          const part=normalizePart(range,await model.transcribe(pcm.subarray(a,b)))
          parts.push(part)
          self.postMessage({kind:'part',part,ms:performance.now()-start})
        }
      } finally { await model.close() }
    }
    const result=analysisResult(parts,active,frames,envelope)
    self.postMessage({kind:'done',result})
  } catch (e) {
    if (e instanceof VocalReadError) self.postMessage({kind:'repair',blocks:e.blocks,bytes:e.bytes})
    self.postMessage({kind:'error',message:errorText(e)})
  }
}
