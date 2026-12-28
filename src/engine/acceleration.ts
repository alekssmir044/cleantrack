import type { Backend, Track } from '../domain.ts'
import { WorkerFailure } from './jobs.ts'

const key='cleantrack.webgpu'
let enabled=true
try { enabled=globalThis.localStorage?.getItem(key)!=='off' } catch { /* Session only */ }
let unavailable=false

export function acceleration() {
  const available=!!globalThis.navigator && 'gpu' in navigator && !!navigator.gpu
  return {available,enabled,unavailable,active:available && enabled && !unavailable}
}

export function setAcceleration(value:boolean) {
  enabled=value
  unavailable=false
  try { localStorage.setItem(key,value?'auto':'off') } catch { /* Session only */ }
}

export function recordBackend(track:Track, backend:Backend) {
  // All blocks written by the previous version ran on CPU.
  if (!track.vocalBlocks) track.backend=backend
  else if ((track.backend ?? 'wasm')!==backend) track.backend='mixed'
}

export async function withAcceleration(signal:AbortSignal, run:(backend:Backend)=>Promise<void>) {
  signal.throwIfAborted()
  if (acceleration().active) {
    try { return await run('webgpu') }
    catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof WorkerFailure)) throw error
      // Avoid retrying a failed driver on each file in a batch. Reopening
      // the page or switching acceleration on again permits a fresh probe.
      unavailable=true
    }
  }
  await run('wasm')
}
