// The pinned TypeScript DOM library predates WebGPU types. Only use the
// small surface that Demucs needs, without adding a second runtime.
interface AdapterInfo {
  isFallbackAdapter?:boolean
  vendor?:string
  architecture?:string
  description?:string
}
interface Adapter {
  info?:AdapterInfo
  isFallbackAdapter?:boolean
}
interface Device extends EventTarget {
  lost:Promise<unknown>
  adapterInfo?:AdapterInfo
}

function software(info?:AdapterInfo) {
  return info?.isFallbackAdapter || /swiftshader|llvmpipe|software rasterizer|lavapipe/i.test(
    [info?.vendor,info?.architecture,info?.description].join(' '))
}

export async function hardwareAdapter(waitMs=12_000) {
  const {gpu}=navigator as Navigator & {gpu?:{requestAdapter:()=>Promise<Adapter|null>}}
  // Chrome can defer adapter discovery while the tab is hidden. Bound
  // discovery separately from shader compilation and inference.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout=new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),waitMs)})
    const adapter=await Promise.race([gpu?.requestAdapter(),timeout])
    if (!adapter || adapter.isFallbackAdapter || software(adapter.info))
      throw new Error('В браузере нет аппаратного адаптера WebGPU.')
    return adapter
  } finally { clearTimeout(timer) }
}

// Some drivers resolve a failing readback with zeros instead of rejecting
// the inference. Race each read against loss and stop before saving its block.
export function monitorDevice(value:unknown) {
  const device=value as Device | undefined
  if (!device?.lost || software(device.adapterInfo)) throw new Error('Не удалось запустить WebGPU.')
  const failure=new Error('Браузер потерял связь с видеокартой.')
  let failed=false
  let rejectRun: ((e:Error)=>void) | undefined
  const stop=()=>{
    failed=true
    rejectRun?.(failure)
  }
  void device.lost.then(stop,stop)
  device.addEventListener('uncapturederror',stop)
  return async function read<T>(run:()=>Promise<T>) {
    if (failed) throw failure
    const loss=new Promise<never>((_,reject)=>{rejectRun=reject})
    try {
      const result=await Promise.race([run(),loss])
      if (failed) throw failure
      return result
    } finally { rejectRun=undefined }
  }
}
