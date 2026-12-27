import type { Sound } from './render.ts'

// Returning the channel storage immediately matters when an editor closes
// just before a large WASM job. Some engines retain detached AudioBuffer
// views until the next major collection. Older browsers rely on normal GC.
export function releaseSamples(...channels:(ArrayBufferView|undefined)[]) {
  for (const buffer of new Set(channels.map(channel=>channel?.buffer))) {
    if (!buffer?.byteLength || !(buffer instanceof ArrayBuffer)) continue
    const transferable=buffer as ArrayBuffer & {transfer?:(length:number)=>ArrayBuffer}
    try { transferable.transfer?.(0) } catch { /* An engine-owned view may not be transferable. */ }
  }
}

export function releaseSound(sound:Sound) {
  releaseSamples(...sound.original,...sound.vocal)
}
