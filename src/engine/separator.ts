import type { InferenceSession } from 'onnxruntime-web'
import type { Backend } from '../domain.ts'
import { hardwareAdapter, monitorDevice } from './device.ts'
import { optimizeVocals } from './fold.ts'
import { WINDOW, wasmOptions } from './runtime.ts'

function checkTensor(metadata: readonly InferenceSession.ValueMetadata[], name: string, shape: number[]) {
  const tensor = metadata[0]
  if (metadata.length !== 1 || !tensor.isTensor || tensor.name !== name ||
      tensor.type !== 'float32' || tensor.shape.length !== shape.length || tensor.shape.some((d, i) => typeof d === 'number' && d !== shape[i])) {
    throw new Error(`Неожиданный формат тензора ${name} в Demucs`)
  }
}

export async function openSeparator(bytes:Uint8Array, backend:Backend) {
  const gpu=backend==='webgpu'
  const adapter=gpu ? await hardwareAdapter() : null
  const ort=gpu ? await import('onnxruntime-web/webgpu') : await import('onnxruntime-web/wasm')
  Object.assign(ort.env.wasm, wasmOptions(gpu))
  if (adapter) ort.env.webgpu.adapter=adapter
  const session = await ort.InferenceSession.create(optimizeVocals(bytes), {
    executionProviders:[backend], graphOptimizationLevel:'disabled', extra:{session:{disable_prepacking:'1'}},
    executionMode:'sequential', enableCpuMemArena:false, enableMemPattern:false
  })
  const inputShape = [1, 2, WINDOW]
  const outputShape = [1, 1, 2, WINDOW]
  let guarded: ReturnType<typeof monitorDevice> | undefined
  try {
    checkTensor(session.inputMetadata, 'mix', inputShape)
    checkTensor(session.outputMetadata, 'stems', outputShape)
    if (gpu) guarded=monitorDevice(await ort.env.webgpu.device)
  } catch (error) {
    await session.release()
    throw error
  }
  return {
    metadata: {
      input:session.inputMetadata, output:session.outputMetadata,
      backend, version:ort.env.versions.web, threads:ort.env.wasm.numThreads
    },
    close: () => session.release(),
    async vocals(block: Float32Array) {
      const mix = new ort.Tensor('float32', block, inputShape)
      let result: InferenceSession.ReturnType | undefined
      try {
        const run=()=>session.run({mix})
        result = await (guarded ? guarded(run) : run())
        const stems = result.stems
        if (!stems || stems.dims.join() !== outputShape.join() ||
            stems.type !== 'float32' || !(stems.data instanceof Float32Array) ||
            stems.data.length!==2*WINDOW) {
          throw new Error('Demucs вернул данные неожиданной формы')
        }
        const data = stems.data
        let peak=0
        for (let i=0; i<data.length; ++i) peak=Math.max(peak,Math.abs(data[i]))
        if (!Number.isFinite(peak)) throw new Error('Demucs вернул нечисловое значение')
        if (gpu && !peak && block.some(v=>Math.abs(v)>1e-4))
          throw new Error('Видеокарта вернула пустой блок.')
        return data.slice()
      } finally {
        mix.dispose()
        if (result) for (const t of Object.values(result)) t.dispose()
      }
    }
  }
}
