import { abortError } from '../domain.ts'

// Only a crashed worker, a stalled accelerator or an explicit inference
// failure should cause a retry. A disk error or cancellation must propagate.
export class WorkerFailure extends Error {}
interface Failure { kind:'error'; message:string; inference?:boolean }
export function runWorker<R extends {kind:'done'}, E extends {kind:string}>(
  worker: Worker, input:unknown, signal:AbortSignal,
  onProgress:(message:E)=>void | Promise<void>, transfer: Transferable[]=[], stallMs=0
) {
  return new Promise<R>((resolve,reject)=>{
    let ended = false
    let events = Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    const close = ()=>{
      ended = true
      clearTimeout(timer)
      worker.terminate()
      signal.removeEventListener('abort',cancel)
    }
    const fail = (error:unknown)=>{
      if (ended) return
      close()
      reject(error)
    }
    const cancel=()=>fail(abortError())
    const watch=()=>{
      if (stallMs && !ended) timer=setTimeout(()=>fail(new WorkerFailure('Нет ответа от ускорителя')),stallMs)
    }
    if (signal.aborted) { cancel(); return }
    signal.addEventListener('abort',cancel,{once:true})
    worker.onerror = event => {
      event.preventDefault()
      fail(new WorkerFailure(event.message || 'Не удалось запустить фоновый поток. Обновите страницу.'))
    }
    worker.onmessageerror = ()=>fail(new Error('Фоновый поток вернул некорректные данные.'))
    worker.onmessage = ({data}:{data: R | E | Failure}) => {
      events = events.then(async()=>{
        if (ended) return
        clearTimeout(timer)
        if (data.kind==='error') {
          const error=data as Failure
          fail(error.inference ? new WorkerFailure(error.message) : new Error(error.message))
        }
        else if (data.kind==='done') {
          close()
          resolve(data as R)
        } else {
          await onProgress(data as E)
          watch()
        }
      }).catch(fail)
    }
    try { watch(); worker.postMessage(input,transfer) } catch (error) { fail(error) }
  })
}
export type InstallProgress = {kind:'progress';done:number;label:string;file:string}
export function install(signal:AbortSignal, onProgress:(event:InstallProgress)=>void, files?:File[],verify=false) {
  return runWorker<{kind:'done';done:number}, InstallProgress>(
    new Worker(new URL('./install.worker.ts',import.meta.url),{type:'module',name:'Подготовка Demucs'}),
    {files,verify},signal,onProgress)
}
export function saveSource(id:string,file:File,expected:string,signal:AbortSignal,
  progress:(msg:{kind:'fingerprint';hash:string}|{kind:'progress';value:number})=>void|Promise<void>) {
  return runWorker<{kind:'done';hash:string},Parameters<typeof progress>[0]>(
    new Worker(new URL('../storage/source.worker.ts',import.meta.url),{type:'module',name:'Копирование'}),
    {id,file,expected},signal,progress)
}
