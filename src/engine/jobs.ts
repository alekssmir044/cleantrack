import { abortError } from '../domain.ts'

interface Failure { kind:'error'; message:string }
export function runWorker<R extends {kind:'done'}, E extends {kind:string}>(
  worker: Worker, input:unknown, signal:AbortSignal,
  onProgress:(message:E)=>void | Promise<void>, transfer: Transferable[]=[]
) {
  return new Promise<R>((resolve,reject)=>{
    let ended = false
    let events = Promise.resolve()
    const close = ()=>{
      ended = true
      worker.terminate()
      signal.removeEventListener('abort',cancel)
    }
    const fail = (error:unknown)=>{
      if (ended) return
      close()
      reject(error)
    }
    const cancel=()=>fail(abortError())
    if (signal.aborted) { cancel(); return }
    signal.addEventListener('abort',cancel,{once:true})
    worker.onerror = event => {
      event.preventDefault()
      fail(new Error(event.message || 'Не удалось запустить фоновый поток. Обновите страницу.'))
    }
    worker.onmessageerror = ()=>fail(new Error('Фоновый поток вернул некорректные данные.'))
    worker.onmessage = ({data}:{data: R | E | Failure}) => {
      events = events.then(async()=>{
        if (ended) return
        if (data.kind==='error') fail(new Error((data as Failure).message))
        else if (data.kind==='done') {
          close()
          resolve(data as R)
        } else await onProgress(data as E)
      }).catch(fail)
    }
    try { worker.postMessage(input,transfer) } catch (error) { fail(error) }
  })
}
export type InstallProgress = {kind:'progress';done:number;label:string;file:string}
export function install(signal:AbortSignal, onProgress:(event:InstallProgress)=>void, files?:File[],verify=false) {
  return runWorker<{kind:'done';done:number}, InstallProgress>(
    new Worker(new URL('./install.worker.ts',import.meta.url),{type:'module',name:'Подготовка моделей'}),
    {files,verify},signal,onProgress)
}
export function saveSource(id:string,file:File,expected:string,signal:AbortSignal,
  progress:(msg:{kind:'fingerprint';hash:string}|{kind:'progress';value:number})=>void|Promise<void>) {
  return runWorker<{kind:'done';hash:string},Parameters<typeof progress>[0]>(
    new Worker(new URL('../storage/source.worker.ts',import.meta.url),{type:'module',name:'Копирование'}),
    {id,file,expected},signal,progress)
}
