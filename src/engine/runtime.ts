export const SR = 44_100
export const WINDOW = 343_980
export const OVERLAP = 85_995
export const HOP = WINDOW - OVERLAP

// Bump when the model, sample conversion or overlap algorithm changes.
export const analysisVersion = 'ht-2ef0d75_pcm44100_v1'

export type ModelReader = (path: string) => Promise<Response>

export function threads() {
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') return 1
  return Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 2)))
}

export function wasmOptions(gpu=false) {
  const base = location.origin + '/runtime/ort-wasm-simd-threaded' + (gpu?'.asyncify':'')
  return {
    numThreads: threads(), proxy: false, simd: true,
    wasmPaths: { mjs: base + '.mjs', wasm: base + '.wasm' }
  }
}
