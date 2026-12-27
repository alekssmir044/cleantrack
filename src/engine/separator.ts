import * as ort from 'onnxruntime-web/wasm'
import { WINDOW, wasmOptions, type ModelReader } from './runtime.ts'

function checkTensor(metadata: readonly ort.InferenceSession.ValueMetadata[], name: string, shape: number[]) {
  const tensor = metadata[0]
  if (metadata.length !== 1 || !tensor.isTensor || tensor.name !== name ||
      tensor.type !== 'float32' || tensor.shape.length !== shape.length || tensor.shape.some((d, i) => typeof d === 'number' && d !== shape[i])) {
    throw new Error(`Неожиданный формат тензора ${name} в Demucs`)
  }
}

export async function openSeparator(read: ModelReader) {
  Object.assign(ort.env.wasm, wasmOptions())
  const response = await read('htdemucs_ft_vocals_fp16weights.onnx')
  if (!response.ok) throw new Error('Веса Demucs недоступны. Повторите подготовку модели.')
  const session = await ort.InferenceSession.create(new Uint8Array(await response.arrayBuffer()), {
    executionProviders:['wasm'], graphOptimizationLevel:'disabled', extra:{session:{disable_prepacking:'1'}},
    executionMode:'sequential', enableCpuMemArena:false, enableMemPattern:false
  })
  const inputShape = [1, 2, WINDOW]
  const outputShape = [1, 4, 2, WINDOW]
  try {
    checkTensor(session.inputMetadata, 'mix', inputShape)
    checkTensor(session.outputMetadata, 'stems', outputShape)
  } catch (error) {
    await session.release()
    throw error
  }
  return {
    metadata: {
      input:session.inputMetadata, output:session.outputMetadata,
      backend:'wasm', version:ort.env.versions.web, threads:ort.env.wasm.numThreads
    },
    close: () => session.release(),
    async vocals(block: Float32Array) {
      const mix = new ort.Tensor('float32', block, inputShape)
      let result: ort.InferenceSession.ReturnType | undefined
      try {
        result = await session.run({mix})
        const stems = result.stems
        if (!stems || stems.dims.join() !== outputShape.join() ||
            stems.type !== 'float32' || !(stems.data instanceof Float32Array)) {
          throw new Error('Demucs вернул данные неожиданной формы')
        }
        const data = stems.data
        for (let i=0; i<data.length; ++i) {
          if (!Number.isFinite(data[i])) throw new Error('Demucs вернул нечисловое значение')
        }
        return data.slice(6 * WINDOW, 8 * WINDOW)
      } finally {
        mix.dispose()
        if (result) for (const t of Object.values(result)) t.dispose()
      }
    }
  }
}
