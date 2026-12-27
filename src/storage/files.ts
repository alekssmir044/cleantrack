import type { Format, Layer } from '../audio/render.ts'
import { spaceError } from '../domain.ts'
import { HOP } from '../engine/runtime.ts'
import { releaseSamples } from '../audio/release.ts'
import { windowCount, type Channels } from '../audio/windows.ts'

export async function diskSpace() {
  const {usage, quota} = await navigator.storage.estimate()
  return {usage: usage ?? 0, quota: quota ?? 0, available: quota ? Math.max(0, quota-(usage||0)) : Infinity}
}
export async function reserve(bytes:number) {
  if ((await diskSpace()).available < bytes + 2 * 1024 * 1024) throw new Error(spaceError)
}

export async function folder(name:string, create = true) {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(name, {create})
}
export async function getFile(id:string, path:string) {
  const handle = await (await folder(id, false)).getFileHandle(path)
  return handle.getFile()
}
export async function maybeFile(id:string, path:string) {
  try { return await getFile(id,path) }
  catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined
    throw error
  }
}
export async function writable(id:string, path:string) {
  const handle = await (await folder(id)).getFileHandle(path,{create:true})
  return handle.createWritable()
}
export async function writeFile(id:string, path:string, data:Blob, signal?:AbortSignal) {
  await reserve(data.size)
  const target = await writable(id,path)
  await data.stream().pipeTo(target,{signal})
  const bytes = (await getFile(id,path)).size
  if (bytes !== data.size) throw new Error('Неполная запись. Проверьте свободное место.')
  return bytes
}
export async function removeEntry(id:string, path?:string) {
  try {
    if (path) await (await folder(id,false)).removeEntry(path)
    else await (await navigator.storage.getDirectory()).removeEntry(id,{recursive:true})
  } catch (error) {
    if (!(error instanceof DOMException && error.name==='NotFoundError')) throw error
  }
}
export const exportPath = (revision:number,layer:Layer,format:Format) => `out-${revision}-${layer}.${format}`
export const legacyPath = (revision:number) => `out-${revision}.mp3`
export const vocalPath = (index:number) => `voice-${index}.z`

// Shuffle byte planes before DEFLATE. No float rounding or quantization.
// Each independent block is a checkpoint, so no queue-wide PCM allocation.
export async function packVocal(v:Float32Array) {
  const bytes = new Uint8Array(v.buffer,v.byteOffset,v.byteLength)
  const planes = new Uint8Array(v.byteLength)
  for (let b=0;b<4;b++) {
    for (let i=0;i<v.length;i++) planes[b*v.length+i]=bytes[i*4+b]
  }
  return new Response(new Blob([planes]).stream().pipeThrough(new CompressionStream('deflate'))).blob()
}
export async function unpackVocal(blob:Blob, frames:number) {
  // Unshuffle each inflated chunk into the destination as it arrives.
  // Never accumulate a second, unbounded decompressed copy for a block.
  const reader=blob.stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const output=new Float32Array(frames*2)
  const bytes=new Uint8Array(output.buffer)
  let received=0
  try {
    while (true) {
      const {done,value}=await reader.read()
      if (done) break
      if (received+value.length>bytes.length) throw new Error('Повреждён фрагмент вокала.')
      let start=0
      while (start<value.length) {
        const plane=Math.floor(received/output.length)
        const offset=received-plane*output.length
        const n=Math.min(value.length-start,output.length-offset)
        for (let k=0;k<n;k++) bytes[(offset+k)*4+plane]=value[start+k]
        received+=n
        start+=n
      }
      if (!value.byteOffset && value.byteLength===value.buffer.byteLength) releaseSamples(value)
    }
    if (received!==bytes.length) throw new Error('Повреждён фрагмент вокала.')
  } catch (error) {
    await reader.cancel().catch(()=>{})
    releaseSamples(output)
    throw error
  } finally { reader.releaseLock() }
  for (let i=0;i<output.length;i++) {
    if (!Number.isFinite(output[i])) throw new Error('Вокал содержит повреждённые отсчёты.')
  }
  return output
}
export class VocalReadError extends Error {
  blocks:number
  bytes:number
  constructor(blocks:number,bytes:number) {
    super('Не удалось прочитать фрагмент вокала. Восстановите дорожку по исходнику в очереди.')
    this.blocks=blocks
    this.bytes=bytes
  }
}
export async function saveVocal(id:string, index:number, samples:Float32Array) {
  return writeFile(id,vocalPath(index),await packVocal(samples))
}
export async function* vocals(id:string, frames:number) {
  const count = windowCount(frames)
  let bytes=0
  for (let i=0; i<count; i++) {
    const n = i===count-1 ? frames-i*HOP : HOP
    let raw:Float32Array
    try {
      const file=await getFile(id,vocalPath(i))
      raw=await unpackVocal(file,n)
      bytes+=file.size
    } catch (error) {
      if (error instanceof RangeError) throw error
      throw new VocalReadError(i,bytes)
    }
    yield {offset:i*HOP, left:raw.subarray(0,n), right:raw.subarray(n)}
  }
}
export async function loadVocal(id:string, frames:number, channels:1|2, signal?:AbortSignal) {
  signal?.throwIfAborted()
  const result: Channels = channels===2 ? [new Float32Array(frames),new Float32Array(frames)] : [new Float32Array(frames)]
  try {
    for await (const {offset,left,right} of vocals(id,frames)) {
      signal?.throwIfAborted()
      if (result[1]) {
        result[0].set(left, offset)
        result[1].set(right, offset)
      } else {
        for (let i=0;i<left.length;i++) result[0][offset+i] = (left[i]+right[i])*.5
      }
      releaseSamples(left,right)
    }
    return result
  } catch (error) {
    releaseSamples(...result)
    throw error
  }
}
export async function inspectVocal(id:string, count:number) {
  let total=0
  for (let i=0;i<count;i++) {
    const f=await maybeFile(id,vocalPath(i))
    if (!f?.size) return {count:i,bytes:total}
    total+=f.size
  }
  return {count,bytes:total}
}
