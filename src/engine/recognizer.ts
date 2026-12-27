import { env, pipeline } from '@huggingface/transformers'
import { type ModelReader, wasmOptions } from './runtime.ts'

export async function openRecognizer(read: ModelReader) {
  env.allowLocalModels = true
  env.allowRemoteModels = false
  env.useBrowserCache = false
  env.useWasmCache = false
  env.useFS = env.useFSCache = false
  env.localModelPath = '/models/'
  const requests: string[] = []
  env.fetch = async (input: string | URL) => {
    const prefix = '/models/whisper/'
    const url = String(input)
    if (!url.startsWith(prefix)) throw new Error('Запрещён сетевой доступ к модели')
    const path = url.slice(prefix.length)
    requests.push(path)
    return read(path)
  }
  const backend = env.backends.onnx
  if (!backend.wasm) throw new Error('Не поддерживается Whisper в WebAssembly')
  Object.assign(backend.wasm, wasmOptions())
  const transcriber = await pipeline('automatic-speech-recognition', 'whisper', {
    local_files_only: true, device: 'wasm',
    dtype: {encoder_model:'fp32', decoder_model_merged:'q8'}
  })
  return {
    metadata: {files: [...new Set(requests)], backend:'wasm', version:backend.versions?.web, threads:backend.wasm.numThreads},
    close: () => transcriber.dispose(),
    transcribe: (pcm: Float32Array) => transcriber(pcm, {
      language:'ru', task:'transcribe', return_timestamps:'word',
      // We already slice at silences and overlap the two sides of each seam.
      // An explicit budget stops transformers.js 4 from seeking back into
      // the zero padding and transcribing an additional blank segment.
      chunk_length_s:0, max_new_tokens:444
    })
  }
}
