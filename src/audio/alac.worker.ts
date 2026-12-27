import { errorText } from '../domain.ts'
import type { AlacTrack } from './m4a.ts'
import { decodeAlac } from './alac.ts'

// Chrome's built-in AAC decoder cannot open Apple Lossless. Transfer
// the file once and return only the finished 44.1 kHz channel buffers.
const scope=self as unknown as DedicatedWorkerGlobalScope
scope.onmessage=({data}:{data:{bytes:ArrayBuffer;config:AlacTrack}})=>{
  try {
    const channels=decodeAlac(new Uint8Array(data.bytes),data.config)
    scope.postMessage({kind:'done',channels},channels.map(x=>x.buffer))
  } catch (error) {
    scope.postMessage({kind:'error',message:errorText(error)})
  }
}
